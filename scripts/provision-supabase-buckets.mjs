// scripts/provision-supabase-buckets.mjs
//
// Idempotently creates/updates all Supabase Storage buckets required by Arvdoul.
// Usage:
//   SUPABASE_URL="https://<ref>.supabase.co" SUPABASE_SECRET_KEY="..." node scripts/provision-supabase-buckets.mjs

const IMAGE_MIMES = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/heic',
  'image/heif',
];

const VIDEO_MIMES = [
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'video/x-msvideo',
];

const AUDIO_MIMES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/x-m4a',
  'audio/m4a',
  'audio/flac',
  'audio/opus',
];

const DOC_MIMES = [
  'application/pdf',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/rtf',
  'application/zip',
  'application/x-rar-compressed',
  'application/x-7z-compressed',
  'application/x-tar',
  'application/gzip',
];

export const ARVDOUL_BUCKETS = [
  // Public CDN buckets (writes/deletes strictly authorized by Express + Firebase ID token)
  { id: 'avatars', public: true, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES },
  { id: 'posts', public: true, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES] },
  { id: 'videos', public: true, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: VIDEO_MIMES },
  { id: 'thumbnails', public: true, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES.slice(0, 7) },
  { id: 'sounds', public: true, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: AUDIO_MIMES },
  { id: 'comments', public: true, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: AUDIO_MIMES },
  { id: 'events', public: true, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES },

  // Private buckets (public: false — short-lived signed URLs only after Firestore auth checks)
  { id: 'stories', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES] },
  { id: 'messages', public: false, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, ...DOC_MIMES] },
  { id: 'communities', public: false, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES },
  { id: 'group-photos', public: false, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES },
  { id: 'audio_exports', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: AUDIO_MIMES },
  { id: 'temp', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, 'application/pdf', 'text/plain'] },
  { id: 'users', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, 'application/pdf'] },

  // Visibility-isolated / legacy supplemental buckets
  { id: 'post-images', public: false, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: IMAGE_MIMES },
  { id: 'post-videos', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: VIDEO_MIMES },
  { id: 'vibes-media', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES] },
  { id: 'sparks-media', public: false, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: VIDEO_MIMES },
  { id: 'audio-media', public: false, file_size_limit: 20 * 1024 * 1024, allowed_mime_types: AUDIO_MIMES },
  { id: 'chat-attachments', public: false, file_size_limit: 25 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES, ...VIDEO_MIMES, ...AUDIO_MIMES, ...DOC_MIMES] },
  { id: 'verification-documents', public: false, file_size_limit: 10 * 1024 * 1024, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] },
  { id: 'moderation-evidence', public: false, file_size_limit: 20 * 1024 * 1024, allowed_mime_types: [...IMAGE_MIMES.slice(0, 6), ...VIDEO_MIMES, 'application/pdf'] },
];

async function provision() {
  const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const secretKey = String(process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!supabaseUrl || !secretKey) {
    console.error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY in environment.');
    process.exit(1);
  }

  const headers = {
    Authorization: `Bearer ${secretKey}`,
    apikey: secretKey,
    'Content-Type': 'application/json',
  };

  const listRes = await fetch(`${supabaseUrl}/storage/v1/bucket`, { headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list buckets (${listRes.status}): ${await listRes.text()}`);
  }
  const existing = await listRes.json();
  const existingIds = new Set(Array.isArray(existing) ? existing.map((b) => b.id) : []);

  let created = 0;
  let updated = 0;
  for (const spec of ARVDOUL_BUCKETS) {
    const exists = existingIds.has(spec.id);
    const endpoint = exists
      ? `${supabaseUrl}/storage/v1/bucket/${encodeURIComponent(spec.id)}`
      : `${supabaseUrl}/storage/v1/bucket`;
    const method = exists ? 'PUT' : 'POST';
    const res = await fetch(endpoint, {
      method,
      headers,
      body: JSON.stringify(exists ? {
        public: spec.public,
        file_size_limit: spec.file_size_limit,
        allowed_mime_types: spec.allowed_mime_types,
      } : {
        id: spec.id,
        name: spec.id,
        public: spec.public,
        file_size_limit: spec.file_size_limit,
        allowed_mime_types: spec.allowed_mime_types,
      }),
    });
    if (!res.ok) {
      throw new Error(`Bucket ${method} ${spec.id} failed (${res.status}): ${await res.text()}`);
    }
    if (exists) updated += 1;
    else created += 1;
  }

  console.log(`Provisioned Supabase Storage buckets: created=${created}, updated=${updated}, total=${ARVDOUL_BUCKETS.length}`);
}

const isCli = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isCli) {
  provision().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
