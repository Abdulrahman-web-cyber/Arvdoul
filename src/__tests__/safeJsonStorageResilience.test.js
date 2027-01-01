// src/__tests__/safeJsonStorageResilience.test.js
//
// Device storage is shared, user-writable and survives across sessions, so a
// corrupt value must never crash a screen. These pin the crash-proof parser and
// the two call sites that previously parsed storage on a render path or
// re-rendered the whole message thread on every parent render.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { safeJsonParse } from '../utils/safeJson.js';

const read = (rel) => readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('safeJsonParse', () => {
  it('parses valid JSON', () => {
    expect(safeJsonParse('{"a":1}', {})).toEqual({ a: 1 });
    expect(safeJsonParse('[1,2,3]', [])).toEqual([1, 2, 3]);
  });

  it('returns the fallback for corrupt or missing values instead of throwing', () => {
    expect(safeJsonParse('{not json', { safe: true })).toEqual({ safe: true });
    expect(safeJsonParse('', {})).toEqual({});
    expect(safeJsonParse(null, { x: 1 })).toEqual({ x: 1 });
    expect(safeJsonParse(undefined, [])).toEqual([]);
    expect(safeJsonParse(42, {})).toEqual({});
  });
});

describe('storage parse wiring', () => {
  it('email verification never raw-parses signup storage', () => {
    const src = read('src/screens/VerifyEmailScreen.jsx');
    expect(src).toContain('safeJsonParse(');
    expect(src).not.toMatch(/JSON\.parse\(\s*sessionStorage/);
    expect(src).not.toMatch(/JSON\.parse\([^)]*localStorage/);
  });

  it('the chat thread passes a stable delete handler so memoized bubbles are not re-rendered per parent render', () => {
    const src = read('src/screens/ChatScreen.jsx');
    expect(src).toContain('handleDeleteRequest');
    expect(src).toMatch(/onDelete=\{handleDeleteRequest\}/);
    expect(src).not.toContain('onDelete={(m) => setDeleteTarget(m)}');
  });
});
