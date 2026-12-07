/**
 * Service surface guard (N626).
 *
 * `EnterpriseFirestoreService` is a class, but callers import the hand-built
 * singleton literal. A class method missing from that literal is `undefined`
 * at every call site, and a call written as `service.method?.(...)` resolves to
 * undefined silently — `subscribeToPostStats` was missing, so the realtime post
 * counter overlay never ran. The optional-call form was also invisible to
 * `serviceContract`, so nothing failed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// Intentionally not on the public singleton: lifecycle/private helpers.
const INTERNAL = new Set(['constructor', 'destroy', 'invalidateCache', 'invalidateCachePattern', 'getAuthInstance']);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return']);

describe('N626 · the firestore singleton exposes every public class method', () => {
  const source = read('src/services/firestoreService.js');
  const classBody = source.slice(source.indexOf('class EnterpriseFirestoreService'));
  const literal = source.slice(source.indexOf('const firestoreService = {'));
  const classMethods = [...classBody.matchAll(/^ {2}(?:async )?(?:static )?(?:get |set )?([A-Za-z_$][\w$]*)\s*\(/gm)]
    .map((m) => m[1])
    .filter((m) => !m.startsWith('_') && !INTERNAL.has(m) && !KEYWORDS.has(m));
  const exposed = new Set([...literal.matchAll(/^ {2}([A-Za-z_$][\w$]*):/gm)].map((m) => m[1]));

  test('no public method is reachable only on the class', () => {
    const missing = classMethods.filter((m) => !exposed.has(m)).sort();
    expect(missing).toEqual([]);
  });

  test('subscribeToPostStats is exposed (PostCard subscribes through it)', () => {
    expect(exposed.has('subscribeToPostStats')).toBe(true);
    expect(read('src/screens/PostCard.jsx')).toMatch(/firestoreService\.subscribeToPostStats\?\.\(|firestoreService\.subscribeToPostStats\(/);
  });
});

describe('N626 · the contract scan sees optional-call sites', () => {
  const contract = read('src/__tests__/serviceContract.test.js');

  test('the shared regex tolerates `service.method?.(`', () => {
    expect(contract).toMatch(/const SERVICE_CALL_RE = \/.*\(\?:\\\?\\\.\)\?/);
  });

  test('the guard carries a negative control for the optional-call form', () => {
    expect(contract).toContain("firestoreService.addAnswer?.(postId, text)");
  });
});
