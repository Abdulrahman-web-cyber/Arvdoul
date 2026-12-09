import { asArray } from '../utils/collectionShape.js';

describe('asArray normalises Firestore list shapes', () => {
  test('keeps a real array', () => {
    const input = [{ id: 'a' }, { id: 'b' }];
    expect(asArray(input)).toBe(input);
  });

  test('converts a keyed object map to its values', () => {
    expect(asArray({ a: { id: 'a' }, b: { id: 'b' } })).toEqual([{ id: 'a' }, { id: 'b' }]);
  });

  test('returns an empty array for null, undefined and scalars', () => {
    expect(asArray(null)).toEqual([]);
    expect(asArray(undefined)).toEqual([]);
    expect(asArray('not-a-list')).toEqual([]);
    expect(asArray(42)).toEqual([]);
  });
});
