// GDPR Article 20 - Data Export.
//
// Portability requires the subject receive the personal data itself, so this
// returns the collected data. The client writes the response to a downloadable
// JSON file. A size-only response would hand the user an empty export.
const functions = require('firebase-functions');
const { callableOptions } = require('./callableOptions');
const admin = require('firebase-admin');
const { checkRateLimit } = require('./rateLimit');
const { getUserIdFromContext } = require('./auth');

// Upper bound per collection. Keeps the response inside the callable payload
// limit and bounds memory for very active accounts. Hitting the bound is
// reported as a warning, never silently presented as a complete export.
const MAX_DOCS_PER_COLLECTION = 2000;
const MAX_CONVERSATIONS = 200;
const MAX_MESSAGES_PER_CONVERSATION = 500;

async function collectWhere(db, collection, field, value, limit, operator = '==') {
  const rows = [];
  let cursor = null;
  for (;;) {
    let query = db.collection(collection).where(field, operator, value).limit(Math.min(500, limit - rows.length));
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    if (snap.empty) return { rows, truncated: false };
    snap.docs.forEach((d) => rows.push({ id: d.id, ...d.data() }));
    if (rows.length >= limit) {
      const probe = await db.collection(collection)
        .where(field, operator, value)
        .startAfter(snap.docs[snap.docs.length - 1])
        .limit(1)
        .get();
      return { rows, truncated: !probe.empty };
    }
    if (snap.size < Math.min(500, limit)) return { rows, truncated: false };
    cursor = snap.docs[snap.docs.length - 1];
  }
}

async function collectSub(db, collection, docId, sub, limit = MAX_DOCS_PER_COLLECTION) {
  const snap = await db.collection(collection).doc(docId).collection(sub).limit(limit).get();
  const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  if (snap.size < limit) return { rows, truncated: false };
  const probe = await db.collection(collection).doc(docId).collection(sub)
    .startAfter(snap.docs[snap.docs.length - 1]).limit(1).get();
  return { rows, truncated: !probe.empty };
}

exports.exportUserData = functions
  .runWith({ timeoutSeconds: 300, memory: '1GB' })
  .https.onCall(callableOptions(), async (data, context) => {
    const uid = getUserIdFromContext(context);
    await checkRateLimit(uid, 'exportUserData', 1, 300000); // max 1 export / 5 min

    const db = admin.firestore();
    const lim = MAX_DOCS_PER_COLLECTION;
    const warnings = [];

    const safe = async (label, promise) => {
      try {
        return await promise;
      } catch (err) {
        warnings.push(`${label}: unavailable (${err?.message || 'read failed'})`);
        return { rows: [], truncated: false };
      }
    };
    const collect = async (label, promise) => {
      const result = await safe(label, promise);
      if (result.truncated) warnings.push(`${label}: truncated at ${lim} documents`);
      return result.rows;
    };

    try {
      const [userSnap, privateSnap, settingsSnap, profileInfoSnap, creatorInfoSnap] = await Promise.all([
        db.collection('users').doc(uid).get().catch(() => null),
        db.collection('users_private').doc(uid).get().catch(() => null),
        db.collection('user_settings').doc(uid).get().catch(() => null),
        // The descriptive identity card and creator suite live in scoped
        // subdocuments (N640); an export that omits them is incomplete.
        db.collection('users').doc(uid).collection('profile_info').doc('details').get().catch(() => null),
        db.collection('users').doc(uid).collection('profile_info').doc('creator').get().catch(() => null),
      ]);

      const [
        posts, videos, commentsByUser, commentsByAuthor, stories, highlights, reels,
        following, followers, blocks, savedPosts, likedPosts, savedVideos,
        notifications, coinTransactions, giftsSent, giftsReceived, videoPurchases,
        eventTickets, orders, creatorEarnings, postReports, commentReports,
        userReports, videoReports, storyReports, vibeReplyReports, messageReports,
        groupReports, communityReports, channelReports, callReports,
      ] = await Promise.all([
        collect('posts', collectWhere(db, 'posts', 'authorId', uid, lim)),
        collect('videos', collectWhere(db, 'videos', 'userId', uid, lim)),
        collect('comments', collectWhere(db, 'comments', 'userId', uid, lim)),
        collect('comments', collectWhere(db, 'comments', 'authorId', uid, lim)),
        collect('stories', collectWhere(db, 'stories', 'userId', uid, lim)),
        collect('highlights', collectWhere(db, 'highlights', 'userId', uid, lim)),
        collect('reels', collectWhere(db, 'reels', 'userId', uid, lim)),
        collect('following', collectWhere(db, 'follows', 'followerId', uid, lim)),
        collect('followers', collectWhere(db, 'follows', 'followingId', uid, lim)),
        collect('blockedUsers', collectWhere(db, 'blocks', 'blockerId', uid, lim)),
        collect('savedPosts', collectSub(db, 'users', uid, 'saved_posts')),
        collect('likedPosts', collectSub(db, 'users', uid, 'liked_posts')),
        collect('savedVideos', collectSub(db, 'users', uid, 'saved_videos')),
        collect('notifications', collectSub(db, 'users', uid, 'notifications')),
        collect('coinTransactions', collectWhere(db, 'coin_transactions', 'userId', uid, lim)),
        collect('giftsSent', collectWhere(db, 'gift_transactions', 'senderId', uid, lim)),
        collect('giftsReceived', collectWhere(db, 'gift_transactions', 'recipientId', uid, lim)),
        collect('videoPurchases', collectWhere(db, 'video_purchases', 'userId', uid, lim)),
        collect('eventTickets', collectWhere(db, 'event_tickets', 'userId', uid, lim)),
        collect('orders', collectWhere(db, 'orders', 'buyerId', uid, lim)),
        collect('creatorEarnings', collectWhere(db, 'creator_earnings_ledger', 'creatorId', uid, lim)),
        collect('postReports', collectWhere(db, 'post_reports', 'reporterId', uid, lim)),
        collect('commentReports', collectWhere(db, 'comment_reports', 'reporterId', uid, lim)),
        collect('userReports', collectWhere(db, 'user_reports', 'reporterId', uid, lim)),
        collect('videoReports', collectWhere(db, 'video_reports', 'reporterId', uid, lim)),
        collect('storyReports', collectWhere(db, 'story_reports', 'reporterId', uid, lim)),
        collect('vibeReplyReports', collectWhere(db, 'vibe_reply_reports', 'reporterId', uid, lim)),
        collect('messageReports', collectWhere(db, 'message_reports', 'reporterId', uid, lim)),
        collect('groupReports', collectWhere(db, 'group_reports', 'reporterId', uid, lim)),
        collect('communityReports', collectWhere(db, 'community_reports', 'reporterId', uid, lim)),
        collect('channelReports', collectWhere(db, 'channel_reports', 'reporterId', uid, lim)),
        collect('callReports', collectWhere(db, 'call_reports', 'reporterId', uid, lim)),
      ]);

      const commentsMap = new Map();
      for (const c of [...commentsByUser, ...commentsByAuthor]) {
        if (c && c.id) commentsMap.set(c.id, c);
      }
      const comments = Array.from(commentsMap.values()).slice(0, lim);

      const conversations = await collect(
        'conversations',
        collectWhere(db, 'conversations', 'participants', uid, MAX_CONVERSATIONS, 'array-contains')
      );
      const messages = [];
      for (const conversation of conversations) {
        const page = await safe(
          `conversations/${conversation.id}/messages`,
          collectSub(db, 'conversations', conversation.id, 'messages', MAX_MESSAGES_PER_CONVERSATION)
        );
        if (page.truncated) {
          warnings.push(`conversations/${conversation.id}/messages: truncated at ${MAX_MESSAGES_PER_CONVERSATION} documents`);
        }
        page.rows.forEach((m) => messages.push({ conversationId: conversation.id, ...m }));
      }

      return {
        status: warnings.length > 0 ? 'export_partial' : 'export_complete',
        userId: uid,
        exportedAt: new Date().toISOString(),
        warnings,
        data: {
          profile: userSnap && userSnap.exists ? { id: uid, ...userSnap.data() } : null,
          // Contact details / payment ids live on users_private.
          privateProfile: privateSnap && privateSnap.exists ? privateSnap.data() : null,
          settings: settingsSnap && settingsSnap.exists ? settingsSnap.data() : null,
          profileInfo: profileInfoSnap && profileInfoSnap.exists ? profileInfoSnap.data() : null,
          creatorInfo: creatorInfoSnap && creatorInfoSnap.exists ? creatorInfoSnap.data() : null,
          posts,
          videos,
          comments,
          stories,
          highlights,
          reels,
          following,
          followers,
          blockedUsers: blocks.map(b => b.blockedId).filter(Boolean),
          savedPosts,
          likedPosts,
          savedVideos,
          notifications,
          coinTransactions,
          giftsSent,
          giftsReceived,
          videoPurchases,
          eventTickets,
          orders,
          creatorEarnings,
          reports: {
            post: postReports, comment: commentReports, user: userReports,
            video: videoReports, story: storyReports, vibeReply: vibeReplyReports,
            message: messageReports, group: groupReports, community: communityReports,
            channel: channelReports, call: callReports,
          },
          conversations,
          messages,
        },
      };
    } catch (e) {
      throw new functions.https.HttpsError('internal', 'Export failed: ' + e.message);
    }
  });
