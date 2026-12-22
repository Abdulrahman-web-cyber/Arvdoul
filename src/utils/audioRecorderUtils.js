import { logIgnored } from './logIgnored.js';
// src/utils/audioRecorderUtils.js
//
// Cross-browser audio recording MIME negotiation so Safari/iOS (MP4/AAC),
// Chrome/Edge/Android (WebM/Opus), and Firefox (WebM/OGG) all record and upload
// valid audio files without hardcoding unsupported codecs.

const MIME_CANDIDATES = [
  { mimeType: 'audio/webm;codecs=opus', blobType: 'audio/webm', ext: 'webm' },
  { mimeType: 'audio/webm', blobType: 'audio/webm', ext: 'webm' },
  { mimeType: 'audio/mp4;codecs=mp4a.40.2', blobType: 'audio/mp4', ext: 'm4a' },
  { mimeType: 'audio/mp4', blobType: 'audio/mp4', ext: 'm4a' },
  { mimeType: 'audio/aac', blobType: 'audio/aac', ext: 'aac' },
  { mimeType: 'audio/ogg;codecs=opus', blobType: 'audio/ogg', ext: 'ogg' },
  { mimeType: 'audio/ogg', blobType: 'audio/ogg', ext: 'ogg' },
];

export function selectBestAudioRecordingFormat() {
  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const candidate of MIME_CANDIDATES) {
      try {
        if (MediaRecorder.isTypeSupported(candidate.mimeType)) {
          return candidate;
        }
      } catch (error) { logIgnored('src/utils/audioRecorderUtils.js:24')(error);
        // Ignore browser-specific probe quirks
      }
    }
  }
  return { mimeType: undefined, blobType: 'audio/webm', ext: 'webm' };
}

export function inferAudioExtensionFromMime(mimeType) {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('aac')) return 'aac';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('flac')) return 'flac';
  return 'webm';
}

export function createMediaRecorderWithBestAudio(stream) {
  const format = selectBestAudioRecordingFormat();
  let recorder;
  if (format.mimeType) {
    try {
      recorder = new MediaRecorder(stream, { mimeType: format.mimeType });
    } catch {
      recorder = new MediaRecorder(stream);
    }
  } else {
    recorder = new MediaRecorder(stream);
  }
  return { recorder, format };
}

export function createRecordedAudioBlobAndFile(
  chunks,
  recorderMimeType,
  format = null,
  baseName = `Recording_${Date.now()}`
) {
  const chunkType = Array.isArray(chunks) ? chunks.find((c) => c?.type)?.type : '';
  const rawType = recorderMimeType || chunkType || format?.blobType || 'audio/webm';
  const normalizedType = rawType.split(';')[0].trim() || 'audio/webm';
  const ext = inferAudioExtensionFromMime(normalizedType);
  const blob = new Blob(chunks || [], { type: normalizedType });
  const file = new File([blob], `${baseName}.${ext}`, { type: normalizedType });
  return { blob, file, ext, mimeType: normalizedType };
}
