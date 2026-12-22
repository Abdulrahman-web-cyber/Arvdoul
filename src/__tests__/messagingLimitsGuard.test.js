import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const shared = require('../../src/shared/messagingLimits.cjs');
const synced = require('../../functions/messagingLimits.cjs');

describe('messaging bounds are one shared config', () => {
  test('the functions copy matches the shared config', () => {
    expect(synced).toEqual(shared);
    expect(shared.GROUP_MAX_PARTICIPANTS).toBe(250);
    expect(shared.DIRECT_MAX_PARTICIPANTS).toBe(2);
    expect(shared.GROUP_INVITE_BATCH_MAX).toBe(50);
    expect(shared.MAX_PENDING_JOIN_REQUESTS).toBe(200);
    expect(shared.UNREAD_INCREMENT_MAX_PARTICIPANTS).toBe(shared.GROUP_MAX_PARTICIPANTS);
  });

  test('the rules cap participants at the shared group limit', () => {
    expect(read('firestore.rules')).toMatch(/participants', \[\]\)\.size\(\) <= 250/);
  });

  test('every membership path refuses a full group', () => {
    const messaging = read('functions/messaging.js');
    expect(messaging).toMatch(/participants\.length >= GROUP_MAX_PARTICIPANTS/);
    expect(messaging).toMatch(/Object\.keys\(conv\.joinRequests \|\| \{\}\)\.length >= MAX_PENDING_JOIN_REQUESTS/);
    expect(messaging).toMatch(/slice\(0, GROUP_INVITE_BATCH_MAX\)/);
  });

  test('the client creation path enforces the direct cap', () => {
    const messages = read('src/services/messagesService.js');
    expect(messages).toMatch(/DIRECT_MAX_PARTICIPANTS/);
    expect(messages).toMatch(/cleanParticipants\.length < DIRECT_MAX_PARTICIPANTS/);
  });
});
