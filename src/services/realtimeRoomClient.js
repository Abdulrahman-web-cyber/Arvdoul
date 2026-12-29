import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
// src/services/realtimeRoomClient.js
//
// Multi-peer WebRTC room client for Live video and Spaces audio.
//
// Two transports, one protocol:
//   - Firestore (`live_rooms/{roomId}`) is the default. It works on a plain
//     Firebase deployment, which is what the hosted app is: Firebase Hosting
//     serves index.html on every path, so a relative `/ws` upgrade can never
//     reach an Express process there.
//   - WebSocket (`VITE_REALTIME_WS_URL`) for a self-hosted signaling server.
//     The URL is explicit; there is no host-derived fallback, because that is
//     exactly how the hosted build silently pointed at a static file.
//
// Handles room join/leave/heartbeat, the peer roster, WebRTC negotiation
// (rtc-offer / rtc-answer / rtc-ice) and ephemeral room events (live-comment,
// space-reaction, speaking-level).

import { getAuthInstance } from '../firebase/firebase.js';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export function createRealtimeRoomClient() {
  let ws = null;
  let activeRoomId = null;
  let localPeerId = null;
  let localRole = 'listener';
  let localMediaStream = null;
  let pingTimer = null;
  let authRefreshTimer = null;
  const peers = new Map(); // remotePeerId -> RTCPeerConnection
  const listeners = new Set();

  const emit = (event) => {
    listeners.forEach((cb) => {
      try {
        cb(event);
      } catch (error) { logIgnored('src/services/realtimeRoomClient.js:42')(error);
        // listener errors must not break the signaling loop
      }
    });
  };

  let transport = null;

  const sendJson = (payload) => {
    if (!transport) return false;
    return transport.send(payload) !== false;
  };

  const closePeer = (remotePeerId) => {
    const pc = peers.get(remotePeerId);
    if (pc) {
      try {
        pc.close();
      } catch (error) { logIgnored('src/services/realtimeRoomClient.js:60')(error);
        // noop
      }
      peers.delete(remotePeerId);
    }
  };

  const closeAllPeers = () => {
    for (const remoteId of Array.from(peers.keys())) {
      closePeer(remoteId);
    }
  };

  const getOrCreatePeer = (remotePeerId) => {
    if (peers.has(remotePeerId)) return peers.get(remotePeerId);
    if (typeof RTCPeerConnection === 'undefined') return null;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    peers.set(remotePeerId, pc);

    if (localMediaStream) {
      localMediaStream.getTracks().forEach((track) => {
        pc.addTrack(track, localMediaStream);
      });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendJson({
          type: 'rtc-ice',
          targetPeerId: remotePeerId,
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || (ev.track ? new MediaStream([ev.track]) : null);
      if (stream) {
        emit({ type: 'remote-stream', peerId: remotePeerId, stream });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        closePeer(remotePeerId);
      }
    };

    return pc;
  };

  const initiateOffer = async (remotePeerId) => {
    if (!remotePeerId || remotePeerId === localPeerId) return;
    const pc = getOrCreatePeer(remotePeerId);
    if (!pc) return;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendJson({
        type: 'rtc-offer',
        targetPeerId: remotePeerId,
        sdp: { type: offer.type, sdp: offer.sdp },
      });
    } catch (error) { logIgnored('src/services/realtimeRoomClient.js:124')(error);
      // peer may have disconnected mid-negotiation
    }
  };

  const handleMessage = async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    const type = msg.type;

    if (type === 'joined') {
      localPeerId = msg.peerId || localPeerId;
      emit({ type: 'roster', roster: msg.roster || [], peerId: localPeerId });
      if (localRole === 'broadcaster' || localRole === 'speaker') {
        for (const entry of msg.roster || []) {
          if (entry.peerId && entry.peerId !== localPeerId) {
            await initiateOffer(entry.peerId);
          }
        }
      }
      return;
    }

    if (type === 'peer-joined') {
      emit({ type: 'roster', roster: msg.roster || [] });
      if (
        (localRole === 'broadcaster' || localRole === 'speaker') &&
        msg.peer?.peerId &&
        msg.peer.peerId !== localPeerId
      ) {
        await initiateOffer(msg.peer.peerId);
      }
      return;
    }

    if (type === 'peer-left') {
      if (msg.peerId) closePeer(msg.peerId);
      emit({ type: 'roster', roster: msg.roster || [] });
      return;
    }

    if (type === 'rtc-offer' && msg.fromPeerId && msg.sdp) {
      const pc = getOrCreatePeer(msg.fromPeerId);
      if (!pc) return;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendJson({
          type: 'rtc-answer',
          targetPeerId: msg.fromPeerId,
          sdp: { type: answer.type, sdp: answer.sdp },
        });
      } catch (error) { logIgnored('src/services/realtimeRoomClient.js:176')(error);
        // ignore stale offer
      }
      return;
    }

    if (type === 'rtc-answer' && msg.fromPeerId && msg.sdp) {
      const pc = peers.get(msg.fromPeerId);
      if (!pc) return;
      try {
        if (pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        }
      } catch (error) { logIgnored('src/services/realtimeRoomClient.js:189')(error);
        // ignore duplicate answer
      }
      return;
    }

    if (type === 'rtc-ice' && msg.fromPeerId && msg.candidate) {
      const pc = peers.get(msg.fromPeerId);
      if (!pc) return;
      try {
        await pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
      } catch (error) { logIgnored('src/services/realtimeRoomClient.js:200')(error);
        // ignore invalid ice
      }
      return;
    }

    emit(msg);
  };

  /**
   * Firestore signaling transport. The room document is `live_streams/{roomId}`;
   * presence and signaling live in subcollections so the rules can prove that a
   * write belongs to the caller.
   *
   *   live_rooms/{roomId}/participants/{peerId}  { uid, peerId, role, lastSeenMs, updatedAt }
   *   live_rooms/{roomId}/signals/{signalId}     { type, fromPeerId, fromUid, toPeerId, sdp|candidate }
   *   live_rooms/{roomId}/room_events/{eventId}  { type, payload, fromPeerId, fromUid }
   *
   * Presence is a 25 s heartbeat; a peer whose heartbeat is older than 90 s is
   * dropped from the roster. That bounds a crash to one roster cycle instead of
   * leaving a ghost tile that can never complete negotiation.
   */
  function createFirestoreTransport({ roomId, peerId, userId, displayName, role, onMessage, onStatus }) {
    const STALE_MS = 90000;
    let closed = false;
    let started = false;
    let roster = [];
    let firstRoster = true;
    let heartbeat = null;
    let fsmod = null;
    let meRef = null;
    let roomRef = null;
    const unsubs = [];

    const cleanupOwnParticipant = () => {
      if (!fsmod || !meRef) return Promise.resolve();
      return fsmod.deleteDoc(meRef).catch(logIgnored('src/services/realtimeRoomClient.js:presence-cleanup'));
    };

    const handleUnload = () => { cleanupOwnParticipant(); };

    const start = async () => {
      fsmod = await import('firebase/firestore');
      const { getFirestoreInstance } = await import('../firebase/firebase.js');
      const db = await getFirestoreInstance();
      const {
        doc, collection, query, where, limit, orderBy, onSnapshot,
        setDoc, updateDoc, deleteDoc, serverTimestamp,
      } = fsmod;
      if (closed) return;

      roomRef = doc(db, 'live_rooms', roomId);
      const partsCol = collection(roomRef, 'participants');
      meRef = doc(partsCol, peerId);

      await setDoc(meRef, {
        uid: userId,
        peerId,
        displayName,
        role,
        joinedAt: serverTimestamp(),
        // `lastSeenMs` drives the local roster; `updatedAt` is the server clock
        // the cleanup sweep uses, so a client with a skewed clock cannot keep a
        // dead presence row alive (or get swept while still connected).
        lastSeenMs: Date.now(),
        updatedAt: serverTimestamp(),
      });

      unsubs.push(onSnapshot(partsCol, (snap) => {
        const now = Date.now();
        const live = snap.docs
          .map((d) => d.data())
          .filter((p) => p && p.peerId && now - (Number(p.lastSeenMs) || 0) < STALE_MS);
        const previous = roster;
        roster = live;
        if (firstRoster) {
          firstRoster = false;
          onMessage({ type: 'joined', peerId, roster: live });
          return;
        }
        const previousIds = new Set(previous.map((p) => p.peerId));
        const liveIds = new Set(live.map((p) => p.peerId));
        for (const peer of live) {
          if (peer.peerId !== peerId && !previousIds.has(peer.peerId)) {
            onMessage({ type: 'peer-joined', peer, roster: live });
          }
        }
        for (const peer of previous) {
          if (!liveIds.has(peer.peerId)) {
            onMessage({ type: 'peer-left', peerId: peer.peerId, roster: live });
          }
        }
      }, (error) => {
        onStatus('error', { code: 'roster-unavailable', error });
      }));

      const signalQuery = query(collection(roomRef, 'signals'), where('toPeerId', '==', peerId));
      unsubs.push(onSnapshot(signalQuery, (snap) => {
        snap.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          const signal = change.doc.data() || {};
          const message = { type: signal.type, fromPeerId: signal.fromPeerId };
          if (signal.sdp) message.sdp = signal.sdp;
          if (signal.candidate) message.candidate = signal.candidate;
          deleteDoc(change.doc.ref).catch(logIgnored('src/services/realtimeRoomClient.js:signal-ack'));
          onMessage(message);
        });
      }, (error) => {
        onStatus('error', { code: 'signaling-unavailable', error });
      }));

      const eventQuery = query(
        collection(roomRef, 'room_events'),
        orderBy('createdAt', 'desc'),
        limit(40)
      );
      unsubs.push(onSnapshot(eventQuery, (snap) => {
        snap.docChanges().forEach((change) => {
          if (change.type !== 'added') return;
          const event = change.doc.data() || {};
          if (!event.fromPeerId || event.fromPeerId === peerId) return;
          onMessage({ type: event.type, ...(event.payload || {}), fromPeerId: event.fromPeerId });
        });
      }, (error) => {
        onStatus('error', { code: 'room-events-unavailable', error });
      }));

      heartbeat = unrefTimer(setInterval(() => {
        if (closed) return;
        updateDoc(meRef, { lastSeenMs: Date.now(), updatedAt: serverTimestamp() }).catch(logIgnored('src/services/realtimeRoomClient.js:presence-heartbeat'));
      }, 25000));

      if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', handleUnload);
      }
      started = true;
      onStatus('connected', { roomId, transport: 'firestore' });
    };

    const send = (payload) => {
      if (!started || closed || !fsmod) return false;
      const { collection, addDoc, updateDoc, serverTimestamp } = fsmod;
      const type = payload?.type;
      if (!type) return false;

      if (type === 'ping') {
        updateDoc(meRef, { lastSeenMs: Date.now(), updatedAt: serverTimestamp() }).catch(logIgnored('src/services/realtimeRoomClient.js:presence-ping'));
        return true;
      }
      if (type === 'leave') {
        cleanupOwnParticipant();
        return true;
      }
      if (type === 'rtc-offer' || type === 'rtc-answer' || type === 'rtc-ice') {
        const signal = {
          type,
          fromPeerId: peerId,
          fromUid: userId,
          toPeerId: payload.targetPeerId,
          createdAt: serverTimestamp(),
        };
        if (payload.sdp) signal.sdp = payload.sdp;
        if (payload.candidate) signal.candidate = payload.candidate;
        addDoc(collection(roomRef, 'signals'), signal)
          .catch(logIgnored('src/services/realtimeRoomClient.js:signal-send'));
        return true;
      }

      const { type: _type, targetPeerId: _target, ...rest } = payload;
      addDoc(collection(roomRef, 'room_events'), {
        type,
        payload: rest,
        fromPeerId: peerId,
        fromUid: userId,
        createdAt: serverTimestamp(),
      }).catch(logIgnored('src/services/realtimeRoomClient.js:event-send'));
      return true;
    };

    const close = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) { clearInterval(heartbeat); heartbeat = null; }
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', handleUnload);
      }
      for (const unsub of unsubs) {
        try { unsub(); } catch (e) { logIgnored('src/services/realtimeRoomClient.js:unsubscribe')(e); }
      }
      unsubs.length = 0;
      cleanupOwnParticipant();
    };

    return { start, send, close };
  }

  return {
    async joinRoom(roomId, { userId = '', displayName = 'Participant', role = 'listener', stream = null } = {}) {
      if (typeof window === 'undefined' || !roomId) return;

      this.leaveRoom();
      activeRoomId = roomId;
      localRole = role;
      localMediaStream = stream;
      localPeerId = `peer_${userId || 'anon'}_${Date.now().toString(36)}`;

      const wsUrl = import.meta.env?.VITE_REALTIME_WS_URL || '';
      const onInbound = (msg) => { handleMessage(msg); };

      if (wsUrl) {
        let authToken = '';
        try {
          const auth = await getAuthInstance();
          authToken = (await auth?.currentUser?.getIdToken?.()) || '';
        } catch {
          authToken = '';
        }
        if (!activeRoomId || activeRoomId !== roomId) return;
        try {
          ws = new WebSocket(wsUrl);
        } catch {
          emit({ type: 'error', code: 'signaling-unavailable' });
          return;
        }
        ws.onopen = () => {
          sendJson({
            type: 'join',
            roomId: activeRoomId,
            peerId: localPeerId,
            userId,
            displayName,
            role: localRole,
            authToken,
          });
          pingTimer = unrefTimer(setInterval(() => { sendJson({ type: 'ping' }); }, 25000));
          authRefreshTimer = unrefTimer(setInterval(async () => {
            if (!ws || ws.readyState !== 1) return;
            try {
              const auth = await getAuthInstance();
              const freshToken = await auth?.currentUser?.getIdToken?.(true);
              if (freshToken) {
                sendJson({ type: 'auth-refresh', authToken: freshToken });
              }
            } catch (error) {
              logIgnored('src/services/realtimeRoomClient.js:auth-refresh')(error);
            }
          }, 40 * 60 * 1000));
          emit({ type: 'connected', roomId: activeRoomId });
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data !== 'string') return;
          try {
            onInbound(JSON.parse(ev.data));
          } catch (error) { logIgnored('src/services/realtimeRoomClient.js:441')(error);
            // ignore malformed frames
          }
        };
        ws.onclose = () => {
          if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
          if (authRefreshTimer) { clearInterval(authRefreshTimer); authRefreshTimer = null; }
          emit({ type: 'disconnected' });
        };
        transport = {
          send: (payload) => {
            if (ws && ws.readyState === 1) {
              ws.send(JSON.stringify(payload));
              return true;
            }
            return false;
          },
          close: () => {},
        };
        return;
      }

      transport = createFirestoreTransport({
        roomId,
        peerId: localPeerId,
        userId,
        displayName,
        role: localRole,
        onMessage: onInbound,
        onStatus: (status, detail) => emit({ type: status, ...detail }),
      });
      await transport.start();
    },

    setLocalStream(stream, role = 'speaker') {
      localMediaStream = stream;
      localRole = role;
      sendJson({ type: 'speaker-state', role });
      for (const [remotePeerId, pc] of peers.entries()) {
        if (stream) {
          stream.getTracks().forEach((track) => {
            const existing = pc.getSenders().find((s) => s.track && s.track.kind === track.kind);
            if (existing) {
              existing.replaceTrack(track).catch(logIgnored('src/services/realtimeRoomClient.js:273'));
            } else {
              pc.addTrack(track, stream);
            }
          });
          initiateOffer(remotePeerId);
        }
      }
    },

    broadcast(eventType, data = {}) {
      return sendJson({ type: eventType, ...data });
    },

    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    leaveRoom() {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (authRefreshTimer) {
        clearInterval(authRefreshTimer);
        authRefreshTimer = null;
      }
      closeAllPeers();
      if (transport) {
        try { transport.close(); } catch (e) { logIgnored('src/services/realtimeRoomClient.js:transport-close')(e); }
        transport = null;
      }
      if (ws) {
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'leave' }));
          }
          ws.close();
        } catch (error) { logIgnored('src/services/realtimeRoomClient.js:518')(error);
          // noop
        }
        ws = null;
      }
      activeRoomId = null;
      localMediaStream = null;
    },
  };
}

export default createRealtimeRoomClient;
