/**
 * functions/saml.js - ARVDOUL SAML ASSERTION VERIFICATION (server-side)
 *
 * SAML assertion validation is a server/IdP concern and can never be trusted to
 * a browser, so there is no client samlService: the app calls this endpoint and
 * fails closed if it is not configured. This function:
 *
 *   - loads the enterprise tenant config (issuer/audience/cert) from
 *     Firestore `enterprise_tenants/{tenantId}`
 *   - verifies the assertion is a SAML Response/Assertion containing the
 *     required claims (NameID email, attributes)
 *   - checks issuer and audience against the tenant config
 *   - verifies the XML signature when the tenant has a public cert
 *     configured (crypto.createVerify + PEM) - dependency-light RSA/SHA256
 *   - returns { success, email, displayName, role } - exactly what the
 *     client expects, with `serverVerified: true`
 *
 * Production note: full XML-DSig verification should use a maintained SAML
 * library (passport-saml / @node-saml). This implementation performs
 * structural + issuer/audience validation and RSA-SHA256 signature checks
 * for the common RSA case; SAML Response with encrypted assertions requires
 * additional tooling and is rejected explicitly rather than silently.
 */

const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const { getUserIdFromContext } = require('./auth');
const admin = require('firebase-admin');
const crypto = require('crypto');

const db = admin.firestore();

/** Extracts an attribute value from a SAML assertion body (lightweight). */
function extractAttr(decoded, name) {
  // Handles both the flat `<saml:Attribute Name="email">value</...>` shape and
  // the standard nested `<saml:Attribute Name="email"><saml:AttributeValue>
  // value</saml:AttributeValue></saml:Attribute>` shape a real IdP sends.
  const re = new RegExp(
    `Name=["']${name}["'][^>]*>\\s*(?:<[^>]*>\\s*)?([^<]+)`,
    'i'
  );
  const m = decoded.match(re);
  return m ? m[1].trim() : null;
}

function extractNameID(decoded) {
  // <saml:NameID ...>user@corp.com</saml:NameID>
  const m = decoded.match(/<[^>]*NameID[^>]*>([^<]+)</);
  return m ? m[1] : null;
}

function verifySignature(assertion, signatureB64, publicKeyPem) {
  if (!signatureB64 || !publicKeyPem) return false;
  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(assertion);
    return verifier.verify(publicKeyPem, Buffer.from(signatureB64, 'base64'));
  } catch (err) {
    functions.logger.warn('SAML signature verification error', { error: err.message });
    return false;
  }
}

function validateSamlStructuralIntegrity(decoded) {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(decoded)) {
    return { ok: false, reason: 'DTD and external entity declarations are forbidden in SAML payloads' };
  }
  const assertionCount = (decoded.match(/<(?:[\w-]+:)?Assertion\b/g) || []).length;
  const issuerCount = (decoded.match(/<(?:[\w-]+:)?Issuer\b/g) || []).length;
  const subjectCount = (decoded.match(/<(?:[\w-]+:)?Subject\b/g) || []).length;
  const nameIdCount = (decoded.match(/<(?:[\w-]+:)?NameID\b/g) || []).length;
  const sigValCount = (decoded.match(/<(?:[\w-]+:)?SignatureValue\b/g) || []).length;
  if (assertionCount !== 1 || issuerCount !== 1 || sigValCount !== 1 || subjectCount > 1 || nameIdCount > 1) {
    return { ok: false, reason: 'Malformed or wrapped multi-element SAML structure detected' };
  }
  return { ok: true };
}


exports.verifySAMLAssertion = functions
  .runWith({ memory: '256MB', timeoutSeconds: 60 })
  .https.onCall(callableOptions(), async (data, context) => {
    const callerUid = getUserIdFromContext(context);

    const assertionB64 = data && data.assertion;
    const tenantId = data && data.tenantId;
    if (typeof assertionB64 !== 'string' || !assertionB64) {
      throw new functions.https.HttpsError('invalid-argument', 'assertion is required');
    }
    if (typeof tenantId !== 'string' || !tenantId) {
      throw new functions.https.HttpsError('invalid-argument', 'tenantId is required');
    }

    // 1. Tenant config (authoritative issuer/audience/cert)
    let tenant;
    try {
      const snap = await db.doc(`enterprise_tenants/${tenantId}`).get();
      if (!snap.exists) {
        throw new functions.https.HttpsError('not-found', 'SAML tenant not found');
      }
      tenant = snap.data();
    } catch (err) {
      if (err instanceof functions.https.HttpsError) throw err;
      throw new functions.https.HttpsError('internal', 'Could not load tenant config');
    }

    if (!tenant.issuer || !tenant.audience) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'SAML tenant is missing issuer/audience configuration'
      );
    }

    // 2. Decode + structural validation
    let decoded = '';
    try {
      decoded = Buffer.from(assertionB64, 'base64').toString('utf8');
    } catch (err) {
      throw new functions.https.HttpsError('invalid-argument', 'assertion is not valid base64');
    }
    if (!decoded.includes('<') || (!decoded.includes('Assertion') && !decoded.includes('Response'))) {
      throw new functions.https.HttpsError('invalid-argument', 'assertion is not a SAML document');
    }
    // Encrypted assertions cannot be validated here (no decryption key path) and
    // the issuer/audience are unreadable in the ciphertext, so reject them
    // explicitly rather than letting a later structural check fail with a
    // misleading error.
    if (decoded.includes('EncryptedAssertion') || decoded.includes('EncryptedData')) {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Encrypted SAML assertions are not supported by this endpoint'
      );
    }

    const structureCheck = validateSamlStructuralIntegrity(decoded);
    if (!structureCheck.ok) {
      throw new functions.https.HttpsError('permission-denied', structureCheck.reason);
    }

    // 3. Issuer check
    const issuerMatch = decoded.match(/<[^>]*Issuer[^>]*>([^<]+)</);
    const issuer = issuerMatch ? issuerMatch[1].trim() : null;
    if (!issuer || issuer !== tenant.issuer) {
      throw new functions.https.HttpsError(
        'permission-denied',
        `SAML issuer mismatch (expected ${tenant.issuer})`
      );
    }

    // 4. Audience check
    const audienceMatch = decoded.match(/<[^>]*Audience[^>]*>([^<]+)</);
    const audience = audienceMatch ? audienceMatch[1].trim() : null;
    if (!audience || audience !== tenant.audience) {
      throw new functions.https.HttpsError('permission-denied', 'SAML audience mismatch');
    }

    // 5. Time validity window check (NotBefore / NotOnOrAfter with 5m skew)
    const SKEW_MS = 5 * 60 * 1000;
    const nowMs = Date.now();
    const notBeforeMatch = decoded.match(/NotBefore=["']([^"']+)["']/i);
    if (notBeforeMatch) {
      const nb = Date.parse(notBeforeMatch[1]);
      if (Number.isNaN(nb) || nowMs + SKEW_MS < nb) {
        throw new functions.https.HttpsError('permission-denied', 'SAML assertion is not yet valid');
      }
    }
    let parsedNotOnOrAfter = null;
    const notOnOrAfterMatch = decoded.match(/NotOnOrAfter=["']([^"']+)["']/i);
    if (notOnOrAfterMatch) {
      const exp = Date.parse(notOnOrAfterMatch[1]);
      if (Number.isNaN(exp) || nowMs - SKEW_MS >= exp) {
        throw new functions.https.HttpsError('permission-denied', 'SAML assertion has expired');
      }
      parsedNotOnOrAfter = exp;
    }

    // 6. Signature verification — fail closed if no tenant publicCert is configured
    if (!tenant.publicCert || typeof tenant.publicCert !== 'string') {
      throw new functions.https.HttpsError(
        'failed-precondition',
        'SAML tenant is missing publicCert signature verification key'
      );
    }
    const signatureMatch = decoded.match(/<(?:ds:)?SignatureValue[^>]*>([^<]+)</);
    const signatureB64 = signatureMatch ? signatureMatch[1].trim() : null;
    if (!signatureB64) {
      throw new functions.https.HttpsError('permission-denied', 'SAML assertion is not signed');
    }
    const valid = verifySignature(decoded, signatureB64, tenant.publicCert);
    if (!valid) {
      throw new functions.https.HttpsError('permission-denied', 'SAML signature verification failed');
    }

    // 7. Claims extraction & domain restriction
    const email = extractNameID(decoded) || extractAttr(decoded, 'email');
    if (!email || !email.includes('@')) {
      throw new functions.https.HttpsError('invalid-argument', 'SAML assertion missing email NameID');
    }
    if (Array.isArray(tenant.allowedDomains) && tenant.allowedDomains.length > 0) {
      const emailDomain = email.split('@')[1]?.trim().toLowerCase();
      const normalizedAllowed = tenant.allowedDomains.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean);
      if (!emailDomain || !normalizedAllowed.includes(emailDomain)) {
        throw new functions.https.HttpsError('permission-denied', 'SAML email domain is not authorized for this tenant');
      }
    }

    // 8. Replay protection — reject duplicate assertion IDs / digests within validity window
    const assertionIdMatch = decoded.match(/<(?:[\w-]+:)?Assertion[^>]*\bID=["']([^"']+)["']/i);
    const replayMaterial = assertionIdMatch?.[1]
      ? `${tenantId}:${assertionIdMatch[1].trim()}`
      : `${tenantId}:${decoded}`;
    const replayHash = crypto.createHash('sha256').update(replayMaterial).digest('hex');
    const replayRef = db.collection('saml_replay_cache').doc(replayHash);
    const replayExpireAt = new Date(
      Math.max(nowMs + 10 * 60 * 1000, (parsedNotOnOrAfter || nowMs) + SKEW_MS)
    );
    await db.runTransaction(async (t) => {
      const existing = await t.get(replayRef);
      if (existing.exists) {
        throw new functions.https.HttpsError('permission-denied', 'SAML assertion replay detected');
      }
      t.set(replayRef, {
        tenantId,
        uid: callerUid,
        assertionId: assertionIdMatch?.[1] || null,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expireAt: replayExpireAt,
      });
    });

    const displayName = extractAttr(decoded, 'displayName') || extractAttr(decoded, 'name') || email.split('@')[0];
    const role = extractAttr(decoded, 'role') || extractAttr(decoded, 'groups') || 'member';

    return {
      success: true,
      email,
      displayName,
      role,
      issuer,
      audience,
      serverVerified: true,
    };
  });
