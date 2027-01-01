// src/services/callService.js
//
// Owns the `calls/{callId}` Firestore signaling channel for 1:1 WebRTC calls.
// Screens must not touch `calls` directly: the deployed rules require every call
// document to carry a `participants` array (uid in participants), so writing
// only `callerId`/`calleeId` is denied by rules and the call can never connect.
// Keeping the shape here means one place to keep it compatible with
// firestore.rules.
// WebRTC itself (RTCPeerConnection, getUserMedia) stays in the screen: it is
// browser-only and has no server counterpart. This service owns only the data
// plane (who the peer is, the call doc, and the ICE candidate subcollection).

import { logger } from '../utils/Logger.js';
import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { pickDisplayName } from './profileReadModel.js';
import { callFunction, FUNCTIONS, isCallableUnavailableError } from './callableService.js';
import { CALL_STATES, CALL_TERMINAL_STATES } from '../config/messagingContracts.js';


const CALL_STATUS = {
  INITIATED: 'initiated',
  RINGING: 'ringing',
  ACCEPTED: 'accepted',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  ACTIVE: 'active',
  RECONNECTING: 'reconnecting',
  ENDED: 'ended',
  REJECTED: 'rejected',
  MISSED: 'missed',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  TIMED_OUT: 'timed_out',
};

const DEFAULT_STUN_ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

function serializeSessionDescription(sdp) {
  if (!sdp) return null;
  if (typeof sdp.toJSON === 'function') {
    const json = sdp.toJSON();
    return { type: json?.type || sdp.type || 'offer', sdp: String(json?.sdp || sdp.sdp || '') };
  }
  return {
    type: sdp.type || 'offer',
    sdp: String(sdp.sdp || ''),
  };
}

function serializeIceCandidate(candidate) {
  if (!candidate) return null;
  if (typeof candidate.toJSON === 'function') {
    const json = candidate.toJSON();
    const out = { candidate: String(json?.candidate || '') };
    if (json?.sdpMid !== undefined && json?.sdpMid !== null) out.sdpMid = json.sdpMid;
    if (json?.sdpMLineIndex !== undefined && json?.sdpMLineIndex !== null) out.sdpMLineIndex = json.sdpMLineIndex;
    if (json?.usernameFragment !== undefined && json?.usernameFragment !== null) out.usernameFragment = json.usernameFragment;
    return out;
  }
  const out = { candidate: String(candidate.candidate || '') };
  if (candidate.sdpMid !== undefined && candidate.sdpMid !== null) out.sdpMid = candidate.sdpMid;
  if (candidate.sdpMLineIndex !== undefined && candidate.sdpMLineIndex !== null) out.sdpMLineIndex = candidate.sdpMLineIndex;
  if (candidate.usernameFragment !== undefined && candidate.usernameFragment !== null) out.usernameFragment = candidate.usernameFragment;
  return out;
}

class CallService {
  async _firestore() {
    const { getFirestoreInstance } = await import('../firebase/firebase.js');
    return getFirestoreInstance();
  }

  async _fs() {
    return import('firebase/firestore');
  }

  /**
   * Resolve the other participant of a 1:1 conversation and their profile.
   * @returns {Promise<{conversationId: string, participants: string[], peerId: string, peer: {id:string,name:string,avatar:string|null}}>}
   */
  async resolveCall(conversationId, selfUid) {
    const db = await this._firestore();
    const { doc, getDoc } = await this._fs();
    const convSnap = await getDoc(doc(db, 'conversations', conversationId));
    if (!convSnap.exists()) throw new Error('Conversation not found');
    const participants = convSnap.data().participants || [];
    const peerId = participants.find((p) => p !== selfUid);
    if (!peerId) throw new Error('No peer in conversation');

    // An unresolved peer keeps an honest uid-prefix label; never a generic 'User'.
    let peer = { id: peerId, name: `user ${peerId.slice(0, 6)}`, avatar: null };
    try {
      const { getUserService } = await import('./userService.js');
      const profile = await getUserService().getUserProfile(peerId);
      if (profile) {
        peer = {
          id: peerId,
          name: pickDisplayName([profile.displayName, profile.username], { fallback: `user ${peerId.slice(0, 6)}` }),
          avatar: profile.photoURL || null,
        };
      }
    } catch (e) {
      logger.warn('[callService] peer profile unavailable', { error: e?.message });
    }
    return { conversationId, participants, peerId, peer };
  }

  /**
   * Join an existing server-created signaling document.
   *  - absent  -> throw; only `initiateCall` may create a call
   *  - terminal -> throw; a new call must go through `initiateCall`
   * @returns {Promise<string>} callId
   */
  async ensureCall({ callId: explicitCallId = null, selfUid = null }) {
    if (!explicitCallId) {
      throw new Error('This call no longer exists. Start a new call.');
    }
    const db = await this._firestore();
    const { doc, getDoc } = await this._fs();
    const snap = await getDoc(doc(db, 'calls', explicitCallId));
    if (!snap.exists()) {
      throw new Error('This call no longer exists. Start a new call.');
    }
    const data = snap.data() || {};
    if (CALL_TERMINAL_STATES.has(data.status)) {
      throw new Error('This call has already ended. Start a new call.');
    }
    if (selfUid) {
      const participants = Array.isArray(data.participants) ? data.participants : [];
      if (!participants.includes(selfUid)) {
        throw new Error('You are not a participant in this call.');
      }
      const callees = Array.isArray(data.calleeIds)
        ? data.calleeIds
        : (data.calleeId ? [data.calleeId] : []);
      if (data.callerId !== selfUid && callees.length > 0 && !callees.includes(selfUid)) {
        throw new Error('This call is not addressed to you.');
      }
      // `acceptedBy` is seeded with the caller, so only other acceptors count.
      const acceptedBy = Array.isArray(data.acceptedBy) ? data.acceptedBy : [];
      const otherAccepted = acceptedBy.filter((id) => id !== data.callerId);
      if (!data.isGroup && callees.length === 1 && data.callerId !== selfUid
        && otherAccepted.length > 0 && !otherAccepted.includes(selfUid)) {
        throw new Error('This call was already answered elsewhere.');
      }
      const expiresAtMs = typeof data.expiresAt?.toMillis === 'function'
        ? data.expiresAt.toMillis()
        : (typeof data.expiresAt?.seconds === 'number' ? data.expiresAt.seconds * 1000 : null);
      if (data.status === CALL_STATUS.RINGING && expiresAtMs && expiresAtMs < Date.now()) {
        throw new Error('This call has expired. Start a new call.');
      }
    }
    return explicitCallId;
  }

  /**
   * Watch for ringing calls addressed to this uid. Returns a stop function.
   *
   * One bounded `onSnapshot` is the primary path: a ring must appear instantly,
   * not on the next poll tick. The listener is scoped to the signed-in user's
   * `participants array-contains` query and carries an error callback that
   * falls back to a bounded `getDocs` poll if rules/transport deny it. The
   * caller never matches (calleeId is the peer, not self), so only the callee
   * rings.
   */
  async watchIncomingCalls(selfUid, onRing, { intervalMs = 4000, onClear = null } = {}) {
    const db = await this._firestore();
    const { collection, query, where, limit, getDocs, onSnapshot } = await this._fs();
    let stopped = false;
    let seen = new Set();
    let inFlightTick = null;
    let lastTickAt = 0;
    let hiddenCache = { ids: null, ts: 0 };

    const toEpochMs = (val) => {
      if (!val) return null;
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val.toMillis === 'function') return val.toMillis();
      if (typeof val.seconds === 'number') return val.seconds * 1000;
      const parsed = Date.parse(val);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const tick = async (force = false, snapshotDocs = null) => {
      if (stopped) return;
      if (!force && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (inFlightTick) return inFlightTick;
      const now = Date.now();
      if (!force && lastTickAt > 0 && now - lastTickAt < 1200) return;

      inFlightTick = (async () => {
        lastTickAt = Date.now();
        try {
          // Query on `participants array-contains` so Firestore can prove the
          // `uid() in resource.data.participants` read rule; a bare `calleeId`
          // filter would be rejected as an unsafe list query ("rules are not
          // filters"). calleeId is filtered here in code instead.
          let docs = snapshotDocs;
          if (!docs) {
            try {
              const snap = await getDocs(query(
                collection(db, 'calls'),
                where('participants', 'array-contains', selfUid),
                where('status', '==', CALL_STATUS.RINGING),
                limit(5),
              ));
              docs = snap.docs;
            } catch (indexErr) {
              const code = String(indexErr?.code || '').toLowerCase();
              const msg = String(indexErr?.message || '').toLowerCase();
              if (!code.includes('failed-precondition') && !msg.includes('index')) {
                throw indexErr;
              }
              const fallbackSnap = await getDocs(query(
                collection(db, 'calls'),
                where('participants', 'array-contains', selfUid),
                limit(15),
              ));
              docs = fallbackSnap.docs.filter((d) => d.data()?.status === CALL_STATUS.RINGING);
            }
          }
          const live = new Set();
          // Skip extra social-graph lookups if no ringing docs arrived or local 60s cache is warm.
          let hiddenCallers = hiddenCache.ids;
          if (docs.length > 0 && (!hiddenCallers || Date.now() - hiddenCache.ts > 60000)) {
            try {
              const { getSocialGraphService } = await import('./socialGraphService.js');
              hiddenCallers = await getSocialGraphService().getHiddenAuthorIds(selfUid);
              hiddenCache = { ids: hiddenCallers, ts: Date.now() };
            } catch (hiddenErr) {
              logger.debug('[callService] incoming-call hidden-author check skipped', { error: hiddenErr?.message });
            }
          }
          docs.forEach((d) => {
            const data = d.data();
            if (hiddenCallers?.has?.(data.callerId)) return;
            const callees = Array.isArray(data.calleeIds)
              ? data.calleeIds
              : (data.calleeId ? [data.calleeId] : []);
            if (!callees.includes(selfUid)) return; // our own outgoing call
            const expiresAtMs = toEpochMs(data.expiresAt);
            // A call past its ring deadline is over even before the sweeper
            // rewrites it; never ring a dead call.
            if (expiresAtMs && expiresAtMs < Date.now()) return;
            live.add(d.id);
            if (seen.has(d.id)) return;
            seen.add(d.id);
            onRing({
              callId: d.id,
              conversationId: data.conversationId,
              callerId: data.callerId,
              callType: data.callType || 'audio',
              participants: data.participants || [],
              expiresAtMs,
            });
          });
          // Dismiss calls that stopped ringing (caller hung up / expired / answered elsewhere)
          if (typeof onClear === 'function') {
            for (const prevId of seen) {
              if (!live.has(prevId)) onClear(prevId);
            }
          }
          seen = new Set([...seen].filter((id) => live.has(id)));
        } catch (e) {
          logger.warn('[callService] incoming-call poll failed', { error: e?.message });
        } finally {
          inFlightTick = null;
        }
      })();
      return inFlightTick;
    };

    let timer = null;
    let unsubscribe = null;
    const startPolling = () => {
      if (stopped || timer) return;
      timer = unrefTimer(setInterval(() => tick(false), Math.max(3000, Number(intervalMs) || 4000)));
    };
    const ringQuery = query(
      collection(db, 'calls'),
      where('participants', 'array-contains', selfUid),
      where('status', '==', CALL_STATUS.RINGING),
      limit(5),
    );
    try {
      unsubscribe = onSnapshot(ringQuery, (snap) => { void tick(true, snap.docs); }, (err) => {
        logger.warn('[callService] incoming-call listener failed; falling back to polling', { error: err?.message });
        startPolling();
        void tick(true);
      });
    } catch (err) {
      logger.warn('[callService] incoming-call listener unavailable; using polling', { error: err?.message });
      startPolling();
    }
    await tick(true);
    const handleWake = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        tick(false);
      }
    };
    const handleForceWake = () => { tick(true); };
    const handleSwMessage = (event) => {
      if (event?.data?.type === 'PUSH_RECEIVED') {
        const pushType = String(event.data?.pushType || '').toLowerCase();
        if (pushType.includes('call')) tick(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWake);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWake);
      window.addEventListener('arvdoul:incoming-call-check', handleForceWake);
    }
    const swContainer = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
    swContainer?.addEventListener?.('message', handleSwMessage);

    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      if (typeof unsubscribe === 'function') unsubscribe();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWake);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleWake);
        window.removeEventListener('arvdoul:incoming-call-check', handleForceWake);
      }
      swContainer?.removeEventListener?.('message', handleSwMessage);
    };
  }

  /** Subscribe to the signaling document (offer/answer/status). Returns unsubscribe. */
  async subscribe(callId, onData) {
    const db = await this._firestore();
    const { doc, onSnapshot } = await this._fs();
    return onSnapshot(doc(db, 'calls', callId), (snap) => {
      if (snap.exists()) onData(snap.data());
    }, (err) => logger.warn('[callService] subscription error', err));
  }

  async updateCall(callId, patch) {
    const db = await this._firestore();
    const { doc, updateDoc } = await this._fs();
    await updateDoc(doc(db, 'calls', callId), patch);
  }

  async setOffer(callId, offer) {
    const serialized = serializeSessionDescription(offer);
    if (!serialized || !serialized.sdp) throw new Error('Invalid call offer.');
    return this.updateCall(callId, { offer: serialized });
  }

  async setAnswer(callId, answer) {
    const serialized = serializeSessionDescription(answer);
    if (!serialized || !serialized.sdp) throw new Error('Invalid call answer.');
    return this.updateCall(callId, { answer: serialized });
  }

  async markActive(callId) {
    return this.updateCall(callId, { status: CALL_STATUS.ACTIVE });
  }

  /** Best-effort end; never throws (called from unmount/cleanup). */
  async endCall(callId, selfUid) {
    if (!callId) return;
    try {
      const db = await this._firestore();
      const { doc, getDoc, updateDoc, serverTimestamp } = await this._fs();
      const ref = doc(db, 'calls', callId);
      const snap = await getDoc(ref).catch(() => null);
      const data = snap?.exists?.() ? snap.data() || {} : {};
      const connectedStates = new Set(['accepted', 'connecting', 'connected', 'active', 'reconnecting']);
      // A ringing call cannot transition to `ended`; it is cancelled by the
      // caller and rejected by a callee. The rules reject the wrong transition.
      const terminal = connectedStates.has(String(data.status || ''))
        ? CALL_STATUS.ENDED
        : (data.callerId === selfUid ? CALL_STATUS.CANCELLED : CALL_STATUS.REJECTED);
      await updateDoc(ref, {
        status: terminal,
        endedAt: serverTimestamp(),
        endedBy: selfUid,
      });
    } catch (e) {
      logger.warn('[callService] endCall best-effort failed', { error: e?.message });
    }
  }

  /**
   * Honest WebRTC ICE / SFU capability resolution.
   * Never fabricates TURN or SFU credentials when env vars are unset.
   */
  getIceConfiguration(serverIceConfig = null) {
    const envSfu = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SFU_ENDPOINT : '';

    if (serverIceConfig && Array.isArray(serverIceConfig.iceServers) && serverIceConfig.iceServers.length > 0) {
      return {
        iceServers: serverIceConfig.iceServers,
        turnConfigured: Boolean(serverIceConfig.turnConfigured),
        turnExpiresAt: serverIceConfig.turnExpiresAt || null,
        sfuConfigured: Boolean(serverIceConfig.sfuConfigured),
        sfuEndpoint: serverIceConfig.sfuEndpoint || null,
      };
    }

    // TURN credentials are minted server-side per call; never read a static
    // credential from the public bundle.
    return {
      iceServers: [...DEFAULT_STUN_ICE_SERVERS],
      turnConfigured: false,
      turnExpiresAt: null,
      sfuConfigured: Boolean(envSfu),
      sfuEndpoint: envSfu || null,
    };
  }

  /**
   * Server-authoritative call initiation (`functions/calls.js#initiateCall`).
   * Enforces whoCanCall privacy, mutual blocks, and group caps, while
   * returning deterministic callId and real ICE configuration.
   */
  async initiateCall({ conversationId = null, recipientIds = [], callType = 'audio', callId = null }) {
    return callFunction(FUNCTIONS.INITIATE_CALL, {
      conversationId,
      recipientIds,
      callType,
      callId,
    });
  }

  /**
   * Start a 1:1 call. The server callable is authoritative: it enforces the
   * recipient's `whoCanCall` privacy, mutual blocks, the group cap and the
   * initiation rate limit, then writes the signaling document (participants,
   * calleeIds, expiresAt) and notifies the callee.
   *
   * Calling `ensureCall` alone — which is what the call screen used to do —
   * wrote a participant-visible document straight from the client, so every
   * one of those server checks was bypassed: a user whose privacy said
   * "nobody" was still callable by anyone who opened a chat with them.
   *
   * @returns {Promise<{ callId: string, reused: boolean, call: object|null, iceServers: Array }>}
   */
  async startCall({ conversationId, selfUid, peerId, callType = 'audio' }) {
    if (!selfUid || !peerId) throw new Error('startCall requires both participants');
    // The server owns the call id: one document per attempt keeps call history
    // and call-log messages from overwriting each other. A live ringing call
    // for the same pair is reused inside `initiateCall`.
    let result;
    try {
      result = await this.initiateCall({
        conversationId,
        recipientIds: [peerId],
        callType,
      });
    } catch (err) {
      if (!isCallableUnavailableError(err)) {
        throw err;
      }
      logger.warn('[callService] initiateCall unavailable; direct client signaling is disabled', {
        code: err?.code,
        error: err?.message,
      });
      // Calls are server-authoritative. A client-side fallback used to write a
      // participant-visible `calls` document directly, bypassing whoCanCall,
      // blocks, the participant cap and the initiation rate limit.
      throw new Error('Calling is temporarily unavailable. Please try again shortly.');
    }
    const callId = result?.call?.id;
    if (!callId) throw new Error('The call could not be started.');
    return {
      callId,
      reused: Boolean(result?.reused),
      call: result?.call || null,
      iceServers: Array.isArray(result?.iceServers) ? result.iceServers : null,
    };
  }

  /**
   * Tear a call down through the server so the document reflects what actually
   * happened: a ringing call is `cancelled` (caller) or `rejected` (callee) and
   * a connected one is `ended` with the server-computed duration. Without this
   * every call stayed `ringing` until `expireStaleCalls` marked a *connected*
   * conversation `timed_out` and wrote a false "missed call" notification.
   */
  async recordCallLogMessage(callId, callData = null, finalStatus = CALL_STATUS.ENDED, {
    durationSeconds = 0,
    actorUid = null,
    conversationId = null,
    callType = null,
  } = {}) {
    if (!callId) return false;
    try {
      const db = await this._firestore();
      const { doc, getDoc, setDoc, updateDoc, serverTimestamp } = await this._fs();
      let resolvedActorUid = actorUid || null;
      if (!resolvedActorUid) {
        const { getAuthInstance } = await import('../firebase/firebase.js');
        const auth = await getAuthInstance().catch(() => null);
        resolvedActorUid = auth?.currentUser?.uid || null;
      }
      if (!resolvedActorUid) return false;

      let meta = callData || null;
      if (!meta?.conversationId && !conversationId) {
        const snap = await getDoc(doc(db, 'calls', callId)).catch(() => null);
        if (snap?.exists?.()) meta = snap.data() || {};
      }
      const resolvedConvId = conversationId || meta?.conversationId || null;
      if (!resolvedConvId) return false;

      const resolvedCallType = (callType || meta?.callType) === 'video' ? 'video' : 'audio';
      const normalizedStatus = String(finalStatus || CALL_STATUS.ENDED).toLowerCase();
      let secs = Math.max(0, Math.round(Number(durationSeconds) || 0));
      if (secs === 0 && normalizedStatus === CALL_STATUS.ENDED && meta?.connectedAt) {
        const connectedMs = typeof meta.connectedAt?.toMillis === 'function'
          ? meta.connectedAt.toMillis()
          : (typeof meta.connectedAt?.seconds === 'number'
            ? meta.connectedAt.seconds * 1000
            : new Date(meta.connectedAt).getTime());
        if (Number.isFinite(connectedMs) && connectedMs > 0) {
          secs = Math.max(0, Math.round((Date.now() - connectedMs) / 1000));
        }
      }

      const kindLabel = resolvedCallType === 'video' ? 'video call' : 'voice call';
      const formatDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      let summary = resolvedCallType === 'video' ? 'Video call' : 'Voice call';
      if (normalizedStatus === CALL_STATUS.MISSED || normalizedStatus === CALL_STATUS.TIMED_OUT) {
        summary = `Missed ${kindLabel}`;
      } else if (normalizedStatus === CALL_STATUS.REJECTED) {
        summary = `Declined ${kindLabel}`;
      } else if (normalizedStatus === CALL_STATUS.CANCELLED) {
        summary = `Cancelled ${kindLabel}`;
      } else if (normalizedStatus === CALL_STATUS.FAILED) {
        summary = `Failed ${kindLabel}`;
      } else if (secs > 0) {
        summary = `${resolvedCallType === 'video' ? 'Video call' : 'Voice call'} · ${formatDur(secs)}`;
      }

      const messageRef = doc(db, 'conversations', resolvedConvId, 'messages', `call_${callId}`);
      const existing = await getDoc(messageRef).catch(() => null);
      if (existing?.exists?.()) {
        // Server or peer already logged this call outcome.
        return true;
      }

      const payload = {
        conversationId: resolvedConvId,
        senderId: resolvedActorUid,
        type: 'call',
        content: summary,
        text: summary,
        callData: {
          callId,
          callType: resolvedCallType,
          status: normalizedStatus,
          durationSeconds: secs,
          callerId: meta?.callerId || resolvedActorUid,
          calleeIds: Array.isArray(meta?.calleeIds) ? meta.calleeIds : [],
        },
        readBy: [resolvedActorUid],
        deliveredTo: [],
        deletedFor: [],
        isDeleted: false,
        isEdited: false,
        createdAt: serverTimestamp(),
        timestamp: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(messageRef, payload);

      const convUpdateTs = serverTimestamp();
      await updateDoc(doc(db, 'conversations', resolvedConvId), {
        lastMessage: {
          id: `call_${callId}`,
          content: summary,
          text: summary,
          type: 'call',
          senderId: resolvedActorUid,
          timestamp: convUpdateTs,
          createdAt: convUpdateTs,
        },
        lastActivity: convUpdateTs,
        updatedAt: convUpdateTs,
      }).catch((err) => {
        logger.debug('[callService] conversation lastMessage update skipped', {
          callId,
          conversationId: resolvedConvId,
          error: err?.message,
        });
      });

      return true;
    } catch (err) {
      logger.warn('[callService] fallback call-log write failed', {
        callId,
        error: err?.message,
      });
      return false;
    }
  }

  async finishCall(callId, selfUid, {
    connected = false,
    accepted = false,
    isCaller = true,
    durationSeconds = 0,
    conversationId = null,
    callType = null,
  } = {}) {
    if (!callId) return;
    let serverTransitioned = false;
    let terminalOutcomeRejected = false;
    try {
      if (connected || accepted) {
        // An accepted-but-not-yet-connected call can only be ended, not
        // rejected: `accepted -> rejected` is not a legal transition and the
        // old path left such a call stuck in `accepted` forever.
        await this.updateCallSessionState(callId, 'ended', connected ? 'hangup' : 'hangup_before_connected', {
          durationSeconds,
          conversationId,
          callType,
        });
      } else {
        await this.respondToCall(callId, isCaller ? 'cancel' : 'reject', {
          conversationId,
          callType,
        });
      }
      serverTransitioned = true;
    } catch (err) {
      // A terminal call rejects a second terminal transition. That is not a
      // transport failure: the server already recorded rejected/missed/
      // cancelled/timed_out, and a local `ended` write would erase it.
      const code = String(err?.code || '').toLowerCase().replace(/^functions\//, '');
      terminalOutcomeRejected = code === 'failed-precondition'
        || code === 'permission-denied'
        || code === 'not-found'
        || code === 'already-exists';
      logger.warn('[callService] server call teardown failed', {
        callId,
        code,
        error: err?.message,
        keptServerOutcome: terminalOutcomeRejected,
      });
    }
    // Only fall back when the callable was unreachable and the server outcome
    // is not already terminal.
    if (!serverTransitioned && !terminalOutcomeRejected) {
      const status = (connected || accepted)
        ? CALL_STATUS.ENDED
        : (isCaller ? CALL_STATUS.CANCELLED : CALL_STATUS.REJECTED);
      try {
        const db = await this._firestore();
        const { doc, updateDoc, serverTimestamp } = await this._fs();
        await updateDoc(doc(db, 'calls', callId), {
          status,
          ...(durationSeconds > 0 ? { durationSeconds: Math.round(durationSeconds) } : {}),
          endedAt: serverTimestamp(),
          endedBy: selfUid,
          updatedAt: serverTimestamp(),
        });
      } catch (fallbackErr) {
        logger.warn('[callService] fallback call update failed, invoking endCall', {
          callId,
          error: fallbackErr?.message,
        });
        await this.endCall(callId, selfUid);
      }
      await this.recordCallLogMessage(callId, null, status, {
        durationSeconds,
        actorUid: selfUid,
        conversationId,
        callType,
      });
    }
    await this.clearIceCandidates(callId).catch((err) => {
      logger.debug('[callService] ICE cleanup skipped', { callId, error: err?.message });
    });
  }

  async respondToCall(callId, action, { conversationId = null, callType = null } = {}) {
    if (!callId) throw new Error('callId is required');
    try {
      return await callFunction(FUNCTIONS.RESPOND_TO_CALL, { callId, action });
    } catch (err) {
      if (!isCallableUnavailableError(err)) throw err;
      // `missed`/`timed_out` are server-only states (they mint notifications and
      // are reserved in the rules). A client cannot safely reproduce them, so
      // surface the transport failure instead of writing a denied transition.
      if (action === 'miss' || action === 'timeout') throw err;
      const statusMap = {
        accept: CALL_STATUS.ACCEPTED,
        reject: CALL_STATUS.REJECTED,
        cancel: CALL_STATUS.CANCELLED,
      };
      const nextStatus = statusMap[action];
      if (!nextStatus) throw err;
      const { getAuthInstance } = await import('../firebase/firebase.js');
      const auth = await getAuthInstance().catch(() => null);
      const uid = auth?.currentUser?.uid || null;
      const db = await this._firestore();
      const { doc, updateDoc, serverTimestamp, arrayUnion } = await this._fs();
      const patch = { status: nextStatus, updatedAt: serverTimestamp() };
      if (action === 'accept') {
        patch.acceptedAt = serverTimestamp();
        if (uid) patch.acceptedBy = arrayUnion(uid);
      } else {
        patch.endedAt = serverTimestamp();
        if (uid) patch.endedBy = uid;
      }
      await updateDoc(doc(db, 'calls', callId), patch);
      if (action !== 'accept') {
        await this.recordCallLogMessage(callId, null, nextStatus, {
          actorUid: uid,
          conversationId,
          callType,
        });
      }
      return { success: true, callId, status: nextStatus, fallback: true, ...this.getIceConfiguration() };
    }
  }

  async updateCallSessionState(callId, state, reason = '', {
    durationSeconds = 0,
    conversationId = null,
    callType = null,
  } = {}) {
    if (!callId || !CALL_STATES.includes(state)) return { success: false };
    try {
      return await callFunction(FUNCTIONS.UPDATE_CALL_SESSION_STATE, { callId, state, reason });
    } catch (err) {
      if (!isCallableUnavailableError(err)) throw err;
      const { getAuthInstance } = await import('../firebase/firebase.js');
      const auth = await getAuthInstance().catch(() => null);
      const uid = auth?.currentUser?.uid || null;
      const db = await this._firestore();
      const { doc, updateDoc, serverTimestamp } = await this._fs();
      const patch = { status: state, updatedAt: serverTimestamp() };
      if (state === CALL_STATUS.CONNECTED) patch.connectedAt = serverTimestamp();
      if (CALL_TERMINAL_STATES.has(state)) {
        patch.endedAt = serverTimestamp();
        if (uid) patch.endedBy = uid;
        if (durationSeconds > 0) patch.durationSeconds = Math.round(durationSeconds);
        if (reason && typeof reason === 'string') patch.endReason = reason.slice(0, 120);
      }
      await updateDoc(doc(db, 'calls', callId), patch);
      if (CALL_TERMINAL_STATES.has(state)) {
        await this.recordCallLogMessage(callId, null, state, {
          durationSeconds,
          actorUid: uid,
          conversationId,
          callType,
        });
      }
      return { success: true, callId, status: state, fallback: true };
    }
  }

  async getCallHistory(limitCount = 25) {
    const safeLimit = Math.max(1, Math.min(Number(limitCount) || 25, 50));
    const { getAuthInstance } = await import('../firebase/firebase.js');
    const { readWarmCallHistory, writeWarmCallHistory } = await import('../utils/localContentCache.js');
    const auth = await getAuthInstance().catch(() => null);
    if (typeof auth?.authStateReady === 'function') {
      await auth.authStateReady().catch(logIgnored('src/services/callService.js:367'));
    }
    const selfUid = auth?.currentUser?.uid || null;

    try {
      const res = await callFunction(FUNCTIONS.GET_CALL_HISTORY, { limit: safeLimit });
      const calls = Array.isArray(res?.calls) ? res.calls : [];
      if (selfUid) writeWarmCallHistory(selfUid, calls);
      return {
        calls,
        turnConfigured: Boolean(res?.turnConfigured),
        sfuConfigured: Boolean(res?.sfuConfigured),
      };
    } catch (err) {
      const code = String(err?.code || '').toLowerCase();
      const msg = String(err?.message || '').toLowerCase();
      const shouldFallback =
        isCallableUnavailableError(err) ||
        code.includes('internal') ||
        code.includes('unavailable') ||
        msg.includes('internal') ||
        msg.includes('unavailable') ||
        msg.includes('cors') ||
        msg.includes('failed to fetch') ||
        msg.includes('network');
      if (!shouldFallback) throw err;

      logger.warn('[callService] getCallHistory callable unavailable; falling back to participant query', {
        code: err?.code,
        error: err?.message,
      });

      if (!selfUid) {
        return { calls: [], turnConfigured: false, sfuConfigured: false };
      }

      try {
        const db = await this._firestore();
        const { collection, query, where, orderBy, limit, getDocs } = await this._fs();
        const toMs = (val) => {
          if (!val) return 0;
          if (typeof val.toMillis === 'function') return val.toMillis();
          if (typeof val.seconds === 'number') return val.seconds * 1000;
          const parsed = new Date(val).getTime();
          return Number.isFinite(parsed) ? parsed : 0;
        };
        const toIso = (val) => {
          const ms = toMs(val);
          return ms > 0 ? new Date(ms).toISOString() : null;
        };

        let docs = [];
        try {
          const snap = await getDocs(
            query(
              collection(db, 'calls'),
              where('participants', 'array-contains', selfUid),
              orderBy('createdAt', 'desc'),
              limit(safeLimit),
            )
          );
          docs = snap.docs;
        } catch {
          const fallbackSnap = await getDocs(
            query(
              collection(db, 'calls'),
              where('participants', 'array-contains', selfUid),
              limit(Math.min(safeLimit * 3, 100)),
            )
          );
          docs = [...fallbackSnap.docs].sort((a, b) => {
            const da = a.data() || {};
            const dbData = b.data() || {};
            return (
              toMs(dbData.createdAt || dbData.initiatedAt || dbData.updatedAt) -
              toMs(da.createdAt || da.initiatedAt || da.updatedAt)
            );
          }).slice(0, safeLimit);
        }

        let hiddenCallPeers = new Set();
        try {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          hiddenCallPeers = await getSocialGraphService().getHiddenAuthorIds(selfUid);
        } catch (hiddenErr) {
          logger.debug('[callService] call-history hidden-author check skipped', { error: hiddenErr?.message });
        }
        if (hiddenCallPeers.size > 0) {
          docs = docs.filter((d) => {
            const data = d.data() || {};
            const peers = [data.callerId, ...(Array.isArray(data.calleeIds) ? data.calleeIds : [])]
              .filter((id) => id && id !== selfUid);
            return !peers.some((id) => hiddenCallPeers.has(id));
          });
        }
        const calls = docs.map((d) => {
          const data = d.data() || {};
          return {
            id: d.id,
            ...data,
            createdAt: toIso(data.createdAt || data.initiatedAt),
            initiatedAt: toIso(data.initiatedAt || data.createdAt),
            startedAt: toIso(data.startedAt),
            acceptedAt: toIso(data.acceptedAt),
            connectedAt: toIso(data.connectedAt),
            endedAt: toIso(data.endedAt),
            expiresAt: toIso(data.expiresAt),
            updatedAt: toIso(data.updatedAt),
          };
        });
        writeWarmCallHistory(selfUid, calls);
        const ice = this.getIceConfiguration();
        return {
          calls,
          turnConfigured: Boolean(ice.turnConfigured),
          sfuConfigured: Boolean(ice.sfuConfigured),
        };
      } catch (fallbackErr) {
        const warm = readWarmCallHistory(selfUid);
        if (warm) {
          const ice = this.getIceConfiguration();
          return {
            calls: warm.slice(0, safeLimit),
            turnConfigured: Boolean(ice.turnConfigured),
            sfuConfigured: Boolean(ice.sfuConfigured),
            fromCache: true,
          };
        }
        const fbMsg = String(fallbackErr?.message || '').toLowerCase();
        if (fbMsg.includes('internal')) {
          throw new Error('Could not load call history right now. Please try again.');
        }
        throw fallbackErr;
      }
    }
  }

  async reportCall(callId, reason, details = '') {
    if (!callId) throw new Error('callId is required');
    return callFunction(FUNCTIONS.REPORT_CALL, { targetId: callId, reason, details });
  }

  async addIceCandidate(callId, candidate, fromUid) {
    const serialized = serializeIceCandidate(candidate);
    if (!serialized || !serialized.candidate) return;
    const db = await this._firestore();
    const { collection, addDoc } = await this._fs();
    await addDoc(collection(db, 'calls', callId, 'ice'), { candidate: serialized, from: fromUid });
  }

  /** Delete this call's signaling candidates after the call is over. */
  async clearIceCandidates(callId) {
    if (!callId) return;
    const db = await this._firestore();
    const { collection, getDocs, query, limit, writeBatch } = await this._fs();
    const iceRef = collection(db, 'calls', callId, 'ice');
    // Delete every page. The old single 200-row page left candidates behind
    // on a long call, where they remained readable until the call doc expired.
    for (let page = 0; page < 20; page += 1) {
      const snap = await getDocs(query(iceRef, limit(200)));
      if (snap.empty) return;
      const batch = writeBatch(db);
      snap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
      await batch.commit();
      if (snap.size < 200) return;
    }
  }

  /** Subscribe to ICE candidates authored by the peer. Returns unsubscribe. */
  async subscribeToIce(callId, selfUid, onCandidate) {
    const db = await this._firestore();
    const { collection, onSnapshot, query, limit } = await this._fs();
    return onSnapshot(query(collection(db, 'calls', callId, 'ice'), limit(200)), (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type !== 'added') return;
        const data = change.doc.data();
        if (data.from !== selfUid) onCandidate(data.candidate);
      });
    }, (err) => logger.warn('[callService] subscription error', err));
  }
}

let _instance = null;
export function getCallService() {
  if (!_instance) _instance = new CallService();
  return _instance;
}

export { CALL_STATUS, CALL_TERMINAL_STATES };
export default { getCallService, CALL_STATUS, CALL_TERMINAL_STATES };
