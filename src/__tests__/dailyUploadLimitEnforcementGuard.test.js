/**
 * src/__tests__/dailyUploadLimitEnforcementGuard.test.js
 *
 * N490 — the per-tier daily video-upload cap was never enforced.
 * `videoService._checkDailyUploadLimitSharded` read ONE random shard and
 * compared that single value to the tier limit. The shards are a SUM of the
 * day's uploads, so a user could upload up to `shards × dailyLimit` (a `free`
 * user with 10 shards: ~50 uploads instead of 5) before a randomly-chosen shard
 * happened to reach the limit — and each check is a coin flip, so the effective
 * cap was even looser.
 *
 * The fix reads every shard (`tx.getAll`) and compares the real total. Because a
 * shard may not exist yet, the rules must permit an owner point-read of an
 * absent shard (a missing doc has `resource == null`), so the read is keyed on
 * the id bound to the caller rather than on `resource.data`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('daily upload quota is server-authoritative', () => {
  test('the client no longer sums or writes shard counters', () => {
    const src = read('src/services/videoService.js');
    expect(src).not.toContain('_checkDailyUploadLimitSharded');
    expect(src).not.toContain('daily_upload_counters');
  });

  test('the server reserves with an update-time precondition and releases on failure', () => {
    const quota = read('supabase/functions/_shared/uploadQuota.ts');
    expect(quota).toContain('currentDocument: { updateTime: current.__updateTime }');
    expect(quota).toContain('currentDocument: { exists: false }');
    expect(quota).toContain('export async function releaseUploadQuota');
    expect(read('supabase/functions/_shared/videoAndMediaHandlers.ts')).toContain("reserveUploadQuota(caller.uid, userDoc, {\n    bucket: 'videos'");
    expect(read('supabase/functions/media-gateway/index.ts')).toContain('reserveUploadQuota(caller.uid, userDoc, {');
  });

  test('rules deny every client access to the legacy shard collection', () => {
    const rules = read('firestore.rules');
    const block = rules.slice(
      rules.indexOf('match /daily_upload_counters'),
      rules.indexOf('match /coin_events')
    );
    expect(block).toContain('allow read, write: if false;');
  });
});
