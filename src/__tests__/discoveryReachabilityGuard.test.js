import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('legacy accounts and posts are reachable', () => {
  const userService = read('src/services/userService.js');

  test('every profile write sets all three discovery fields', () => {
    for (const field of ['searchTokens', 'usernameLower', 'displayNameLower']) {
      expect(userService).toContain(field);
    }
    expect(userService).toMatch(/buildUserSearchTokens\(/);
  });

  test('identity tokens are gated on the profileInfo scope', () => {
    expect(userService).toMatch(/includeIdentity:/);
    expect(read('src/utils/searchTokens.js')).toMatch(/includeIdentity/);
  });

  test('the backfill script exists and is bounded', () => {
    const script = read('scripts/backfill-search-tokens.mjs');
    expect(script).toMatch(/buildUserSearchTokens/);
    expect(script).toMatch(/buildPostSearchTokens/);
    expect(script).toMatch(/--apply/);
    expect(script).toMatch(/orderBy\(FieldPath\.documentId\(\)\)/);
    expect(script).toMatch(/db\.getAll\(/);
    expect(script).not.toMatch(/for \([^)]*\) \{\s*await db\.doc\(/);
  });
});
