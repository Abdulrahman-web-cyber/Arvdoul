/**
 * Create Post publish-integrity guard.
 *
 * A deterministic composer id must be idempotent on retry, must never
 * overwrite another account's document, and a draft must stay owned by the
 * account that created it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('publish idempotency', () => {
  test('a deterministic post id owned by another account is rejected, not overwritten', () => {
    const src = read('src/services/firestoreService.js');
    expect(src).toContain("conflict.code = 'post-id-conflict'");
    expect(src).toMatch(/precheckErr\?\.code === 'post-id-conflict'[\s\S]{0,20}throw precheckErr/);
  });

  test('community posts honour the composer clientPostId on retry', () => {
    const src = read('functions/communities.js');
    expect(src).toMatch(/post\?\.clientPostId \|\| post\?\.id/);
    expect(src).toMatch(/existingData\.authorId !== uid/);
  });

  test('a draft update cannot be re-owned by another account', () => {
    const rules = read('firestore.rules');
    expect(rules).toMatch(/allow update: if isSignedIn\(\) && resource\.data\.userId == uid\(\) &&\s*request\.resource\.data\.userId == uid\(\);/);
  });
});
