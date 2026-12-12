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
import { CALL_STATES, CALL_TERMINAL_STATES } from '../config/messagingContracts.js';

const RING_TIMEOUT_MS = 45000;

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
   * One 1:1 call is one document, addressed by the two uids. A random id per
   * peer meant each side created its OWN `calls/{id}`, subscribed to its own
   * doc, and the two never saw each other's offer/answer — the call could never
   * connect. Sorting the uids makes the id identical from both sides, so
   * whichever peer opens the call screen first creates the doc and the other
   * joins it.
   */
  /**
   * The deterministic 1:1 call id. It must be byte-identical to
   * `functions/calls.js#initiateCall`'s `call_${participants.sort().join('_')}`:
   * the old `call_a__b` produced a *different* document, so a call the server
   * created and the call the client joined (and the id in the incoming-call
   * notification) were three different docs, and the two peers never converged.
   */
  deriveCallId(uidA, uidB) {
    const [a, b] = [String(uidA), String(uidB)].sort();
    return `call_${a}_${b}`;
  }

  /**
   * Create (or reuse) the shared signaling document for a 1:1 call.
   *  - absent            -> create it, this peer is the caller
   *  - terminal          -> throw; only the server `initiateCall` may reset it
   *  - already ringing/active -> leave it untouched so a late joiner does not
   *    clobber the in-flight offer/answer
   * @returns {Promise<string>} callId
   */
  async ensureCall({ conversationId, selfUid, peerId, participants, callId: explicitCallId = null }) {
    const db = await this._firestore();
    const { doc, getDoc, setDoc, serverTimestamp, Timestamp } = await this._fs();
    const callId = explicitCallId || this.deriveCallId(selfUid, peerId);
    const ref = doc(db, 'calls', callId);
    const memberList = Array.from(new Set([...(participants || []), selfUid, peerId]));

    // Same document shape the server `initiateCall` writes: `calleeIds` (the
    // array the read rules and the ring watcher resolve), a ring deadline the
    // `expireStaleCalls` sweeper can act on, and `calleeId` kept for older
    // readers. A call written without `expiresAt` never timed out.
    const ringFields = {
      participants: memberList,
      callerId: selfUid,
      calleeId: peerId,
      calleeIds: [peerId],
      status: CALL_STATUS.RINGING,
      ringTimeoutMs: RING_TIMEOUT_MS,
      expiresAt: Timestamp.fromMillis(Date.now() + RING_TIMEOUT_MS),
    };
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, { conversationId, ...ringFields, createdAt: serverTimestamp() });
    } else if (CALL_TERMINAL_STATES.has(snap.data().status)) {
      // A terminal document cannot be resurrected by a participant: the rules
      // pin `calleeIds`/`participants`, so this update was always denied. A new
      // call must go through `initiateCall`, which owns the reset.
      throw new Error('This call has already ended. Start a new call.');
    }
    return callId;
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
  async watchIncomingCalls(selfUid, onRing, { intervalMs = 4000 } = {}) {
    const db = await this._firestore();
    const { collection, query, where, limit, getDocs } = await this._fs();
    let stopped = false;
    let seen = new Set();

    const tick = async () => {
      if (stopped) return;
      try {
        // Query on `participants array-contains` so Firestore can prove the
        // `uid() in resource.data.participants` read rule; a bare `calleeId`
        // filter would be rejected as an unsafe list query ("rules are not
        // filters"). calleeId is filtered here in code instead.
        const snap = await getDocs(query(
          collection(db, 'calls'),
          where('participants', 'array-contains', selfUid),
          where('status', '==', CALL_STATUS.RINGING),
          limit(5),
        ));
        const live = new Set(snap.docs.map((d) => d.id));
        snap.docs.forEach((d) => {
          const data = d.data();
          // `initiateCall` (server) stores `calleeIds` as an array while the
          // legacy client writer stored `calleeId`; checking only the singular
          // field made every server-created call look like the caller's own,
          // so the banner never rang.
          const callees = Array.isArray(data.calleeIds)
            ? data.calleeIds
            : (data.calleeId ? [data.calleeId] : []);
          if (!callees.includes(selfUid)) return; // our own outgoing call
          if (seen.has(d.id)) return;
          const expiresAtMs = data.expiresAt?.toMillis?.() || null;
          // A call past its ring deadline is over even before the sweeper
          // rewrites it; never ring a dead call.
          if (expiresAtMs && expiresAtMs < Date.now()) return;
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
        // Forget calls that stopped ringing so a later re-ring surfaces again.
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
    return this.updateCall(callId, { offer });
  }

  async setAnswer(callId, answer) {
    return this.updateCall(callId, { answer });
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
    const envTurnUrls = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_TURN_URLS : '';
    const envTurnUser = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_TURN_USERNAME : '';
    const envTurnPass = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_TURN_CREDENTIAL : '';
    const envSfu = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_SFU_ENDPOINT : '';

    if (serverIceConfig && Array.isArray(serverIceConfig.iceServers) && serverIceConfig.iceServers.length > 0) {
      return {
        iceServers: serverIceConfig.iceServers,
        turnConfigured: Boolean(serverIceConfig.turnConfigured),
        sfuConfigured: Boolean(serverIceConfig.sfuConfigured),
        sfuEndpoint: serverIceConfig.sfuEndpoint || null,
      };
    }

    const iceServers = [...DEFAULT_STUN_ICE_SERVERS];
    let turnConfigured = false;
    if (envTurnUrls && envTurnUser && envTurnPass) {
      const urls = String(envTurnUrls).split(',').map((u) => u.trim()).filter(Boolean);
      if (urls.length > 0) {
        iceServers.push({ urls, username: envTurnUser, credential: envTurnPass });
        turnConfigured = true;
      }
    }

    return {
      iceServers,
      turnConfigured,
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
    const result = await this.initiateCall({
      conversationId,
      recipientIds: [peerId],
      callType,
      callId: this.deriveCallId(selfUid, peerId),
    });
    const callId = result?.call?.id || this.deriveCallId(selfUid, peerId);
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
  async finishCall(callId, selfUid, { connected = false, isCaller = true } = {}) {
    if (!callId) return;
    let serverTransitioned = false;
    try {
      if (connected) await this.updateCallSessionState(callId, 'ended', 'hangup');
      else await this.respondToCall(callId, isCaller ? 'cancel' : 'reject');
      serverTransitioned = true;
    } catch (err) {
      logger.warn('[callService] server call teardown failed; keeping the local end write', {
        callId, error: err?.message,
      });
    }
    // The server already wrote `ended`/`cancelled`/`rejected`. A bare local
    // `ended` write would overwrite the real outcome (a declined call would
    // look like a normal hang-up), so it is only a fallback when the callable
    // was unreachable.
    if (!serverTransitioned) await this.endCall(callId, selfUid);
  }

  async respondToCall(callId, action) {
    if (!callId) throw new Error('callId is required');
    return callFunction(FUNCTIONS.RESPOND_TO_CALL, { callId, action });
  }

  async updateCallSessionState(callId, state, reason = '') {
    if (!callId || !CALL_STATES.includes(state)) return { success: false };
    return callFunction(FUNCTIONS.UPDATE_CALL_SESSION_STATE, { callId, state, reason });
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
    const db = await this._firestore();
    const { collection, addDoc } = await this._fs();
    await addDoc(collection(db, 'calls', callId, 'ice'), { candidate, from: fromUid });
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
