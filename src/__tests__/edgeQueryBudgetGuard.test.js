/**
 * Server-side Firestore read budget guard.
 *
 * The client `firebaseCostGuard` only measures `src/**` SDK calls. Supabase Edge
 * functions read Firestore through `firestoreRunQuery(parent, structuredQuery)`,
 * which is unbounded unless the structured query carries `limit`. This freezes
 * that measurement at zero and proves the analyzer can still detect an unbounded
 * query (negative control), so the empty baseline is meaningful.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, analyzeSource } from '../../scripts/edgeCostAnalyzer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('Supabase Edge Firestore read budget', () => {
  it('has no unbounded firestoreRunQuery in supabase/functions', () => {
    // Empty baseline: it may only shrink. A new unbounded server read fails here.
    expect(analyze(root).unboundedReads).toEqual({});
  });

  it('still detects an unbounded query (negative control)', () => {
    const unbounded = `
      const snap = await firestoreRunQuery('', {
        from: [{ collectionId: 'posts' }],
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      }, { useAdmin: true });
    `;
    expect(analyzeSource(unbounded).unbounded).toHaveLength(1);
  });

  it('accepts a bounded query, shorthand limit, and spread base', () => {
    const bounded = `
      const q: Record<string, unknown> = { from: [{ collectionId: 'posts' }], limit: 20 };
      await firestoreRunQuery('', q, {});
    `;
    const shorthand = `
      const limit = 10;
      await firestoreRunQuery('', { from: [{ collectionId: 'posts' }], limit }, {});
    `;
    const spread = `
      const base = { from: [{ collectionId: 's' }], limit: 25 };
      await firestoreRunQuery('x/y', { ...base, orderBy: [] }, {});
    `;
    expect(analyzeSource(bounded).unbounded).toHaveLength(0);
    expect(analyzeSource(shorthand).unbounded).toHaveLength(0);
    expect(analyzeSource(spread).unbounded).toHaveLength(0);
  });

  it('wires every exported scheduled-job replacement into outbox-worker', () => {
    // A job implemented in `_shared/firestoreScheduledJobs.ts` but never called
    // by `outbox-worker` is unreachable (the "implemented but unowned" class).
    const jobsFile = path.join(root, 'supabase/functions/_shared/firestoreScheduledJobs.ts');
    const workerFile = path.join(root, 'supabase/functions/outbox-worker/index.ts');
    const jobs = fs.readFileSync(jobsFile, 'utf8');
    const worker = fs.readFileSync(workerFile, 'utf8');
    const exports = [...jobs.matchAll(/^export async function ([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
    expect(exports.length).toBeGreaterThan(0);
    const unwired = exports.filter((n) => !new RegExp(`\\b${n}\\s*\\(`).test(worker));
    expect(unwired).toEqual([]);
  });

  it('does not treat the firestoreRunQuery definition as a call', () => {
    const def = 'export async function firestoreRunQuery(parentPath: string, structuredQuery: unknown) { return []; }';
    expect(analyzeSource(def).unbounded).toHaveLength(0);
  });
});
