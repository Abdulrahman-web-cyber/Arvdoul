// src/services/spacesService.js

import { logIgnored } from '../utils/logIgnored.js';
import { svcLogger } from './ServiceKit.js';
import { getFirestoreInstance } from '../firebase/firebase.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { pickDisplayName, resolveActorName } from './profileReadModel.js';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

const log = svcLogger('spacesService');

class SpacesService {
  constructor() {
    this.activeRoomId = null;
    this.listeners = new Set();

    // WebRTC signaling
    this.peerConnection = null;
    this.localStream = null;
    this.remoteStream = null;
    this.signalingUnsubscribe = null;
    this.spacesUnsubscribe = null;
    this.candidateUnsubs = [];
  }

  _applyIceCandidates(changes, side) {
    for (const change of changes) {
      if (change.type !== 'added') continue;
      const pc = this.peerConnection;
      if (!pc) continue;
      const data = change.doc.data();
      Promise.resolve(pc.addIceCandidate(new RTCIceCandidate(data)))
        .catch((error) => log.warn('ICE candidate rejected', { side, error: error?.message }));
    }
  }

  /**
   * Initializes RTCPeerConnection with STUN servers and links to Firestore signaling rooms.
   */
  async createSignalRoom(spaceId, isHost, onTrackCallback) {
    const firestore = await getFirestoreInstance();
    const { doc, setDoc, onSnapshot, collection, addDoc } = await import('firebase/firestore');

    const configuration = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    };

    this.peerConnection = new RTCPeerConnection(configuration);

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

    const roomRef = doc(firestore, 'signaling_rooms', spaceId);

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

      this.signalingUnsubscribe = onSnapshot(roomRef, async (snapshot) => {
        const pc = this.peerConnection;
        if (!pc) return;
        const data = snapshot.data();
        if (data?.answer && !pc.currentRemoteDescription) {
          const rtcAnswer = new RTCSessionDescription(data.answer);
          await pc.setRemoteDescription(rtcAnswer);
        }
      }, (err) => log.warn('[spacesService] subscription error', err));

      const clientCandidatesCol = collection(roomRef, 'clientCandidates');
      const candUnsub = onSnapshot(clientCandidatesCol, (snapshot) => {
        this._applyIceCandidates(snapshot.docChanges(), 'client');
      }, (err) => log.warn('[spacesService] subscription error', err));
      this.candidateUnsubs.push(candUnsub);

    } else {
      const roomSnap = doc(firestore, 'signaling_rooms', spaceId);
      this.signalingUnsubscribe = onSnapshot(roomSnap, async (snapshot) => {
        const pc = this.peerConnection;
        if (!pc) return;
        const data = snapshot.data();
        if (data?.offer && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);

          await setDoc(roomRef, { answer: { type: answer.type, sdp: answer.sdp } }, { merge: true });
        }
      }, (err) => log.warn('[spacesService] subscription error', err));

      const hostCandidatesCol = collection(roomRef, 'hostCandidates');
      const candUnsub = onSnapshot(hostCandidatesCol, (snapshot) => {
        this._applyIceCandidates(snapshot.docChanges(), 'host');
      }, (err) => log.warn('[spacesService] subscription error', err));
      this.candidateUnsubs.push(candUnsub);
    }
  }

  /**
   * Fetches active spaces from Firestore.
   */
  /**
   * Hosts whose live spaces must not surface for the viewer: blocked,
   * blocked-by and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds spaces rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async getActiveSpaces(category = 'All', viewerId = null) {
    log.info('Fetching active spaces from Firestore', { category });
    try {
      const firestore = await getFirestoreInstance();
      const { collection, getDocs, query, where, orderBy, limit } = await import('firebase/firestore');

      const hiddenAuthors = await this._getHiddenAuthors(viewerId);
      const spacesCol = collection(firestore, 'spaces');
      // Only genuinely live spaces: without the `isLive` filter the list
      // accumulated every space ever created (nothing ends a space), so the
      // "Discover Live Lounges" rail filled with dead rooms.
      const hasCat = Boolean(category && category !== 'All');
      let snapshot;
      if (hasCat) {
        snapshot = await getDocs(query(spacesCol, where('category', '==', category), where('isLive', '==', true), limit(30)));
      } else if (hasSparkIndexHint('spaces_active_order')) {
        snapshot = await getDocs(query(spacesCol, where('isLive', '==', true), limit(30)));
      } else {
        try {
          snapshot = await getDocs(query(spacesCol, where('isLive', '==', true), orderBy('startedAt', 'desc'), limit(30)));
        } catch (err) {
          if (!isMissingIndexError(err)) throw err;
          markSparkIndexMissing('spaces_active_order');
          snapshot = await getDocs(query(spacesCol, where('isLive', '==', true), limit(30)));
        }
      }
      const items = [];
      sortDocsByTimestampDesc(snapshot.docs, 'startedAt').forEach(docSnap => {
        const data = docSnap.data();
        if (hiddenAuthors.has(data.hostId)) return;
        items.push({ id: docSnap.id, ...data });
      });

      return items;
    } catch (err) {
      // A failed read is not "no live spaces": rethrow so SpacesScreen renders
      // its error state instead of an empty discovery rail.
      log.error('Error getting active spaces from Firestore', err);
      throw err;
    }
  }

  /**
   * Ends a space: flips `isLive` so it leaves the discover list, and stops the
   * host's local capture. Host-only server-side (the rules enforce ownership).
   */
  async endSpace(spaceId, userId) {
    if (!spaceId || !userId) return { success: false, error: 'Not signed in' };
    try {
      const firestore = await getFirestoreInstance();
      const { doc, updateDoc, serverTimestamp } = await import('firebase/firestore');
      await updateDoc(doc(firestore, 'spaces', spaceId), {
        isLive: false,
        endedAt: serverTimestamp(),
        endedBy: userId,
      });
      if (this.activeRoomId === spaceId) {
        this.stopAudio();
        this.activeRoomId = null;
      }
      return { success: true };
    } catch (err) {
      log.error('Error ending space', err);
      return { success: false, error: err.message };
    }
  }

  async getSpaceById(spaceId, viewerId = null) {
    try {
      const firestore = await getFirestoreInstance();
      const { doc, getDoc } = await import('firebase/firestore');
      const docRef = doc(firestore, 'spaces', spaceId);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const space = { id: snap.id, ...snap.data() };
        if (viewerId && space.hostId && space.hostId !== viewerId) {
          const hidden = await this._getHiddenAuthors(viewerId);
          if (hidden.has(space.hostId)) return null;
        }
        return space;
      }
    } catch (err) {
      log.error('Error getting space by ID', err);
    }
    return null;
  }

  async createSpace({ title, category = 'General', hostUser }) {
    if (!hostUser?.uid) {
      throw new Error('Sign in to start a space');
    }
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle || cleanTitle.length > 120) {
      throw new Error('A space needs a title of 1-120 characters.');
    }
    log.info('Creating new live space in Firestore', { title: cleanTitle, category });
    const firestore = await getFirestoreInstance();
    const { collection, addDoc } = await import('firebase/firestore');

    // Honest host identity: real user fields only; no fabricated names,
    // handles, avatars or "Verified" badges.
    const newSpace = {
      title: cleanTitle,
      category,
      isLive: true,
      startedAt: Date.now(),
      hostId: hostUser.uid,
      host: {
        id: hostUser.uid,
        name: pickDisplayName([hostUser.displayName, hostUser.username], { fallback: null }),
        username: hostUser.username ? `@${hostUser.username}` : null,
        avatar: hostUser.photoURL || null,
        isVerified: hostUser.isVerified === true
      },
      speakers: [],
      audienceCount: 1,
      listeners: [{
        id: hostUser.uid,
        name: pickDisplayName([hostUser.displayName, hostUser.username], { fallback: null }),
        avatar: hostUser.photoURL || null,
      }],
      // The signaling rules resolve membership from this array, so the host
      // must be seeded here or `signaling_rooms/{spaceId}` denies the host's
      // own offer.
      participants: [hostUser.uid],
      raisedHands: [],
      tipsTotalCoins: 0
    };

    const docRef = await addDoc(collection(firestore, 'spaces'), newSpace);
    return { id: docRef.id, ...newSpace };
  }

  /**
 * coin tip: debits the sender via the server-authoritative coin ledger
   * (transferCoins CF, no client fallback) and credits the speaker. The space's
   * running tip total (`tipsTotalCoins`) is bumped by the same server
   * transaction — a client write here was always denied (only the host may
   * update a space, and a self-tip is rejected), so the total never moved.
   * Never lets a sender tip coins they do not have.
   */
  async sendTip(spaceId, amount, speakerId, senderId = null) {
    log.info('Tipping in space', { spaceId, amount, speakerId, senderId });
    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount <= 0) {
      return { success: false, error: 'Invalid tip amount' };
    }
    if (!senderId) {
      return { success: false, error: 'Sign in to send a tip' };
    }

    try {
      // Purchased-coin settlement: the speaker is credited in cash-denominated
      // creator earnings, never in transferable coins.
      const creatorEarnings = (await import('./creatorEarningsService.js')).default;
      const transfer = await creatorEarnings.sendTip({
        recipientUid: speakerId,
        amount: numericAmount,
        contextType: 'space',
        contextId: spaceId,
        idempotencyKey: newIdempotencyKey(),
      });
      if (!transfer?.success) {
        return { success: false, error: transfer?.message || 'Tip could not be processed' };
      }

      return { success: true };
    } catch (err) {
      log.error('Error sending tip in space', err);
      return { success: false, error: err.message };
    }
  }

  async toggleRaisedHand(spaceId, user, isRaising) {
    try {
      const firestore = await getFirestoreInstance();
      const { doc, updateDoc, arrayUnion, arrayRemove } = await import('firebase/firestore');
      const spaceRef = doc(firestore, 'spaces', spaceId);
      const handObject = {
        id: user.uid || user.id,
        name: resolveActorName([user.displayName, user.name], user.uid || user.id),
        avatar: user.photoURL || user.avatar || ''
      };
      if (isRaising) {
        await updateDoc(spaceRef, { raisedHands: arrayUnion(handObject) });
      } else {
        await updateDoc(spaceRef, { raisedHands: arrayRemove(handObject) });
      }
      return { success: true };
    } catch (err) {
      // Surface the failure: the screen used to show "Hand raised ✋" even when
      // the write was denied, so the hand state was never persisted.
      log.error('Error toggling raised hand', err);
      return { success: false, error: err.message };
    }
  }

  /**
   * Adds the member to the space roster and the `participants` array the
   * signaling rules read. Idempotent — re-joining keeps one roster entry.
   */
  async joinSpace(spaceId, user) {
    if (!spaceId || !user?.uid) {
      return { success: false, error: 'Sign in to join a space' };
    }
    try {
      const firestore = await getFirestoreInstance();
      const { doc, getDoc, runTransaction, arrayUnion } = await import('firebase/firestore');
      const spaceRef = doc(firestore, 'spaces', spaceId);
      const initialSnap = await getDoc(spaceRef).catch(() => null);
      const hostId = initialSnap?.exists?.() ? (initialSnap.data().hostId || initialSnap.data().host?.id) : null;
      if (hostId && hostId !== user.uid) {
        const hidden = await this._getHiddenAuthors(user.uid);
        if (hidden.has(hostId)) return { success: false, error: 'Space not available' };
      }
      const listener = {
        id: user.uid,
        name: pickDisplayName([user.displayName, user.username], { fallback: null }),
        avatar: user.photoURL || null,
      };
      await runTransaction(firestore, async (tx) => {
        const snap = await tx.get(spaceRef);
        if (!snap.exists()) throw new Error('Space not found');
        const data = snap.data();
        if (data.isLive === false) throw new Error('This space has ended');
        const already = (data.participants || []).includes(user.uid);
        if (already) return;
        const listeners = [...(data.listeners || []), listener];
        tx.update(spaceRef, {
          listeners,
          participants: arrayUnion(user.uid),
          audienceCount: listeners.length,
        });
      });
      return { success: true };
    } catch (err) {
      log.error('Error joining space', err);
      return { success: false, error: err.message };
    }
  }

  /** Removes the member from the roster + participants array. */
  async leaveSpace(spaceId, userId) {
    if (!spaceId || !userId) return { success: false, error: 'Not signed in' };
    try {
      const firestore = await getFirestoreInstance();
      const { doc, runTransaction, arrayRemove } = await import('firebase/firestore');
      const spaceRef = doc(firestore, 'spaces', spaceId);
      await runTransaction(firestore, async (tx) => {
        const snap = await tx.get(spaceRef);
        if (!snap.exists()) return;
        const data = snap.data();
        const listeners = (data.listeners || []).filter((l) => l.id !== userId);
        tx.update(spaceRef, {
          listeners,
          participants: arrayRemove(userId),
          audienceCount: listeners.length,
        });
      });
      return { success: true };
    } catch (err) {
      log.error('Error leaving space', err);
      return { success: false, error: err.message };
    }
  }

  /**
   * Opens the microphone and wires it into the real signaling room, returning
   * the remote stream via `onRemoteTrack`. Honest failure: throws if the mic
   * permission is refused instead of pretending the user is on stage.
   */
  async startAudio(spaceId, user, { isHost = false, onRemoteTrack } = {}) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is not supported in this browser.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    this.localStream = stream;
    this.activeRoomId = spaceId;
    try {
      await this.createSignalRoom(spaceId, isHost, onRemoteTrack);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
      throw err;
    }
    return stream;
  }

  /** Stops the local microphone tracks (and clears the peer connection). */
  stopAudio() {
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    this.destroy();
  }

  destroy() {
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    if (this.signalingUnsubscribe) {
      this.signalingUnsubscribe();
      this.signalingUnsubscribe = null;
    }
    if (Array.isArray(this.candidateUnsubs) && this.candidateUnsubs.length > 0) {
      this.candidateUnsubs.forEach((unsub) => {
        try { unsub(); } catch (error) { logIgnored('src/services/spacesService.js:427')(error); /* noop */ }
      });
      this.candidateUnsubs = [];
    }
    if (this.spacesUnsubscribe) {
      this.spacesUnsubscribe();
      this.spacesUnsubscribe = null;
    }
  }
}

export const spacesService = new SpacesService();
export default spacesService;

