import { logIgnored } from '../utils/logIgnored.js';
// src/services/pollService.js
//
// Real-time community voting and creator opinion analytics in Firestore.

import { svcLogger } from './ServiceKit.js';
import { getFirestoreInstance } from '../firebase/firebase.js';
import { resolveActorName } from './profileReadModel.js';
import localforage from 'localforage';
import {
  hasSparkIndexHint,
  markSparkIndexMissing,
  isMissingIndexError,
  sortDocsByTimestampDesc,
} from '../utils/sparkIndexHints.js';

const log = svcLogger('pollService');

class PollService {
  constructor() {
    this.votedByUser = new Map(); // userId -> Map<pollId, optionId>
    this._loadedUsers = new Set();
  }

  _storageKey(userId) {
    return `arvdoul_polls_voted_history_${userId || 'anon'}`;
  }

  _getUserMap(userId) {
    const key = userId || 'anon';
    if (!this.votedByUser.has(key)) {
      this.votedByUser.set(key, new Map());
    }
    return this.votedByUser.get(key);
  }

  getCachedVote(userId, pollId) {
    if (!userId || !pollId) return null;
    return this.votedByUser.get(userId)?.get(pollId) || null;
  }

  async _initVotes(userId) {
    const key = userId || 'anon';
    if (this._loadedUsers.has(key)) return;
    this._loadedUsers.add(key);
    try {
      const saved = await localforage.getItem(this._storageKey(key));
      if (saved && typeof saved === 'object') {
        const map = this._getUserMap(key);
        Object.entries(saved).forEach(([pollId, val]) => {
          map.set(pollId, val);
        });
      }
    } catch (e) {
      log.warn('Poll vote history read failed', { error: e?.message });
    }
  }

  async _saveVotes(userId) {
    const key = userId || 'anon';
    try {
      const obj = {};
      this._getUserMap(key).forEach((val, pollId) => {
        obj[pollId] = val;
      });
      await localforage.setItem(this._storageKey(key), obj);
    } catch (e) {
      log.warn('Poll vote history write failed', { error: e?.message });
    }
  }

  /**
   * Creators whose polls must not surface for the viewer: blocked, blocked-by
   * and muted. Delegates to the graph spine (bounded, fails open).
   */
  async _getHiddenAuthors(viewerId) {
    if (!viewerId) return new Set();
    // A safety read failure withholds polls rather than showing hidden authors.
    const { getSocialGraphService } = await import('./socialGraphService.js');
    return getSocialGraphService().getHiddenAuthorIds(viewerId);
  }

  async getPolls(category = 'All', viewerId = null) {
    log.info('Fetching polls from Firestore', { category });
    try {
      const firestore = await getFirestoreInstance();
      const { collection, getDocs, query, where, orderBy, limit } = await import('firebase/firestore');

      const userVotes = viewerId ? this._getUserMap(viewerId) : new Map();
      if (viewerId) {
        await this._initVotes(viewerId);
      }
      const hiddenAuthors = await this._getHiddenAuthors(viewerId);
      const colRef = collection(firestore, 'polls');
      const hasCat = Boolean(category && category !== 'All');
      let snap;
      if (hasCat && hasSparkIndexHint('polls_cat_order')) {
        snap = await getDocs(query(colRef, where('category', '==', category), limit(40)));
      } else if (hasCat) {
        try {
          snap = await getDocs(query(colRef, where('category', '==', category), orderBy('createdAt', 'desc'), limit(40)));
        } catch (queryErr) {
          if (isMissingIndexError(queryErr)) {
            markSparkIndexMissing('polls_cat_order');
            snap = await getDocs(query(colRef, where('category', '==', category), limit(40)));
          } else {
            throw queryErr;
          }
        }
      } else {
        snap = await getDocs(query(colRef, orderBy('createdAt', 'desc'), limit(40)));
      }
      const rawDocs = [];
      sortDocsByTimestampDesc(snap.docs).forEach(docSnap => {
        const data = docSnap.data();
        if (hiddenAuthors.has(data.creatorId)) return;
        rawDocs.push({ id: docSnap.id, data });
      });

      const missingReceiptIds = viewerId
        ? rawDocs.map(({ id }) => id).filter((id) => !userVotes.get(id))
        : [];
      let remoteVotes = {};
      if (viewerId && missingReceiptIds.length > 0) {
        try {
          const { callFunction, FUNCTIONS } = await import('./callableService.js');
          const res = await callFunction(FUNCTIONS.GET_MY_POLL_VOTES, { pollIds: missingReceiptIds });
          if (res?.votes && typeof res.votes === 'object') {
            remoteVotes = res.votes;
          }
        } catch (error) { logIgnored('src/services/pollService.js:117')(error);
          // Vote receipt hydration is best-effort when offline or callable unavailable
        }
      }

      const items = rawDocs.map(({ id, data }) => {
        const remoteOptionId = remoteVotes[id] || null;
        if (remoteOptionId && viewerId) {
          userVotes.set(id, remoteOptionId);
        }
        const hasVoted = viewerId ? (userVotes.get(id) || remoteOptionId || null) : null;
        return { id, ...data, hasVoted };
      });

      if (viewerId && Object.keys(remoteVotes).length > 0) {
        this._saveVotes(viewerId).catch(logIgnored('src/services/pollService.js:124'));
      }

      items.sort((a, b) => {
        const ta = a.createdAt?.toMillis?.() ?? new Date(a.createdAt || 0).getTime();
        const tb = b.createdAt?.toMillis?.() ?? new Date(b.createdAt || 0).getTime();
        return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
      });

      return items;
    } catch (err) {
      // Rethrow instead of returning `[]`: a swallowed failure rendered as an
      // empty-but-successful list ("No polls yet") and made the screen's own
      // `catch { toast.error('Failed to load polls') }` unreachable.
      log.error('Error fetching polls from Firestore', err);
      throw err;
    }
  }

  // `_userCoins`/`_wagerCoins` are retained positionally for existing callers
  // (`PollsScreen` passes `0, 0, user`); prediction-market wagers were removed
  // (see `functions/polls.js#votePoll`), so the values are intentionally unused.
  async votePoll(pollId, optionId, _userCoins = 0, _wagerCoins = 0, user = null) {
    if (!user?.uid) {
      throw new Error('Sign in to vote');
    }
    // `userCoins`/`wagerCoins` are accepted for call-site compatibility but
    // ignored: prediction-market wagering was removed (it was a coin value sink
    // with no settlement engine — see functions/polls.js).
    log.info('Voting on poll (server-authoritative)', { pollId, optionId });

    // Server-authoritative vote: functions/polls.js votePoll atomically
    // increments counters and records the deterministic poll_votes doc
    // (${uid}_${pollId} — enforced by rules). Direct client writes to the poll
    // doc are denied by firestore.rules (creator/admin only), so there is no
    // client fallback.
    try {
      const { callFunction, FUNCTIONS } = await import('./callableService.js');
      const data = await callFunction(FUNCTIONS.VOTE_POLL, { pollId, optionId });
      const poll = data?.poll || {};
      await this._initVotes(user.uid);
      this._getUserMap(user.uid).set(pollId, optionId);
      await this._saveVotes(user.uid);
      return poll;
    } catch (err) {
      const code = String(err?.code || '');
      const msg = err?.message || String(err);
      if (code.includes('already-exists') || msg.toLowerCase().includes('already voted')) {
        await this._initVotes(user.uid);
        let actualOptionId = this.getCachedVote(user.uid, pollId);
        try {
          const { callFunction, FUNCTIONS } = await import('./callableService.js');
          const receipt = await callFunction(FUNCTIONS.GET_MY_POLL_VOTES, { pollIds: [pollId] });
          if (receipt?.votes?.[pollId]) {
            actualOptionId = receipt.votes[pollId];
            this._getUserMap(user.uid).set(pollId, actualOptionId);
            await this._saveVotes(user.uid);
          }
        } catch (receiptErr) {
          log.warn('Vote receipt lookup after duplicate vote failed', { pollId, error: receiptErr?.message });
        }
        const duplicateErr = new Error('You have already voted on this poll');
        duplicateErr.alreadyVoted = true;
        duplicateErr.votedOptionId = actualOptionId || null;
        throw duplicateErr;
      }
      const lowerMsg = msg.toLowerCase();
      const lowerCode = code.toLowerCase();
      if (lowerCode.includes('not-found') && (lowerMsg.includes('votepoll') || !lowerMsg.includes('poll not found'))) {
        throw new Error('Voting service is currently unavailable. Please try again shortly.');
      }
      if (lowerCode.includes('resource-exhausted') || lowerMsg.includes('rate_limit')) {
        throw new Error('You are voting too quickly. Please wait a moment.');
      }
      if (lowerCode.includes('failed-precondition') && lowerMsg.includes('closed')) {
        throw new Error('This poll has closed.');
      }
      if (lowerCode.includes('unavailable') || lowerMsg.includes('network') || lowerMsg.includes('failed to fetch')) {
        throw new Error('Voting service is temporarily unavailable. Please try again.');
      }
      if (lowerCode.includes('internal') || lowerMsg === 'internal') {
        throw new Error('Could not record your vote right now. Please try again.');
      }
      throw new Error(msg);
    }
  }

  async createPoll({ question, category = 'General', options = [], creator, durationHours = 168 }) {
    log.info('Creating poll in Firestore', { question });
    if (!creator?.uid) {
      throw new Error('Sign in to create a poll');
    }
    const questionText = typeof question === 'string' ? question.trim() : '';
    if (!questionText || questionText.length > 300) {
      throw new Error('A poll question must be between 1 and 300 characters.');
    }
    const cleanOptions = (Array.isArray(options) ? options : [])
      .map((opt) => (typeof opt === 'string' ? opt.trim() : ''))
      .filter(Boolean);
    if (cleanOptions.length < 2 || cleanOptions.length > 10) {
      throw new Error('A poll needs between 2 and 10 options.');
    }
    if (cleanOptions.some((opt) => opt.length > 120)) {
      throw new Error('Poll options are limited to 120 characters each.');
    }
    const normalizedOptions = cleanOptions.map((opt) => opt.toLowerCase().replace(/\s+/g, ' '));
    if (new Set(normalizedOptions).size !== normalizedOptions.length) {
      throw new Error('Poll options must be unique.');
    }
    const safeHours = Math.min(720, Math.max(1, Number(durationHours) || 168));
    const firestore = await getFirestoreInstance();
    const { collection, addDoc } = await import('firebase/firestore');
    const now = new Date();
    const pollDurationMs = safeHours * 60 * 60 * 1000;
    const newPoll = {
      question: questionText,
      category,
      creatorId: creator.uid,
      creator: {
        id: creator?.uid || null,
        name: resolveActorName([creator?.displayName, creator?.username], creator?.uid),
        username: creator?.username ? `@${creator.username}` : null,
        avatar: creator?.photoURL || null
      },
      totalVotes: 0,
      status: 'open',
      endsAt: new Date(now.getTime() + pollDurationMs).toISOString(),
      options: cleanOptions.map((optText, idx) => ({
        id: `opt-${idx}`,
        text: optText,
        votes: 0,
        percentage: 0
      })),
      createdAt: now.toISOString()
    };

    const docRef = await addDoc(collection(firestore, 'polls'), newPoll);
    return { id: docRef.id, ...newPoll, hasVoted: null };
  }
}

export const pollService = new PollService();
export default pollService;

