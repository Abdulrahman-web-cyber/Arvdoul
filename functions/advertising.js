// functions/advertising.js — Server-authoritative Advertising Center & Ad Delivery Ledger
const admin = require('firebase-admin');
const functions = require('firebase-functions');
const { v4: uuidv4 } = require('uuid');
const { logger } = require('./logger');
const { getUserIdFromContext, assertAdmin } = require('./auth');
const { checkRateLimit } = require('./rateLimit');
const { writeAudit } = require('./admin');
const { getMonetizationStripe } = require('./monetization');
const { isFlagEnabled } = require('./featureFlags');
const { writeNotification } = require('./notificationWriter');
const { readMutualBlockIds } = require('./graphHelpers');
const {
  MIN_AD_BID_CAP_CENTS,
  MIN_AD_IMPRESSION_CENTS,
  MIN_AD_CLICK_CENTS,
  CREATOR_AD_SHARE_BPS,
  CREATOR_SHARE_RATE_VERSION,
  computeCashEconomics,
  computeAdEventEconomics,
  resolveCommissionPolicy,
  computeRiskAdjustedHoldDays,
} = require('./levelConfig.cjs');
const { normalizeCurrencyCode, convertMinorAmountToUsdCents } = require('./financialMath.cjs');
const { callableOptions } = require('./callableOptions');

const db = admin.firestore();
const { FieldValue } = admin.firestore;

const VALID_PROMOTION_KINDS = new Set([
  'post',
  'profile',
  'website',
  'product',
  'event',
  'spark_video',
]);

const VALID_OBJECTIVES = new Set([
  'reach',
  'impressions',
  'engagement',
  'profile_visits',
  'clicks',
  'conversions',
]);

const VALID_PLACEMENTS = new Set(['home', 'sparks', 'explore', 'search', 'messages']);
const BLOCKED_PRIVATE_PLACEMENTS = new Set(['dm', 'chat', 'direct_messages', 'close_friends', 'private_thread']);
const VALID_BUDGET_TYPES = new Set(['daily', 'lifetime']);

const computeCampaignTargetReserveCents = (campaign = {}) => {
  const budget = Math.max(0, Number(campaign.budgetCents || 0));
  const spent = Math.max(0, Number(campaign.spentCents || 0));
  return campaign.budgetType === 'daily' ? budget : Math.max(0, budget - spent);
};
const VALID_CAMPAIGN_STATUSES = new Set([
  'draft',
  'pending_review',
  'active',
  'paused',
  'rejected',
  'completed',
  'ended',
]);

const cleanText = (val, maxLen = 200) => {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
};

const assertSafeAdUrl = (raw, fieldName, { required = false } = {}) => {
  const cleaned = cleanText(raw || '', 1000);
  if (!cleaned) {
    if (required) {
      throw new functions.https.HttpsError('invalid-argument', `${fieldName} is required.`);
    }
    return '';
  }
  if (/[\r\n\t\0]/.test(cleaned) || Array.from(cleaned).some((ch) => ch.charCodeAt(0) < 32)) {
    throw new functions.https.HttpsError('invalid-argument', `${fieldName} contains invalid control characters.`);
  }
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return cleaned;
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch (_) {
    throw new functions.https.HttpsError('invalid-argument', `${fieldName} must be a valid http(s) URL or internal path.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new functions.https.HttpsError('invalid-argument', `${fieldName} must use http or https.`);
  }
  if (parsed.username || parsed.password) {
    throw new functions.https.HttpsError('invalid-argument', `${fieldName} must not contain embedded credentials.`);
  }
  return parsed.href;
};
exports.assertSafeAdUrl = assertSafeAdUrl;

const safeCurrency = (val) => {
  const c = String(val || 'USD').trim().toUpperCase().slice(0, 6);
  return /^[A-Z]{3}$/.test(c) ? c : 'USD';
};

const safeKey = (raw) => {
  const cleaned = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  return cleaned || uuidv4();
};

const toIsoOrNull = (val) => {
  if (!val) return null;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const getDateKey = (date = new Date()) => {
  const d = new Date(date);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

async function resolveMutualBlockedIds(uid) {
  if (!uid) return new Set();
  // Page both directions to exhaustion; the old 10-page cap silently stopped
  // hiding a blocked advertiser after 5,000 edges.
  return readMutualBlockIds(uid);
}

exports.getOrCreateAdAccount = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getOrCreateAdAccount', 60, 60000);

  const accountRef = db.collection('ad_accounts').doc(uid);
  const currency = safeCurrency(data?.currency || 'USD');

  const account = await db.runTransaction(async (t) => {
    const snap = await t.get(accountRef);
    if (snap.exists) {
      return { id: snap.id, ...snap.data() };
    }
    const fresh = {
      ownerId: uid,
      currency,
      balanceCents: 0,
      reservedCents: 0,
      lifetimeSpendCents: 0,
      status: 'active',
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    t.set(accountRef, fresh);
    return { id: uid, ...fresh };
  });

  return {
    success: true,
    account: {
      ...account,
      createdAt: toIsoOrNull(account.createdAt),
      updatedAt: toIsoOrNull(account.updatedAt),
    },
  };
});

async function getOrCreateAdStripeCustomer(uid, stripe) {
  const privateRef = db.collection('users_private').doc(uid);
  const [userSnap, privateSnap] = await Promise.all([
    db.collection('users').doc(uid).get(),
    privateRef.get(),
  ]);
  if (!userSnap.exists) {
    throw new functions.https.HttpsError('not-found', 'User not found.');
  }
  if (privateSnap.data()?.stripeCustomerId) {
    return { id: privateSnap.data().stripeCustomerId };
  }
  let email = privateSnap.data()?.email || userSnap.data()?.email || undefined;
  if (!email) {
    try {
      const authRecord = await admin.auth().getUser(uid);
      email = authRecord?.email || undefined;
    } catch {
      email = undefined;
    }
  }
  const customer = await stripe.customers.create(
    { email, metadata: { userId: uid } },
    { idempotencyKey: `cust_${uid}` }
  );
  await privateRef.set({ stripeCustomerId: customer.id }, { merge: true });
  return customer;
}

async function cancelUnsettledAdPayment({ stripe, paymentIntent, reconciliationRef, fields }) {
  if (!paymentIntent) return;
  const status = paymentIntent.status;
  if (!['requires_action', 'requires_capture', 'processing'].includes(status)) return;
  try {
    await stripe.paymentIntents.cancel(paymentIntent.id);
  } catch (cancelErr) {
    await reconciliationRef.set({
      ...fields,
      status: 'unsettled_payment',
      paymentIntentStatus: status,
      paymentIntentId: paymentIntent.id,
      cancelError: String(cancelErr?.message || '').slice(0, 500),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch((writeErr) => {
      logger.error('Unsettled ad payment reconciliation write failed', {
        paymentIntentId: paymentIntent.id, error: writeErr?.message,
      });
    });
    throw new functions.https.HttpsError(
      'internal',
      'Your deposit could not be finalized and is being reconciled. Support has been notified.'
    );
  }
}

exports.fundAdAccount = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'fundAdAccount', 10, 60000);

  const amountCents = Number(data?.amountCents);
  if (!Number.isInteger(amountCents) || amountCents < 100 || amountCents > 50_000_000) {
    throw new functions.https.HttpsError('invalid-argument', 'amountCents must be an integer between 100 ($1) and 50,000,000.');
  }
  const currency = safeCurrency(data?.currency || 'USD');
  const paymentMethodId = typeof data?.paymentMethodId === 'string' ? data.paymentMethodId.trim() : '';
  const paymentIntentId = typeof data?.paymentIntentId === 'string' ? data.paymentIntentId.trim() : '';
  const allow3ds = Boolean(data?.allow3ds);
  const paymentReference = cleanText(data?.paymentReference || '', 120);
  if (!paymentMethodId && !paymentIntentId) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'A verified Stripe payment method is required to fund an Ad Account.'
    );
  }
  const stripe = getMonetizationStripe();
  if (!stripe) {
    throw new functions.https.HttpsError('failed-precondition', 'Payments are not configured yet.');
  }

  const idempotencyKey = safeKey(data?.idempotencyKey);
  const ledgerRef = db.collection('idempotency_ledger').doc(`ad_fund_${idempotencyKey}`);
  const priorSnap = await ledgerRef.get();
  if (priorSnap.exists) {
    if (priorSnap.data().userId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
    }
    if (priorSnap.data().function && priorSnap.data().function !== 'fundAdAccount') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'This idempotency key was already used for a different operation.'
      );
    }
    return priorSnap.data().result;
  }
  const reconciliationSnap = await db.collection('payment_reconciliation')
    .doc(`ad_${idempotencyKey}`).get();
  if (reconciliationSnap.exists) {
    const status = reconciliationSnap.data()?.status;
    throw new functions.https.HttpsError(
      'failed-precondition',
      status === 'refund_failed' || status === 'unsettled_payment' || status === 'refund_pending'
        ? 'This deposit is under manual review. Support has been notified.'
        : 'This deposit was refunded because it could not be credited. Please start a new deposit.'
    );
  }

  let paymentIntent;
  if (paymentIntentId) {
    paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (!paymentIntent || paymentIntent.metadata?.userId !== uid || paymentIntent.metadata?.type !== 'ad_account_deposit') {
      throw new functions.https.HttpsError('permission-denied', 'PaymentIntent does not belong to this ad account deposit.');
    }
    if (Number(paymentIntent.amount) !== amountCents || String(paymentIntent.currency || '').toUpperCase() !== currency) {
      throw new functions.https.HttpsError('failed-precondition', 'PaymentIntent amount or currency mismatch.');
    }
  } else {
    const customer = await getOrCreateAdStripeCustomer(uid, stripe);
    paymentIntent = await stripe.paymentIntents.create(
      {
        amount: amountCents,
        currency: currency.toLowerCase(),
        payment_method: paymentMethodId,
        customer: customer.id,
        confirm: true,
        ...(allow3ds ? {} : { off_session: true }),
        metadata: {
          userId: uid,
          type: 'ad_account_deposit',
          idempotencyKey,
          paymentReference: paymentReference || '',
        },
      },
      { idempotencyKey: `ad_pi_${idempotencyKey}` }
    );
  }

  if (allow3ds && !paymentIntentId && paymentIntent?.status === 'requires_action' && paymentIntent?.client_secret) {
    return {
      success: false,
      requiresAction: true,
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      idempotencyKey,
    };
  }

  if (!paymentIntent || paymentIntent.status !== 'succeeded') {
    await cancelUnsettledAdPayment({
      stripe,
      paymentIntent,
      reconciliationRef: db.collection('payment_reconciliation').doc(`ad_${idempotencyKey}`),
      fields: { type: 'ad_deposit_unsettled', userId: uid, idempotencyKey, amountCents },
    });
    throw new functions.https.HttpsError(
      'failed-precondition',
      `Payment not completed (status: ${paymentIntent?.status || 'unknown'}). Please authenticate and try again.`
    );
  }

  const accountRef = db.collection('ad_accounts').doc(uid);

  let result;
  try {
    result = await db.runTransaction(async (t) => {
    const ledgerSnap = await t.get(ledgerRef);
    if (ledgerSnap.exists) {
      if (ledgerSnap.data().userId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      if (ledgerSnap.data().function && ledgerSnap.data().function !== 'fundAdAccount') {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'This idempotency key was already used for a different operation.'
        );
      }
      return ledgerSnap.data().result;
    }

    const accSnap = await t.get(accountRef);
    const existing = accSnap.exists
      ? accSnap.data()
      : {
          ownerId: uid,
          currency,
          balanceCents: 0,
          reservedCents: 0,
          lifetimeSpendCents: 0,
          status: 'active',
          createdAt: FieldValue.serverTimestamp(),
        };

    const existingCurrency = String(existing.currency || '').toUpperCase();
    if (existingCurrency && existingCurrency !== currency) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        `This ad account is denominated in ${existingCurrency}; fund it in that currency.`
      );
    }
    const newBalanceCents = Number(existing.balanceCents || 0) + amountCents;
    const effectiveCurrency = existingCurrency || currency;
    t.set(accountRef, {
      ...existing,
      ownerId: uid,
      currency: effectiveCurrency,
      balanceCents: newBalanceCents,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    const entryRef = db.collection('ad_billing_ledger').doc();
    t.set(entryRef, {
      advertiserId: uid,
      campaignId: null,
      type: 'deposit',
      amountCents,
      currency: effectiveCurrency,
      balanceAfterCents: newBalanceCents,
      paymentReference: paymentReference || `stripe_${paymentIntent.id}`,
      stripePaymentIntentId: paymentIntent.id,
      idempotencyKey,
      createdAt: FieldValue.serverTimestamp(),
    });

    const grossUsdCents = convertMinorAmountToUsdCents(amountCents, effectiveCurrency);
    const depositEcon = computeCashEconomics({ grossUsdCents });
    t.set(db.collection('platform_revenue').doc(`ad_fund_${idempotencyKey}`), {
      type: 'ad_account_deposit',
      accountingCategory: 'deferred_deposit',
      recognizedRevenueCents: 0,
      userId: uid,
      grossCents: amountCents,
      grossUsdCents,
      stripeFeeCents: depositEcon.stripeFeeCents,
      reserveCents: depositEcon.reserveCents,
      netCashDepositedCents: depositEcon.netRevenueCents,
      currency: effectiveCurrency.toLowerCase(),
      stripePaymentIntentId: paymentIntent.id,
      idempotencyKey,
      createdAt: FieldValue.serverTimestamp(),
    });

    const out = {
      success: true,
      balanceCents: newBalanceCents,
      entryId: entryRef.id,
      currency: effectiveCurrency,
      stripePaymentIntentId: paymentIntent.id,
    };

    t.set(ledgerRef, {
      function: 'fundAdAccount',
      userId: uid,
      result: out,
      processedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });

    return out;
    });
  } catch (grantErr) {
    let committedSnap;
    try {
      committedSnap = await ledgerRef.get();
    } catch (readErr) {
      // The transaction outcome is unknown and a blind refund could return
      // cash for an ad balance that was actually credited. Leave the charge
      // for reconciliation rather than double-paying the advertiser.
      logger.error('Ad deposit outcome unknown after transaction error', {
        uid, idempotencyKey, error: readErr?.message,
      });
      throw new functions.https.HttpsError(
        'internal',
        'Your deposit is being reconciled. Please contact support if the balance does not appear.'
      );
    }
    if (committedSnap.exists) {
      if (committedSnap.data().userId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      logger.warn('Ad deposit committed despite transaction error', { uid, idempotencyKey });
      return committedSnap.data().result;
    }
    const reconciliationRef = db.collection('payment_reconciliation').doc(`ad_${idempotencyKey}`);
    // Record the refund intent before moving money: if the final write fails
    // after a successful refund, a retry must not credit the refunded deposit.
    try {
      await reconciliationRef.set({
        type: 'ad_deposit_uncredited',
        userId: uid,
        idempotencyKey,
        stripePaymentIntentId: paymentIntent.id,
        amountCents,
        status: 'refund_pending',
        reason: String(grantErr?.message || '').slice(0, 500),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (writeErr) {
      logger.error('Ad deposit refund reconciliation could not be recorded; refund not attempted', {
        uid, idempotencyKey, error: writeErr?.message,
      });
      throw new functions.https.HttpsError(
        'internal',
        'Your deposit succeeded but the ad balance could not be credited and the refund is being reconciled. Support has been notified.'
      );
    }
    let refund;
    try {
      refund = await stripe.refunds.create({
        payment_intent: paymentIntent.id,
        reason: 'requested_by_customer',
        metadata: { userId: uid, cause: 'ad_deposit_credit_failed', idempotencyKey },
      }, { idempotencyKey: `ad_refund_${idempotencyKey}` });
    } catch (refundErr) {
      logger.error('Ad deposit refund failed; manual review required', {
        uid, idempotencyKey, paymentIntentId: paymentIntent.id, error: refundErr?.message,
      });
      await db.collection('payment_reconciliation').doc(`ad_${idempotencyKey}`).set({
        type: 'ad_deposit_uncredited',
        userId: uid,
        idempotencyKey,
        stripePaymentIntentId: paymentIntent.id,
        amountCents,
        status: 'refund_failed',
        refundError: String(refundErr?.message || '').slice(0, 500),
        reason: String(grantErr?.message || '').slice(0, 500),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true }).catch((writeErr) => {
        logger.error('Ad deposit reconciliation write failed', { uid, idempotencyKey, error: writeErr?.message });
      });
      throw new functions.https.HttpsError(
        'internal',
        'Your deposit succeeded but the ad balance could not be credited. Support has been notified.'
      );
    }
    // The refund is the money movement; a failed reconciliation write must not
    // turn a completed refund into a reported refund failure.
    await db.collection('payment_reconciliation').doc(`ad_${idempotencyKey}`).set({
      type: 'ad_deposit_uncredited',
      userId: uid,
      idempotencyKey,
      stripePaymentIntentId: paymentIntent.id,
      amountCents,
      status: 'refunded',
      refundId: refund?.id || null,
      reason: String(grantErr?.message || '').slice(0, 500),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true }).catch((writeErr) => {
      logger.error('Ad deposit reconciliation write failed after refund', { uid, idempotencyKey, error: writeErr?.message });
    });
    throw new functions.https.HttpsError(
      'aborted',
      'Your deposit was refunded because the ad balance could not be credited. Please try again.'
    );
  }

  logger.info('Ad account funded', { uid, amountCents, entryId: result.entryId, stripePaymentIntentId: paymentIntent.id });
  return result;
});

exports.createAdCampaign = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'createAdCampaign', 20, 60000);

  const promotionKind = VALID_PROMOTION_KINDS.has(data?.promotionKind) ? data.promotionKind : 'post';
  const objective = VALID_OBJECTIVES.has(data?.objective) ? data.objective : 'reach';
  const budgetType = VALID_BUDGET_TYPES.has(data?.budgetType) ? data.budgetType : 'daily';
  const budgetCents = Number(data?.budgetCents);
  if (!Number.isInteger(budgetCents) || budgetCents < 100 || budgetCents > 50_000_000) {
    throw new functions.https.HttpsError('invalid-argument', 'budgetCents must be an integer >= 100.');
  }

  const currency = safeCurrency(data?.currency || 'USD');
  const advertiserAccountSnap = await db.collection('ad_accounts').doc(uid).get();
  const advertiserCurrency = advertiserAccountSnap.exists
    ? String(advertiserAccountSnap.data()?.currency || '').toUpperCase() || null
    : null;
  if (advertiserCurrency && advertiserCurrency !== currency) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      `Your ad account is denominated in ${advertiserCurrency}; create the campaign in that currency.`
    );
  }
  const title = cleanText(data?.title || 'Untitled Campaign', 160);
  const placementsRaw = Array.isArray(data?.placements) ? data.placements : ['home'];
  if (placementsRaw.some((p) => BLOCKED_PRIVATE_PLACEMENTS.has(String(p || '').toLowerCase()))) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Private messaging and close-friends surfaces cannot be targeted by ads.'
    );
  }
  const placements = [...new Set(placementsRaw.filter((p) => VALID_PLACEMENTS.has(p)))];
  if (placements.length === 0) placements.push('home');

  const sourcePostId = typeof data?.sourcePostId === 'string' && data.sourcePostId.trim()
    ? data.sourcePostId.trim()
    : null;
  const providedAuthCode = cleanText(data?.adAuthorizationCode || '', 64);

  let partnerCreatorId = null;
  let adAuthorizationId = null;
  let sourcePostSnapshot = null;

  // Spark / Post-preserve model: link existing post without creating a duplicate organic post.
  if (sourcePostId) {
    const postRef = db.collection('posts').doc(sourcePostId);
    const postSnap = await postRef.get();
    if (!postSnap.exists || postSnap.data()?.isDeleted === true) {
      throw new functions.https.HttpsError('not-found', 'Source post not found or deleted.');
    }
    const postData = postSnap.data();
    sourcePostSnapshot = {
      type: postData.type || 'text',
      contentPreview: cleanText(postData.content || '', 280),
      thumbnailUrl: postData.thumbnailUrl || postData.mediaUrl || null,
      authorId: postData.authorId,
      authorName: postData.authorName || null,
    };

    if (postData.authorId !== uid) {
      // Must verify active, unrevoked, non-expired ad authorization
      let matchedAuth = null;
      if (providedAuthCode) {
        const byCode = await db.collection('ad_authorizations')
          .where('postId', '==', sourcePostId)
          .where('authCode', '==', providedAuthCode)
          .where('status', '==', 'active')
          .limit(1)
          .get();
        if (!byCode.empty) matchedAuth = byCode.docs[0];
      } else {
        const byPartner = await db.collection('ad_authorizations')
          .where('partnerId', '==', uid)
          .where('status', '==', 'active')
          .limit(50)
          .get();
        matchedAuth = byPartner.docs.find((d) => d.data()?.postId === sourcePostId) || null;
      }

      if (!matchedAuth) {
        throw new functions.https.HttpsError(
          'permission-denied',
          'Promoting another creator’s post requires an active ad authorization code.'
        );
      }
      const authData = matchedAuth.data();
      if (authData.partnerId && authData.partnerId !== uid) {
        throw new functions.https.HttpsError('permission-denied', 'This authorization code is scoped to another partner.');
      }
      const expMs = authData.expiresAt?.toMillis?.() || (authData.expiresAt ? new Date(authData.expiresAt).getTime() : 0);
      if (expMs && expMs <= Date.now()) {
        throw new functions.https.HttpsError('failed-precondition', 'Ad authorization has expired.');
      }
      adAuthorizationId = matchedAuth.id;
      partnerCreatorId = postData.authorId;
    }
  }

  const startDate = toIsoOrNull(data?.startDate) || new Date().toISOString();
  const durationDays = Math.max(1, Math.min(Number(data?.durationDays) || 7, 90));
  const endDate = toIsoOrNull(data?.endDate) || new Date(new Date(startDate).getTime() + durationDays * 86400000).toISOString();

  const targeting = {
    locations: Array.isArray(data?.targeting?.locations) ? data.targeting.locations.slice(0, 20).map((s) => cleanText(s, 80)).filter(Boolean) : ['Global'],
    ageMin: Math.max(13, Math.min(Number(data?.targeting?.ageMin) || 18, 65)),
    ageMax: Math.max(18, Math.min(Number(data?.targeting?.ageMax) || 65, 99)),
    interests: Array.isArray(data?.targeting?.interests) ? data.targeting.interests.slice(0, 20).map((s) => cleanText(s, 60)).filter(Boolean) : [],
    keywords: Array.isArray(data?.targeting?.keywords)
      ? [...new Set(data.targeting.keywords.slice(0, 25).map((s) => cleanText(s, 40).toLowerCase()).filter(Boolean))]
      : [],
    languages: Array.isArray(data?.targeting?.languages) ? data.targeting.languages.slice(0, 10).map((s) => cleanText(s, 20)).filter(Boolean) : ['en'],
  };

  const submitNow = data?.submitForReview === true;
  const campaignRef = db.collection('ad_campaigns').doc();
  const creativeRef = db.collection('ad_creatives').doc();

  const destinationUrl = assertSafeAdUrl(data?.destinationUrl, 'destinationUrl');
  const mediaUrl = assertSafeAdUrl(data?.mediaUrl || sourcePostSnapshot?.thumbnailUrl || '', 'mediaUrl');

  const campaignPayload = {
    advertiserId: uid,
    partnerCreatorId: partnerCreatorId || null,
    adAuthorizationId: adAuthorizationId || null,
    sourcePostId: sourcePostId || null,
    preservesOriginalPost: Boolean(sourcePostId),
    promotionKind,
    objective,
    title,
    budgetType,
    budgetCents,
    spentCents: 0,
    reservedBudgetCents: 0,
    currency,
    bidCapCents: Number.isInteger(Number(data?.bidCapCents))
      ? Math.min(Math.max(MIN_AD_BID_CAP_CENTS, Number(data.bidCapCents)), 100_000)
      : 150,
    dailyFrequencyCap: Math.max(1, Math.min(Number(data?.dailyFrequencyCap) || 3, 20)),
    placements,
    targeting,
    startDate,
    endDate,
    durationDays,
    status: submitNow ? 'pending_review' : 'draft',
    reviewStatus: submitNow ? 'pending_review' : 'not_submitted',
    metrics: { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 },
    creativeId: creativeRef.id,
    sourcePostSnapshot,
    destinationUrl,
    ctaLabel: cleanText(data?.ctaLabel || 'Learn More', 48),
    complianceNotes: cleanText(data?.complianceNotes || '', 500),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  const creativePayload = {
    campaignId: campaignRef.id,
    advertiserId: uid,
    sourcePostId: sourcePostId || null,
    headline: cleanText(data?.headline || title, 160),
    body: cleanText(data?.body || sourcePostSnapshot?.contentPreview || '', 1000),
    ctaLabel: cleanText(data?.ctaLabel || 'Learn More', 48),
    destinationUrl,
    mediaUrl,
    disclosureType: data?.disclosureType === 'paid_partnership'
      ? 'paid_partnership'
      : data?.disclosureType === 'own_promotion'
        ? 'own_promotion'
        : 'sponsored_ad',
    status: 'draft',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  const batch = db.batch();
  batch.set(campaignRef, campaignPayload);
  batch.set(creativeRef, creativePayload);

  if (submitNow) {
    const reviewRef = db.collection('ad_reviews').doc();
    batch.set(reviewRef, {
      campaignId: campaignRef.id,
      advertiserId: uid,
      sourcePostId: sourcePostId || null,
      status: 'pending_review',
      notes: campaignPayload.complianceNotes || '',
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  if (sourcePostId) {
    batch.update(db.collection('posts').doc(sourcePostId), {
      adCampaignId: campaignRef.id,
      adReviewStatus: submitNow ? 'pending_review' : 'none',
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  await batch.commit();

  return {
    success: true,
    campaignId: campaignRef.id,
    creativeId: creativeRef.id,
    status: campaignPayload.status,
    reviewStatus: campaignPayload.reviewStatus,
  };
});

exports.updateAdCampaign = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'updateAdCampaign', 30, 60000);

  const { campaignId, updates = {} } = data || {};
  if (!campaignId || typeof campaignId !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'campaignId is required.');
  }

  const ref = db.collection('ad_campaigns').doc(campaignId);
  const accRef = db.collection('ad_accounts').doc(uid);

  const txMeta = await db.runTransaction(async (t) => {
    const [snap, accSnap] = await Promise.all([t.get(ref), t.get(accRef)]);
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
    const existing = snap.data();
    if (existing.advertiserId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Only the campaign owner can update it.');
    }

    const safeUpdates = { updatedAt: FieldValue.serverTimestamp() };
    if (typeof updates.title === 'string') safeUpdates.title = cleanText(updates.title, 160);
    if (VALID_OBJECTIVES.has(updates.objective)) safeUpdates.objective = updates.objective;
    if (VALID_BUDGET_TYPES.has(updates.budgetType)) safeUpdates.budgetType = updates.budgetType;
    if (updates.budgetCents !== undefined) {
      const nextBudget = Number(updates.budgetCents);
      if (!Number.isInteger(nextBudget) || nextBudget < 100 || nextBudget > 50_000_000) {
        throw new functions.https.HttpsError('invalid-argument', 'budgetCents must be an integer >= 100.');
      }
      if (nextBudget < Number(existing.spentCents || 0)) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Campaign budget cannot be reduced below amount already spent.'
        );
      }
      safeUpdates.budgetCents = nextBudget;
    }
    if (Array.isArray(updates.placements)) {
      if (updates.placements.some((p) => BLOCKED_PRIVATE_PLACEMENTS.has(String(p || '').toLowerCase()))) {
        throw new functions.https.HttpsError(
          'invalid-argument',
          'Private messaging and close-friends surfaces cannot be targeted by ads.'
        );
      }
      const cleanPlacements = [...new Set(updates.placements.filter((p) => VALID_PLACEMENTS.has(p)))];
      if (cleanPlacements.length > 0) safeUpdates.placements = cleanPlacements;
    }
    if (updates.targeting && typeof updates.targeting === 'object') {
      const cleanTargeting = { ...updates.targeting };
      if (Array.isArray(updates.targeting.keywords)) {
        cleanTargeting.keywords = [...new Set(updates.targeting.keywords.slice(0, 25).map((s) => cleanText(s, 40).toLowerCase()).filter(Boolean))];
      }
      safeUpdates.targeting = cleanTargeting;
    }
    if (typeof updates.destinationUrl === 'string') {
      safeUpdates.destinationUrl = assertSafeAdUrl(updates.destinationUrl, 'destinationUrl');
    }
    if (typeof updates.mediaUrl === 'string') {
      safeUpdates.mediaUrl = assertSafeAdUrl(updates.mediaUrl, 'mediaUrl');
    }
    if (typeof updates.ctaLabel === 'string') safeUpdates.ctaLabel = cleanText(updates.ctaLabel, 48);
    if (Number.isInteger(Number(updates.bidCapCents)) && Number(updates.bidCapCents) >= MIN_AD_BID_CAP_CENTS) {
      safeUpdates.bidCapCents = Math.min(Number(updates.bidCapCents), 100_000);
    }
    if (Number.isInteger(Number(updates.dailyFrequencyCap)) && Number(updates.dailyFrequencyCap) >= 1) {
      safeUpdates.dailyFrequencyCap = Math.min(Number(updates.dailyFrequencyCap), 20);
    }

    const creativeChanged = ['headline', 'body', 'mediaUrl', 'ctaLabel', 'destinationUrl']
      .some((field) => typeof updates[field] === 'string' && updates[field] !== existing[field]);
    if (creativeChanged && (existing.status === 'active' || existing.reviewStatus === 'approved')) {
      // A reviewed ad that changes its creative or landing page must be
      // re-reviewed; otherwise an approved campaign can be swapped for different
      // copy/URL after review and keep delivering.
      safeUpdates.status = 'paused';
      safeUpdates.reviewStatus = 'pending_review';
    }

    const oldReserve = Math.max(0, Number(existing.reservedBudgetCents || 0));
    const nextStatus = safeUpdates.status || existing.status;
    let newReserve = oldReserve;
    if (nextStatus !== 'active') {
      newReserve = 0;
    } else if (existing.status === 'active') {
      const accData = accSnap.exists ? accSnap.data() : {};
      const balanceCents = Math.max(0, Number(accData.balanceCents || 0));
      const acctReserved = Math.max(0, Number(accData.reservedCents || 0));
      const otherReserved = Math.max(0, acctReserved - oldReserve);
      const available = Math.max(0, balanceCents - otherReserved);
      const desired = computeCampaignTargetReserveCents({ ...existing, ...safeUpdates });
      newReserve = Math.min(available, desired);
    }
    const reserveDelta = newReserve - oldReserve;
    if (reserveDelta !== 0 || newReserve !== oldReserve) {
      safeUpdates.reservedBudgetCents = newReserve;
      if (accSnap.exists) {
        const acctReserved = Math.max(0, Number(accSnap.data()?.reservedCents || 0));
        t.update(accRef, {
          reservedCents: Math.max(0, acctReserved + reserveDelta),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }

    t.update(ref, safeUpdates);
    return { creativeId: existing.creativeId || null };
  });

  if (txMeta.creativeId && (updates.headline || updates.body || typeof updates.mediaUrl === 'string' || updates.ctaLabel || typeof updates.destinationUrl === 'string')) {
    const creativeUpdates = { updatedAt: FieldValue.serverTimestamp() };
    if (typeof updates.headline === 'string') creativeUpdates.headline = cleanText(updates.headline, 160);
    if (typeof updates.body === 'string') creativeUpdates.body = cleanText(updates.body, 1000);
    if (typeof updates.mediaUrl === 'string') creativeUpdates.mediaUrl = assertSafeAdUrl(updates.mediaUrl, 'mediaUrl');
    if (typeof updates.ctaLabel === 'string') creativeUpdates.ctaLabel = cleanText(updates.ctaLabel, 48);
    if (typeof updates.destinationUrl === 'string') creativeUpdates.destinationUrl = assertSafeAdUrl(updates.destinationUrl, 'destinationUrl');
    await db.collection('ad_creatives').doc(txMeta.creativeId).set(creativeUpdates, { merge: true });
  }

  return { success: true, campaignId };
});

const ADVERTISER_MUTABLE_CAMPAIGN_STATUSES = new Set([
  'draft',
  'active',
  'paused',
  'completed',
  'ended',
]);

exports.setAdCampaignStatus = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'setAdCampaignStatus', 30, 60000);

  const { campaignId, status } = data || {};
  if (!campaignId || !VALID_CAMPAIGN_STATUSES.has(status) || !ADVERTISER_MUTABLE_CAMPAIGN_STATUSES.has(status)) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid campaignId and advertiser-mutable status are required.');
  }

  const ref = db.collection('ad_campaigns').doc(campaignId);
  const accRef = db.collection('ad_accounts').doc(uid);

  const { creativeId } = await db.runTransaction(async (t) => {
    const [snap, accSnap] = await Promise.all([t.get(ref), t.get(accRef)]);
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
    const campaign = snap.data();
    if (campaign.advertiserId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Only the advertiser can change campaign status.');
    }

    const oldReserve = Math.max(0, Number(campaign.reservedBudgetCents || 0));
    const accData = accSnap.exists ? accSnap.data() : {};
    const balance = Math.max(0, Number(accData.balanceCents || 0));
    const acctReserved = Math.max(0, Number(accData.reservedCents || 0));
    const otherReserved = Math.max(0, acctReserved - oldReserve);
    const available = Math.max(0, balance - otherReserved);

    let newReserve = 0;
    if (status === 'active') {
      if (campaign.status === 'rejected' || campaign.reviewStatus !== 'approved') {
        throw new functions.https.HttpsError('failed-precondition', 'Campaign must pass ad review before activation.');
      }
      if (available < 100) {
        throw new functions.https.HttpsError(
          'failed-precondition',
          'Available unreserved ad account balance is insufficient to activate delivery.'
        );
      }
      newReserve = Math.min(available, computeCampaignTargetReserveCents(campaign));
    }

    t.update(ref, {
      status,
      reservedBudgetCents: newReserve,
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (accSnap.exists && (newReserve !== oldReserve)) {
      t.update(accRef, {
        reservedCents: Math.max(0, otherReserved + newReserve),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return { creativeId: campaign.creativeId || null };
  });

  if (creativeId) {
    await db.collection('ad_creatives').doc(creativeId).update({
      status: status === 'active' ? 'active' : status === 'ended' || status === 'completed' ? 'archived' : 'draft',
      updatedAt: FieldValue.serverTimestamp(),
    }).catch((err) => logger.warn('Creative status sync skipped', { error: err?.message }));
  }

  return { success: true, campaignId, status };
});

exports.submitAdCampaignForReview = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'submitAdCampaignForReview', 20, 60000);

  const { campaignId, complianceNotes = '' } = data || {};
  if (!campaignId) throw new functions.https.HttpsError('invalid-argument', 'campaignId is required.');

  const ref = db.collection('ad_campaigns').doc(campaignId);
  const snap = await ref.get();
  if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
  const campaign = snap.data();
  if (campaign.advertiserId !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Only the campaign owner can submit for review.');
  }

  const batch = db.batch();
  batch.update(ref, {
    status: 'pending_review',
    reviewStatus: 'pending_review',
    complianceNotes: cleanText(complianceNotes, 500) || campaign.complianceNotes || '',
    updatedAt: FieldValue.serverTimestamp(),
  });
  const reviewRef = db.collection('ad_reviews').doc();
  batch.set(reviewRef, {
    campaignId,
    advertiserId: uid,
    sourcePostId: campaign.sourcePostId || null,
    status: 'pending_review',
    notes: cleanText(complianceNotes, 500),
    createdAt: FieldValue.serverTimestamp(),
  });
  if (campaign.sourcePostId) {
    batch.update(db.collection('posts').doc(campaign.sourcePostId), {
      adReviewStatus: 'pending_review',
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();

  return { success: true, campaignId, reviewId: reviewRef.id, status: 'pending_review' };
});

exports.listAdCampaigns = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'listAdCampaigns', 60, 60000);

  const limitCount = Math.min(Math.max(Number(data?.limit) || 50, 1), 100);
  const snap = await db.collection('ad_campaigns')
    .where('advertiserId', '==', uid)
    .orderBy('createdAt', 'desc')
    .limit(limitCount)
    .get();

  const campaigns = snap.docs.map((d) => {
    const c = d.data();
    return {
      id: d.id,
      ...c,
      createdAt: toIsoOrNull(c.createdAt),
      updatedAt: toIsoOrNull(c.updatedAt),
    };
  });

  return { success: true, campaigns };
});

exports.listAdModerationQueue = functions.https.onCall(callableOptions(), async (data, context) => {
  await assertAdmin(context);
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'listAdModerationQueue', 60, 60000);

  const statusFilter = typeof data?.status === 'string' ? data.status : 'pending_review';
  const [reviewsSnap, disputesSnap] = await Promise.all([
    db.collection('ad_reviews').where('status', '==', statusFilter).orderBy('createdAt', 'desc').limit(50).get(),
    db.collection('ad_disputes').where('status', '==', 'open').orderBy('createdAt', 'desc').limit(50).get(),
  ]);

  const campaignIds = [...new Set(reviewsSnap.docs.map((d) => d.data().campaignId).filter(Boolean))];
  const campaignById = Object.create(null);
  if (campaignIds.length > 0) {
    const refs = campaignIds.slice(0, 30).map((id) => db.collection('ad_campaigns').doc(id));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s) => {
      if (s.exists) campaignById[s.id] = { id: s.id, ...s.data(), createdAt: toIsoOrNull(s.data().createdAt) };
    });
  }

  return {
    success: true,
    reviews: reviewsSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      campaign: campaignById[d.data().campaignId] || null,
      createdAt: toIsoOrNull(d.data().createdAt),
    })),
    disputes: disputesSnap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
      createdAt: toIsoOrNull(d.data().createdAt),
    })),
  };
});

exports.reviewAdCampaign = functions.https.onCall(callableOptions(), async (data, context) => {
  const adminUid = await assertAdmin(context);
  await checkRateLimit(adminUid, 'reviewAdCampaign', 60, 60000);

  const { campaignId, reviewId, decision, notes = '' } = data || {};
  if (!campaignId || (decision !== 'approved' && decision !== 'rejected')) {
    throw new functions.https.HttpsError('invalid-argument', 'campaignId and decision (approved|rejected) required.');
  }

  const campaignRef = db.collection('ad_campaigns').doc(campaignId);
  const { advertiserId, nextCampaignStatus } = await db.runTransaction(async (t) => {
    const snap = await t.get(campaignRef);
    if (!snap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
    const campaign = snap.data();
    const accRef = db.collection('ad_accounts').doc(campaign.advertiserId);
    const accSnap = await t.get(accRef);

    const oldReserve = Math.max(0, Number(campaign.reservedBudgetCents || 0));
    const accData = accSnap.exists ? accSnap.data() : {};
    const balanceCents = Math.max(0, Number(accData.balanceCents || 0));
    const acctReserved = Math.max(0, Number(accData.reservedCents || 0));
    const otherReserved = Math.max(0, acctReserved - oldReserve);
    const available = Math.max(0, balanceCents - otherReserved);

    const hasBalance = available >= 100;
    const resolvedStatus = decision === 'approved' ? (hasBalance ? 'active' : 'paused') : 'rejected';
    const newReserve = resolvedStatus === 'active'
      ? Math.min(available, computeCampaignTargetReserveCents(campaign))
      : 0;

    t.update(campaignRef, {
      status: resolvedStatus,
      reviewStatus: decision,
      reservedBudgetCents: newReserve,
      reviewNotes: cleanText(notes, 500),
      reviewedBy: adminUid,
      reviewedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });

    if (accSnap.exists && newReserve !== oldReserve) {
      t.update(accRef, {
        reservedCents: Math.max(0, otherReserved + newReserve),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    if (reviewId) {
      t.update(db.collection('ad_reviews').doc(reviewId), {
        status: decision,
        notes: cleanText(notes, 500),
        reviewedBy: adminUid,
        reviewedAt: FieldValue.serverTimestamp(),
      });
    }
    if (campaign.sourcePostId) {
      t.update(db.collection('posts').doc(campaign.sourcePostId), {
        adReviewStatus: decision,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    if (campaign.creativeId) {
      t.update(db.collection('ad_creatives').doc(campaign.creativeId), {
        status: resolvedStatus === 'active' ? 'active' : 'draft',
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    return { advertiserId: campaign.advertiserId, nextCampaignStatus: resolvedStatus };
  });

  await writeAudit(
    adminUid,
    `ad_campaign_${decision}`,
    campaignId,
    { advertiserId, notes: cleanText(notes, 300), nextCampaignStatus },
    'ad_campaign'
  );

  return { success: true, campaignId, decision, status: nextCampaignStatus };
});

exports.getAdBillingLedger = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getAdBillingLedger', 60, 60000);

  const [accSnap, entriesSnap, disputesSnap] = await Promise.all([
    db.collection('ad_accounts').doc(uid).get(),
    db.collection('ad_billing_ledger')
      .where('advertiserId', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(Math.min(Math.max(Number(data?.limit) || 50, 1), 100))
      .get(),
    db.collection('ad_disputes')
      .where('advertiserId', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(25)
      .get(),
  ]);

  return {
    success: true,
    account: accSnap.exists ? { id: accSnap.id, ...accSnap.data(), createdAt: toIsoOrNull(accSnap.data().createdAt) } : null,
    entries: entriesSnap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toIsoOrNull(d.data().createdAt) })),
    disputes: disputesSnap.docs.map((d) => ({ id: d.id, ...d.data(), createdAt: toIsoOrNull(d.data().createdAt) })),
  };
});

exports.requestAdRefundOrDispute = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'requestAdRefundOrDispute', 10, 60000);

  const { campaignId = null, reason, requestedAmountCents } = data || {};
  const cleanReason = cleanText(reason || '', 500);
  const amount = Number(requestedAmountCents);
  if (!cleanReason || !Number.isInteger(amount) || amount < 100) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid reason and requestedAmountCents (>= 100) are required.');
  }

  if (campaignId) {
    const campSnap = await db.collection('ad_campaigns').doc(campaignId).get();
    if (!campSnap.exists || campSnap.data()?.advertiserId !== uid) {
      throw new functions.https.HttpsError('permission-denied', 'Campaign does not belong to your ad account.');
    }
  }

  const ref = await db.collection('ad_disputes').add({
    advertiserId: uid,
    campaignId,
    reason: cleanReason,
    requestedAmountCents: amount,
    status: 'open',
    createdAt: FieldValue.serverTimestamp(),
  });

  return { success: true, disputeId: ref.id, status: 'open' };
});

exports.adminResolveAdDispute = functions.https.onCall(callableOptions(), async (data, context) => {
  const adminUid = await assertAdmin(context);
  await checkRateLimit(adminUid, 'adminResolveAdDispute', 30, 60000);

  const { disputeId, decision, resolutionNotes = '' } = data || {};
  if (!disputeId || (decision !== 'approved' && decision !== 'rejected')) {
    throw new functions.https.HttpsError('invalid-argument', 'disputeId and decision (approved|rejected) required.');
  }

  const disputeRef = db.collection('ad_disputes').doc(disputeId);
  const idempotencyRef = db.collection('idempotency_ledger').doc(`dispute_${disputeId}_${decision}`);

  const res = await db.runTransaction(async (t) => {
    const idemSnap = await t.get(idempotencyRef);
    if (idemSnap.exists) {
      if (idemSnap.data().userId !== adminUid) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another admin.');
      }
      return idemSnap.data().result;
    }

    const dSnap = await t.get(disputeRef);
    if (!dSnap.exists) throw new functions.https.HttpsError('not-found', 'Dispute not found.');
    const dispute = dSnap.data();
    if (dispute.status !== 'open') {
      throw new functions.https.HttpsError('failed-precondition', 'Dispute has already been resolved.');
    }

    const accRef = db.collection('ad_accounts').doc(dispute.advertiserId);
    const accSnap = await t.get(accRef);
    const accountData = accSnap.exists ? accSnap.data() : {};
    const lifetimeSpendCents = Math.max(0, Number(accountData.lifetimeSpendCents || 0));
    const alreadyRefundedCents = Math.max(0, Number(accountData.refundedCents || 0));
    let maxRefundCents = Math.min(
      Math.max(0, Number(dispute.requestedAmountCents || 0)),
      Math.max(0, lifetimeSpendCents - alreadyRefundedCents)
    );
    if (dispute.campaignId) {
      const campSnap = await t.get(db.collection('ad_campaigns').doc(dispute.campaignId));
      // Never refund more than the campaign actually spent; the budget is an
      // authorization ceiling, not money the advertiser paid.
      maxRefundCents = Math.min(maxRefundCents, Math.max(0, Number(campSnap.data()?.spentCents || 0)));
    }
    const refundAmount = decision === 'approved' ? Math.max(0, maxRefundCents) : 0;
    let newBalanceCents = null;

    if (decision === 'approved' && refundAmount > 0) {
      const currentBal = accSnap.exists ? Number(accountData.balanceCents || 0) : 0;
      newBalanceCents = currentBal + refundAmount;
      t.set(accRef, {
        ownerId: dispute.advertiserId,
        balanceCents: newBalanceCents,
        refundedCents: FieldValue.increment(refundAmount),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      const entryRef = db.collection('ad_billing_ledger').doc();
      t.set(entryRef, {
        advertiserId: dispute.advertiserId,
        campaignId: dispute.campaignId || null,
        type: 'refund',
        amountCents: refundAmount,
        currency: accSnap.exists ? (accountData.currency || 'USD') : 'USD',
        balanceAfterCents: newBalanceCents,
        disputeId,
        createdAt: FieldValue.serverTimestamp(),
      });
      t.set(db.collection('platform_revenue').doc(`ad_refund_${disputeId}`), {
        type: 'ad_dispute_refund',
        accountingCategory: 'reversal',
        advertiserId: dispute.advertiserId,
        campaignId: dispute.campaignId || null,
        disputeId,
        grossCents: -refundAmount,
        netProfitCents: -refundAmount,
        currency: accSnap.exists ? (accountData.currency || 'USD').toLowerCase() : 'usd',
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    t.update(disputeRef, {
      status: decision,
      resolutionNotes: cleanText(resolutionNotes, 500),
      resolvedBy: adminUid,
      resolvedAt: FieldValue.serverTimestamp(),
    });

    const out = { success: true, disputeId, decision, refundAmount, newBalanceCents };
    t.set(idempotencyRef, {
      function: 'adminResolveAdDispute',
      userId: adminUid,
      result: out,
      processedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    return out;
  });

  await writeAudit(
    adminUid,
    `ad_dispute_${decision}`,
    disputeId,
    { refundAmount: res.refundAmount, resolutionNotes: cleanText(resolutionNotes, 300) },
    'ad_dispute'
  );

  return res;
});

exports.getAdCampaignAnalytics = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'getAdCampaignAnalytics', 60, 60000);

  const { campaignId } = data || {};
  if (!campaignId) throw new functions.https.HttpsError('invalid-argument', 'campaignId is required.');

  const campSnap = await db.collection('ad_campaigns').doc(campaignId).get();
  if (!campSnap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
  const campaign = campSnap.data();
  if (campaign.advertiserId !== uid && campaign.partnerCreatorId !== uid) {
    throw new functions.https.HttpsError('permission-denied', 'Access denied to campaign analytics.');
  }

  const [dailySnap, convCountSnap] = await Promise.all([
    db.collection('ad_daily_metrics')
      .where('campaignId', '==', campaignId)
      .orderBy('dateKey', 'desc')
      .limit(60)
      .get(),
    db.collection('ad_conversions')
      .where('campaignId', '==', campaignId)
      .count()
      .get(),
  ]);

  const daily = dailySnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const metrics = campaign.metrics || { impressions: 0, reach: 0, clicks: 0, conversions: 0, spendCents: 0 };
  const ctr = metrics.impressions > 0 ? Number(((metrics.clicks / metrics.impressions) * 100).toFixed(2)) : 0;
  const cpmCents = metrics.impressions > 0 ? Math.round((metrics.spendCents / metrics.impressions) * 1000) : 0;
  const cpcCents = metrics.clicks > 0 ? Math.round(metrics.spendCents / metrics.clicks) : 0;

  return {
    success: true,
    campaign: { id: campSnap.id, ...campaign, createdAt: toIsoOrNull(campaign.createdAt) },
    summary: { ...metrics, ctr, cpmCents, cpcCents },
    daily,
    conversionsCount: convCountSnap.data().count,
  };
});

exports.recordAdDeliveryEvent = functions.https.onCall(callableOptions(), async (data, context) => {
  const viewerId = getUserIdFromContext(context);
  if (!(await isFlagEnabled('ads.campaign_delivery'))) {
    return { success: true, counted: false, reason: 'ad_delivery_paused', chargedCents: 0 };
  }
  await checkRateLimit(viewerId, 'recordAdDeliveryEvent', 120, 60000);

  const { campaignId, eventType = 'impression', placement = 'home', idempotencyKey } = data || {};
  if (!campaignId || !['impression', 'click'].includes(eventType)) {
    throw new functions.https.HttpsError('invalid-argument', 'Valid campaignId and eventType (impression|click) required.');
  }
  const safePlacement = VALID_PLACEMENTS.has(placement) ? placement : 'home';

  const dateKey = getDateKey();
  // The default key used to be per viewer+campaign+event+day, so only the
  // first impression of the day was ever billable no matter how many times the
  // ad was served. A per-minute bucket still collapses a retry of the same
  // delivery but lets the campaign's frequency cap actually apply.
  const minuteBucket = Math.floor(Date.now() / 60000);
  const key = safeKey(
    typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey
      : `${viewerId}_${campaignId}_${eventType}_${dateKey}_${minuteBucket}`
  );
  const idemRef = db.collection('idempotency_ledger').doc(`ad_evt_${key}`);
  let lowBalanceAlertContext = null;

  const result = await db.runTransaction(async (t) => {
    const idemSnap = await t.get(idemRef);
    if (idemSnap.exists) {
      if (idemSnap.data().userId !== viewerId) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      return idemSnap.data().result;
    }

    const campRef = db.collection('ad_campaigns').doc(campaignId);
    const campSnap = await t.get(campRef);
    if (!campSnap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
    const campaign = campSnap.data();

    if (viewerId === campaign.advertiserId) {
      return { success: true, counted: false, reason: 'self_delivery', chargedCents: 0 };
    }
    if (campaign.status !== 'active' || campaign.reviewStatus !== 'approved') {
      return { success: false, counted: false, reason: 'inactive_campaign' };
    }
    const nowIso = new Date().toISOString();
    if ((campaign.startDate && campaign.startDate > nowIso) || (campaign.endDate && campaign.endDate < nowIso)) {
      return { success: false, counted: false, reason: 'outside_schedule' };
    }

    const accRef = db.collection('ad_accounts').doc(campaign.advertiserId);
    const dailyRef = db.collection('ad_daily_metrics').doc(`${campaignId}_${dateKey}`);
    const capRef = db.collection('ad_delivery_viewer_caps').doc(`${viewerId}_${campaignId}_${dateKey}`);
    const sourcePostRef = campaign.sourcePostId ? db.collection('posts').doc(campaign.sourcePostId) : null;

    const readPromises = [t.get(accRef), t.get(dailyRef), t.get(capRef)];
    if (sourcePostRef) readPromises.push(t.get(sourcePostRef));
    const snaps = await Promise.all(readPromises);
    const accSnap = snaps[0];
    const dailySnap = snaps[1];
    const capSnap = snaps[2];
    const sourcePostSnap = sourcePostRef ? snaps[3] : null;

    const nowMs = Date.now();
    const lastEventAtMs = capSnap.exists ? Number(capSnap.data()?.lastEventAtMs || 0) : 0;
    if (lastEventAtMs > 0 && nowMs - lastEventAtMs < 1500) {
      return { success: true, counted: false, reason: 'burst_throttled', chargedCents: 0 };
    }
    const currentDailyImps = capSnap.exists ? Number(capSnap.data()?.impressions || 0) : 0;
    const currentDailyClicks = capSnap.exists ? Number(capSnap.data()?.clicks || 0) : 0;
    const freqCap = Math.max(1, Math.min(Number(campaign.dailyFrequencyCap) || 3, 20));
    if (eventType === 'impression' && currentDailyImps >= freqCap) {
      return { success: true, counted: false, reason: 'frequency_cap_reached', chargedCents: 0 };
    }
    // Clicks are billable too; an uncapped click loop drained a campaign in
    // minutes (120 calls/min, each with a fresh idempotency key).
    if (eventType === 'click' && currentDailyClicks >= Math.max(1, Math.min(freqCap, 3))) {
      return { success: true, counted: false, reason: 'click_cap_reached', chargedCents: 0 };
    }

    const bidCapCents = Math.max(MIN_AD_BID_CAP_CENTS, Number(campaign.bidCapCents || 150));
    const chargeCents = eventType === 'click'
      ? Math.min(bidCapCents, Math.max(MIN_AD_CLICK_CENTS, Math.round(bidCapCents * 0.25)))
      : Math.min(bidCapCents, Math.max(MIN_AD_IMPRESSION_CENTS, Math.round(bidCapCents * 0.04)));

    const accountCurrency = accSnap.exists
      ? String(accSnap.data()?.currency || '').toUpperCase() || null
      : null;
    const campaignCurrency = String(campaign.currency || 'USD').toUpperCase();
    if (accountCurrency && accountCurrency !== campaignCurrency) {
      return { success: false, counted: false, reason: 'currency_mismatch' };
    }
    const currentBal = accSnap.exists ? Number(accSnap.data()?.balanceCents || 0) : 0;
    const currentAcctReserved = Math.max(0, Number(accSnap.exists ? accSnap.data()?.reservedCents || 0 : 0));
    const oldCampReserve = Math.max(0, Number(campaign.reservedBudgetCents || 0));
    const totalRemaining = Math.max(0, Number(campaign.budgetCents || 0) - Number(campaign.spentCents || 0));
    const dailySpent = dailySnap.exists ? Number(dailySnap.data()?.spendCents || 0) : 0;
    const dailyRemaining = campaign.budgetType === 'daily'
      ? Math.max(0, Number(campaign.budgetCents || 0) - dailySpent)
      : totalRemaining;
    const allowedBudget = campaign.budgetType === 'daily' ? dailyRemaining : totalRemaining;
    const effectiveCharge = currentBal >= chargeCents && allowedBudget >= chargeCents ? chargeCents : 0;

    if (effectiveCharge <= 0) {
      if (campaign.budgetType === 'lifetime' && totalRemaining <= 0) {
        t.update(campRef, { status: 'completed', reservedBudgetCents: 0, updatedAt: FieldValue.serverTimestamp() });
        if (accSnap.exists && oldCampReserve > 0) {
          t.update(accRef, { reservedCents: Math.max(0, currentAcctReserved - oldCampReserve), updatedAt: FieldValue.serverTimestamp() });
        }
      } else if (currentBal < MIN_AD_IMPRESSION_CENTS) {
        t.update(campRef, { status: 'paused', pauseReason: 'insufficient_balance', reservedBudgetCents: 0, updatedAt: FieldValue.serverTimestamp() });
        if (accSnap.exists && oldCampReserve > 0) {
          t.update(accRef, { reservedCents: Math.max(0, currentAcctReserved - oldCampReserve), updatedAt: FieldValue.serverTimestamp() });
        }
        lowBalanceAlertContext = { advertiserId: campaign.advertiserId, campaignId, title: campaign.title || 'Ad Campaign' };
      }
      return {
        success: true,
        counted: false,
        reason: currentBal < chargeCents ? 'insufficient_balance' : 'budget_exhausted',
        chargedCents: 0,
      };
    }

    const willComplete = campaign.budgetType === 'lifetime' && totalRemaining - effectiveCharge <= 0;
    const willPause = !willComplete && (currentBal - effectiveCharge < MIN_AD_IMPRESSION_CENTS);
    const nextCampReserve = (willComplete || willPause)
      ? 0
      : Math.max(0, oldCampReserve - effectiveCharge);
    const acctRelease = Math.max(0, oldCampReserve - nextCampReserve);

    if (effectiveCharge > 0) {
      const nextBal = currentBal - effectiveCharge;
      const nextAcctReserved = Math.min(nextBal, Math.max(0, currentAcctReserved - acctRelease));
      t.update(accRef, {
        balanceCents: nextBal,
        reservedCents: nextAcctReserved,
        lifetimeSpendCents: FieldValue.increment(effectiveCharge),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const billRef = db.collection('ad_billing_ledger').doc();
      t.set(billRef, {
        advertiserId: campaign.advertiserId,
        campaignId,
        type: 'spend',
        amountCents: effectiveCharge,
        currency: campaign.currency || 'USD',
        balanceAfterCents: nextBal,
        eventType,
        placement: safePlacement,
        createdAt: FieldValue.serverTimestamp(),
      });

      const sourcePostData = sourcePostSnap?.exists ? sourcePostSnap.data() : null;
      const eligibleShareCreator =
        campaign.partnerCreatorId ||
        (sourcePostData?.creatorPrograms?.enableAdRevenueShare ? sourcePostData.authorId : null);
      const sharedCreatorId =
        eligibleShareCreator && eligibleShareCreator !== campaign.advertiserId
          ? eligibleShareCreator
          : null;
      const sourceCurrency = normalizeCurrencyCode(campaign.currency || 'USD');
      const usdGrossCents = convertMinorAmountToUsdCents(effectiveCharge, sourceCurrency);
      const adEconUsd = computeAdEventEconomics({
        grossCents: usdGrossCents,
        hasCreatorShare: Boolean(sharedCreatorId),
        creatorShareBps: CREATOR_AD_SHARE_BPS,
        currency: 'USD',
      });
      const amortizedProcessingCents = adEconUsd.amortizedProcessingCents;
      const servingReserveCents = adEconUsd.servingReserveCents;
      const creatorShareCents = adEconUsd.creatorShareCents;
      const netPlatformCents = adEconUsd.netPlatformCents;
      const netProfitCents = adEconUsd.netProfitCents;
      if (currentBal - effectiveCharge < MIN_AD_IMPRESSION_CENTS) {
        lowBalanceAlertContext = { advertiserId: campaign.advertiserId, campaignId, title: campaign.title || 'Ad Campaign' };
      }
      if (sharedCreatorId && creatorShareCents > 0 && usdGrossCents > 0) {
        const earnRef = db.collection('creator_earnings_ledger').doc();
        const now = FieldValue.serverTimestamp();
        const currency = 'USD';
        const creatorShareRate = creatorShareCents / usdGrossCents;
        const adPolicy = resolveCommissionPolicy('ad_share');
        const { holdDays, reserveReason } = computeRiskAdjustedHoldDays({
          defaultHoldDays: adPolicy.defaultHoldDays,
          amountMinor: usdGrossCents,
        });
        const availableAt = new Date(Date.now() + holdDays * 24 * 60 * 60 * 1000);
        t.set(earnRef, {
          creatorId: sharedCreatorId,
          creatorUid: sharedCreatorId,
          sourceType: 'ad_share',
          sourceId: earnRef.id,
          grossValueMinor: usdGrossCents,
          eligibleNetValueMinor: usdGrossCents,
          amountMinor: creatorShareCents,
          amountCents: creatorShareCents,
          platformAmountMinor: usdGrossCents - creatorShareCents,
          sourceCurrency,
          sourceGrossMinor: effectiveCharge,
          fxApplied: sourceCurrency !== 'USD',
          creatorShareRate,
          platformShareRate: 1 - creatorShareRate,
          rateVersion: CREATOR_SHARE_RATE_VERSION,
          policyVersion: adPolicy.policyVersion,
          calculationBase: adPolicy.calculationBase,
          holdDays,
          reserveReason,
          commissionPolicySnapshot: {
            ...adPolicy,
            creatorRate: creatorShareRate,
            platformRate: 1 - creatorShareRate,
            holdDays,
            reserveReason,
          },
          currency,
          status: 'pending',
          availableAt,
          campaignId,
          postId: campaign.sourcePostId || null,
          eventType,
          createdAt: now,
          updatedAt: now,
        });
        t.set(db.collection('creator_balances').doc(sharedCreatorId), {
          currency,
          pendingMinor: FieldValue.increment(creatorShareCents),
          lifetimeEarnedMinor: FieldValue.increment(creatorShareCents),
          updatedAt: now,
          projectionVersion: FieldValue.increment(1),
        }, { merge: true });
        const journalRef = db.collection('financial_journals').doc();
        t.set(journalRef, {
          transactionId: earnRef.id,
          eventType: 'ad_share_creator_share',
          currency,
          status: 'posted',
          grossValueMinor: usdGrossCents,
          createdAt: now,
          schemaVersion: 1,
        });
        t.set(db.collection('financial_journal_entries').doc(), {
          journalId: journalRef.id,
          transactionId: earnRef.id,
          eventType: 'ad_share_creator_share',
          account: 'creator_revenue_expense',
          direction: 'debit',
          amountMinor: usdGrossCents,
          currency,
          createdAt: now,
          schemaVersion: 1,
        });
        t.set(db.collection('financial_journal_entries').doc(), {
          journalId: journalRef.id,
          transactionId: earnRef.id,
          eventType: 'ad_share_creator_share',
          account: `creator:${sharedCreatorId}:pending`,
          direction: 'credit',
          amountMinor: creatorShareCents,
          currency,
          createdAt: now,
          schemaVersion: 1,
        });
        if (usdGrossCents - creatorShareCents > 0) {
          t.set(db.collection('financial_journal_entries').doc(), {
            journalId: journalRef.id,
            transactionId: earnRef.id,
            eventType: 'ad_share_creator_share',
            account: 'platform:ad_revenue',
            direction: 'credit',
            amountMinor: usdGrossCents - creatorShareCents,
            currency,
            createdAt: now,
            schemaVersion: 1,
          });
        }
      }
      t.set(db.collection('platform_revenue').doc(`ad_delivery_${key}`), {
        type: 'ad_delivery',
        accountingCategory: 'ad_delivery',
        advertiserId: campaign.advertiserId,
        campaignId,
        creatorId: sharedCreatorId,
        eventType,
        placement: safePlacement,
        grossCents: usdGrossCents,
        sourceCurrency,
        sourceGrossCents: effectiveCharge,
        fxApplied: sourceCurrency !== 'USD',
        creatorShareCents,
        amortizedProcessingCents,
        servingReserveCents,
        netPlatformCents,
        netProfitCents,
        currency: 'usd',
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    const metricUpdates = {
      spentCents: FieldValue.increment(effectiveCharge),
      'metrics.spendCents': FieldValue.increment(effectiveCharge),
      reservedBudgetCents: nextCampReserve,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (eventType === 'impression') {
      metricUpdates['metrics.impressions'] = FieldValue.increment(1);
      if (currentDailyImps === 0) {
        metricUpdates['metrics.reach'] = FieldValue.increment(1);
      }
    } else {
      metricUpdates['metrics.clicks'] = FieldValue.increment(1);
    }
    if (willComplete) {
      metricUpdates.status = 'completed';
    } else if (willPause) {
      metricUpdates.status = 'paused';
      metricUpdates.pauseReason = 'balance_exhausted';
    }
    t.update(campRef, metricUpdates);

    t.set(dailyRef, {
      campaignId,
      advertiserId: campaign.advertiserId,
      partnerCreatorId: campaign.partnerCreatorId || null,
      sourcePostId: campaign.sourcePostId || null,
      dateKey,
      impressions: FieldValue.increment(eventType === 'impression' ? 1 : 0),
      reach: FieldValue.increment(eventType === 'impression' && currentDailyImps === 0 ? 1 : 0),
      clicks: FieldValue.increment(eventType === 'click' ? 1 : 0),
      conversions: FieldValue.increment(0),
      spendCents: FieldValue.increment(effectiveCharge),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    t.set(capRef, {
      viewerId,
      campaignId,
      dateKey,
      lastEventAtMs: nowMs,
      impressions: FieldValue.increment(eventType === 'impression' ? 1 : 0),
      clicks: FieldValue.increment(eventType === 'click' ? 1 : 0),
      updatedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    }, { merge: true });

    if (sourcePostSnap?.exists) {
      t.update(sourcePostRef, {
        'paidStats.impressions': FieldValue.increment(eventType === 'impression' ? 1 : 0),
        'paidStats.clicks': FieldValue.increment(eventType === 'click' ? 1 : 0),
        'paidStats.spendCents': FieldValue.increment(effectiveCharge),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    const out = { success: true, counted: true, chargedCents: effectiveCharge };
    t.set(idemRef, {
      function: 'recordAdDeliveryEvent',
      userId: viewerId,
      result: out,
      processedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    return out;
  });

  if (lowBalanceAlertContext) {
    await writeNotification(lowBalanceAlertContext.advertiserId, {
      type: 'ad_balance_low',
      senderId: 'system',
      title: 'Ad campaign paused — low balance',
      message: `Your campaign "${lowBalanceAlertContext.title}" was paused because your ad account balance fell below delivery minimums.`,
      metadata: { campaignId: lowBalanceAlertContext.campaignId, actionUrl: '/ads/billing' },
    }).catch(() => {});
  }

  return result;
});

exports.trackAdConversion = functions.https.onCall(callableOptions(), async (data, context) => {
  const viewerId = getUserIdFromContext(context);
  await checkRateLimit(viewerId, 'trackAdConversion', 60, 60000);

  const { campaignId, eventType = 'click', valueCents = 0 } = data || {};
  if (typeof campaignId !== 'string' || !campaignId.trim()) {
    throw new functions.https.HttpsError('invalid-argument', 'campaignId is required.');
  }
  const safeType = cleanText(eventType, 32) || 'click';
  const dateKey = getDateKey();
  // Deterministic daily dedup key per viewer, campaign, event type, and UTC day
  // prevents client-controlled random idempotency keys from inflating conversion counts.
  const key = `${viewerId}_${campaignId.trim()}_${safeType}_${dateKey}`;
  const idemRef = db.collection('idempotency_ledger').doc(`ad_conv_${key}`);

  const blockedIds = await resolveMutualBlockedIds(viewerId);

  return db.runTransaction(async (t) => {
    const idemSnap = await t.get(idemRef);
    if (idemSnap.exists) {
      if (idemSnap.data().userId !== viewerId) {
        throw new functions.https.HttpsError('permission-denied', 'Idempotency key belongs to another user.');
      }
      return idemSnap.data().result;
    }

    const campRef = db.collection('ad_campaigns').doc(campaignId);
    const campSnap = await t.get(campRef);
    if (!campSnap.exists) throw new functions.https.HttpsError('not-found', 'Campaign not found.');
    const campaign = campSnap.data();

    if (campaign.advertiserId === viewerId ||
      blockedIds.has(campaign.advertiserId) ||
      (campaign.partnerCreatorId && blockedIds.has(campaign.partnerCreatorId))) {
      return { success: true, counted: false, reason: 'ineligible_viewer' };
    }
    if (campaign.status !== 'active' || campaign.reviewStatus !== 'approved') {
      return { success: false, counted: false, reason: 'inactive_campaign' };
    }

    const postRef = campaign.sourcePostId ? db.collection('posts').doc(campaign.sourcePostId) : null;
    const postSnap = postRef ? await t.get(postRef) : null;

    const convRef = db.collection('ad_conversions').doc();
    t.set(convRef, {
      campaignId,
      advertiserId: campaign.advertiserId,
      sourcePostId: campaign.sourcePostId || null,
      viewerId,
      eventType: safeType,
      valueCents: Math.max(0, Math.min(Math.round(Number(valueCents) || 0), 1_000_000)),
      createdAt: FieldValue.serverTimestamp(),
    });
    t.update(campRef, {
      'metrics.conversions': FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    t.set(db.collection('ad_daily_metrics').doc(`${campaignId}_${dateKey}`), {
      campaignId,
      advertiserId: campaign.advertiserId,
      sourcePostId: campaign.sourcePostId || null,
      dateKey,
      conversions: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });

    if (postRef && postSnap?.exists) {
      t.update(postRef, {
        'paidStats.conversions': FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    const out = { success: true, counted: true, conversionId: convRef.id };
    t.set(idemRef, {
      function: 'trackAdConversion',
      userId: viewerId,
      result: out,
      processedAt: FieldValue.serverTimestamp(),
      expireAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    return out;
  });
});

function extractViewerAge(userData = {}) {
  const directAge = Number(userData?.age);
  if (Number.isFinite(directAge) && directAge >= 13 && directAge <= 120) return directAge;
  const dobRaw = userData?.birthDate || userData?.dob || userData?.dateOfBirth;
  if (!dobRaw) return null;
  const dob = typeof dobRaw?.toDate === 'function' ? dobRaw.toDate() : new Date(dobRaw);
  if (Number.isNaN(dob.getTime())) return null;
  const age = Math.floor((Date.now() - dob.getTime()) / (365.25 * 86400000));
  return age >= 13 && age <= 120 ? age : null;
}

exports.getEligibleFeedAds = functions.https.onCall(callableOptions(), async (data, context) => {
  const viewerId = getUserIdFromContext(context);
  if (!(await isFlagEnabled('ads.campaign_delivery'))) {
    return { success: true, ads: [] };
  }
  await checkRateLimit(viewerId, 'getEligibleFeedAds', 60, 60000);

  const placement = VALID_PLACEMENTS.has(data?.placement) ? data.placement : 'home';
  const searchQuery = placement === 'search' ? cleanText(data?.query || '', 160).toLowerCase() : '';
  const searchTokens = searchQuery.split(/[^a-z0-9#]+/).filter((t) => t.length >= 2).slice(0, 8);
  const limitCount = Math.min(Math.max(Number(data?.limit) || 5, 1), 15);
  const nowIso = new Date().toISOString();
  const dateKey = getDateKey();

  const [blockedIds, viewerSnap, snap] = await Promise.all([
    resolveMutualBlockedIds(viewerId),
    db.collection('users').doc(viewerId).get(),
    db.collection('ad_campaigns')
      .where('status', '==', 'active')
      .where('reviewStatus', '==', 'approved')
      .where('placements', 'array-contains', placement)
      .orderBy('createdAt', 'desc')
      .limit(40)
      .get(),
  ]);

  if (snap.empty) return { success: true, ads: [] };

  const viewerData = viewerSnap.exists ? (viewerSnap.data() || {}) : {};
  const viewerAge = extractViewerAge(viewerData);
  const viewerLocation = String(viewerData.location || viewerData.country || viewerData.city || '').toLowerCase();
  const viewerInterests = new Set(
    (Array.isArray(viewerData.interests) ? viewerData.interests : []).map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
  );

  // Coarse gate before batch hydration
  const preCandidates = [];
  for (const docSnap of snap.docs) {
    const c = docSnap.data();
    if (!c) continue;
    if (c.advertiserId === viewerId) continue;
    if (blockedIds.has(c.advertiserId) || (c.partnerCreatorId && blockedIds.has(c.partnerCreatorId))) continue;
    if (Array.isArray(c.placements) && !c.placements.includes(placement)) continue;
    if (c.startDate && c.startDate > nowIso) continue;
    if (c.endDate && c.endDate < nowIso) continue;
    if (c.budgetType !== 'daily' && Number(c.spentCents || 0) >= Number(c.budgetCents || 0)) continue;

    const tgt = c.targeting || {};
    if (viewerAge !== null) {
      if (Number(tgt.ageMin) && viewerAge < Number(tgt.ageMin)) continue;
      if (Number(tgt.ageMax) && viewerAge > Number(tgt.ageMax)) continue;
    }
    const locs = Array.isArray(tgt.locations) ? tgt.locations.map((l) => String(l || '').trim().toLowerCase()).filter(Boolean) : [];
    const globalLoc = locs.length === 0 || locs.includes('global') || locs.includes('all') || locs.includes('worldwide');
    if (!globalLoc && viewerLocation && !locs.some((l) => viewerLocation.includes(l) || l.includes(viewerLocation))) {
      continue;
    }
    preCandidates.push({ id: docSnap.id, data: c });
  }

  if (preCandidates.length === 0) return { success: true, ads: [] };

  // Batch hydrate accounts, daily metrics, viewer frequency caps, creatives, source posts, and advertiser profiles
  const advertiserIds = [...new Set(preCandidates.map((x) => x.data.advertiserId).filter(Boolean))];
  const creativeIds = [...new Set(preCandidates.map((x) => x.data.creativeId).filter(Boolean))];
  const sourcePostIds = [...new Set(preCandidates.map((x) => x.data.sourcePostId).filter(Boolean))];

  const [accSnaps, dailySnaps, capSnaps, creativeSnaps, postSnaps, profileSnaps] = await Promise.all([
    advertiserIds.length ? db.getAll(...advertiserIds.map((id) => db.collection('ad_accounts').doc(id))) : Promise.resolve([]),
    db.getAll(...preCandidates.map((x) => db.collection('ad_daily_metrics').doc(`${x.id}_${dateKey}`))),
    db.getAll(...preCandidates.map((x) => db.collection('ad_delivery_viewer_caps').doc(`${viewerId}_${x.id}_${dateKey}`))),
    creativeIds.length ? db.getAll(...creativeIds.map((id) => db.collection('ad_creatives').doc(id))) : Promise.resolve([]),
    sourcePostIds.length ? db.getAll(...sourcePostIds.map((id) => db.collection('posts').doc(id))) : Promise.resolve([]),
    advertiserIds.length ? db.getAll(...advertiserIds.map((id) => db.collection('users').doc(id))) : Promise.resolve([]),
  ]);

  const accById = new Map(accSnaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));
  const dailyByCampId = new Map(dailySnaps.filter((s) => s.exists).map((s) => [s.data().campaignId, s.data()]));
  const capByCampId = new Map(capSnaps.filter((s) => s.exists).map((s) => [s.data().campaignId, s.data()]));
  const creativeById = new Map(creativeSnaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));
  const postById = new Map(postSnaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));
  const userById = new Map(profileSnaps.filter((s) => s.exists).map((s) => [s.id, s.data()]));

  const scored = [];
  for (const { id, data: c } of preCandidates) {
    const acc = accById.get(c.advertiserId);
    if (!acc || acc.status === 'suspended' || Number(acc.balanceCents || 0) < MIN_AD_IMPRESSION_CENTS) continue;

    const daily = dailyByCampId.get(id);
    if (c.budgetType === 'daily' && Number(daily?.spendCents || 0) >= Number(c.budgetCents || 0)) continue;

    const cap = capByCampId.get(id);
    const freqCap = Math.max(1, Math.min(Number(c.dailyFrequencyCap) || 3, 20));
    if (Number(cap?.impressions || 0) >= freqCap) continue;

    const creative = (c.creativeId && creativeById.get(c.creativeId)) || {};
    const post = (c.sourcePostId && postById.get(c.sourcePostId)) || null;
    if (c.sourcePostId && (!post || post.isDeleted === true)) continue;

    const advUser = userById.get(c.advertiserId) || {};
    const mediaUrl =
      creative.mediaUrl ||
      post?.mediaUrl ||
      (Array.isArray(post?.media) && post.media[0]?.url) ||
      post?.thumbnailUrl ||
      c.sourcePostSnapshot?.thumbnailUrl ||
      null;

    // Require visual or meaningful text copy for sponsor card rendering
    const headline = creative.headline || c.title || post?.content?.slice(0, 80) || 'Sponsored';
    const body = creative.body || post?.content || c.sourcePostSnapshot?.contentPreview || '';

    const campKeywords = Array.isArray(c.targeting?.keywords) ? c.targeting.keywords.map((k) => String(k || '').toLowerCase()) : [];
    const campInterests = Array.isArray(c.targeting?.interests) ? c.targeting.interests : [];
    let searchBoost = 0;
    if (placement === 'search' && searchTokens.length > 0) {
      const kwMatches = searchTokens.filter((tok) => campKeywords.some((kw) => kw.includes(tok) || tok.includes(kw))).length;
      const copyHaystack = `${headline} ${body} ${advUser.displayName || ''} ${campInterests.join(' ')}`.toLowerCase();
      const copyMatches = searchTokens.filter((tok) => copyHaystack.includes(tok)).length;
      if (campKeywords.length > 0 && kwMatches === 0 && copyMatches === 0) {
        continue;
      }
      searchBoost = kwMatches * 0.75 + copyMatches * 0.25;
    }

    const metrics = c.metrics || {};
    const imps = Number(metrics.impressions || 0);
    const clicks = Number(metrics.clicks || 0);
    const ctrBoost = imps >= 20 ? Math.min(1, (clicks / imps) * 10) : 0.15;
    const overlap = campInterests.some((i) => viewerInterests.has(String(i || '').trim().toLowerCase())) ? 0.35 : 0;
    const bidScore = Number(c.bidCapCents || 100) * (1 + ctrBoost + overlap + searchBoost);

    scored.push({
      score: bidScore,
      ad: {
        id,
        campaignId: id,
        advertiserId: c.advertiserId,
        advertiserName: advUser.displayName || advUser.username || headline,
        advertiserAvatar: advUser.photoURL || null,
        partnerCreatorId: c.partnerCreatorId || null,
        sourcePostId: c.sourcePostId || null,
        promotionKind: c.promotionKind,
        objective: c.objective || 'reach',
        title: headline,
        headline,
        description: body,
        body,
        mediaUrl,
        thumbnailUrl: post?.thumbnailUrl || mediaUrl,
        ctaLabel: creative.ctaLabel || c.ctaLabel || 'Learn More',
        destinationUrl: creative.destinationUrl || c.destinationUrl || null,
        disclosureType: creative.disclosureType || 'sponsored_ad',
        sourcePostSnapshot: c.sourcePostSnapshot || null,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return { success: true, ads: scored.slice(0, limitCount).map((s) => s.ad) };
});

exports.listAdInvoices = functions.https.onCall(callableOptions(), async (data, context) => {
  const uid = getUserIdFromContext(context);
  await checkRateLimit(uid, 'listAdInvoices', 60, 60000);

  const limitCount = Math.min(Math.max(Number(data?.limit) || 50, 1), 100);
  const [accSnap, ledgerSnap, ordersSnap] = await Promise.all([
    db.collection('ad_accounts').doc(uid).get(),
    db.collection('ad_billing_ledger')
      .where('advertiserId', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(limitCount)
      .get(),
    db.collection('payment_orders')
      .where('uid', '==', uid)
      .orderBy('createdAt', 'desc')
      .limit(limitCount)
      .get(),
  ]);

  const invoices = [];
  const seenPaymentIntents = new Set();

  ledgerSnap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (d.type !== 'deposit' && d.type !== 'refund') return;
    if (d.stripePaymentIntentId) seenPaymentIntents.add(d.stripePaymentIntentId);
    invoices.push({
      id: docSnap.id,
      invoiceNumber: `INV-AD-${docSnap.id.slice(0, 8).toUpperCase()}`,
      type: d.type,
      status: d.type === 'refund' ? 'refunded' : 'paid',
      amountCents: Number(d.amountCents || 0),
      currency: String(d.currency || 'USD').toUpperCase(),
      reference: d.paymentReference || d.disputeId || null,
      stripePaymentIntentId: d.stripePaymentIntentId || null,
      createdAt: toIsoOrNull(d.createdAt),
    });
  });

  ordersSnap.forEach((docSnap) => {
    const o = docSnap.data() || {};
    const purpose = o.type || o.metadata?.type || o.metadata?.purpose || '';
    if (purpose !== 'ad_account_deposit') return;
    if (o.paymentIntentId && seenPaymentIntents.has(o.paymentIntentId)) return;
    invoices.push({
      id: docSnap.id,
      invoiceNumber: `INV-CHK-${docSnap.id.slice(0, 8).toUpperCase()}`,
      type: 'deposit',
      status: String(o.status || 'completed'),
      amountCents: Number(o.amountTotalMinor ?? o.amountCents ?? 0),
      currency: String(o.currency || 'USD').toUpperCase(),
      reference: o.metadata?.paymentReference || o.stripeSessionId || null,
      stripePaymentIntentId: o.paymentIntentId || null,
      createdAt: toIsoOrNull(o.createdAt),
    });
  });

  invoices.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  let totalDepositedCents = 0;
  let totalRefundedCents = 0;
  for (const inv of invoices) {
    if (inv.type === 'refund') totalRefundedCents += Number(inv.amountCents || 0);
    else if (inv.status === 'paid' || inv.status === 'completed' || inv.status === 'succeeded') {
      totalDepositedCents += Number(inv.amountCents || 0);
    }
  }

  return {
    success: true,
    account: accSnap.exists ? { id: accSnap.id, ...accSnap.data(), createdAt: toIsoOrNull(accSnap.data().createdAt) } : null,
    invoices: invoices.slice(0, limitCount),
    summary: {
      invoiceCount: invoices.length,
      totalDepositedCents,
      totalRefundedCents,
      lifetimeSpendCents: accSnap.exists ? Number(accSnap.data()?.lifetimeSpendCents || 0) : 0,
      balanceCents: accSnap.exists ? Number(accSnap.data()?.balanceCents || 0) : 0,
      currency: accSnap.exists ? String(accSnap.data()?.currency || 'USD').toUpperCase() : 'USD',
    },
  };
});

exports.expireEndedAdCampaigns = functions.pubsub
  .schedule('every 15 minutes')
  .onRun(async () => {
    const nowIso = new Date().toISOString();
    const snap = await db.collection('ad_campaigns')
      .where('status', '==', 'active')
      .where('endDate', '<=', nowIso)
      .limit(200)
      .get();

    if (snap.empty) return null;

    const releaseByAdvertiser = new Map();
    snap.docs.forEach((docSnap) => {
      const c = docSnap.data() || {};
      const rel = Math.max(0, Number(c.reservedBudgetCents || 0));
      if (c.advertiserId && rel > 0) {
        releaseByAdvertiser.set(c.advertiserId, (releaseByAdvertiser.get(c.advertiserId) || 0) + rel);
      }
    });

    const accById = new Map();
    if (releaseByAdvertiser.size > 0) {
      const refs = [...releaseByAdvertiser.keys()].map((id) => db.collection('ad_accounts').doc(id));
      const accSnaps = await db.getAll(...refs);
      accSnaps.forEach((s) => {
        if (s.exists) accById.set(s.id, s.data() || {});
      });
    }

    const batch = db.batch();
    const notifications = [];
    for (const docSnap of snap.docs) {
      const c = docSnap.data() || {};
      batch.update(docSnap.ref, {
        status: 'ended',
        reservedBudgetCents: 0,
        endedReason: 'schedule_completed',
        endedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (c.creativeId) {
        batch.set(
          db.collection('ad_creatives').doc(c.creativeId),
          { status: 'archived', updatedAt: FieldValue.serverTimestamp() },
          { merge: true }
        );
      }
      if (c.advertiserId) {
        notifications.push({
          advertiserId: c.advertiserId,
          campaignId: docSnap.id,
          title: c.title || 'Ad Campaign',
        });
      }
    }

    for (const [advId, releaseCents] of releaseByAdvertiser.entries()) {
      const accData = accById.get(advId);
      if (accData) {
        const curReserved = Math.max(0, Number(accData.reservedCents || 0));
        batch.update(db.collection('ad_accounts').doc(advId), {
          reservedCents: Math.max(0, curReserved - releaseCents),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    }

    await batch.commit();

    await Promise.allSettled(
      notifications.slice(0, 50).map((item) =>
        writeNotification(item.advertiserId, {
          type: 'ad_campaign_ended',
          senderId: 'system',
          title: 'Ad campaign completed schedule',
          message: `Your campaign "${item.title}" reached its scheduled end date and stopped delivering.`,
          metadata: { campaignId: item.campaignId, actionUrl: '/ads' },
        })
      )
    );

    logger.info('Expired ended ad campaigns', { count: snap.size });
    return null;
  });

