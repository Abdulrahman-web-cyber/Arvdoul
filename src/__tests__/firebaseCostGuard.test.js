/**
 * Firebase cost guard (REPOSITORY_RECONSTRUCTION_V1 §83).
 *
 * Firestore billing is an architectural property, not a runtime surprise. This
 * guard freezes the current number of unbounded collection reads (`getDocs`
 * without a `limit`) and realtime listeners (`onSnapshot`) per file. A future
 * change that adds a new unbounded read, a new listener, or increases a
 * frozen count fails here instead of silently shipping a larger bill.
 *
 * The counts are measured by `scripts/firebaseCostAnalyzer.cjs`, which resolves
 * a query bound through a single local variable hop and ignores single-document
 * reads. The baseline is intentionally allowed to shrink — reduce it whenever a
 * query is bounded or a listener removed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import costAnalyzer from '../../scripts/firebaseCostAnalyzer.cjs';

const { analyze, analyzeSource } = costAnalyzer;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const baseline = JSON.parse(
  fs.readFileSync(path.join(root, 'scripts', 'firebaseCostBaseline.json'), 'utf8'),
);

const current = analyze(root);

const compare = (kind, currentMap, baselineMap) => {
  const offenders = [];
  for (const [file, count] of Object.entries(currentMap)) {
    const allowed = baselineMap[file] ?? 0;
    if (count > allowed) offenders.push(`${file}: ${count} ${kind} (baseline ${allowed})`);
  }
  return offenders;
};

describe('Firebase cost guard (§83)', () => {
  test('no new unbounded Firestore collection reads', () => {
    const offenders = compare('unbounded reads', current.unboundedReads, baseline.unboundedReads);
    expect(offenders).toEqual([]);
  });

  test('no new realtime listeners', () => {
    const offenders = compare('listeners', current.listeners, baseline.listeners);
    expect(offenders).toEqual([]);
  });

  // The unbounded-read baseline is now empty: every `getDocs` in `src` is
  // provably limited. An empty baseline is only meaningful if the analyzer can
  // still *detect* an unbounded read, so prove that with a negative control.
  // (The old "baseline not empty" assertion was the opposite: it kept 78
  // phantom reads in the baseline and so hid any real regression among them.)
  test('the analyzer still detects an unbounded read (negative control)', () => {
    const unbounded = [
      "const q = query(collection(db, 'posts'));",
      'const snap = await getDocs(q);',
    ].join('\n');
    const bounded = [
      "const q = query(collection(db, 'posts'), limit(20));",
      'const snap = await getDocs(q);',
    ].join('\n');
    const chained = [
      "const base = query(collection(db, 'posts'), limit(20));",
      'const q = query(base, startAfter(cursor));',
      'const snap = await getDocs(q);',
    ].join('\n');
    const spread = [
      "const clauses = [where('a', '==', 1)];",
      'clauses.push(limit(10));',
      "const snap = await getDocs(query(collection(db, 'posts'), ...clauses));",
    ].join('\n');
    expect(analyzeSource(unbounded).unboundedReads).toBe(1);
    expect(analyzeSource(bounded).unboundedReads).toBe(0);
    expect(analyzeSource(chained).unboundedReads).toBe(0);
    expect(analyzeSource(spread).unboundedReads).toBe(0);
  });

  test('the baseline matches the measurement exactly (it may only shrink)', () => {
    expect(current.unboundedReads).toEqual(baseline.unboundedReads);
    expect(current.listeners).toEqual(baseline.listeners);
  });

  test('the guard is actually measuring the app (listeners are counted)', () => {
    const totalListeners = Object.values(baseline.listeners).reduce((a, b) => a + b, 0);
    expect(totalListeners).toBeGreaterThan(0);
  });

  // Dependency count is the cheapest proxy for "large dependency additions":
  // a new runtime package is almost always the vector for bundle growth. The
  // baseline may only be lowered; raising it is a deliberate decision.
  test('no unplanned runtime dependency additions', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    // A package promoted from devDependencies to dependencies is not a new
    // runtime package; it was already installed for the self-hosted server.
    const promoted = new Set(baseline.runtimeDependencyPromotions || []);
    const runtime = Object.keys(pkg.dependencies || {}).filter((name) => !promoted.has(name));
    expect(runtime.length).toBeLessThanOrEqual(baseline.runtimeDependencies);
  });
});
