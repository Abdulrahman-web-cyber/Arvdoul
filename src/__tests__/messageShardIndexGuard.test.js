/**
 * N634 — supergroup message month-shards could never be indexed.
 *
 * Messages for groups above the supergroup threshold were written to
 * `conversations/{id}/messages_YYYY_MM`. A Firestore composite index is bound
 * to a collection *id*, so the query those shards use (`isDeleted == false` +
 * `orderBy('createdAt','desc')`) had no index for the current month — and could
 * never have one for any future month. Every supergroup chat failed with
 * "The query requires an index".
 *
 * The canonical collection is `messages` for every conversation; legacy shard
 * documents are folded in by `functions/messaging.js#migrateMessageShards`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const CLIENT = read('src/services/messagesService.js');
const SERVER = read('functions/messaging.js');
const STORIES = read('functions/stories.js');

describe('N634 · one canonical message collection', () => {
  test('the client never builds a month-sharded message path', () => {
    expect(CLIENT).not.toMatch(/messages_\$\{year\}_\$\{month\}/);
    expect(CLIENT).toMatch(/return `conversations\/\$\{conversationId\}\/messages`;/);
  });

  test('no server module builds a month-sharded message path', () => {
    expect(SERVER).not.toMatch(/messages_\$\{year\}_\$\{month\}/);
    expect(STORIES).not.toMatch(/messages_\$\{year\}_\$\{month\}/);
  });

  test('the client read path is a single bounded page', () => {
    const fn = CLIENT.slice(
      CLIENT.indexOf('async _fetchMessagesFromShards('),
      CLIENT.indexOf('async _shouldSendPushNotification(')
    );
    expect(fn).toMatch(/limit\(limit \+ 1\)/);
    expect(fn).not.toMatch(/for \(let pass = 0/);
  });

  test('the main thread never includes reply rows (T23)', () => {
    expect(CLIENT).toContain('rawMessages.filter((m) => !m.threadId)');
    expect(CLIENT).not.toMatch(/else if \(threadId === undefined\) q = this\.fs\.query\(q, this\.fs\.where\('threadId', '==', null\)\)/);
  });

  test('the index the canonical query needs is declared', () => {
    const indexes = JSON.parse(read('firestore.indexes.json'));
    const found = indexes.indexes.some((idx) => (
      idx.collectionGroup === 'messages'
      && JSON.stringify(idx.fields.map((f) => f.fieldPath)) === JSON.stringify(['isDeleted', 'createdAt'])
    ));
    expect(found).toBe(true);
  });
});

describe('N634 · legacy shards are recoverable, not orphaned', () => {
  test('an admin-only, bounded, id-preserving migration exists', () => {
    const fn = SERVER.slice(SERVER.indexOf('exports.migrateMessageShards'));
    expect(fn).toMatch(/await assertAdmin\(context\)/);
    expect(fn).toMatch(/MESSAGE_SHARD_PATTERN/);
    expect(fn).toMatch(/limit\(pageSize\)/);
    expect(fn).toMatch(/startAfter\(afterId\)/);
    expect(fn).toMatch(/batch\.set\(canonical\.doc\(doc\.id\)/);
    expect(fn).toMatch(/_migratedFromShard: true/);
  });

  test('a migrated copy does not re-increment unread counters', () => {
    expect(SERVER).toMatch(/if \(data\._migratedFromShard === true\) return;/);
  });

  test('the rules still accept legacy shard names so the migration can read them', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/messages_\[0-9\]\{4\}_\[0-9\]\{2\}/);
  });
});
