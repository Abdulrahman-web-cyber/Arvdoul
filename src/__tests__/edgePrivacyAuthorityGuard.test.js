/**
 * Edge safety checks must use the same graph shape as the client/rules:
 * - `admins/{uid}` is the grant, never a client cache or a stale claim;
 * - a legacy block row can have an arbitrary id, so a deterministic point
 *   read is not a block check.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from '@jest/globals';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('Edge media and gift safety checks', () => {
  it('does not authorize media admin access from a client claim', () => {
    const src = read('supabase/functions/media-gateway/index.ts');
    expect(src).not.toContain('caller.claims?.admin');
    expect(src).toContain('adminFirestoreGetDoc(`admins/${caller.uid}`');
  });

  it('checks blocks by actor fields when Admin credentials are available', () => {
    const src = read('supabase/functions/media-gateway/index.ts');
    expect(src).toContain('blockerId');
    expect(src).toContain('blockedId');
    expect(src).toContain('adminFirestoreRunQuery');
  });

  it('checks restrict edges through the server reader', () => {
    const src = read('supabase/functions/media-gateway/index.ts');
    expect(src).toContain('async function isRestricted');
    expect(src).toContain('restricterId');
    expect(src).toContain('restrictedId');
  });

  it('checks Express media blocks/restricts by actor fields', () => {
    const src = read('server/mediaAuth.mjs');
    expect(src).not.toContain('caller.claims?.admin');
    expect(src).toContain('async query(collectionId');
    expect(src).toContain('async function isRestrictedByOwner');
    expect(src).toContain("field: 'blockerId'");
    expect(src).toContain("field: 'restrictedId'");
  });

  it('does not let a legacy user_settings privacy copy override the current settings', () => {
    const src = read('supabase/functions/social-gateway/index.ts');
    expect(src).toContain('const mergedPrivacy = { ...(settingsPrivacy || {}), ...(userPrivacy || {}) };');
    expect(src).not.toContain('settingsPrivacy?.whoCanCall || userPrivacy?.whoCanCall');
  });

  it('lets the current users.settings privacy copy win over the legacy user_settings copy', () => {
    const src = read('supabase/functions/_shared/giftPolicyServer.ts');
    expect(src).toContain('{ ...(settingsPrivacy || {}), ...(profilePrivacy || {}) }');
    expect(src).not.toContain('{ ...(profilePrivacy || {}), ...(settingsPrivacy || {}) }');
  });

  it('resolves followers/friends by actor fields, not a deterministic follow id', () => {
    const gift = read('supabase/functions/_shared/giftPolicyServer.ts');
    expect(gift).toContain('async function followEdgeExists');
    expect(gift).toContain("field: { fieldPath: 'followerId' }");
    expect(gift).toContain("field: { fieldPath: 'followingId' }");
    expect(gift).not.toContain('firestoreGetDoc(`follows/${senderUid}_${recipientUid}`');
    const edge = read('supabase/functions/social-gateway/index.ts');
    expect(edge).not.toContain('firestoreGetDoc(`follows/${caller.uid}_${calleeId}`');
  });

  it('checks Edge gift/block pairs by actor fields, not only the canonical id', () => {
    const src = read('supabase/functions/_shared/supabaseClient.ts');
    expect(src).toContain('async function hasBlockEdge');
    expect(src).toContain('compositeFilter');
    expect(src).not.toMatch(/firestoreDocExists\(`blocks\/\$\{uidA\}_\$\{uidB\}`/);
  });
});
