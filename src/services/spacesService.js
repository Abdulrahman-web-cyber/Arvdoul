// src/services/spacesService.js

import { svcLogger } from './ServiceKit.js';
import { getFirestoreInstance } from '../firebase/firebase.js';
import { newIdempotencyKey } from '../utils/IdempotencyKey.js';
import { pickDisplayName, resolveActorName } from './profileReadModel.js';
import { GROUP_MAX_PARTICIPANTS } from '../shared/messagingLimits.cjs';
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

    this.localStream = null;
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
    const firestore = await getFirestoreInstance();
    const { doc, getDoc } = await import('firebase/firestore');
    const snap = await getDoc(doc(firestore, 'spaces', spaceId));
    if (!snap.exists()) return null;
    const space = { id: snap.id, ...snap.data() };
    if (viewerId && space.hostId && space.hostId !== viewerId) {
      const hidden = await this._getHiddenAuthors(viewerId);
      if (hidden.has(space.hostId)) return null;
    }
    return space;
  }

  async createSpace({ title, category = 'General', hostUser }) {
    if (!hostUser?.uid) {
      throw new Error('Sign in to start a space');
    }
    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle || cleanTitle.length > 120) {
      throw new Error('A space needs a title of 1-120 characters.');
    }
    const cleanCategory = typeof category === 'string' && category.trim()
      ? category.trim().slice(0, 60)
      : 'General';
    log.info('Creating new live space in Firestore', { title: cleanTitle, category: cleanCategory });
    const firestore = await getFirestoreInstance();
    const { collection, addDoc } = await import('firebase/firestore');

    // Honest host identity: real user fields only; no fabricated names,
    // handles, avatars or "Verified" badges.
    const newSpace = {
      title: cleanTitle,
      category: cleanCategory,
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
      speakerIds: [hostUser.uid],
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

  async promoteSpeaker(spaceId, hostUid, targetUser) {
    if (!spaceId || !hostUid || !targetUser?.uid) return { success: false, error: 'Invalid speaker' };
    try {
      const firestore = await getFirestoreInstance();
      const { doc, getDoc, updateDoc, arrayUnion } = await import('firebase/firestore');
      const ref = doc(firestore, 'spaces', spaceId);
      const snap = await getDoc(ref);
      if (!snap.exists()) return { success: false, error: 'Space not found' };
      const data = snap.data();
      if (data.hostId !== hostUid && data.host?.id !== hostUid) {
        return { success: false, error: 'Only the host can invite speakers' };
      }
      if ((data.speakers || []).some((sp) => sp?.id === targetUser.uid)) {
        return { success: true };
      }
      await updateDoc(ref, {
        speakerIds: arrayUnion(targetUser.uid),
        speakers: arrayUnion({
          id: targetUser.uid,
          name: resolveActorName([targetUser.displayName, targetUser.username], targetUser.uid),
          avatar: targetUser.photoURL || null,
          isMuted: false,
        }),
      });
      return { success: true };
    } catch (err) {
      log.error('Error promoting speaker', err);
      return { success: false, error: err.message };
    }
  }

  async demoteSpeaker(spaceId, hostUid, targetUid) {
    if (!spaceId || !hostUid || !targetUid) return { success: false, error: 'Invalid speaker' };
    try {
      const firestore = await getFirestoreInstance();
      const { doc, getDoc, updateDoc, arrayRemove } = await import('firebase/firestore');
      const ref = doc(firestore, 'spaces', spaceId);
      const snap = await getDoc(ref);
      if (!snap.exists()) return { success: false, error: 'Space not found' };
      const data = snap.data();
      if (data.hostId !== hostUid && data.host?.id !== hostUid) {
        return { success: false, error: 'Only the host can remove speakers' };
      }
      const existing = Array.isArray(data.speakers)
        ? data.speakers.find((sp) => sp?.id === targetUid)
        : null;
      await updateDoc(ref, {
        speakerIds: arrayRemove(targetUid),
        ...(existing ? { speakers: arrayRemove(existing) } : {}),
      });
      return { success: true };
    } catch (err) {
      log.error('Error demoting speaker', err);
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
        const participants = Array.isArray(data.participants) ? data.participants : [];
        const listeners = Array.isArray(data.listeners) ? data.listeners : [];
        const alreadyParticipant = participants.includes(user.uid);
        const alreadyListener = listeners.some((entry) => entry?.id === user.uid);
        if ((!alreadyParticipant && participants.length >= GROUP_MAX_PARTICIPANTS)
          || (!alreadyListener && listeners.length >= GROUP_MAX_PARTICIPANTS)) {
          throw new Error('This space is full');
        }
        if (alreadyParticipant && alreadyListener) return;
        const nextListeners = alreadyListener ? listeners : [...listeners, listener];
        tx.update(spaceRef, {
          listeners: nextListeners,
          participants: arrayUnion(user.uid),
          audienceCount: nextListeners.length,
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
    // The room transport owns the peer connection; the screen passes this
    // stream to realtimeRoomClient.setLocalStream after it resolves.
    void isHost;
    void onRemoteTrack;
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
    this.activeRoomId = null;
    this.localStream = null;
  }
}

export const spacesService = new SpacesService();
export default spacesService;

