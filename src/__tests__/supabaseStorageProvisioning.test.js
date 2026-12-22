import { describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261222000001_storage_buckets_and_rls.sql'),
  'utf8',
);
const source = fs.readFileSync(path.join(root, 'supabase/storage_rls.sql'), 'utf8');

describe('Supabase storage provisioning', () => {
  it('ships the bucket/RLS SQL as a versioned migration', () => {
    expect(migration).toBe(source);
  });

  it('provisions public and private buckets explicitly', () => {
    for (const bucket of ['avatars', 'posts', 'stories', 'messages', 'verification-documents']) {
      expect(migration).toContain(`('${bucket}'`);
    }
    expect(migration).toContain('ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY');
  });

  it('denies direct client writes and private-bucket reads', () => {
    expect(migration).toContain('arvdoul_deny_direct_client_insert');
    expect(migration).toContain('arvdoul_deny_direct_client_update');
    expect(migration).toContain('arvdoul_deny_direct_client_delete');
    expect(migration).toContain('arvdoul_public_buckets_select');
    expect(migration).toContain("bucket_id IN ('avatars', 'posts', 'videos', 'thumbnails', 'sounds', 'comments', 'events')");
  });
});
