/**
 * Live streaming service for creators with real WebRTC signaling.
 * Features:
 * - Level-based live streaming (min level 5)
 * - Live stream management (start, end, join, leave)
 * - Real WebRTC P2P signaling rooms implemented serverless over Firestore
 * - Real-time comments and viewer tracking
 * - Gifts and tips system
 * - Monetization settings
 * - Analytics and earnings tracking
 * 
 * @author ARVDOUL Engineering Team
 * @version 5.0.0
 */

import { logIgnored } from '../utils/logIgnored.js';
import { cacheManager } from '../utils/CacheManager.js';
import { countersManager } from '../utils/CountersManager.js';
import { offlineQueue } from '../utils/OfflineQueue.js';
import { logger } from '../utils/Logger.js';
import { pickDisplayName } from './profileReadModel.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { errorHandler } from '../utils/ErrorHandler.js';
import { idempotencyStore } from '../utils/IdempotencyKey.js';
import { GIFT_CATALOG, GIFT_VALUES, LEVEL_GATES } from '../shared/levelConfig.cjs';
import { callFunction, FUNCTIONS } from './callableService.js';
import { getFirestoreInstance, getAuthInstance } from '../firebase/firebase.js';
import { secureRandom } from '../lib/utils.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

const LIVE_CONFIG = {
  // Read the gate from the shared config so live streaming can never require a
  // different level than `getCreatorCapabilities().canStreamLive` reports.
  MIN_LEVEL_TO_START: LEVEL_GATES.liveStreaming,
  VIEWER_LIMITS: {
    5: 50,
    10: 100,
    20: 200,
    30: 500,
    50: 1000,
  },
  MAX_DURATION_HOURS: 4,
  COOLDOWN_MINUTES: 5,
  MAX_COMMENTS_PER_MINUTE: 60,
  COIN_VALUES: GIFT_VALUES,
  GIFT_TYPES: GIFT_CATALOG.map((g) => ({
    id: g.id, name: g.name, emoji: g.emoji, coinValue: g.coins,
  })),
  TIPS: {
    MIN: 1,
    MAX: 1000,
    STEPS: [5, 10, 20, 50, 100, 200, 500, 1000],
  },
  CATEGORIES: [
    'General',
    'Music',
    'Gaming',
    'Talk & Q&A',
    'Education',
    'Creator',
    'Lifestyle',
  ],
  CACHE_TTL: 2000,
  COMMENTS_LIMIT: 50,
  VIEWERS_LIMIT: 100,
  // Hard ceiling for any single live_streams list read; a streamer with a long
  // history must not pull every row in one query.
  MAX_STREAM_READ: 200,
};

function enhanceError(error, defaultMessage) {
  const errorMap = {
    'permission-denied': 'You do not have permission to perform this action.',
    'unauthenticated': 'Authentication required for live streaming.',
    'not-found': 'Live stream not found.',
    'already-exists': 'A live stream already exists.',
    'resource-exhausted': 'Live streaming quota exceeded.',
    'failed-precondition': 'Cannot start live stream. Please try again.',
    'deadline-exceeded': 'Live stream request timed out.',
    'unavailable': 'Live streaming service temporarily unavailable.',
    'invalid-argument': 'Invalid live stream request.',
  };
  
  const code = error?.code || 'unknown';
  let message = errorMap[code] || defaultMessage || 'Live streaming operation failed';
  
  const enhanced = new Error(message);
  enhanced.code = code;
  enhanced.originalError = error;
  enhanced.timestamp = new Date().toISOString();
  return enhanced;
}

class UltimateLiveService {
  constructor() {
    this.firestore = null;
    this.auth = null;
    this.initialized = false;
    this.cache = cacheManager.namespace('live', LIVE_CONFIG.CACHE_TTL);
    this.subscriptions = new Map();
    this._activeStreamListeners = new Map();
    this._commentListeners = new Map();
    this._viewerListeners = new Map();
    this._userLevelCache = new Map();

    // WebRTC signaling variables
    this.peerConnection = null;
    this.localStream = null;
    this.remoteStream = null;
    this.signalingUnsubscribe = null;
    this.candidateUnsubs = [];
  }

  _applyIceCandidates(changes, side) {
    for (const change of changes) {
      if (change.type !== 'added') continue;
      const pc = this.peerConnection;
      if (!pc) continue;
      const data = change.doc.data();
      Promise.resolve(pc.addIceCandidate(new RTCIceCandidate(data)))
        .catch((error) => logger.warn('[liveService] ICE candidate rejected', { side, error: error?.message }));
    }
  }

  _teardownSignaling() {
    if (this.signalingUnsubscribe) {
      try { this.signalingUnsubscribe(); } catch (e) {
        logger.warn('Live signaling unsubscribe failed', { error: e?.message });
      }
      this.signalingUnsubscribe = null;
    }
    for (const unsub of this.candidateUnsubs) {
      try { unsub(); } catch (e) {
        logger.warn('Live candidate unsubscribe failed', { error: e?.message });
      }
    }
    this.candidateUnsubs = [];
  }

  async initialize() {
    if (this.initialized && this.firestore) return this.firestore;

    try {
      this.firestore = await getFirestoreInstance();
      this.auth = await getAuthInstance();
      this.initialized = true;
      return this.firestore;
    } catch (error) {
      logger.error('❌ Live service initialization failed:', error);
      throw enhanceError(error, 'Failed to initialize live streaming service');
    }
  }

  async _ensureInitialized() {
    if (!this.initialized || !this.firestore) await this.initialize();
    return this.firestore;
  }

  _generateStreamId() {
    return `live_${Date.now()}_${secureRandom().toString(36).substr(2, 9)}`;
  }

  _getViewerLimit(level) {
    const limits = LIVE_CONFIG.VIEWER_LIMITS;
    const levels = Object.keys(limits).map(Number).sort((a, b) => a - b);
    
    for (const l of levels) {
      if (level >= l) continue;
      return limits[levels[levels.indexOf(l) - 1]] || 50;
    }
    
    return limits[levels[levels.length - 1]] || 1000;
  }

  async _getUserLevel(userId) {
    if (this._userLevelCache.has(userId)) {
      return this._userLevelCache.get(userId);
    }

    try {
      const { doc, getDoc } = await import('firebase/firestore');
      const userRef = doc(this.firestore, 'users', userId);
      const snap = await getDoc(userRef);

      // An unknown level is returned as null (never a fabricated Level 1); the
      // live gate below then denies, which is the safe direction.
      const raw = snap.exists() ? snap.data().level : null;
      const level = Number.isFinite(Number(raw)) && Number(raw) > 0 ? Number(raw) : null;
      this._userLevelCache.set(userId, level);
      return level;
    } catch {
      return null;
    }
  }

  getLiveConfig() {
    return {
      MIN_LEVEL_TO_START: LIVE_CONFIG.MIN_LEVEL_TO_START,
      VIEWER_LIMITS: LIVE_CONFIG.VIEWER_LIMITS,
      MAX_DURATION_HOURS: LIVE_CONFIG.MAX_DURATION_HOURS,
      COOLDOWN_MINUTES: LIVE_CONFIG.COOLDOWN_MINUTES,
      MAX_COMMENTS_PER_MINUTE: LIVE_CONFIG.MAX_COMMENTS_PER_MINUTE,
      GIFT_TYPES: LIVE_CONFIG.GIFT_TYPES,
      TIPS: LIVE_CONFIG.TIPS,
      CATEGORIES: LIVE_CONFIG.CATEGORIES,
    };
  }

  async canStartLive(userId) {
    try {
      await this._ensureInitialized();
      const userLevel = await this._getUserLevel(userId);
      
      if (userLevel == null) {
        return {
          canStart: false,
          reason: 'Unable to verify your account level right now.',
          userLevel: null,
          requiredLevel: LIVE_CONFIG.MIN_LEVEL_TO_START,
        };
      }

      if (userLevel < LIVE_CONFIG.MIN_LEVEL_TO_START) {
        return {
          canStart: false,
          reason: `You need to be at least Level ${LIVE_CONFIG.MIN_LEVEL_TO_START} to start a live stream. Current level: ${userLevel}`,
          userLevel,
          requiredLevel: LIVE_CONFIG.MIN_LEVEL_TO_START,
        };
      }

      const { collection, query, where, getDocs, limit } = await import('firebase/firestore');
      const streamsRef = collection(this.firestore, 'live_streams');
      const activeQuery = query(
        streamsRef,
        where('userId', '==', userId),
        where('status', '==', 'live'),
        limit(LIVE_CONFIG.MAX_STREAM_READ)
      );
      
      const snapshot = await getDocs(activeQuery);
      if (!snapshot.empty) {
        return {
          canStart: false,
          reason: 'You already have an active live stream.',
          userLevel,
          existingStreamId: snapshot.docs[0].id,
        };
      }

      const endedQuery = query(
        streamsRef,
        where('userId', '==', userId),
        where('status', '==', 'ended'),
        limit(LIVE_CONFIG.MAX_STREAM_READ)
      );
      
      const endedSnapshot = await getDocs(endedQuery);
      if (!endedSnapshot.empty) {
        const lastEnded = endedSnapshot.docs
          .map(doc => ({ id: doc.id, ...doc.data() }))
          .sort((a, b) => {
            const aTime = a.endTime?.toDate?.()?.getTime() || 0;
            const bTime = b.endTime?.toDate?.()?.getTime() || 0;
            return bTime - aTime;
          })[0];
        
        if (lastEnded?.endTime) {
          const cooldownMs = LIVE_CONFIG.COOLDOWN_MINUTES * 60 * 1000;
          const timeSinceEnd = Date.now() - (lastEnded.endTime.toDate?.()?.getTime() || 0);
          
          if (timeSinceEnd < cooldownMs) {
            const remainingMinutes = Math.ceil((cooldownMs - timeSinceEnd) / 60000);
            return {
              canStart: false,
              reason: `Please wait ${remainingMinutes} more minutes before starting another stream.`,
              userLevel,
              cooldownRemaining: remainingMinutes,
            };
          }
        }
      }

      return {
        canStart: true,
        reason: null,
        userLevel,
        viewerLimit: this._getViewerLimit(userLevel),
      };
    } catch (error) {
      logger.error('❌ Check can start live failed:', error);
      return {
        canStart: false,
        reason: 'Failed to check live stream eligibility.',
        userLevel: null,
      };
    }
  }

  /**
   * Initializes RTCPeerConnection with STUN servers and links to Firestore signaling rooms.
   */
  async createSignalRoom(streamId, isHost, onTrackCallback) {
    await this._ensureInitialized();
    const { doc, setDoc, onSnapshot, collection, addDoc } = await import('firebase/firestore');

    const configuration = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    };

    this.peerConnection = new RTCPeerConnection(configuration);

    // Host stream attachment
    if (isHost && this.localStream) {
      this.localStream.getTracks().forEach(track => {
        this.peerConnection.addTrack(track, this.localStream);
      });
    }

    this.peerConnection.ontrack = (event) => {
      if (onTrackCallback && event.streams[0]) {
        this.remoteStream = event.streams[0];
        onTrackCallback(this.remoteStream);
      }
    };

    const roomRef = doc(this.firestore, 'signaling_rooms', streamId);

    // Save ICE Candidates to Firestore
    this.peerConnection.onicecandidate = async (event) => {
      if (event.candidate) {
        const candidateCol = collection(roomRef, isHost ? 'hostCandidates' : 'clientCandidates');
        await addDoc(candidateCol, event.candidate.toJSON());
      }
    };

    if (isHost) {
      const offer = await this.peerConnection.createOffer();
      await this.peerConnection.setLocalDescription(offer);

      await setDoc(roomRef, {
        offer: {
          type: offer.type,
          sdp: offer.sdp
        }
      });

      // Listen for client answer
      this.signalingUnsubscribe = onSnapshot(roomRef, async (snapshot) => {
        const data = snapshot.data();
        if (data?.answer && !this.peerConnection.currentRemoteDescription) {
          const rtcAnswer = new RTCSessionDescription(data.answer);
          await this.peerConnection.setRemoteDescription(rtcAnswer);
        }
      }, (err) => logger.warn('[liveService] subscription error', err));

      // Listen for client ICE Candidates
      const clientCandidatesCol = collection(roomRef, 'clientCandidates');
      this.candidateUnsubs.push(onSnapshot(clientCandidatesCol, (snapshot) => {
        this._applyIceCandidates(snapshot.docChanges(), 'client');
      }, (err) => logger.warn('[liveService] subscription error', err)));

    } else {
      // Client connects to host offer
      const roomSnap = await doc(this.firestore, 'signaling_rooms', streamId);
      this.signalingUnsubscribe = onSnapshot(roomSnap, async (snapshot) => {
        const data = snapshot.data();
        if (data?.offer && !this.peerConnection.currentRemoteDescription) {
          await this.peerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
          const answer = await this.peerConnection.createAnswer();
          await this.peerConnection.setLocalDescription(answer);

          await setDoc(roomRef, { answer: { type: answer.type, sdp: answer.sdp } }, { merge: true });
        }
      }, (err) => logger.warn('[liveService] subscription error', err));

      // Listen for host ICE Candidates
      const hostCandidatesCol = collection(roomRef, 'hostCandidates');
      this.candidateUnsubs.push(onSnapshot(hostCandidatesCol, (snapshot) => {
        this._applyIceCandidates(snapshot.docChanges(), 'host');
      }, (err) => logger.warn('[liveService] subscription error', err)));
    }
  }

  async startLiveStream(userId, streamData) {
    try {
      await this._ensureInitialized();
      const canStart = await this.canStartLive(userId);
      if (!canStart.canStart) {
        throw new Error(canStart.reason);
      }

      const { doc, getDoc, setDoc, serverTimestamp } = await import('firebase/firestore');
      const streamId = this._generateStreamId();
      const streamRef = doc(this.firestore, 'live_streams', streamId);

      let userData = {};
      try {
        const userSnap = await getDoc(doc(this.firestore, 'users', userId));
        if (userSnap.exists()) userData = userSnap.data() || {};
      } catch (e) {
        logger.warn('[liveService] streamer profile lookup skipped on start', { error: e?.message });
      }

      const rawTitle = typeof streamData?.title === 'string' ? streamData.title.trim().slice(0, 120) : '';
      const rawDescription = typeof streamData?.description === 'string' ? streamData.description.trim().slice(0, 500) : '';
      const rawCategory = typeof streamData?.category === 'string' ? streamData.category.trim() : 'General';
      const category = LIVE_CONFIG.CATEGORIES.includes(rawCategory) ? rawCategory : 'General';
      const rawGoal = Number(streamData?.coinGoal);
      const coinGoal = Number.isFinite(rawGoal) && rawGoal > 0 ? Math.min(100000, Math.round(rawGoal)) : 0;

      const streamerName = pickDisplayName(
        [userData.displayName, userData.username, streamData?.streamerName],
        { fallback: null }
      );
      const streamerUsername = userData.username || null;
      const streamerAvatar = userData.photoURL || null;
      const streamerVerified = Boolean(userData.isVerified || userData.verified);

      const stream = {
        id: streamId,
        userId,
        streamerName,
        streamerUsername,
        streamerAvatar,
        streamerVerified,
        title: rawTitle || 'Live Stream',
        description: rawDescription,
        category,
        pinnedComment: null,
        status: 'live',
        startTime: serverTimestamp(),
        endTime: null,
        duration: 0,
        viewerCount: 0,
        maxViewers: canStart.viewerLimit || 50,
        stats: {
          // Only counters that a real writer maintains are seeded. `totalViewers`
          // is incremented by functions/live.js#onLiveViewerCreate, and tips/
          // gifts/coins by functions/monetization.js. A `peakViewers` seed was
          // never updated by any writer, so every read reported it as a measured
          // peak of 0 — an unwritten value presented as a measurement, removed.
          totalViewers: 0,
          totalTips: 0,
          totalGifts: 0,
          coinsEarned: 0,
        },
        monetization: {
          tipsEnabled: streamData?.tipsEnabled ?? true,
          giftsEnabled: streamData?.giftsEnabled ?? true,
          coinGoal,
          payPerView: false,
          price: 0,
        },
        visibility: ['public', 'followers', 'private'].includes(streamData?.visibility) ? streamData.visibility : 'public',
        isDeleted: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      
      await setDoc(streamRef, stream);
      this._userLevelCache.delete(userId);
      
      return {
        success: true,
        stream: {
          id: streamId,
          ...stream,
          startTime: new Date().toISOString(),
        },
      };
    } catch (error) {
      logger.error('❌ Start live stream failed:', error);
      throw enhanceError(error, 'Failed to start live stream');
    }
  }

  async updateLiveStreamSettings(streamId, userId, updates = {}) {
    try {
      await this._ensureInitialized();
      if (!streamId || !userId) throw new Error('streamId and userId are required.');
      const { doc, getDoc, updateDoc, serverTimestamp } = await import('firebase/firestore');

      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const snap = await getDoc(streamRef);
      if (!snap.exists()) throw new Error('Live stream not found');
      const current = snap.data();
      if (current.userId !== userId) throw new Error('Only the host can update stream settings');

      const patch = { updatedAt: serverTimestamp() };
      if (typeof updates.title === 'string' && updates.title.trim()) {
        patch.title = updates.title.trim().slice(0, 120);
      }
      if (typeof updates.description === 'string') {
        patch.description = updates.description.trim().slice(0, 500);
      }
      if (typeof updates.category === 'string' && LIVE_CONFIG.CATEGORIES.includes(updates.category)) {
        patch.category = updates.category;
      }
      if ('pinnedComment' in updates) {
        patch.pinnedComment = updates.pinnedComment
          ? {
              id: String(updates.pinnedComment.id || ''),
              userId: String(updates.pinnedComment.userId || ''),
              displayName: updates.pinnedComment.displayName || null,
              avatar: updates.pinnedComment.avatar || null,
              content: String(updates.pinnedComment.content || '').slice(0, 300),
              pinnedAt: new Date().toISOString(),
            }
          : null;
      }
      if (updates.monetization && typeof updates.monetization === 'object') {
        const prevM = current.monetization || {};
        const nextGoalRaw = updates.monetization.coinGoal;
        const nextGoal = nextGoalRaw === undefined
          ? (prevM.coinGoal || 0)
          : (Number.isFinite(Number(nextGoalRaw)) && Number(nextGoalRaw) > 0
              ? Math.min(100000, Math.round(Number(nextGoalRaw)))
              : 0);
        patch.monetization = {
          ...prevM,
          tipsEnabled: updates.monetization.tipsEnabled ?? prevM.tipsEnabled ?? true,
          giftsEnabled: updates.monetization.giftsEnabled ?? prevM.giftsEnabled ?? true,
          coinGoal: nextGoal,
        };
      }

      await updateDoc(streamRef, patch);
      this.cache.delete(`stream_${streamId}`);
      return { success: true, patch };
    } catch (error) {
      logger.error('Update live stream settings failed', { error: error?.message, streamId });
      throw enhanceError(error, 'Failed to update stream settings');
    }
  }

  async endLiveStream(streamId, userId) {
    try {
      await this._ensureInitialized();
      const { doc, updateDoc, getDoc, serverTimestamp } = await import('firebase/firestore');
      
      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const streamSnap = await getDoc(streamRef);
      
      if (!streamSnap.exists()) {
        throw new Error('Live stream not found');
      }
      
      const streamData = streamSnap.data();
      if (streamData.userId !== userId) {
        throw new Error('You can only end your own live stream');
      }
      
      if (streamData.status !== 'live') {
        throw new Error('Stream is not currently live');
      }
      
      const startTime = streamData.startTime?.toDate?.() || new Date();
      const endTime = new Date();
      const durationMs = endTime.getTime() - startTime.getTime();
      const durationMinutes = Math.floor(durationMs / 60000);
      
      await updateDoc(streamRef, {
        status: 'ended',
        endTime: serverTimestamp(),
        duration: durationMinutes,
        updatedAt: serverTimestamp(),
      });
      
      const viewerCount = await countersManager.get({ docPath: `live_streams/${streamId}`, field: 'viewerCount', fallback: streamData.viewerCount || 0 });
      // No writer maintains a peak-concurrent-viewer value, so do not report one.
      const coinsEarned = streamData.stats?.coinsEarned || 0;

      // Fire-and-forget: the local audit queue swallows its own write errors.
      void auditLogger.log('live.ended', { userId, meta: { streamId, duration: durationMinutes, coinsEarned } });

      // Clean up signaling peer
      if (this.peerConnection) {
        this.peerConnection.close();
        this.peerConnection = null;
      }
      this._teardownSignaling();
      
      return {
        success: true,
        stream: {
          id: streamId,
          status: 'ended',
          duration: durationMinutes,
          totalViewers: streamData.stats?.totalViewers || 0,
          coinsEarned,
          viewerCount,
        },
      };
    } catch (error) {
      logger.error('End live stream failed', { error: error.message, streamId, userId });
      throw enhanceError(error, 'Failed to end live stream');
    }
  }

  async getLiveStream(streamId, options = {}) {
    try {
      const viewerId = options?.viewerId || null;
      const cacheKey = `stream_${streamId}_${viewerId || 'anon'}`;
      if (!options?.forceFresh) {
        const cached = this.cache.get(cacheKey);
        if (cached) return cached;
      }

      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const snap = await getDoc(streamRef);
      
      if (!snap.exists() || snap.data().isDeleted) {
        return null;
      }
      
      const stream = {
        id: snap.id,
        ...snap.data(),
        startTime: snap.data().startTime?.toDate?.()?.toISOString(),
        endTime: snap.data().endTime?.toDate?.()?.toISOString(),
        createdAt: snap.data().createdAt?.toDate?.()?.toISOString(),
      };
      if (viewerId && stream.userId && stream.userId !== viewerId) {
        const hidden = await this._getHiddenAuthors(viewerId);
        if (hidden.has(stream.userId)) return null;
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const edge = await getSocialGraphService().getRelationship(viewerId, stream.userId);
        const visibility = stream.visibility || 'public';
        if (visibility === 'private') return null;
        if (visibility === 'followers' && !edge?.isFollowing) return null;
        const ownerSnap = await import('firebase/firestore')
          .then(({ doc, getDoc }) => getDoc(doc(this.firestore, 'users', stream.userId)))
          .catch(() => null);
        if (ownerSnap?.exists?.() && ownerSnap.data()?.isPrivate === true && !edge?.isFollowing) return null;
      }
      await countersManager.apply({ data: stream, docPath: `live_streams/${streamId}`, fields: ['viewerCount'], scope: 'top' });
      // `stats.totalViewers` is the cumulative distinct-viewer total, written by
      // the `onLiveViewerCreate` trigger (the stream doc is owner-write-only, so
      // a viewer's client cannot maintain it). Keep it at least the live count
      // so the number is never below "watching now" if the trigger lags.
      stream.stats = stream.stats || {};
      stream.stats.totalViewers = Math.max(stream.stats.totalViewers || 0, stream.viewerCount || 0);
      
      this.cache.set(cacheKey, stream, 2000);
      return stream;
    } catch (error) {
      logger.error('Get live stream failed', { error: error.message, streamId });
      throw enhanceError(error, 'Failed to get live stream');
    }
  }

  async getActiveLiveStreams(options = {}) {
    try {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      
      const streamsRef = collection(this.firestore, 'live_streams');
      // The list rule (live_streams) requires the QUERY to prove a public shape
      // — rules are not filters — so the discovery list must constrain
      // visibility/deletion or every non-owner list is denied (an empty
      // discovery screen).
      const fetchCap = Math.min(Number(options.limit) || 50, LIVE_CONFIG.MAX_STREAM_READ);
      const baseLiveConstraints = [
        where('status', '==', 'live'),
        where('isDeleted', '==', false),
        where('visibility', '==', 'public'),
      ];
      let snapshot;
      if (hasSparkIndexHint('live_active_order')) {
        snapshot = await getDocs(query(streamsRef, ...baseLiveConstraints, limit(fetchCap)));
      } else {
        try {
          snapshot = await getDocs(query(
            streamsRef,
            ...baseLiveConstraints,
            orderBy('startTime', 'desc'),
            limit(fetchCap)
          ));
        } catch (err) {
          if (!isMissingIndexError(err)) throw err;
          markSparkIndexMissing('live_active_order');
          snapshot = await getDocs(query(streamsRef, ...baseLiveConstraints, limit(fetchCap)));
        }
      }
      let streams = sortDocsByTimestampDesc(snapshot.docs, 'startTime').map(doc => ({
        id: doc.id,
        ...doc.data(),
        startTime: doc.data().startTime?.toDate?.()?.toISOString(),
      }));
      // `viewerCount` on the stream doc is a seeded owner-writable field; the
      // live number is the sharded counter. Overlay it before rendering the
      // discovery cards, or every card reads a fabricated 0.
      await countersManager.applyAll({
        items: streams,
        collection: 'live_streams',
        fields: ['viewerCount'],
        scope: 'top',
        maxSyncItems: 10,
        skipDeferred: true,
      });
      // A blocked/blocked-by/muted host's stream must not surface in the
      // discovery list (same rule as the video feed and the other discovery
      // surfaces). Only applied when a viewer is supplied.
      if (options.viewerId) {
        const hidden = await this._getHiddenAuthors(options.viewerId);
        if (hidden.size > 0) streams = streams.filter((s) => !hidden.has(s.userId));
      }
      // A private author's stream is follower-only even if the document says
      // public (legacy rows / an owner changing privacy after going live).
      const hostIds = [...new Set(streams.map((s) => s.userId).filter(Boolean))];
      if (hostIds.length > 0) {
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const graph = getSocialGraphService();
        const [profiles, edges] = await Promise.all([
          graph.hydrateProfiles(hostIds).catch(() => []),
          options.viewerId ? graph.getEdgeSet(options.viewerId, hostIds).catch(() => new Map()) : Promise.resolve(new Map()),
        ]);
        const profileById = new Map(
          (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
        );
        streams = streams.filter((s) => {
          const profile = profileById.get(s.userId);
          if (!profile || profile.isPrivate !== true) return true;
          return Boolean(edges?.get?.(s.userId)?.isFollowing);
        });
      }
      // Batch-hydrate host profile metadata for streams missing denormalized host identity.
      const missingHostIds = Array.from(new Set(
        streams.filter((s) => s.userId && (!s.streamerName || !s.streamerAvatar)).map((s) => s.userId)
      ));
      if (missingHostIds.length > 0) {
        try {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const profiles = await getSocialGraphService().hydrateProfiles(missingHostIds);
          const profileById = new Map(
            (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
          );
          streams = streams.map((s) => {
            const p = profileById.get(s.userId);
            if (!p) return s;
            return {
              ...s,
              streamerName: pickDisplayName([s.streamerName, p.displayName, p.username], { fallback: null }),
              streamerUsername: s.streamerUsername || p.username || null,
              streamerAvatar: s.streamerAvatar || p.photoURL || null,
              streamerVerified: Boolean(s.streamerVerified || p.isVerified),
            };
          });
        } catch (error) { logIgnored('src/services/liveService.js:704')(error);
          /* non-fatal: cards still render uid fallback if hydration fails */
        }
      }
      return streams;
    } catch (error) {
      logger.error('❌ Get active live streams failed:', error);
      throw enhanceError(error, 'Failed to load active live streams.');
    }
  }

  async getLiveHistory(userId, options = {}) {
    try {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
      
      const streamsRef = collection(this.firestore, 'live_streams');
      const histCap = Math.min(Number(options.limit) || 50, LIVE_CONFIG.MAX_STREAM_READ);
      const baseHistConstraints = [
        where('userId', '==', userId),
        where('isDeleted', '==', false),
      ];
      if (options.status) {
        baseHistConstraints.push(where('status', '==', options.status));
      }
      let snapshot;
      if (hasSparkIndexHint('live_history_order')) {
        snapshot = await getDocs(query(streamsRef, ...baseHistConstraints, limit(histCap)));
      } else {
        try {
          snapshot = await getDocs(query(streamsRef, ...baseHistConstraints, orderBy('createdAt', 'desc'), limit(histCap)));
        } catch (err) {
          if (!isMissingIndexError(err)) throw err;
          markSparkIndexMissing('live_history_order');
          snapshot = await getDocs(query(streamsRef, ...baseHistConstraints, limit(histCap)));
        }
      }
      return sortDocsByTimestampDesc(snapshot.docs).map(doc => ({
        id: doc.id,
        ...doc.data(),
        startTime: doc.data().startTime?.toDate?.()?.toISOString(),
        endTime: doc.data().endTime?.toDate?.()?.toISOString(),
        createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
      }));
    } catch (error) {
      logger.error('❌ Get live history failed:', error);
      return [];
    }
  }

  async joinLiveStream(streamId, viewerId) {
    try {
      await this._ensureInitialized();
      const { doc, getDoc, serverTimestamp, runTransaction } = await import('firebase/firestore');

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await offlineQueue.enqueue({
          type: 'live.join',
          payload: { streamId, viewerId },
          ownerUid: viewerId,
          idempotencyKey: `live.join:${streamId}:${viewerId}`,
        });
        return { success: true, offlineQueued: true };
      }
      
      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const streamSnap = await getDoc(streamRef);
      
      if (!streamSnap.exists() || streamSnap.data().status !== 'live') {
        throw new Error('Stream is not available');
      }
      const hostId = streamSnap.data().userId;
      if (viewerId && hostId && hostId !== viewerId) {
        const hidden = await this._getHiddenAuthors(viewerId);
        if (hidden.has(hostId)) throw new Error('Stream is not available');
        const { getSocialGraphService } = await import('./socialGraphService.js');
        const edge = await getSocialGraphService().getRelationship(viewerId, hostId);
        const visibility = streamSnap.data().visibility || 'public';
        if (visibility === 'private') throw new Error('Stream is not available');
        if (visibility === 'followers' && !edge?.isFollowing) throw new Error('Stream is not available');
        const ownerSnap = await import('firebase/firestore')
          .then(({ doc, getDoc }) => getDoc(doc(this.firestore, 'users', hostId)))
          .catch(() => null);
        if (ownerSnap?.exists?.() && ownerSnap.data()?.isPrivate === true && !edge?.isFollowing) {
          throw new Error('Stream is not available');
        }
      }

      const viewerRef = doc(this.firestore, 'live_viewers', `${streamId}_${viewerId}`);
      
      await runTransaction(this.firestore, async (transaction) => {
        const viewerSnap = await transaction.get(viewerRef);
        // Rejoining an already-active viewer (StrictMode remount, reconnect,
        // screen retry) must not increment the count a second time — the row
        // only becomes countable again after a leave wrote `leftAt`.
        const alreadyWatching = viewerSnap.exists() && !viewerSnap.data().leftAt;
        if (alreadyWatching) return;
        
        if (viewerSnap.exists()) {
          transaction.update(viewerRef, {
            leftAt: null,
            joinedAt: serverTimestamp(),
          });
        } else {
          transaction.set(viewerRef, {
            userId: viewerId,
            streamId,
            joinedAt: serverTimestamp(),
            leftAt: null,
            watchDuration: 0,
            interactions: {
              comments: 0,
              gifts: 0,
              tips: 0,
            },
          });
        }
        
        await countersManager.incrementInTransaction(transaction, { docPath: `live_streams/${streamId}`, field: 'viewerCount' });
      });
      countersManager.invalidate({ docPath: `live_streams/${streamId}`, field: 'viewerCount' });
      
      return { success: true };
    } catch (error) {
      logger.error('Join live stream failed', { error: error.message, streamId, viewerId });
      throw enhanceError(error, 'Failed to join live stream');
    }
  }

  async leaveLiveStream(streamId, viewerId) {
    try {
      await this._ensureInitialized();
      const { doc, serverTimestamp, runTransaction } = await import('firebase/firestore');

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        await offlineQueue.enqueue({
          type: 'live.leave',
          payload: { streamId, viewerId },
          ownerUid: viewerId,
          idempotencyKey: `live.leave:${streamId}:${viewerId}`,
        });
        return { success: true, offlineQueued: true };
      }
      
      let watchedMinutes = 0;
      const viewerRef = doc(this.firestore, 'live_viewers', `${streamId}_${viewerId}`);

      // The viewer record and the sharded `viewerCount` are the viewer's to
      // write. The parent `live_streams` doc is owner-write-only, so the old
      // stream-doc update here (and in join) was denied for
      // every non-owner — which failed the WHOLE join/leave transaction, so a
      // viewer was never counted. `stats.totalViewers` is now derived from the
      // sharded `viewerCount` on read instead.
      await runTransaction(this.firestore, async (transaction) => {
        const viewerSnap = await transaction.get(viewerRef);

        if (viewerSnap.exists()) {
          const viewerData = viewerSnap.data();
          // A second leave (effect cleanup + explicit leave, retry) must not
          // decrement the counter again or double-count watch minutes.
          if (viewerData.leftAt) return;
          const joinedAt = viewerData.joinedAt?.toDate?.() || new Date();
          const watchDuration = Math.floor((Date.now() - joinedAt.getTime()) / 60000);
          watchedMinutes = watchDuration;

          transaction.update(viewerRef, {
            leftAt: serverTimestamp(),
            watchDuration: (viewerData.watchDuration || 0) + watchDuration,
          });

          await countersManager.incrementInTransaction(transaction, { docPath: `live_streams/${streamId}`, field: 'viewerCount', amount: -1 });
        }
      });
      countersManager.invalidate({ docPath: `live_streams/${streamId}`, field: 'viewerCount' });

      // Watching a live stream grants live_minute XP, one unit per real minute
      // watched (best-effort; the viewer has already left). The action's daily
      // cap bounds a long stream; `source` makes the award idempotent per
      // viewer+stream.
      if (watchedMinutes > 0) {
        try {
          const { levelSystemService } = await import('./levelSystemService.js');
          levelSystemService
            .awardExperience({ userId: viewerId, action: 'live_minute', count: Math.min(watchedMinutes, 100), source: `${streamId}_${viewerId}` })
            .catch((err) => logger.warn('live_minute XP award failed', { viewerId, error: err?.message }));
        } catch (e) {
          logger.warn('live_minute XP award failed', { viewerId, error: e?.message });
        }
      }
    } catch (error) {
      logger.debug('Leave live stream failed', { error: error.message, streamId, viewerId });
    }
  }

  async getLiveViewers(streamId, options = {}) {
    try {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit, startAfter, getDocs } = await import('firebase/firestore');
      
      const viewersRef = collection(this.firestore, 'live_viewers');
      let q = query(
        viewersRef,
        where('streamId', '==', streamId),
        where('leftAt', '==', null)
      );
      
      q = query(q, orderBy('joinedAt', 'desc'));
      const pageSize = options.limit || 50;
      q = query(q, limit(pageSize));
      
      if (options.cursor) {
        const { doc: fDoc, getDoc } = await import('firebase/firestore');
        const cursorRef = fDoc(this.firestore, 'live_viewers', options.cursor);
        const cursorSnap = await getDoc(cursorRef);
        if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
      }
      
      const snapshot = await getDocs(q);
      // A blocked/muted viewer must not appear in the audience list (the same
      // hidden-author set every other content surface filters on). `hasMore`
      // stays computed from the raw page so a filtered page does not stop the
      // cursor early.
      const viewerId = options.viewerId
        || (typeof window !== 'undefined' ? window._arvdoul_auth?.currentUser?.uid : null);
      const { getSocialGraphService } = await import('./socialGraphService.js');
      const hiddenAuthors = await getSocialGraphService().getHiddenAuthorIds(viewerId);
      let viewers = snapshot.docs
        .filter((doc) => !hiddenAuthors.has(doc.data().userId))
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
          joinedAt: doc.data().joinedAt?.toDate?.()?.toISOString(),
        }));
      if (options.hydrate !== false && viewers.length > 0) {
        try {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          const profiles = await getSocialGraphService().hydrateProfiles(viewers.map((v) => v.userId));
          const profileById = new Map(
            (Array.isArray(profiles) ? profiles : []).map((p) => [p?.id || p?.uid, p])
          );
          viewers = viewers.map((v) => {
            const p = profileById.get(v.userId);
            if (!p) return v;
            return {
              ...v,
              displayName: pickDisplayName([p.displayName, p.username], { fallback: null }),
              username: p.username || null,
              avatar: p.photoURL || null,
              isVerified: Boolean(p.isVerified),
            };
          });
        } catch (error) { logIgnored('src/services/liveService.js:929')(error);
          /* fail open on roster hydration */
        }
      }
      const hasMore = snapshot.docs.length === pageSize;
      viewers.nextCursor = hasMore && snapshot.docs.length ? snapshot.docs[snapshot.docs.length - 1].id : null;
      viewers.hasMore = hasMore;
      return viewers;
    } catch (error) {
      logger.error('Get live viewers failed', { error: error.message, streamId });
      return [];
    }
  }

  async sendLiveComment(streamId, userId, comment) {
    try {
      await this._ensureInitialized();
      const { collection, addDoc, serverTimestamp, doc, getDoc } = await import('firebase/firestore');
      
      const userRef = doc(this.firestore, 'users', userId);
      const userSnap = await getDoc(userRef);
      const userData = userSnap.exists() ? userSnap.data() : {};
      
      const commentData = {
        streamId,
        userId,
        // Never fabricate an identity: an unresolved author stays null (the
        // render site resolves a real uid prefix), not a fake "Anonymous".
        displayName: pickDisplayName([userData.displayName, userData.username], { fallback: null }),
        avatar: userData.photoURL || null,
        content: String(comment || '').trim().slice(0, 500),
        createdAt: serverTimestamp(),
        isPinned: false,
        isDeleted: false,
      };
      
      const commentsRef = collection(this.firestore, 'live_comments');
      const docRef = await addDoc(commentsRef, commentData);
      
      return {
        id: docRef.id,
        ...commentData,
        createdAt: new Date().toISOString(),
      };
    } catch (error) {
      logger.error('❌ Send live comment failed:', error);
      throw enhanceError(error, 'Failed to send comment');
    }
  }

  async deleteLiveComment(streamId, commentId, userId) {
    try {
      await this._ensureInitialized();
      const { doc, deleteDoc } = await import('firebase/firestore');
      if (!streamId || !commentId || !userId) throw new Error('streamId, commentId and userId are required');
      await deleteDoc(doc(this.firestore, 'live_comments', commentId));
      return { success: true, commentId };
    } catch (error) {
      logger.error('Delete live comment failed', { error: error.message, streamId, commentId });
      throw enhanceError(error, 'Failed to delete comment');
    }
  }

  /**
   * Authors whose live comments must not surface for the viewer: blocked,
   * blocked-by and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds live content rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async getLiveComments(streamId, options = {}) {
    try {
      await this._ensureInitialized();
      const { collection, query, where, orderBy, limit, startAfter, getDocs } = await import('firebase/firestore');
      const hiddenAuthors = await this._getHiddenAuthors(options.viewerId);
      const commentsRef = collection(this.firestore, 'live_comments');
      let q = query(
        commentsRef,
        where('streamId', '==', streamId),
        where('isDeleted', '==', false)
      );
      
      q = query(q, orderBy('createdAt', 'desc'));
      const pageSize = options.limit || LIVE_CONFIG.COMMENTS_LIMIT;
      q = query(q, limit(pageSize));
      
      if (options.cursor) {
        const { doc: fDoc, getDoc } = await import('firebase/firestore');
        const cursorRef = fDoc(this.firestore, 'live_comments', options.cursor);
        const cursorSnap = await getDoc(cursorRef);
        if (cursorSnap.exists()) q = query(q, startAfter(cursorSnap));
      }
      
      const snapshot = await getDocs(q);
      const comments = snapshot.docs
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
          createdAt: doc.data().createdAt?.toDate?.()?.toISOString(),
        }))
        .filter(c => !hiddenAuthors.has(c.userId))
        .reverse();
      const hasMore = snapshot.docs.length === pageSize;
      comments.nextCursor = hasMore && snapshot.docs.length ? snapshot.docs[snapshot.docs.length - 1].id : null;
      comments.hasMore = hasMore;
      return comments;
    } catch (error) {
      logger.error('Get live comments failed', { error: error.message, streamId });
      return [];
    }
  }

  async sendLiveGift(streamId, senderId, recipientId, giftType) {
    try {
      await this._ensureInitialized();

      const giftConfig = LIVE_CONFIG.GIFT_TYPES.find(g => g.id === giftType);
      if (!giftConfig) {
        throw new Error('Invalid gift type');
      }

      const rl = rateLimiter.checkAndHit(`live:gift:${senderId}`, { max: 30, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many gifts. Please slow down.'), { code: 5001, defaultMessage: 'Too many gifts. Please slow down.' });
      }
      const idemKey = idempotencyStore.generate('live_gift', [streamId, senderId, giftType]);
      if (!idempotencyStore.checkAndRecord(idemKey, 30000)) {
        return { success: true, duplicate: true };
      }

      // Server-authoritative: the callable validates the stream, prices the
      // gift from GIFT_VALUES, and debits the sender + credits the streamer in
      // one transaction. The previous client path debited the sender and then
      // wrote a `live_gifts` row the rules deny, so the coins were destroyed
      // and the streamer was never paid.
      const result = await callFunction(FUNCTIONS.SEND_LIVE_GIFT, { streamId, giftType, idempotencyKey: idemKey });

      this.cache.delete(`stream_${streamId}`);
      try {
        const { getMonetizationService } = await import('./monetizationService.js');
        getMonetizationService()?.invalidateBalanceCache?.(senderId);
      } catch (error) { logIgnored('src/services/liveService.js:1074')(error); /* non-fatal */ }

      auditLogger.log('monetization.live_gift', {
        userId: senderId,
        meta: { streamId, recipientId, giftType, coinValue: giftConfig.coinValue },
      });

      return {
        success: true,
        newBalance: result?.newBalance ?? null,
        gift: {
          id: result?.giftId || null,
          streamId,
          senderId,
          recipientId,
          giftType,
          coinValue: result?.coinValue ?? giftConfig.coinValue,
          createdAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      if (error?.errorCode) throw error;
      logger.error('Send live gift failed', { error: error.message, streamId, senderId });
      throw enhanceError(error, 'Failed to send gift');
    }
  }

  async sendLiveTip(streamId, senderId, amount) {
    try {
      await this._ensureInitialized();
      const numericAmount = Math.round(Number(amount));
      if (!Number.isFinite(numericAmount) || numericAmount < LIVE_CONFIG.TIPS.MIN || numericAmount > LIVE_CONFIG.TIPS.MAX) {
        throw new Error(`Tip amount must be between ${LIVE_CONFIG.TIPS.MIN} and ${LIVE_CONFIG.TIPS.MAX} coins`);
      }

      const rl = rateLimiter.checkAndHit(`live:tip:${senderId}`, { max: 10, windowMs: 60000 });
      if (!rl.allowed) {
        throw errorHandler.enhance(new Error('Too many tips. Please slow down.'), { code: 5001, defaultMessage: 'Too many tips. Please slow down.' });
      }
      const idemKey = idempotencyStore.generate('live_tip', [streamId, senderId, String(numericAmount)]);
      if (!idempotencyStore.checkAndRecord(idemKey, 15000)) {
        return { success: true, duplicate: true };
      }

      // Server-authoritative transfer: the callable resolves the streamer,
      // debits the sender and credits the streamer in one transaction. The
      // previous client path debited the sender and wrote an unreadable
      // `live_tips` row, so the coins vanished.
      const result = await callFunction(FUNCTIONS.SEND_LIVE_TIP, { streamId, amount: numericAmount, idempotencyKey: idemKey });

      this.cache.delete(`stream_${streamId}`);
      try {
        const { getMonetizationService } = await import('./monetizationService.js');
        getMonetizationService()?.invalidateBalanceCache?.(senderId);
      } catch (error) { logIgnored('src/services/liveService.js:1128')(error); /* non-fatal */ }

      return {
        success: true,
        newBalance: result?.newBalance ?? null,
        tip: {
          id: result?.tipId || null,
          streamId,
          senderId,
          recipientId: result?.recipientId,
          amount: numericAmount,
          createdAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      logger.error('\u274c Send live tip failed:', error);
      throw enhanceError(error, 'Failed to send tip');
    }
  }


  async getLiveEarnings(streamId, userId) {
    try {
      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      
      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const snap = await getDoc(streamRef);
      
      if (!snap.exists()) {
        throw new Error('Stream not found');
      }
      
      const data = snap.data();
      if (data.userId !== userId) {
        throw new Error('You can only view your own earnings');
      }
      
      const viewerCount = await countersManager.get({
        docPath: `live_streams/${streamId}`,
        field: 'viewerCount',
        fallback: data.viewerCount || 0,
      });
      return {
        streamId,
        totalGifts: data.stats?.totalGifts || 0,
        totalTips: data.stats?.totalTips || 0,
        coinsEarned: data.stats?.coinsEarned || 0,
        coinGoal: data.monetization?.coinGoal || 0,
        viewerCount,
        duration: data.duration || 0,
      };
    } catch (error) {
      logger.error('❌ Get live earnings failed:', error);
      throw enhanceError(error, 'Failed to get earnings');
    }
  }

  async getLiveAnalytics(streamId) {
    try {
      await this._ensureInitialized();
      const { doc, getDoc } = await import('firebase/firestore');
      
      const streamRef = doc(this.firestore, 'live_streams', streamId);
      const snap = await getDoc(streamRef);
      
      if (!snap.exists()) {
        return null;
      }
      
      const data = snap.data();
      const viewerCount = await countersManager.get({
        docPath: `live_streams/${streamId}`,
        field: 'viewerCount',
        fallback: data.viewerCount || 0,
      });
      return {
        streamId,
        status: data.status,
        duration: data.duration || 0,
        viewerCount,
        totalViewers: Math.max(data.stats?.totalViewers || 0, viewerCount),
        totalGifts: data.stats?.totalGifts || 0,
        totalTips: data.stats?.totalTips || 0,
        coinsEarned: data.stats?.coinsEarned || 0,
        monetization: data.monetization,
      };
    } catch (error) {
      logger.error('❌ Get live analytics failed:', error);
      return null;
    }
  }

  /**
   * Aggregate stats for the creator's own ended streams. A failed read must
   * surface as an error — returning zeroed totals would render "0 streams,
   * 0 coins" as a measurement (fabricated data).
   */
  async getUserLiveAnalytics(userId, days = 30) {
    if (!userId) return null;
    await this._ensureInitialized();
    const { collection, query, where, getDocs, limit } = await import('firebase/firestore');

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const q = query(
      collection(this.firestore, 'live_streams'),
      where('userId', '==', userId),
      where('status', '==', 'ended'),
      where('createdAt', '>=', startDate),
      limit(LIVE_CONFIG.MAX_STREAM_READ)
    );

    const snapshot = await getDocs(q);
    const streams = snapshot.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((s) => s.isDeleted !== true);

    const totalStreams = streams.length;
    const totalViewers = streams.reduce((sum, s) => sum + (Number(s.stats?.totalViewers) || 0), 0);
    const totalCoins = streams.reduce((sum, s) => sum + (Number(s.stats?.coinsEarned) || 0), 0);
    const totalDuration = streams.reduce((sum, s) => sum + (Number(s.duration) || 0), 0);
    const totalGifts = streams.reduce((sum, s) => sum + (Number(s.stats?.totalGifts) || 0), 0);
    const totalTips = streams.reduce((sum, s) => sum + (Number(s.stats?.totalTips) || 0), 0);

    return {
      userId,
      period: `${days} days`,
      totalStreams,
      totalViewers,
      totalCoins,
      totalDuration,
      totalGifts,
      totalTips,
      averageViewers: totalStreams > 0 ? Math.round(totalViewers / totalStreams) : 0,
      averageCoins: totalStreams > 0 ? Math.round(totalCoins / totalStreams) : 0,
      averageDuration: totalStreams > 0 ? Math.round(totalDuration / totalStreams) : 0,
    };
  }

  clearCache(streamId = null) {
    if (streamId) {
      this.cache.delete(`stream_${streamId}`);
    } else {
      this.cache.clear();
    }
    this._userLevelCache.clear();
  }

  destroy() {
    for (const [key, unsub] of this._activeStreamListeners) {
      try { unsub(); } catch (e) {
        logger.warn('Live stream listener unsubscribe failed', { key, error: e?.message });
      }
    }
    for (const [key, unsub] of this._commentListeners) {
      try { unsub(); } catch (e) {
        logger.warn('Live comment listener unsubscribe failed', { key, error: e?.message });
      }
    }
    for (const [key, unsub] of this._viewerListeners) {
      try { unsub(); } catch (e) {
        logger.warn('Live viewer listener unsubscribe failed', { key, error: e?.message });
      }
    }
    
    this._activeStreamListeners.clear();
    this._commentListeners.clear();
    this._viewerListeners.clear();
    
    this.cache.clear();
    this._userLevelCache.clear();
    
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this._teardownSignaling();

    this.initialized = false;
    this.firestore = null;
    this.auth = null;
  }
}

let serviceInstance = null;

export function getLiveService() {
  if (!serviceInstance) {
    serviceInstance = new UltimateLiveService();
  }
  return serviceInstance;
}

// Named exports for convenience
export const getLiveConfig = () => getLiveService().getLiveConfig();
export const canStartLive = (userId) => getLiveService().canStartLive(userId);
export const startLiveStream = (userId, streamData) => getLiveService().startLiveStream(userId, streamData);
export const updateLiveStreamSettings = (streamId, userId, updates) => getLiveService().updateLiveStreamSettings(streamId, userId, updates);
export const endLiveStream = (streamId, userId) => getLiveService().endLiveStream(streamId, userId);
export const getLiveStream = (streamId) => getLiveService().getLiveStream(streamId);
export const getActiveLiveStreams = (options) => getLiveService().getActiveLiveStreams(options);
export const getLiveHistory = (userId, options) => getLiveService().getLiveHistory(userId, options);
export const joinLiveStream = (streamId, viewerId) => getLiveService().joinLiveStream(streamId, viewerId);
export const leaveLiveStream = (streamId, viewerId) => getLiveService().leaveLiveStream(streamId, viewerId);
export const getLiveViewers = (streamId, options) => getLiveService().getLiveViewers(streamId, options);
export const sendLiveComment = (streamId, userId, comment) => getLiveService().sendLiveComment(streamId, userId, comment);
export const getLiveComments = (streamId, options) => getLiveService().getLiveComments(streamId, options);
export const sendLiveGift = (streamId, senderId, recipientId, giftType) => getLiveService().sendLiveGift(streamId, senderId, recipientId, giftType);
export const sendLiveTip = (streamId, senderId, amount) => getLiveService().sendLiveTip(streamId, senderId, amount);
export const deleteLiveComment = (streamId, commentId, userId) => getLiveService().deleteLiveComment(streamId, commentId, userId);
export const getLiveEarnings = (streamId, userId) => getLiveService().getLiveEarnings(streamId, userId);
export const getLiveAnalytics = (streamId) => getLiveService().getLiveAnalytics(streamId);
export const getUserLiveAnalytics = (userId, days) => getLiveService().getUserLiveAnalytics(userId, days);
export const clearLiveCache = (streamId) => getLiveService().clearCache(streamId);

export default getLiveService;
