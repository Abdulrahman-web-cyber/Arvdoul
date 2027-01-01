/**
 * Scheduler execution wiring:
 *  1. Every `scheduled_jobs` row seeded by a migration must be claimed by the
 *     outbox-worker (a rename silently orphans a job -> it never runs).
 *  2. A real execution mechanism must exist in-repo (a cron workflow), with
 *     overlap prevention, an auth secret, retries and failure on non-2xx.
 */
import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function seededJobNames() {
  const dir = path.join(root, 'supabase/migrations');
  const names = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of sql.matchAll(/INSERT INTO public\.scheduled_jobs[^;]*?VALUES([\s\S]*?);/gi)) {
      for (const t of m[1].matchAll(/\(\s*'([a-z0-9_]+)'\s*,\s*'[^']*'/gi)) names.add(t[1]);
    }
  }
  return names;
}

function claimedJobNames() {
  const src = read('supabase/functions/outbox-worker/index.ts');
  const names = new Set();
  for (const m of src.matchAll(/claimScheduledJob\(\s*supabase\s*,\s*'([a-z0-9_]+)'/g)) names.add(m[1]);
  return names;
}

describe('scheduler execution wiring', () => {
  it('every seeded scheduled_jobs row is claimed by outbox-worker', () => {
    const seeded = seededJobNames();
    const claimed = claimedJobNames();
    expect(seeded.size).toBeGreaterThan(0);
    const orphaned = [...seeded].filter((n) => !claimed.has(n)).sort();
    expect(orphaned).toEqual([]);
  });

  it('outbox-worker does not claim a job that is never seeded', () => {
    const seeded = seededJobNames();
    const claimed = claimedJobNames();
    const unseeded = [...claimed].filter((n) => !seeded.has(n)).sort();
    expect(unseeded).toEqual([]);
  });

  it('a cron execution mechanism exists with overlap/auth/retry/failure controls', () => {
    const wf = read('.github/workflows/outbox-scheduler.yml');
    expect(wf).toMatch(/cron:\s*'\*\/5 \* \* \* \*'/);
    expect(wf).toMatch(/concurrency:/);
    expect(wf).toMatch(/cancel-in-progress:\s*false/);
    expect(wf).toMatch(/x-outbox-secret/);
    expect(wf).toMatch(/--retry\s+3/);
    expect(wf).toMatch(/exit 1/);
  });
});
