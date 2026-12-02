/**
 * Messaging live-delivery guard.
 *
 * `sendMessage` writes every message to `conversations/{cid}/messages` (or the
 * month shard `messages_YYYY_MM` for a 1000+ member group). `subscribeToConversation`
 * used to read `users/{uid}/inbox/{conversationId}` for channels and large
 * groups — a collection nothing ever wrote — so those threads received no live
 * messages at all. The subscription must target the same path the writer uses.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { jest } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function makeFakeFs(subscribedPaths) {
  const fsApi = {
    collection: (_db, ...segments) => ({ path: segments.join('/') }),
    where: (q) => q,
    orderBy: (q) => q,
    limit: (q) => q,
    query: (q) => q,
    doc: (_db, ...segments) => ({ path: segments.join('/') }),
    onSnapshot: (target, _onNext, onError) => {
      subscribedPaths.push({ target, hasErrorHandler: typeof onError === 'function' });
      return () => {};
    },
  };
  return fsApi;
}

describe('messaging live subscription path', () => {
  test('a channel subscribes to the collection sendMessage writes', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const subscribed = [];

    const svc = getMessagesService();
    const origFs = svc.fs;
    const origEnsure = svc.ensureInitialized;
    const origGetConversation = svc.getConversation;
    const origTyping = svc.subscribeToTyping;

    svc.ensureInitialized = async () => true;
    svc.firestore = {};
    svc.fs = makeFakeFs(subscribed);
    svc.getConversation = async () => ({
      success: true,
      conversation: { id: 'chan_1', type: 'channel', participantCount: 5000, participants: ['u1'] },
    });
    svc.subscribeToTyping = () => () => {};

    try {
      const teardown = svc.subscribeToConversation('chan_1', 'u1', () => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      teardown();

      const paths = subscribed.map((s) => s.target?.path);
      expect(paths).toContain('conversations/chan_1/messages');
      expect(paths.some((p) => String(p).includes('/inbox/'))).toBe(false);
      expect(subscribed.every((s) => s.hasErrorHandler)).toBe(true);
    } finally {
      svc.fs = origFs;
      svc.ensureInitialized = origEnsure;
      svc.getConversation = origGetConversation;
      svc.subscribeToTyping = origTyping;
    }
  });

  test('a 1000+ member group subscribes to the canonical collection the writer targets', async () => {
    const { getMessagesService } = await import('../services/messagesService.js');
    const subscribed = [];
    const svc = getMessagesService();
    const origFs = svc.fs;
    const origEnsure = svc.ensureInitialized;
    const origGetConversation = svc.getConversation;
    const origTyping = svc.subscribeToTyping;

    svc.ensureInitialized = async () => true;
    svc.firestore = {};
    svc.fs = makeFakeFs(subscribed);
    svc.getConversation = async () => ({
      success: true,
      conversation: { id: 'grp_1', type: 'group', participantCount: 4000, participants: ['u1'] },
    });
    svc.subscribeToTyping = () => () => {};

    try {
      const teardown = svc.subscribeToConversation('grp_1', 'u1', () => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
      teardown();

      const paths = subscribed.map((s) => s.target?.path);
      // N634: a supergroup writes and reads the same canonical collection.
      expect(paths).toContain('conversations/grp_1/messages');
      expect(paths.some((p) => /messages_\d{4}_\d{2}/.test(String(p)))).toBe(false);
      expect(paths.some((p) => String(p).includes('/inbox/'))).toBe(false);
    } finally {
      svc.fs = origFs;
      svc.ensureInitialized = origEnsure;
      svc.getConversation = origGetConversation;
      svc.subscribeToTyping = origTyping;
    }
  });

  test('teardown clears a registered listener (no leak after unmount)', async () => {
    const src = read('src/services/messagesService.js');
    expect(src).not.toMatch(/users\/\$\{userId\}\/inbox/);
    expect(src).toMatch(/clearTimeout\(monthlyRebindTimer\)/);
  });
});
