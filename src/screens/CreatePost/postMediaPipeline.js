// src/screens/CreatePost/postMediaPipeline.js
import { logIgnored } from '../../utils/logIgnored.js';
import { logger as __log } from '../../utils/Logger.js';
import { getStorageService } from '../../services/storageService.js';
import { extractSupabaseStoragePath } from '../../services/supabaseMediaClient.js';

const _inFlightUploads = new Map();
const _retainedPreviewCounts = new Map();
const _retainedUploadCounts = new Map();
const _optimisticPosts = new Map();
const _optimisticVibes = new Map();

function normalizeStringList(items) {
  const arr = Array.isArray(items) ? items : items != null ? [items] : [];
  return arr.filter((v) => typeof v === 'string' && v.trim().length > 0);
}

export function retainMediaPreviewUrls(urls) {
  for (const url of normalizeStringList(urls)) {
    _retainedPreviewCounts.set(url, (_retainedPreviewCounts.get(url) || 0) + 1);
  }
}

export function releaseMediaPreviewUrls(urls) {
  for (const url of normalizeStringList(urls)) {
    const prev = _retainedPreviewCounts.get(url) || 0;
    if (prev <= 1) {
      _retainedPreviewCounts.delete(url);
      if (url.startsWith('blob:') && typeof URL?.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url);
        } catch (error) { logIgnored('src/screens/CreatePost/postMediaPipeline.js:31')(error);
          /* ignore non-revocable test or expired blob URLs */
        }
      }
    } else {
      _retainedPreviewCounts.set(url, prev - 1);
    }
  }
}

export function isMediaPreviewUrlRetained(url) {
  return Boolean(url && (_retainedPreviewCounts.get(url) || 0) > 0);
}

export function retainInFlightMediaUploads(ids) {
  for (const id of normalizeStringList(ids)) {
    _retainedUploadCounts.set(id, (_retainedUploadCounts.get(id) || 0) + 1);
  }
}

export function releaseInFlightMediaUploads(ids) {
  for (const id of normalizeStringList(ids)) {
    const prev = _retainedUploadCounts.get(id) || 0;
    if (prev <= 1) {
      _retainedUploadCounts.delete(id);
    } else {
      _retainedUploadCounts.set(id, prev - 1);
    }
  }
}

export function isMediaUploadRetained(id) {
  return Boolean(id && (_retainedUploadCounts.get(id) || 0) > 0);
}

export function enqueueOptimisticPostRecord(record) {
  if (!record?.id) return null;
  const normalized = { ...record, isOptimistic: record.isOptimistic !== false };
  _optimisticPosts.set(record.id, normalized);
  return normalized;
}

export function updateOptimisticPostRecord(id, patch = {}) {
  if (!id || !_optimisticPosts.has(id)) return null;
  const updated = { ..._optimisticPosts.get(id), ...patch, id };
  _optimisticPosts.set(id, updated);
  return updated;
}

export function removeOptimisticPostRecord(id) {
  if (!id) return false;
  return _optimisticPosts.delete(id);
}

export function getPendingOptimisticPosts(authorId = null) {
  const all = Array.from(_optimisticPosts.values());
  if (!authorId) return all;
  return all.filter((item) => item?.authorId === authorId || item?.userId === authorId);
}

export function enqueueOptimisticVibeRecord(record) {
  if (!record?.id) return null;
  const normalized = { ...record, isOptimistic: record.isOptimistic !== false };
  _optimisticVibes.set(record.id, normalized);
  return normalized;
}

export function updateOptimisticVibeRecord(id, patch = {}) {
  if (!id || !_optimisticVibes.has(id)) return null;
  const updated = { ..._optimisticVibes.get(id), ...patch, id };
  _optimisticVibes.set(id, updated);
  return updated;
}

export function removeOptimisticVibeRecord(id) {
  if (!id) return false;
  return _optimisticVibes.delete(id);
}

export function getPendingOptimisticVibes(userId = null) {
  const all = Array.from(_optimisticVibes.values());
  if (!userId) return all;
  return all.filter((item) => item?.userId === userId || item?.authorId === userId);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('arvdoul:session-clear', () => {
    const urlsToRelease = Array.from(_retainedPreviewCounts.keys());
    _retainedPreviewCounts.clear();
    for (const url of urlsToRelease) {
      if (url.startsWith('blob:') && typeof URL?.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url);
        } catch (error) { logIgnored('src/screens/CreatePost/postMediaPipeline.js:124')(error);
          /* ignore */
        }
      }
    }
    _retainedUploadCounts.clear();
    _optimisticPosts.clear();
    _optimisticVibes.clear();
  });
}

export function registerInFlightMediaUpload(id, promise) {
  if (!id || !promise || typeof promise.then !== 'function') return promise;
  const wrapped = Promise.resolve(promise).finally(() => {
    if (_inFlightUploads.get(id) === wrapped) {
      _inFlightUploads.delete(id);
    }
  });
  _inFlightUploads.set(id, wrapped);
  return wrapped;
}

export function getInFlightMediaUpload(id) {
  return id ? _inFlightUploads.get(id) || null : null;
}

export async function mediaUrlToFile(url, filename = `audio_${Date.now()}.wav`, fallbackMime = 'audio/wav') {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Failed to read local media buffer');
  const blob = await res.blob();
  const mime = blob.type || fallbackMime;
  return new File([blob], filename, { type: mime });
}

export async function generateImageThumbnailBlob(file) {
  if (!file) return null;
  const encodeBitmapOrImg = (source) =>
    new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      const maxDim = 512;
      let w = source.naturalWidth || source.width || maxDim;
      let h = source.naturalHeight || source.height || maxDim;
      if (w > h) {
        h = Math.max(1, Math.round((h * maxDim) / w));
        w = maxDim;
      } else {
        w = Math.max(1, Math.round((w * maxDim) / h));
        h = maxDim;
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);
      canvas.toBlob((blob) => resolve(blob || null), 'image/jpeg', 0.8);
    });

  if (typeof createImageBitmap === 'function') {
    try {
      let bitmap;
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        bitmap = await createImageBitmap(file);
      }
      if (bitmap?.width && bitmap?.height) {
        try {
          const blob = await encodeBitmapOrImg(bitmap);
          if (blob) return blob;
        } finally {
          bitmap.close?.();
        }
      } else {
        bitmap?.close?.();
      }
    } catch (error) { logIgnored('src/screens/CreatePost/postMediaPipeline.js:204')(error);
      /* fallback to Image element */
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const objectUrl = URL.createObjectURL(file);
    const finish = (val) => {
      if (!settled) {
        settled = true;
        URL.revokeObjectURL(objectUrl);
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(null), 2500);
    const img = new Image();
    img.onload = async () => {
      clearTimeout(timer);
      const blob = await encodeBitmapOrImg(img);
      img.onload = null;
      img.onerror = null;
      finish(blob);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = objectUrl;
  });
}

export async function generateVideoThumbnailBlob(file) {
  return new Promise((resolve) => {
    let settled = false;
    const objectUrl = URL.createObjectURL(file);
    const finish = (val) => {
      if (!settled) {
        settled = true;
        URL.revokeObjectURL(objectUrl);
        resolve(val);
      }
    };
    const timer = setTimeout(() => finish(null), 3000);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(1, (video.duration || 0) / 2);
    };
    video.onseeked = () => {
      clearTimeout(timer);
      const canvas = document.createElement('canvas');
      const vw = video.videoWidth || 512;
      const vh = video.videoHeight || 288;
      canvas.width = 512;
      canvas.height = Math.max(1, Math.round((512 / vw) * vh));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        finish(null);
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          finish(blob || null);
        },
        'image/jpeg',
        0.8
      );
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
    };
    video.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    video.src = objectUrl;
  });
}

export function extractStoragePathFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const supabasePath = extractSupabaseStoragePath(url);
  if (supabasePath) return supabasePath;
  try {
    const parsed = new URL(url);
    const marker = '/o/';
    const idx = parsed.pathname.indexOf(marker);
    if (idx === -1) return null;
    return decodeURIComponent(parsed.pathname.slice(idx + marker.length));
  } catch {
    return null;
  }
}

export async function deleteUploadedStorageAsset(storageService, pathOrUrl) {
  if (!pathOrUrl) return;
  const service = storageService || getStorageService();
  if (!service || typeof service.deleteFile !== 'function') return;
  const path =
    pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
      ? extractStoragePathFromUrl(pathOrUrl)
      : pathOrUrl;
  if (!path) return;
  try {
    await service.deleteFile(path);
  } catch (err) {
    __log.warn('[postMediaPipeline] Cleanup delete failed:', err?.message);
  }
}

export async function uploadSingleMediaAsset({
  file,
  folder = 'posts',
  uid,
  signal,
  onProgress,
  maxSize,
  visibility = 'public',
  storageService,
}) {
  if (!uid) throw new Error('You must be signed in to upload media');
  if (!file) throw new Error('Missing file to upload');
  const service = storageService || getStorageService();
  const safeName = String(file.name || 'media').replace(/[^\w.-]/g, '_');
  const path = `${folder}/${uid}/${Date.now()}_${safeName}`;
  const res = await service.uploadFileWithProgress(file, path, {
    userId: uid,
    signal,
    maxSize,
    visibility,
    onProgress: (p) => {
      const percent = Math.round(typeof p?.progress === 'number' ? p.progress : p?.percent ?? 0);
      onProgress?.(percent, p);
    },
  });
  if (!res?.downloadURL) throw new Error('Upload completed without a download URL');
  return {
    downloadURL: res.downloadURL,
    storagePath: res.path || path,
    size: res.size || file.size || 0,
  };
}

export async function uploadComposerMedia(
  mediaItems,
  { uid, storageService, signal, visibility = 'public', onItemProgress, onBatchProgress, onItemUploaded } = {}
) {
  if (!uid) throw new Error('You must be signed in to upload media');
  const service = storageService || getStorageService();
  const allItems = Array.isArray(mediaItems) ? mediaItems : [];
  const erroredItem = allItems.find((m) => m.error || m.state === 'error');
  if (erroredItem) {
    throw new Error(
      `One or more media files failed to upload (${erroredItem.name || 'image'}). Please retry or remove them before publishing.`
    );
  }
  const validItems = allItems.filter((m) => m.file || m.url || m.preview);
  if (validItems.length === 0) return [];

  const total = validItems.length;
  const itemProgress = new Array(total).fill(0);
  const results = new Array(total);
  const failures = [];

  const emitBatchAverage = () => {
    if (!onBatchProgress) return;
    const sum = itemProgress.reduce((acc, val) => acc + val, 0);
    onBatchProgress(total > 0 ? Math.min(100, Math.round(sum / total)) : 100);
  };

  const resolveAndUploadThumb = async ({ item, fileToUpload, inferredType }) => {
    const existingThumb =
      typeof item.thumbnail === 'string' && item.thumbnail.startsWith('http')
        ? item.thumbnail
        : typeof item.thumbnailUrl === 'string' && item.thumbnailUrl.startsWith('http')
        ? item.thumbnailUrl
        : null;
    if (existingThumb) return existingThumb;

    let thumbFile = item.thumbnailFile || null;
    if (!thumbFile) {
      const localThumbUrl =
        typeof item.thumbnail === 'string' && (item.thumbnail.startsWith('blob:') || item.thumbnail.startsWith('data:'))
          ? item.thumbnail
          : typeof item.thumbnailUrl === 'string' && (item.thumbnailUrl.startsWith('blob:') || item.thumbnailUrl.startsWith('data:'))
          ? item.thumbnailUrl
          : null;
      if (localThumbUrl) {
        try {
          thumbFile = await mediaUrlToFile(localThumbUrl, `thumb_${item.id || Date.now()}.jpg`, 'image/jpeg');
        } catch (thumbDecodeErr) {
          __log.warn('[postMediaPipeline] Custom thumbnail read failed:', thumbDecodeErr?.message);
        }
      }
    }
    if (!thumbFile && fileToUpload && inferredType === 'video') {
      const thumbBlob = await generateVideoThumbnailBlob(fileToUpload);
      if (thumbBlob) {
        thumbFile = new File([thumbBlob], `thumb_${item.id || Date.now()}.jpg`, {
          type: 'image/jpeg',
        });
      }
    }
    if (!thumbFile) return null;
    try {
      const uploadedThumb = await uploadSingleMediaAsset({
        file: thumbFile,
        folder: 'posts',
        uid,
        signal,
        visibility,
        storageService: service,
      });
      return uploadedThumb.downloadURL;
    } catch (thumbErr) {
      __log.warn('[postMediaPipeline] Thumbnail upload failed:', thumbErr?.message);
      return null;
    }
  };

  const processItem = async (item, index) => {
    if (signal?.aborted) throw new Error('Upload cancelled');
    try {
      let existingUrl =
        typeof item.url === 'string' &&
        (item.url.startsWith('https://') || item.url.startsWith('http://'))
          ? item.url
          : null;
      let existingStoragePath = item.storagePath || null;

      if (!existingUrl && item.id) {
        const activeUpload = getInFlightMediaUpload(item.id);
        if (activeUpload) {
          try {
            const settledUpload = await activeUpload;
            if (
              settledUpload?.url &&
              (settledUpload.url.startsWith('https://') || settledUpload.url.startsWith('http://'))
            ) {
              existingUrl = settledUpload.url;
              existingStoragePath = settledUpload.storagePath || existingStoragePath;
            }
          } catch (error) { logIgnored('src/screens/CreatePost/postMediaPipeline.js:450')(error);
            // Fall through so publish retries upload cleanly if the background upload failed
          }
        }
      }

      const inferredType =
        item.type ||
        (item.file?.type?.startsWith('video/')
          ? 'video'
          : item.file?.type?.startsWith('audio/')
          ? 'audio'
          : 'image');

      let fileToUpload = item.file || null;
      if (!fileToUpload && !existingUrl) {
        const candidate = item.url || item.preview || '';
        if (candidate.startsWith('blob:') || candidate.startsWith('data:')) {
          fileToUpload = await mediaUrlToFile(
            candidate,
            item.name || `${inferredType || 'media'}_${Date.now()}`,
            inferredType === 'audio' ? 'audio/wav' : undefined
          );
        }
      }

      if (existingUrl) {
        const needsCustomThumb =
          Boolean(item.thumbnailFile) ||
          Boolean(
            typeof item.thumbnail === 'string' &&
              (item.thumbnail.startsWith('blob:') || item.thumbnail.startsWith('data:') || item.thumbnail.startsWith('http'))
          ) ||
          Boolean(
            typeof item.thumbnailUrl === 'string' &&
              (item.thumbnailUrl.startsWith('blob:') || item.thumbnailUrl.startsWith('data:') || item.thumbnailUrl.startsWith('http'))
          ) ||
          inferredType === 'video';

        const thumbUrl = needsCustomThumb
          ? await resolveAndUploadThumb({
              item,
              fileToUpload,
              inferredType,
            })
          : existingUrl;

        results[index] = {
          url: existingUrl,
          storagePath: existingStoragePath || extractStoragePathFromUrl(existingUrl),
          thumbnail: thumbUrl,
          type: inferredType,
          name: item.name || '',
          alt: item.alt || '',
          duration: item.duration || 0,
        };
        itemProgress[index] = 100;
        onItemUploaded?.(item.id, results[index]);
        emitBatchAverage();
        return;
      }

      if (!fileToUpload) {
        throw new Error(`Could not upload "${item.name || 'media'}"`);
      }

      const [uploadRes, thumbUrl] = await Promise.all([
        uploadSingleMediaAsset({
          file: fileToUpload,
          folder: inferredType === 'video' ? 'videos' : 'posts',
          uid,
          signal,
          visibility,
          storageService: service,
          onProgress: (percent) => {
            const safePct = Math.max(itemProgress[index], Math.min(99, Math.round(Number(percent) || 0)));
            itemProgress[index] = safePct;
            onItemProgress?.(item.id, safePct);
            emitBatchAverage();
          },
        }),
        resolveAndUploadThumb({ item, fileToUpload, inferredType }),
      ]);

      results[index] = {
        url: uploadRes.downloadURL,
        storagePath: uploadRes.storagePath,
        thumbnail: thumbUrl || uploadRes.downloadURL,
        type: inferredType,
        name: item.name || fileToUpload.name || '',
        alt: item.alt || '',
        duration: item.duration || 0,
      };
      // Hand the durable URL back to the composer so a failed publish that is
      // retried does not re-upload (and re-bill) the same asset.
      itemProgress[index] = 100;
      onItemProgress?.(item.id, 100);
      onItemUploaded?.(item.id, results[index]);
      emitBatchAverage();
    } catch (err) {
      failures.push(err?.message || 'Media upload failed');
      throw err;
    }
  };

  for (let i = 0; i < validItems.length; i += 4) {
    const chunk = validItems.slice(i, i + 4);
    await Promise.all(
      chunk.map((item, offset) =>
        processItem(item, i + offset).catch((err) => {
          __log.error('[postMediaPipeline] Failed item:', err);
        })
      )
    );
  }

  if (failures.length > 0) {
    throw new Error(failures[0]);
  }
  return results.filter(Boolean);
}

export async function uploadAudioCoverIfNeeded(audioData, { uid, storageService, signal, visibility = 'public' } = {}) {
  if (!audioData) return '';
  if (
    typeof audioData.coverUrl === 'string' &&
    (audioData.coverUrl.startsWith('https://') || audioData.coverUrl.startsWith('http://'))
  ) {
    return audioData.coverUrl;
  }

  let coverFile = audioData.coverFile || null;
  if (!coverFile && typeof audioData.coverUrl === 'string') {
    if (audioData.coverUrl.startsWith('blob:') || audioData.coverUrl.startsWith('data:')) {
      coverFile = await mediaUrlToFile(audioData.coverUrl, `cover_${Date.now()}.jpg`, 'image/jpeg');
    }
  }
  if (!coverFile) return '';

  const res = await uploadSingleMediaAsset({
    file: coverFile,
    folder: 'posts',
    uid,
    signal,
    visibility,
    storageService,
  });
  return res.downloadURL;
}
