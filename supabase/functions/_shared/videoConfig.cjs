/**
 * shared/videoConfig.cjs — SINGLE SOURCE OF TRUTH for Arvdoul Sparks (Video) Architecture.
 *
 * Consumed by BOTH:
 *   - the client (src/services/videoService.js, CreateVideo, ExportModal, videoUtils)
 *   - Cloud Functions (functions/video.js, functions/videoMigration.js, functions/monetization.js)
 *
 * Written as dependency-free CommonJS so the exact same bytes execute in the
 * Vite browser bundle and in Node 22 Cloud Functions.
 */

const MIN_DURATION_SEC = 1;
const MAX_DURATION_SEC = 600; // 10 minutes
const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MiB — Supabase Free single-object ceiling
const MAX_SPONSORED_VIDEOS_PER_DAY = 3;

const ALLOWED_VIDEO_MIME_TYPES = Object.freeze([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo',
  'video/x-matroska',
]);

const ALLOWED_VIDEO_EXTENSIONS = Object.freeze([
  'mp4',
  'webm',
  'mov',
  'avi',
  'mkv',
]);

/**
 * Daily Spark / Video upload quotas by creator standing.
 * Enforced both in client preflight UX and server-side in createMuxUpload.
 */
const DAILY_UPLOAD_LIMITS = Object.freeze({
  standard: 15,
  creator: 30,
  advanced: 50,
  professional: 75,
  elite: 100,
  partner: 150,
  verified: 100,
});

// Paid membership is a real upload benefit, not just a coin grant. The tier is
// mirrored onto users/{uid}.subscription by functions/monetization.js, so the
// server and client read the same value.
const SUBSCRIPTION_UPLOAD_LIMITS = Object.freeze({
  basic: DAILY_UPLOAD_LIMITS.creator,
  pro: DAILY_UPLOAD_LIMITS.advanced,
  premium: DAILY_UPLOAD_LIMITS.professional,
});

// Non-Spark media paths share the same server-owned quota mechanism but use
// abuse ceilings rather than the creator-tier Spark allowance. These are not
// paid benefits; they only stop one account from using the object store as an
// unbounded write amplifier.
const NON_SPARK_UPLOAD_LIMITS = Object.freeze({
  stories: 200,
  messages: 500,
  chat: 500,
  comments: 100,
  avatars: 50,
  thumbnails: 50,
  users: 50,
  temp: 50,
  default: 200,
});

function readEpochMs(value) {
  if (value == null) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value._seconds === 'number') return value._seconds * 1000;
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

const SUBSCRIPTION_GRACE_PERIOD_MS = 72 * 3600 * 1000;

function isSubscriptionEntitlementActive(profile, nowMs = Date.now()) {
  const sub = profile.subscription && typeof profile.subscription === 'object'
    ? profile.subscription
    : null;
  const tier = sub?.tier || profile.subscriptionTier;
  if (!tier) return false;
  const status = String(sub?.status || profile.subscriptionStatus || '').toLowerCase();
  if (!status) return true;
  if (status === 'active' || status === 'trialing') {
    const periodEnd = readEpochMs(sub?.currentPeriodEnd || profile.subscriptionCurrentPeriodEnd);
    return !periodEnd || periodEnd > nowMs;
  }
  if (status === 'past_due') {
    const graceEnd = readEpochMs(sub?.gracePeriodEndsAt);
    const failedAt = readEpochMs(sub?.lastPaymentFailedAt);
    const deadline = graceEnd || (failedAt ? failedAt + SUBSCRIPTION_GRACE_PERIOD_MS : 0);
    return deadline > nowMs;
  }
  return false;
}

function getNonSparkUploadLimit(bucket) {
  const key = String(bucket || '').toLowerCase();
  if (key === 'messages' || key === 'chat-attachments') return NON_SPARK_UPLOAD_LIMITS.messages;
  if (key === 'comments') return NON_SPARK_UPLOAD_LIMITS.comments;
  if (key === 'avatars' || key === 'thumbnails' || key === 'users' || key === 'temp') {
    return NON_SPARK_UPLOAD_LIMITS[key];
  }
  if (key === 'stories' || key === 'vibes-media') return NON_SPARK_UPLOAD_LIMITS.stories;
  return NON_SPARK_UPLOAD_LIMITS.default;
}

function getDailyUploadLimit(profile, nowMs = Date.now()) {
  if (!profile) return DAILY_UPLOAD_LIMITS.standard;
  if (profile.role === 'admin' || profile.isAdmin) return DAILY_UPLOAD_LIMITS.partner;
  const subscriptionTier = isSubscriptionEntitlementActive(profile, nowMs)
    ? String(profile.subscription?.tier || profile.subscriptionTier || '').toLowerCase()
    : '';
  const subscriptionLimit = SUBSCRIPTION_UPLOAD_LIMITS[subscriptionTier] || 0;
  const rawTier = String(profile.creatorTier || '').toLowerCase();
  if (rawTier && DAILY_UPLOAD_LIMITS[rawTier]) {
    return Math.max(subscriptionLimit, DAILY_UPLOAD_LIMITS[rawTier]);
  }
  if (profile.isVerified || profile.verified) {
    return Math.max(subscriptionLimit, DAILY_UPLOAD_LIMITS.verified);
  }
  if (profile.isCreator || profile.creatorStatus === 'approved') {
    return Math.max(subscriptionLimit, DAILY_UPLOAD_LIMITS.creator);
  }
  return subscriptionLimit || DAILY_UPLOAD_LIMITS.standard;
}

/**
 * Canonical monotonic processing states for Sparks.
 * Lives on canonical `posts/{postId}.processingState` and media asset doc.
 */
const SPARK_PROCESSING_STATES = Object.freeze({
  DRAFT: 'DRAFT',
  UPLOAD_RESERVED: 'UPLOAD_RESERVED',
  UPLOADING: 'UPLOADING',
  PROCESSING: 'PROCESSING',
  MODERATION: 'MODERATION',
  READY_TO_PUBLISH: 'READY_TO_PUBLISH',
  PUBLISHED: 'PUBLISHED',
  UPLOAD_FAILED: 'UPLOAD_FAILED',
  PROCESSING_FAILED: 'PROCESSING_FAILED',
  MODERATION_REJECTED: 'MODERATION_REJECTED',
});

const PROCESSING_STATE_RANK = Object.freeze({
  [SPARK_PROCESSING_STATES.DRAFT]: 0,
  [SPARK_PROCESSING_STATES.UPLOAD_RESERVED]: 1,
  [SPARK_PROCESSING_STATES.UPLOADING]: 2,
  [SPARK_PROCESSING_STATES.PROCESSING]: 3,
  [SPARK_PROCESSING_STATES.MODERATION]: 4,
  [SPARK_PROCESSING_STATES.READY_TO_PUBLISH]: 5,
  [SPARK_PROCESSING_STATES.PUBLISHED]: 6,
  // Failure states sit alongside processing/moderation and cannot regress an already PUBLISHED spark
  // unless an explicit moderation rejection occurs.
  [SPARK_PROCESSING_STATES.UPLOAD_FAILED]: 3,
  [SPARK_PROCESSING_STATES.PROCESSING_FAILED]: 4,
  [SPARK_PROCESSING_STATES.MODERATION_REJECTED]: 99,
});

/**
 * Verify whether a state transition is monotonically valid.
 * Allows idempotent re-application of the same state or advancing to a higher rank.
 * Allows retrying from UPLOAD_FAILED / PROCESSING_FAILED back to UPLOAD_RESERVED / PROCESSING.
 */
function canTransitionProcessingState(currentState, nextState) {
  if (!nextState || !(nextState in PROCESSING_STATE_RANK)) return false;
  if (!currentState || !(currentState in PROCESSING_STATE_RANK)) return true;
  if (currentState === nextState) return true;

  // Explicit moderation rejection can always quarantine even a published spark.
  if (nextState === SPARK_PROCESSING_STATES.MODERATION_REJECTED) return true;

  // Once published, out-of-order upload/processing webhooks cannot regress to draft/uploading/processing.
  if (currentState === SPARK_PROCESSING_STATES.PUBLISHED) return false;

  // Allow explicit retry transitions from non-policy failures.
  if (
    (currentState === SPARK_PROCESSING_STATES.UPLOAD_FAILED ||
      currentState === SPARK_PROCESSING_STATES.PROCESSING_FAILED) &&
    (nextState === SPARK_PROCESSING_STATES.UPLOAD_RESERVED ||
      nextState === SPARK_PROCESSING_STATES.UPLOADING ||
      nextState === SPARK_PROCESSING_STATES.PROCESSING)
  ) {
    return true;
  }

  return PROCESSING_STATE_RANK[nextState] >= PROCESSING_STATE_RANK[currentState];
}

const SPARK_VISIBILITIES = Object.freeze([
  'public',
  'followers',
  'friends',
  'private',
  'unlisted',
  'community',
]);

function normalizeSparkVisibility(visibility) {
  const v = typeof visibility === 'string' ? visibility.trim().toLowerCase() : '';
  if (v === 'connections') return 'friends';
  if (v === 'only_me' || v === 'onlyme') return 'private';
  return SPARK_VISIBILITIES.includes(v) ? v : 'public';
}

const SPARK_FORMATS = Object.freeze({
  short: Object.freeze({ id: 'short', label: 'Short Spark', aspectRatio: '9:16', gridAspectClass: 'aspect-[9/16]' }),
  series: Object.freeze({ id: 'series', label: 'Series', aspectRatio: '16:9', gridAspectClass: 'aspect-video' }),
  tutorial: Object.freeze({ id: 'tutorial', label: 'Tutorial', aspectRatio: '16:9', gridAspectClass: 'aspect-video' }),
  audio_visual: Object.freeze({ id: 'audio_visual', label: 'Audio Visual', aspectRatio: '1:1', gridAspectClass: 'aspect-square' }),
  showcase: Object.freeze({ id: 'showcase', label: 'Showcase', aspectRatio: '4:5', gridAspectClass: 'aspect-[4/5]' }),
});

const SPARK_FORMAT_LIST = Object.freeze(Object.values(SPARK_FORMATS));

function normalizeSparkFormat(recordOrFormat) {
  if (!recordOrFormat) return SPARK_FORMATS.short;
  if (typeof recordOrFormat === 'string') {
    const clean = recordOrFormat.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (clean === 'reel' || clean === 'short_spark' || clean === 'spark') return SPARK_FORMATS.short;
    return SPARK_FORMATS[clean] || SPARK_FORMATS.short;
  }
  const explicit = String(
    recordOrFormat.sparkFormat ||
      recordOrFormat.format ||
      recordOrFormat.mediaFormat ||
      recordOrFormat.subType ||
      ''
  )
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (explicit && SPARK_FORMATS[explicit]) return SPARK_FORMATS[explicit];
  if (Array.isArray(recordOrFormat.chapters) && recordOrFormat.chapters.length > 0) {
    return SPARK_FORMATS.series;
  }
  const dur = Number(recordOrFormat.duration || 0);
  if (dur > 180) return SPARK_FORMATS.showcase;
  return SPARK_FORMATS.short;
}

function resolveSparkAspectClass(record = {}) {
  const ratio = String(record?.aspectRatio || record?.dimensions?.aspectRatio || '').trim();
  if (ratio === '16:9') return 'aspect-video';
  if (ratio === '1:1') return 'aspect-square';
  if (ratio === '4:5') return 'aspect-[4/5]';
  if (ratio === '9:16') return 'aspect-[9/16]';
  const w = Number(record?.width || record?.dimensions?.width || 0);
  const h = Number(record?.height || record?.dimensions?.height || 0);
  if (w > 0 && h > 0) {
    const r = w / h;
    if (r >= 1.45) return 'aspect-video';
    if (r >= 0.9 && r <= 1.15) return 'aspect-square';
    if (r > 0.72 && r < 0.9) return 'aspect-[4/5]';
  }
  return normalizeSparkFormat(record).gridAspectClass;
}

function validateSparkDuration(durationSeconds) {
  if (durationSeconds === null || durationSeconds === undefined) {
    return { valid: true, reason: null };
  }
  const dur = Number(durationSeconds);
  if (!Number.isFinite(dur) || dur <= 0) {
    return { valid: false, reason: 'Invalid video duration.' };
  }
  if (dur < MIN_DURATION_SEC) {
    return {
      valid: false,
      reason: `Video too short. Minimum duration is ${MIN_DURATION_SEC} second.`,
    };
  }
  if (dur > MAX_DURATION_SEC) {
    return {
      valid: false,
      reason: `Video too long. Maximum duration is ${Math.round(MAX_DURATION_SEC / 60)} minutes (${MAX_DURATION_SEC}s).`,
    };
  }
  return { valid: true, reason: null };
}

function validateSparkFileSize(sizeBytes) {
  const size = Number(sizeBytes);
  if (!Number.isFinite(size) || size <= 0) {
    return { valid: false, reason: 'File is empty or size is invalid.' };
  }
  if (size > MAX_FILE_SIZE_BYTES) {
    const maxMb = Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024));
    return {
      valid: false,
      reason: `File too large. Maximum size is ${maxMb} MB.`,
    };
  }
  return { valid: true, reason: null };
}

function validateSparkMimeOrExtension(mimeType, fileName = '') {
  const mime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase().split(';')[0] : '';
  const ext = typeof fileName === 'string' && fileName.includes('.')
    ? fileName.split('.').pop().trim().toLowerCase()
    : '';
  const okMime = mime ? ALLOWED_VIDEO_MIME_TYPES.includes(mime) || mime.startsWith('video/') : false;
  const okExt = ext ? ALLOWED_VIDEO_EXTENSIONS.includes(ext) : false;
  if (!okMime && !okExt) {
    return {
      valid: false,
      reason: `Unsupported video format. Allowed: ${ALLOWED_VIDEO_EXTENSIONS.join(', ').toUpperCase()}.`,
    };
  }
  return { valid: true, reason: null };
}

function resolveCanonicalPostId(record, fallbackId = null) {
  if (!record || typeof record !== 'object') return fallbackId || null;
  return record.canonicalPostId || record.postId || record.id || fallbackId || null;
}

/**
 * Server-owned Spark/Video fields on canonical `posts/{postId}`.
 * Clients cannot write or overwrite these via Firestore update rules.
 */
const POST_PROTECTED_SPARK_FIELDS = Object.freeze([
  'muxAssetId',
  'muxPlaybackId',
  'muxUploadId',
  'mediaAssetId',
  'processingState',
  'playbackPolicy',
  'audioFingerprint',
  'audioFingerprintStatus',
  'viralScore',
  'rankingScore',
  'videoStats',
]);

module.exports = {
  MIN_DURATION_SEC,
  MAX_DURATION_SEC,
  MAX_FILE_SIZE_BYTES,
  MAX_SPONSORED_VIDEOS_PER_DAY,
  ALLOWED_VIDEO_MIME_TYPES,
  ALLOWED_VIDEO_EXTENSIONS,
  DAILY_UPLOAD_LIMITS,
  SUBSCRIPTION_UPLOAD_LIMITS,
  SPARK_PROCESSING_STATES,
  PROCESSING_STATE_RANK,
  SPARK_VISIBILITIES,
  SPARK_FORMATS,
  SPARK_FORMAT_LIST,
  POST_PROTECTED_SPARK_FIELDS,
  getDailyUploadLimit,
  getNonSparkUploadLimit,
  NON_SPARK_UPLOAD_LIMITS,
  canTransitionProcessingState,
  normalizeSparkVisibility,
  normalizeSparkFormat,
  resolveSparkAspectClass,
  validateSparkDuration,
  validateSparkFileSize,
  validateSparkMimeOrExtension,
  resolveCanonicalPostId,
};
