import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

// Spark caps composite indexes at 200. `firestore.indexes.json` currently
// declares 165 (measured 2026-12-30), i.e. 35 below the cap. This guard freezes
// the real count so a new query must replace/remove an index or justify billing.
const MAX_INDEXES = 165;

describe('Firestore index budget (N1056)', () => {
  it('does not grow past the reviewed index count', () => {
    const { indexes } = JSON.parse(fs.readFileSync('firestore.indexes.json', 'utf8'));
    expect(Array.isArray(indexes)).toBe(true);
    expect(indexes.length).toBeLessThanOrEqual(MAX_INDEXES);
  });
});
