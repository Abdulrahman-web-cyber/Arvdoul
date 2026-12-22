import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';

// Spark projects cap composite indexes at 200. The repository currently needs
// 223, so production deployment requires billing. This guard freezes the count:
// every new query must replace/remove an index or be justified with billing.
const MAX_INDEXES = 223;

describe('Firestore index budget (N1056)', () => {
  it('does not grow past the reviewed index count', () => {
    const { indexes } = JSON.parse(fs.readFileSync('firestore.indexes.json', 'utf8'));
    expect(Array.isArray(indexes)).toBe(true);
    expect(indexes.length).toBeLessThanOrEqual(MAX_INDEXES);
  });
});
