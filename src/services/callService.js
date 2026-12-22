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
import { pickDisplayName } from './profileReadModel.js';
import { callFunction, FUNCTIONS, isCallableUnavailableError } from './callableService.js';
import { CALL_STATES, CALL_TERMINAL_STATES, getDefaultRingTimeoutMs } from '../config/messagingContracts.js';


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
  async ensureCall({ callId: explicitCallId = null }) {
    if (!explicitCallId) {
      throw new Error('This call no longer exists. Start a new call.');
    }
    const db = await this._firestore();
    const { doc, getDoc } = await this._fs();
    const snap = await getDoc(doc(db, 'calls', explicitCallId));
    if (!snap.exists()) {
      throw new Error('This call no longer exists. Start a new call.');
    }
    if (CALL_TERMINAL_STATES.has(snap.data().status)) {
      throw new Error('This call has already ended. Start a new call.');
    }
    return explicitCallId;
  }

  /**
   * Watch for ringing calls addressed to this uid. Returns a stop function.
   *
   * A bounded `getDocs` poll, not an `onSnapshot`: the repo's Firebase cost
   * guard forbids net-new realtime listeners (the baseline may only shrink),
   * and a ringing call is short-lived enough that a few-second poll is fine.
   * `limit()` keeps each read bounded. The caller never matches (calleeId is
   * the peer, not self), so only the callee rings.
   */
  async watchIncomingCalls(selfUid, onRing, { intervalMs = 4000, onClear = null } = {}) {
    const db = await this._firestore();
    const { collection, query, where, limit, getDocs } = await this._fs();
    let stopped = false;
    let seen = new Set();

    const toEpochMs = (val) => {
      if (!val) return null;
      if (typeof val === 'number' && Number.isFinite(val)) return val;
      if (typeof val.toMillis === 'function') return val.toMillis();
      if (typeof val.seconds === 'number') return val.seconds * 1000;
      const parsed = Date.parse(val);
      return Number.isFinite(parsed) ? parsed : null;
    };

    const tick = async () => {
      if (stopped) return;
      try {
        // Query on `participants array-contains` so Firestore can prove the
        // `uid() in resource.data.participants` read rule; a bare `calleeId`
        // filter would be rejected as an unsafe list query ("rules are not
        // filters"). calleeId is filtered here in code instead.
        let snap;
        try {
          snap = await getDocs(query(
            collection(db, 'calls'),
            where('participants', 'array-contains', selfUid),
            where('status', '==', CALL_STATUS.RINGING),
            limit(5),
          ));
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
          snap = {
            docs: fallbackSnap.docs.filter((d) => d.data()?.status === CALL_STATUS.RINGING),
          };
        }
        const live = new Set();
        // A call created before a block must not keep ringing the blocked party.
        let hiddenCallers = null;
        try {
          const { getSocialGraphService } = await import('./socialGraphService.js');
          hiddenCallers = await getSocialGraphService().getHiddenAuthorIds(selfUid);
        } catch (hiddenErr) {
          logger.debug('[callService] incoming-call hidden-author check skipped', { error: hiddenErr?.message });
        }
        snap.docs.forEach((d) => {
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
      }
    };

    await tick();
    const timer = setInterval(tick, intervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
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
      const { doc, updateDoc, serverTimestamp } = await this._fs();
      await updateDoc(doc(db, 'calls', callId), {
        status: CALL_STATUS.ENDED,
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
      logger.warn('[callService] initiateCall unavailable; attempting policy-checked direct signaling', {
        code: err?.code,
        error: err?.message,
      });
      return this._startCallDirectFallback({ conversationId, selfUid, peerId, callType });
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

  async _startCallDirectFallback({ conversationId, selfUid, peerId, callType = 'audio' }) {
    // Enforce the same mutual-block and whoCanCall checks the callable enforces
    // before opening a direct signaling document when Cloud Functions are unavailable.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    const rel = await getSocialGraphService().getRelationship(selfUid, peerId).catch(() => null);
    if (rel?.isBlocked || rel?.isBlockedBy) {
      throw new Error('Calls are unavailable between blocked accounts.');
    }

    const db = await this._firestore();
    const { doc, getDoc, collection, addDoc, serverTimestamp, Timestamp } = await this._fs();

    const [callerSnap, targetSnap] = await Promise.all([
      getDoc(doc(db, 'users', selfUid)).catch(() => null),
      getDoc(doc(db, 'users', peerId)).catch(() => null),
    ]);
    if (!targetSnap?.exists()) {
      throw new Error('Recipient account not found.');
    }
    const targetData = targetSnap.data() || {};
    const whoCanCall = targetData?.settings?.privacy?.whoCanCall || 'everyone';
    if (whoCanCall === 'none') {
      throw new Error('Recipient has disabled incoming calls.');
    }
    if (whoCanCall === 'friends') {
      if (!rel?.isFollowing || !rel?.isFollower) {
        throw new Error('Recipient only accepts calls from friends.');
      }
    } else if (whoCanCall === 'followers') {
      // `isFollower` means the recipient follows the caller.
      if (!rel?.isFollower) {
        throw new Error('Recipient only accepts calls from accounts they follow.');
      }
    }

    const callerData = callerSnap?.exists() ? (callerSnap.data() || {}) : {};
    const callerName = pickDisplayName([callerData.displayName, callerData.username], {
      fallback: `user ${selfUid.slice(0, 6)}`,
    });
    const timeoutMs = Number(getDefaultRingTimeoutMs()) || 45000;
    const ice = this.getIceConfiguration();
    const targetList = [peerId];
    const callPayload = {
      conversationId: conversationId || null,
      callerId: selfUid,
      callerName,
      callerPhoto: callerData.photoURL || null,
      calleeIds: targetList,
      participants: [selfUid, peerId],
      acceptedBy: [selfUid],
      callType: callType === 'video' ? 'video' : 'audio',
      isGroup: false,
      status: CALL_STATUS.RINGING,
      ringTimeoutMs: timeoutMs,
      initiatedAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + timeoutMs),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      endedAt: null,
      durationSeconds: 0,
      turnConfigured: Boolean(ice.turnConfigured),
      sfuConfigured: Boolean(ice.sfuConfigured),
    };

    const callRef = await addDoc(collection(db, 'calls'), callPayload);
    return {
      callId: callRef.id,
      reused: false,
      call: { id: callRef.id, ...callPayload },
      iceServers: ice.iceServers,
      fallback: true,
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

      await updateDoc(doc(db, 'conversations', resolvedConvId), {
        lastMessage: {
          id: `call_${callId}`,
          content: summary,
          text: summary,
          type: 'call',
          senderId: resolvedActorUid,
          createdAt: serverTimestamp(),
        },
        lastActivity: serverTimestamp(),
        updatedAt: serverTimestamp(),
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
    isCaller = true,
    durationSeconds = 0,
    conversationId = null,
    callType = null,
  } = {}) {
    if (!callId) return;
    let serverTransitioned = false;
    let terminalOutcomeRejected = false;
    try {
      if (connected) {
        await this.updateCallSessionState(callId, 'ended', 'hangup', {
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
      const status = connected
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
      const statusMap = {
        accept: CALL_STATUS.ACCEPTED,
        reject: CALL_STATUS.REJECTED,
        cancel: CALL_STATUS.CANCELLED,
        miss: CALL_STATUS.MISSED,
        timeout: CALL_STATUS.TIMED_OUT,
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
    const snap = await getDocs(query(collection(db, 'calls', callId, 'ice'), limit(200)));
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((docSnap) => batch.delete(docSnap.ref));
    await batch.commit();
  }

  /** Subscribe to ICE candidates authored by the peer. Returns unsubscribe. */
  async subscribeToIce(callId, selfUid, onCandidate) {
    const db = await this._firestore();
    const { collection, onSnapshot } = await this._fs();
    return onSnapshot(collection(db, 'calls', callId, 'ice'), (snap) => {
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
