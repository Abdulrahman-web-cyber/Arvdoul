import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGiftPolicy } = require('../../functions/giftPolicy.js');

function snapshot(exists, data) {
  return { exists, data: () => data };
}

function pathFor(name, filters) {
  const a = filters.find((f) => /^(blockerId|followerId)$/.test(f.field))?.value;
  const b = filters.find((f) => /^(blockedId|followingId)$/.test(f.field))?.value;
  return a && b ? `${name}/${a}_${b}` : `${name}/query`;
}

function matches(docs, name, filters) {
  return Object.entries(docs).filter(([path, data]) => {
    if (!path.startsWith(`${name}/`)) return false;
    const [a, b] = (path.split('/')[1] || '').split('_');
    return filters.every(({ field, value }) => {
      const actual = data?.[field]
        ?? (field === 'blockerId' || field === 'followerId' ? a
          : field === 'blockedId' || field === 'followingId' ? b : undefined);
      return actual === value;
    });
  });
}

function fakeDb(docs = {}) {
  const query = (name, filters = []) => ({
    __name: name,
    __filters: filters,
    path: pathFor(name, filters),
    where(field, op, value) {
      return query(name, [...filters, { field, op, value }]);
    },
    limit() {
      return this;
    },
    doc(id) {
      return { path: `${name}/${id}` };
    },
    async get() {
      const rows = matches(docs, name, filters);
      return {
        empty: rows.length === 0,
        docs: rows.map(([path, data]) => ({ path, data: () => data })),
      };
    },
  });
  return {
    doc: (p) => ({ path: p }),
    collection: (name) => query(name),
    getAll: async (...refs) => refs.map((r) => snapshot(
      Object.prototype.hasOwnProperty.call(docs, r.path),
      docs[r.path]
    )),
  };
}

const recipient = { settings: { privacy: { whoCanSendGifts: 'everyone' } } };

async function assert({ docs = {}, recipientData = recipient, transaction = null } = {}) {
  const policy = createGiftPolicy({ db: fakeDb(docs) });
  return policy.assertAllowed('recipient', 'sender', { recipientData, transaction });
}

describe('gift policy block gate', () => {
  test('a block in either direction denies the gift', async () => {
    await expect(assert({ docs: { 'blocks/sender_recipient': {} } }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(assert({ docs: { 'blocks/recipient_sender': {} } }))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });

  test('an unblocked pair is allowed', async () => {
    await expect(assert()).resolves.toBeUndefined();
  });

  test('the recipient privacy scope still applies', async () => {
    await expect(assert({ recipientData: { settings: { privacy: { whoCanSendGifts: 'none' } } } }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    await expect(assert({
      recipientData: { settings: { privacy: { whoCanSendGifts: 'friends' } } },
      docs: { 'follows/sender_recipient': {} },
    })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(assert({
      recipientData: { settings: { privacy: { whoCanSendGifts: 'friends' } } },
      docs: { 'follows/sender_recipient': {}, 'follows/recipient_sender': {} },
    })).resolves.toBeUndefined();
  });

  test('the block gate runs through the caller transaction', async () => {
    const reads = [];
    const db = fakeDb({ 'blocks/sender_recipient': {} });
    const transaction = {
      get: async (ref) => {
        reads.push(ref.path);
        if (ref.__filters) {
          const rows = matches({ 'blocks/sender_recipient': {} }, ref.__name, ref.__filters);
          return {
            empty: rows.length === 0,
            docs: rows.map(([path, data]) => ({ path, data: () => data })),
          };
        }
        return snapshot(true, recipient);
      },
    };
    const policy = createGiftPolicy({ db });
    await expect(policy.assertAllowed('recipient', 'sender', { transaction }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    expect(reads).toContain('blocks/sender_recipient');
    expect(reads).toContain('blocks/recipient_sender');
  });

  test('every coin-gift callable goes through the shared policy', () => {
    const monetization = fs.readFileSync(path.resolve(process.cwd(), 'functions/monetization.js'), 'utf8');
    for (const name of ['sendGift', 'sendMessageGift', 'sendLiveGift', 'sendLiveTip']) {
      const start = monetization.indexOf(`exports.${name} =`);
      expect(start).toBeGreaterThan(-1);
      const next = monetization.indexOf('exports.', start + 10);
      const body = monetization.slice(start, next === -1 ? undefined : next);
      expect(body).toContain('assertGiftPolicyAllowed(');
    }
    const creatorFinance = fs.readFileSync(path.resolve(process.cwd(), 'functions/creatorFinance.js'), 'utf8');
    expect(creatorFinance).toContain('assertGiftPolicyAllowed(');
  });
});
