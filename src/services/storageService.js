import { adaptiveTimeoutMs } from '../utils/networkQuality.js';
// src/services/storageService.js

import { logIgnored } from '../utils/logIgnored.js';
import { unrefTimer } from '../utils/timerHandle.js';
import { cacheManager } from '../utils/CacheManager.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { idempotencyStore } from '../utils/IdempotencyKey.js';
import {
  SAFE_RASTER_IMAGE_MIMES,
  isSupportedImageFile,
  normalizeImageFile,
  normalizeImageFileWithMagic,
  replaceFileExtension,
  getFileExtensionForMime,
  inspectUploadMagicBytes,
} from '../utils/imageUploadUtils.js';
import { getDeviceCapabilities, isLiteModeEnabled } from '../utils/deviceCapabilities.js';
import { getPlatformConfigReport } from '../config/runtimeConfig.js';
import {
  UPLOAD_STATES,
  uploadMediaToSupabase,
  rollbackUploadedMedia,
  checkMediaGatewayHealth,
  resolveMediaUrlWithMeta,
  resolveMediaUrls,
  deleteMediaFromSupabase,
  batchDeleteMediaFromSupabase,
  getMediaMetadataFromSupabase,
  listMediaFromSupabase,
  isLegacyFirebaseStorageUrl,
  extractSupabaseStoragePath,
  enqueueOfflineMediaUpload,
  invalidateCachedMediaUrl,
} from './supabaseMediaClient.js';

// Lazy loading strictly for legacy pre-migration Firebase Storage URL read/delete passthroughs
let storageModule = null;
let ref = null;
let getDownloadURL = null;
let deleteObject = null;
let getStorageMetadata = null;
let updateMetadata = null;
let list = null;
let listAll = null;

const STORAGE_CONFIG = {
  RATE_LIMITS: {
    UPLOADS_PER_HOUR: 60,
    DOWNLOADS_PER_HOUR: 300,
  },
  // Security Settings
  SECURITY: {
    ALLOWED_FILE_TYPES: {
      IMAGES: [
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/gif',
        'image/webp',
        'image/heic',
        'image/heif',
        'image/avif',
        'image/bmp',
      ],
      DOCUMENTS: [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain',
        'application/rtf'
      ],
      ARCHIVES: [
        'application/zip',
        'application/x-rar-compressed',
        'application/x-7z-compressed',
        'application/x-tar',
        'application/gzip'
      ],
      AUDIO: [
        'audio/mpeg',
        'audio/mp3',
        'audio/wav',
        'audio/ogg',
        'audio/webm',
        'audio/aac',
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/flac',
        'audio/opus',
      ],
      VIDEO: ['video/mp4', 'video/webm', 'video/ogg', 'video/x-msvideo', 'video/quicktime']
    },
    MAX_FILE_SIZE: 50 * 1024 * 1024, // 50 MiB Supabase object limit
    MAX_IMAGE_SIZE: 10 * 1024 * 1024, // 10MB
    SCAN_FOR_MALWARE: true,
    ENCRYPT_AT_REST: true,
    ENCRYPT_IN_TRANSIT: true,
    VIRUS_SCANNING: true
  },

  // Performance Settings
  PERFORMANCE: {
    CACHE_TTL: 24 * 60 * 60 * 1000, // 24 hours for URLs
    MEMORY_CACHE_TTL: 5 * 60 * 1000, // 5 minutes for metadata
    MAX_UPLOAD_RETRIES: 3,
    UPLOAD_CHUNK_SIZE: 256 * 1024, // 256KB chunks
    DOWNLOAD_CHUNK_SIZE: 512 * 1024, // 512KB chunks
    CONCURRENT_UPLOADS: 3,
    CONCURRENT_DOWNLOADS: 5,
    TIMEOUT: 120000 // 120 seconds for resilient mobile image/media uploads
  },

  // Storage Structure
  PATHS: {
    USER_PROFILES: 'profiles/{userId}',
    USER_DOCUMENTS: 'documents/{userId}',
    USER_MEDIA: 'media/{userId}',
    TEMP_UPLOADS: 'temp/{sessionId}',
    BACKUP: 'backup/{date}/{userId}',
    SHARED: 'shared/{groupId}'
  },

  // Optimization Settings
  OPTIMIZATION: {
    AUTO_COMPRESS_IMAGES: true,
    IMAGE_QUALITY: 85,
    GENERATE_THUMBNAILS: true,
    THUMBNAIL_SIZES: ['64x64', '128x128', '256x256', '512x512', '1024x1024'],
    VIDEO_THUMBNAILS: true,
    EXTRACT_METADATA: true
  }
};

class StorageLogger {
  constructor(serviceName = 'StorageService') {
    this.serviceName = serviceName;
    this.sessionId = this.generateSessionId();
    this.logs = [];
    this.maxLogs = 1000;
    this.uploadLogs = new Map();
    this.downloadLogs = new Map();
  }

  generateSessionId() {
    return `storage_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  log(level, action, data = {}, userId = null) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: this.serviceName,
      action,
      sessionId: this.sessionId,
      userId,
      ...data
    };

    // Console output (development only) - optional-chained so the module
    // never crashes in runtimes without import.meta.env (tests, SSR, exotic
    // bundlers).
    // Store log
    this.logs.push(logEntry);
    if (this.logs.length > this.maxLogs) {
      this.logs = this.logs.slice(-this.maxLogs);
    }

    return logEntry;
  }

  debug(action, data, userId) { return this.log('DEBUG', action, data, userId); }
  info(action, data, userId) { return this.log('INFO', action, data, userId); }
  warn(action, data, userId) { return this.log('WARN', action, data, userId); }
  error(action, data, userId) { return this.log('ERROR', action, data, userId); }
  audit(action, data, userId) { return this.log('AUDIT', action, data, userId); }
  security(action, data, userId) { return this.log('SECURITY', action, data, userId); }
  performance(action, data, userId) { return this.log('PERFORMANCE', action, data, userId); }

  startUploadLog(uploadId, file, userId) {
    const uploadLog = {
      uploadId,
      userId,
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      startTime: Date.now(),
      chunks: [],
      progress: 0,
      status: 'starting'
    };
    
    this.uploadLogs.set(uploadId, uploadLog);
    return uploadId;
  }

  updateUploadProgress(uploadId, progress, chunkSize) {
    const log = this.uploadLogs.get(uploadId);
    if (log) {
      log.progress = progress;
      log.chunks.push({
        timestamp: Date.now(),
        progress,
        chunkSize
      });
      log.status = progress === 100 ? 'completed' : 'uploading';
    }
  }

  completeUploadLog(uploadId, result) {
    const log = this.uploadLogs.get(uploadId);
    if (log) {
      log.endTime = Date.now();
      log.duration = Math.max(1, log.endTime - log.startTime);
      log.status = 'completed';
      log.result = result;
      
      // Log performance
      this.performance('upload_completed', {
        uploadId,
        fileName: log.fileName,
        fileSize: log.fileSize,
        duration: log.duration,
        transferRate: (log.fileSize / log.duration * 1000).toFixed(2) // Bytes per second
      }, log.userId);
    }
  }

  failUploadLog(uploadId, error) {
    const log = this.uploadLogs.get(uploadId);
    if (log) {
      log.endTime = Date.now();
      log.duration = log.endTime - log.startTime;
      log.status = 'failed';
      log.error = error.message;
      
      this.error('upload_failed', {
        uploadId,
        fileName: log.fileName,
        error: error.message
      }, log.userId);
    }
  }

  getUploadStats() {
    const stats = {
      total: this.uploadLogs.size,
      completed: 0,
      failed: 0,
      inProgress: 0,
      totalSize: 0,
      totalDuration: 0
    };
    
    for (const log of this.uploadLogs.values()) {
      if (log.status === 'completed') stats.completed++;
      if (log.status === 'failed') stats.failed++;
      if (log.status === 'uploading') stats.inProgress++;
      if (log.fileSize) stats.totalSize += log.fileSize;
      if (log.duration) stats.totalDuration += log.duration;
    }
    
    return stats;
  }

  clearOldLogs(maxAge = 24 * 60 * 60 * 1000) { // 24 hours
    const cutoff = Date.now() - maxAge;
    this.uploadLogs = new Map(
      Array.from(this.uploadLogs.entries()).filter(([_, log]) => 
        log.startTime > cutoff
      )
    );
  }
}

class StorageCacheManager {
  constructor() {
    this.urlCache = new Map();
    this.metadataCache = new Map();
    this.uploadCache = new Map();
    this.maxCacheSize = 1000;
    this.hits = 0;
    this.misses = 0;
    this.logger = new StorageLogger('CacheManager');
  }

  async getFileURL(path, fetchFn) {
    const cacheKey = `url_${path}`;
    const cached = this.urlCache.get(cacheKey);
    
    // Check cache
    if (cached && cached.expiresAt > Date.now()) {
      this.hits++;
      this.logger.debug('URL cache hit', { path });
      return cached.url;
    }
    
    this.misses++;
    this.logger.debug('URL cache miss', { path });
    
    try {
      // Fetch fresh URL
      const url = await fetchFn();
      
      // Cache the URL
      this.urlCache.set(cacheKey, {
        url,
        expiresAt: Date.now() + STORAGE_CONFIG.PERFORMANCE.CACHE_TTL,
        cachedAt: Date.now()
      });
      
      // Enforce cache size limit
      if (this.urlCache.size > this.maxCacheSize) {
        this.evictOldestEntries(this.urlCache);
      }
      
      return url;
    } catch (error) {
      // Return stale cache if available
      if (cached) {
        this.logger.warn('Using stale URL cache due to fetch error', { 
          path, 
          error: error.message 
        });
        return cached.url;
      }
      throw error;
    }
  }

  getFileMetadata(path) {
    const cacheKey = `metadata_${path}`;
    const cached = this.metadataCache.get(cacheKey);
    
    if (cached && cached.expiresAt > Date.now()) {
      this.hits++;
      return cached.metadata;
    }
    
    this.misses++;
    return null;
  }

  setFileMetadata(path, metadata) {
    const cacheKey = `metadata_${path}`;
    this.metadataCache.set(cacheKey, {
      metadata,
      expiresAt: Date.now() + STORAGE_CONFIG.PERFORMANCE.MEMORY_CACHE_TTL,
      cachedAt: Date.now()
    });
    
    // Enforce cache size limit
    if (this.metadataCache.size > this.maxCacheSize) {
      this.evictOldestEntries(this.metadataCache);
    }
  }

  cacheUpload(uploadId, data) {
    this.uploadCache.set(uploadId, {
      ...data,
      cachedAt: Date.now(),
      expiresAt: Date.now() + 30 * 60 * 1000 // 30 minutes
    });
  }

  getCachedUpload(uploadId) {
    const cached = this.uploadCache.get(uploadId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }
    this.uploadCache.delete(uploadId);
    return null;
  }

  evictOldestEntries(cacheMap) {
    const entries = Array.from(cacheMap.entries());
    entries.sort((a, b) => a[1].cachedAt - b[1].cachedAt);
    
    const toRemove = Math.floor(entries.length * 0.1); // Remove oldest 10%
    for (let i = 0; i < toRemove; i++) {
      cacheMap.delete(entries[i][0]);
    }
  }

  invalidatePath(path) {
    const urlKey = `url_${path}`;
    const metadataKey = `metadata_${path}`;
    
    this.urlCache.delete(urlKey);
    this.metadataCache.delete(metadataKey);
    
    this.logger.debug('Cache invalidated for path', { path });
  }

  invalidateUserCache(userId) {
    const userPattern = new RegExp(`.*${userId}.*`);
    
    // Invalidate all cache entries for this user
    for (const key of this.urlCache.keys()) {
      if (userPattern.test(key)) {
        this.urlCache.delete(key);
      }
    }
    
    for (const key of this.metadataCache.keys()) {
      if (userPattern.test(key)) {
        this.metadataCache.delete(key);
      }
    }
    
    this.logger.info('User cache invalidated', { userId });
  }

  clear() {
    this.urlCache.clear();
    this.metadataCache.clear();
    this.uploadCache.clear();
    this.logger.debug('Cache cleared');
  }

  getStats() {
    return {
      urlCacheSize: this.urlCache.size,
      metadataCacheSize: this.metadataCache.size,
      uploadCacheSize: this.uploadCache.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: this.hits / (this.hits + this.misses) || 0
    };
  }
}

class StorageSecurityService {
  constructor() {
    this.logger = new StorageLogger('SecurityService');
    this.malwarePatterns = this.loadMalwarePatterns();
  }

  loadMalwarePatterns() {
    // Basic malware patterns (in production, this would come from a secure source)
    return [
      /<\?php/i,
      /eval\(/i,
      /base64_decode\(/i,
      /document\.write\(/i,
      /javascript:/i,
      /onload=/i,
      /onerror=/i,
      /<script>/i,
      /<\/script>/i,
      /\.exe$/i,
      /\.bat$/i,
      /\.cmd$/i,
      /\.sh$/i,
      /\.php$/i,
      /\.asp$/i,
      /\.aspx$/i,
      /\.jsp$/i
    ];
  }

  normalizeUploadFile(file, options = {}) {
    if (!file) return file;
    const allowedGroup = options.allowedTypes;
    if (allowedGroup === 'IMAGES' || isSupportedImageFile(file)) {
      return normalizeImageFile(file);
    }
    const rawMime = String(file.type || '').toLowerCase().split(';')[0].trim();
    const extMatch = String(file.name || '').match(/\.([a-z0-9]+)$/i);
    const extLower = extMatch ? extMatch[1].toLowerCase() : '';
    const EXT_MIME_MAP = {
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      flac: 'audio/flac',
      opus: 'audio/opus',
      mp4: 'video/mp4',
      mov: 'video/quicktime',
      avi: 'video/x-msvideo',
      webm: allowedGroup === 'AUDIO' ? 'audio/webm' : 'video/webm',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      gif: 'image/gif',
      heic: 'image/heic',
      pdf: 'application/pdf',
      txt: 'text/plain',
    };
    const inferredMime =
      (!rawMime || rawMime === 'application/octet-stream') && extLower && EXT_MIME_MAP[extLower]
        ? EXT_MIME_MAP[extLower]
        : (rawMime || 'application/octet-stream');

    if (!(file instanceof File) || !file.name || inferredMime !== rawMime) {
      const subExt = inferredMime.includes('/') ? inferredMime.split('/')[1].replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
      const ext = extLower || subExt || 'bin';
      const generatedName = file.name || `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
      if (typeof Blob !== 'undefined' && file instanceof Blob) {
        return new File([file], generatedName, {
          type: inferredMime,
          lastModified: typeof file.lastModified === 'number' ? file.lastModified : Date.now(),
        });
      }
      return { ...file, name: generatedName, type: inferredMime };
    }
    return file;
  }

  validateFile(rawFile, options = {}) {
    const errors = [];
    const warnings = [];
    const maxSize = options.maxSize || STORAGE_CONFIG.SECURITY.MAX_FILE_SIZE;
    
    if (!rawFile) {
      errors.push('No file provided');
      return { valid: false, errors, warnings };
    }

    const file = this.normalizeUploadFile(rawFile, options);
    
    // Check file size (note: large raster images may still be compressed below maxSize when compressImages !== false,
    // unless caller explicitly validates raw size or skips compression)
    const canAutoCompressImage =
      options.compressImages !== false &&
      STORAGE_CONFIG.OPTIMIZATION.AUTO_COMPRESS_IMAGES &&
      file.type.startsWith('image/') &&
      file.type !== 'image/gif' &&
      file.type !== 'image/svg+xml';

    if (file.size > maxSize && !canAutoCompressImage) {
      const maxSizeMB = (maxSize / (1024 * 1024)).toFixed(2);
      const fileSizeMB = (file.size / (1024 * 1024)).toFixed(2);
      errors.push(`File size (${fileSizeMB}MB) exceeds maximum allowed (${maxSizeMB}MB)`);
    }
    
    // Check file type
    const allowedTypes = this.getAllowedFileTypes(options.allowedTypes);
    const normalizedType = String(file.type || '').toLowerCase().split(';')[0].trim();
    if (allowedTypes.length > 0 && !allowedTypes.includes(normalizedType)) {
      errors.push(`File type "${normalizedType || 'unknown'}" is not allowed`);
    }
    
    // Check file name
    const fileNameValidation = this.validateFileName(file.name);
    if (!fileNameValidation.valid) {
      errors.push(...fileNameValidation.errors);
    }
    
    // Malware scanning (basic)
    if (STORAGE_CONFIG.SECURITY.SCAN_FOR_MALWARE) {
      const malwareCheck = this.scanForMalware(file.name, normalizedType);
      if (!malwareCheck.clean) {
        errors.push(`Potential security threat detected: ${malwareCheck.threat}`);
      }
    }
    
    // Image-specific validation
    if (normalizedType.startsWith('image/') && !canAutoCompressImage) {
      const imageValidation = this.validateImage(file, options.maxSize);
      if (!imageValidation.valid) {
        errors.push(...imageValidation.errors);
      }
    }
    
    // Generate safe file name
    const safeFileName = this.generateSafeFileName(file.name);
    
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      safeFileName,
      fileType: normalizedType,
      fileSize: file.size,
      originalName: file.name,
      normalizedFile: file
    };
  }

  getAllowedFileTypes(typeGroup) {
    const groups = STORAGE_CONFIG.SECURITY.ALLOWED_FILE_TYPES;
    if (!typeGroup) {
      return [...new Set(Object.values(groups).flat())];
    }

    const expandEntry = (entry) => {
      if (!entry) return [];
      if (Array.isArray(entry)) return entry.flatMap(expandEntry);
      if (typeof entry !== 'string') return [];
      const trimmed = entry.trim();
      if (!trimmed) return [];
      if (groups[trimmed]) return groups[trimmed];
      const upper = trimmed.toUpperCase();
      if (groups[upper]) return groups[upper];
      if (trimmed.includes('/')) {
        return [trimmed.toLowerCase().split(';')[0].trim()];
      }
      return [];
    };

    return [...new Set(expandEntry(typeGroup))];
  }

  validateFileName(fileName) {
    const errors = [];

    if (!fileName || typeof fileName !== 'string' || !fileName.trim()) {
      errors.push('File name is missing');
      return { valid: false, errors };
    }

    // Check for null bytes
    if (fileName.includes('\0')) {
      errors.push('File name contains null bytes');
    }

    // Check for directory traversal
    if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
      errors.push('File name contains path traversal characters');
    }

    // Check length
    if (fileName.length > 255) {
      errors.push('File name too long (max 255 characters)');
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }

  generateSafeFileName(fileName) {
    // Remove path components
    const baseName = fileName.split('/').pop().split('\\').pop();
    
    // Replace spaces with underscores
    let safeName = baseName.replace(/\s+/g, '_');
    
    // Remove special characters
    safeName = safeName.replace(/[^\w.-]/g, '');
    
    // Ensure uniqueness
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 8);
    const extension = baseName.includes('.') ? baseName.split('.').pop() : '';
    
    if (extension) {
      return `${safeName.substring(0, safeName.lastIndexOf('.'))}_${timestamp}_${random}.${extension}`;
    }
    
    return `${safeName}_${timestamp}_${random}`;
  }

  scanForMalware(fileName, fileType) {
    for (const pattern of this.malwarePatterns) {
      if (pattern.test(fileName)) {
        return {
          clean: false,
          threat: `Pattern match: ${pattern.toString()}`
        };
      }
    }
    
    const extension = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : '';
    const cleanMime = fileType ? String(fileType).toLowerCase().split(';')[0].trim() : '';

    // Block SVG uploads client-side cleanly (matches storage.rules prohibition)
    if (extension === 'svg' || cleanMime === 'image/svg+xml') {
      return {
        clean: false,
        threat: 'SVG image uploads are not permitted'
      };
    }

    // Check file extension vs content type mismatch
    if (cleanMime) {
      const rasterExtensions = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'webp', 'gif', 'heic', 'heif', 'avif', 'bmp']);

      // Allow safe cross-format raster images (e.g. re-encoded PNG/WebP saved as .jpg)
      if (rasterExtensions.has(extension) && SAFE_RASTER_IMAGE_MIMES.includes(cleanMime)) {
        return { clean: true };
      }

      const expectedTypes = {
        'pdf': 'application/pdf',
        'txt': 'text/plain'
      };
      
      if (expectedTypes[extension] && expectedTypes[extension] !== cleanMime) {
        return {
          clean: false,
          threat: 'File extension/content type mismatch'
        };
      }
    }
    
    return { clean: true };
  }

  validateImage(file, maxSizeOverride = null) {
    const errors = [];
    const maxImageSize = maxSizeOverride || STORAGE_CONFIG.SECURITY.MAX_IMAGE_SIZE;
    
    // Check if file is actually an image
    if (!file.type.startsWith('image/')) {
      errors.push('File is not an image');
      return { valid: false, errors };
    }
    
    // Check image size
    if (file.size > maxImageSize) {
      const maxSizeMB = (maxImageSize / (1024 * 1024)).toFixed(2);
      const fileSizeMB = (file.size / (1024 * 1024)).toFixed(2);
      errors.push(`Image size (${fileSizeMB}MB) exceeds maximum allowed (${maxSizeMB}MB)`);
    }
    
    return { valid: errors.length === 0, errors };
  }

  generateSecurePath(userId, fileType, fileName) {
    // Generate a secure, unpredictable path
    const timestamp = Date.now();
    const random = Math.random().toString(36).substring(2, 10);
    const hash = this.generateHash(`${userId}_${timestamp}_${random}_${fileName}`);
    
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    
    // Structure: users/{userId}/{year}/{month}/{day}/{hash}/{fileName}
    return `users/${userId}/${year}/${month}/${day}/${hash.substring(0, 8)}/${fileName}`;
  }

  generateHash(str) {
    // Simple hash for path generation
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash;
    }
    return Math.abs(hash).toString(36);
  }

  async compressImageIfNeeded(file, options = {}) {
    const cleanType = String(file?.type || '').toLowerCase().split(';')[0].trim();
    const maxSize = options.maxSize || STORAGE_CONFIG.SECURITY.MAX_IMAGE_SIZE;

    // Never raster-compress animated GIFs or vector SVGs
    if (
      !STORAGE_CONFIG.OPTIMIZATION.AUTO_COMPRESS_IMAGES ||
      !cleanType.startsWith('image/') ||
      cleanType === 'image/gif' ||
      cleanType === 'image/svg+xml'
    ) {
      return file;
    }

    const caps = getDeviceCapabilities();
    const isConstrainedUpload = Boolean(caps.saveData || caps.networkQuality === 'poor' || isLiteModeEnabled());
    const isCompactWebRaster = cleanType === 'image/jpeg' || cleanType === 'image/jpg' || cleanType === 'image/webp';
    const minCompressBytes = isConstrainedUpload
      ? 350 * 1024
      : isCompactWebRaster
      ? 2 * 1024 * 1024
      : 1024 * 1024;
    const defaultQuality = isConstrainedUpload
      ? Math.min(0.72, STORAGE_CONFIG.OPTIMIZATION.IMAGE_QUALITY / 100)
      : STORAGE_CONFIG.OPTIMIZATION.IMAGE_QUALITY / 100;

    // Files already below the adaptive threshold and within maxSize do not need main-thread re-encoding
    if (file.size <= minCompressBytes && file.size <= maxSize) {
      return file;
    }

    try {
      const compressed = await this.compressImage(file, {
        maxSize,
        quality: options.quality ?? defaultQuality,
      });

      // Keep original when compression made it bigger AND the original fits maxSize
      if (compressed.size >= file.size && file.size <= maxSize) {
        return file;
      }

      return compressed;
    } catch (error) {
      this.logger.warn('Image compression failed, using original', {
        fileName: file.name,
        error: error.message
      });
      if (file.size > maxSize) {
        throw new Error(error?.message || 'This image is too large and could not be compressed in your browser.');
      }
      return file;
    }
  }

  async compressImage(file, { maxSize = STORAGE_CONFIG.SECURITY.MAX_IMAGE_SIZE, quality = 0.85 } = {}) {
    let img;
    let isBitmap = false;
    if (typeof createImageBitmap === 'function') {
      try {
        try {
          img = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch {
          img = await createImageBitmap(file);
        }
        isBitmap = true;
        if (!img?.width || !img?.height) {
          img?.close?.();
          img = null;
          isBitmap = false;
        }
      } catch {
        img = null;
        isBitmap = false;
      }
    }

    if (!img) {
      try {
        img = await new Promise((resolve, reject) => {
          const el = new Image();
          const objectUrl = URL.createObjectURL(file);
          let settled = false;
          const revoke = () => {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch (error) { logIgnored('src/services/storageService.js:835')(error);
              /* ignore */
            }
          };
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              revoke();
              reject(new Error('Image decode timed out'));
            }
          }, 8000);

          el.onload = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            revoke();
            if (!el.naturalWidth || !el.naturalHeight) {
              reject(new Error('Image has zero dimensions'));
              return;
            }
            resolve(el);
          };

          el.onerror = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            revoke();
            reject(new Error('Failed to load image'));
          };
          el.src = objectUrl;
        });
      } catch (decodeErr) {
        throw new Error(decodeErr?.message || 'This image format cannot be decoded on this browser. Please try JPG, PNG, or WebP.');
      }
    }

    const sourceType = String(file.type || 'image/jpeg').toLowerCase().split(';')[0].trim();
    // Large PNGs (>1.5MB or >maxSize) bloat dramatically on canvas.toBlob('image/png') because
    // canvas ignores quality for PNG. Encode as JPEG (or WebP if alpha needs preserving).
    let outputMime = sourceType === 'image/webp' ? 'image/webp' : 'image/jpeg';
    if (sourceType === 'image/png' && file.size <= Math.min(1.5 * 1024 * 1024, maxSize)) {
      outputMime = 'image/webp';
    }

    const encodeAt = async (maxDimension, q, mime) => {
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (width > height && width > maxDimension) {
        height = Math.max(1, Math.round((height * maxDimension) / width));
        width = maxDimension;
      } else if (height > maxDimension) {
        width = Math.max(1, Math.round((width * maxDimension) / height));
        height = maxDimension;
      }

      if (
        typeof OffscreenCanvas === 'function' &&
        typeof OffscreenCanvas.prototype?.convertToBlob === 'function'
      ) {
        try {
          const offscreen = new OffscreenCanvas(width, height);
          const octx = offscreen.getContext('2d');
          if (octx) {
            if (mime === 'image/jpeg') {
              octx.fillStyle = '#FFFFFF';
              octx.fillRect(0, 0, width, height);
            }
            octx.drawImage(img, 0, 0, width, height);
            try {
              const offBlob = await offscreen.convertToBlob({ type: mime, quality: q });
              if (offBlob) return offBlob;
            } catch {
              if (mime === 'image/webp') {
                const fallbackOff = await offscreen.convertToBlob({ type: 'image/jpeg', quality: q });
                if (fallbackOff) return fallbackOff;
              }
            }
          }
        } catch (error) { logIgnored('src/services/storageService.js:915')(error);
          // Fall through to HTMLCanvasElement
        }
      }

      return new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context unavailable'));
          return;
        }
        canvas.width = width;
        canvas.height = height;
        if (mime === 'image/jpeg') {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve(blob);
              return;
            }
            if (mime === 'image/webp') {
              canvas.toBlob(
                (fallbackBlob) => {
                  if (!fallbackBlob) {
                    reject(new Error('Failed to compress image'));
                    return;
                  }
                  resolve(fallbackBlob);
                },
                'image/jpeg',
                q
              );
              return;
            }
            reject(new Error('Failed to compress image'));
          },
          mime,
          q
        );
      });
    };

    try {
      let currentMaxDim = 2048;
      let currentQuality = Math.min(0.92, Math.max(0.5, Number(quality) || 0.85));
      let blob = await encodeAt(currentMaxDim, currentQuality, outputMime);

      // Step down quality & dimensions until within maxSize (e.g., 2MB avatar, 10MB post)
      let attempts = 0;
      while (blob.size > maxSize && attempts < 4) {
        attempts += 1;
        outputMime = 'image/jpeg';
        currentQuality = Math.max(0.55, currentQuality - 0.12);
        if (attempts >= 2) {
          currentMaxDim = Math.round(currentMaxDim * 0.72);
        }
        blob = await encodeAt(currentMaxDim, currentQuality, outputMime);
      }

      const actualType = blob.type || outputMime;
      const ext = getFileExtensionForMime(actualType, 'jpg');
      const outName = replaceFileExtension(file.name, ext);

      const compressedFile = new File([blob], outName, {
        type: actualType,
        lastModified: Date.now()
      });

      this.logger.info('Image compressed', {
        originalSize: file.size,
        compressedSize: compressedFile.size,
        reduction: ((1 - compressedFile.size / Math.max(1, file.size)) * 100).toFixed(2) + '%'
      });

      return compressedFile;
    } finally {
      if (isBitmap && typeof img?.close === 'function') {
        img.close();
      }
    }
  }
}

class EnterpriseStorageService {
  constructor() {
    this.logger = new StorageLogger('EnterpriseStorageService');
    this.cacheManager = new StorageCacheManager();
    this.securityService = new StorageSecurityService();
    this.firebaseInitialized = false;
    this.activeUploads = new Map();
    this.activeDownloads = new Map();
    this.queue = {
      uploads: [],
      downloads: [],
      processing: false
    };
    
    // Performance monitoring
    this.metrics = {
      uploads: { count: 0, totalSize: 0, totalDuration: 0 },
      downloads: { count: 0, totalSize: 0, totalDuration: 0 },
      errors: { count: 0, byType: {} },
      cache: { hits: 0, misses: 0 },
      startTime: Date.now()
    };
    
    this.logger.info('Enterprise Storage Service initialized');
    
    // Auto-cleanup old logs. The handle is kept so `destroy()` can stop it — an
    // interval that nothing can clear keeps firing after teardown (HMR, tests,
    // account switch).
    this._logCleanupTimer = unrefTimer(setInterval(() => {
      this.logger.clearOldLogs();
    }, 60 * 60 * 1000)); // Every hour
  }

  async initialize() {
    if (this.firebaseInitialized) return true;
    // Supabase Storage is the active media backend; avoid eagerly importing firebase/storage.
    this.firebaseInitialized = true;
    return true;
  }

  async loadStorageModules() {
    if (storageModule) return storageModule;

    try {
      this.logger.debug('Loading legacy Firebase Storage modules');
      const storage = await import('firebase/storage');
      ref = storage.ref;
      getDownloadURL = storage.getDownloadURL;
      deleteObject = storage.deleteObject;
      getStorageMetadata = storage.getMetadata;
      updateMetadata = storage.updateMetadata;
      list = storage.list;
      listAll = storage.listAll;

      storageModule = storage;
      return storageModule;
    } catch (error) {
      this.logger.error('Failed to load legacy Storage modules', { error: error.message });
      throw new Error('Legacy storage module could not be loaded');
    }
  }

  async ensureStorageModules() {
    if (!ref || !getDownloadURL || !deleteObject) {
      await this.loadStorageModules();
    }
  }

  async getFirebaseInfrastructure() {
    try {
      if (typeof window !== 'undefined' && window._arvdoul_auth?.currentUser?.uid) {
        return {
          auth: window._arvdoul_auth,
          getAuthInstance: async () => window._arvdoul_auth,
        };
      }
      const firebase = await import('../firebase/firebase.js');

      // Ensure Firebase is initialized
      if (!firebase.isFirebaseInitialized?.()) {
        await firebase.initializeFirebase?.();
      }

      // Wait for Firebase core and auth persistence hydration before Storage ops
      await firebase.awaitFirebaseReady?.();
      if (firebase.authPersistenceReady) {
        await Promise.race([
          Promise.resolve(firebase.authPersistenceReady).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, adaptiveTimeoutMs(15000))),
        ]);
      }

      return firebase;
    } catch (error) {
      this.logger.error('Failed to load Firebase infrastructure', { error: error.message });
      throw new Error('Firebase infrastructure could not be loaded');
    }
  }

  async ensureAuthSessionForUpload(firebase, expectedUserId) {
    try {
      const authInstance =
        (typeof firebase?.getAuthInstance === 'function'
          ? await firebase.getAuthInstance().catch(() => null)
          : null) || firebase?.auth;
      if (expectedUserId && authInstance && typeof authInstance.authStateReady === 'function') {
        await Promise.race([
          authInstance.authStateReady().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, adaptiveTimeoutMs(15000))),
        ]);
      }
      if (expectedUserId && !authInstance?.currentUser?.uid) {
        const authErr = new Error('Please sign in again to upload files.');
        authErr.code = 'storage/unauthenticated';
        throw authErr;
      }
      if (typeof authInstance?.currentUser?.getIdToken === 'function') {
        const token = await Promise.race([
          authInstance.currentUser.getIdToken(false).catch(() => ''),
          new Promise((resolve) => setTimeout(() => resolve(''), adaptiveTimeoutMs(15000))),
        ]);
        return token || '';
      }
      return '';
    } catch (err) {
      if (err?.code === 'storage/unauthenticated') {
        throw err;
      }
      return '';
    }
  }

  async ensureInitialized() {
    if (!this.firebaseInitialized) {
      await this.initialize();
    }
    return this;
  }

  async getStorageInstance() {
    if (!this.firebaseInitialized) {
      await this.initialize();
    }

    try {
      const firebase = await this.getFirebaseInfrastructure();
      if (typeof firebase?.getStorageInstance === 'function') {
        const instance = await firebase.getStorageInstance();
        if (instance) return instance;
      }
      if (typeof firebase?.getStorage === 'function') {
        const instance = await firebase.getStorage();
        if (instance) return instance;
      }
      const { getStorage } = await import('firebase/storage');
      const app = firebase?.getApp?.() || (await import('../firebase/firebase.js')).default.getApp();
      return getStorage(app);
    } catch (error) {
      this.logger.error('Failed to get Storage instance', { error: error.message });
      throw new Error('Storage service unavailable. Please try again.');
    }
  }

  async uploadFile(file, path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    const uploadId = `${operationId}_upload`;
    
    try {
      this.logger.audit('upload_file_start', {
        operationId,
        fileName: file?.name || 'blob',
        fileSize: file?.size || 0,
        path
      });

      const magicAwareFile =
        options.allowedTypes === 'IMAGES' || isSupportedImageFile(file) || !file?.type || file?.type === 'application/octet-stream'
          ? await normalizeImageFileWithMagic(file)
          : file;

      // Validate & normalize file
      const validation = this.securityService.validateFile(magicAwareFile, {
        maxSize: options.maxSize,
        allowedTypes: options.allowedTypes,
        compressImages: options.compressImages,
      });

      if (!validation.valid) {
        throw new Error(`File validation failed: ${validation.errors.join(', ')}`);
      }
      const normalizedFile = validation.normalizedFile || magicAwareFile;

      // Rate limit: uploads per user per hour (UX guard; storage rules enforce the boundary).
      const rateKey = `storage:upload:${options.userId || 'anonymous'}`;
      const rl = rateLimiter.checkAndHit(rateKey, { max: STORAGE_CONFIG.RATE_LIMITS.UPLOADS_PER_HOUR, windowMs: 60 * 60 * 1000 });
      if (!rl.allowed) {
        throw new Error('Upload limit reached. Please try again later.');
      }

      // Idempotency: same operationId cannot double-upload (client-side dedupe).
      if (options.idempotent !== false && !idempotencyStore.checkAndRecord(operationId, 10 * 60 * 1000)) {
        return { success: true, duplicate: true, operationId };
      }

      // Run magic check + optional image compression + Firebase auth session warm-up in parallel
      const authTask = this.getFirebaseInfrastructure().then((fb) =>
        this.ensureAuthSessionForUpload(fb, options.userId)
      );
      const magicTask = inspectUploadMagicBytes(normalizedFile, normalizedFile.type || validation.fileType);
      const compressTask =
        options.compressImages !== false && normalizedFile.type.startsWith('image/')
          ? this.securityService.compressImageIfNeeded(normalizedFile, { maxSize: options.maxSize })
          : Promise.resolve(normalizedFile);

      const [magicCheck, fileToUpload, idToken] = await Promise.all([
        magicTask,
        compressTask,
        authTask.catch((err) => {
          // Defer unauthenticated throw until after magicCheck or rethrow immediately below
          return { __authError: err };
        }),
      ]);

      if (!magicCheck.valid) {
        throw new Error(`File validation failed: ${magicCheck.reason || 'Suspicious file signature'}`);
      }
      if (idToken && typeof idToken === 'object' && idToken.__authError) {
        throw idToken.__authError;
      }

      const maxLimit = options.maxSize || (fileToUpload.type.startsWith('image/') ? STORAGE_CONFIG.SECURITY.MAX_IMAGE_SIZE : STORAGE_CONFIG.SECURITY.MAX_FILE_SIZE);
      if (fileToUpload.size > maxLimit) {
        const maxSizeMB = (maxLimit / (1024 * 1024)).toFixed(2);
        const fileSizeMB = (fileToUpload.size / (1024 * 1024)).toFixed(2);
        throw new Error(`File size (${fileSizeMB}MB) exceeds maximum allowed (${maxSizeMB}MB)`);
      }

      // Generate secure path if not provided
      const finalPath = path || this.securityService.generateSecurePath(
        options.userId || 'anonymous',
        fileToUpload.type,
        validation.safeFileName
      );

      if (typeof navigator !== 'undefined' && navigator.onLine === false && options.queueWhenOffline) {
        const queued = await enqueueOfflineMediaUpload({
          file: fileToUpload,
          path: finalPath,
          options,
          ownerUid: options.userId || null,
        });
        return {
          success: true,
          queued: true,
          queueId: queued.id,
          operationId,
          uploadId,
          path: finalPath,
          downloadURL: '',
          size: fileToUpload.size,
          name: validation.safeFileName,
          type: fileToUpload.type,
        };
      }

      const extraMetadata = Object.fromEntries(
        Object.entries(options.metadata || {})
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)])
      );

      const contentType = fileToUpload.type || validation.fileType || 'application/octet-stream';
      const customMeta = {
        originalName: String(validation.originalName || 'upload'),
        safeName: String(validation.safeFileName || 'upload'),
        uploadedAt: new Date().toISOString(),
        size: String(fileToUpload.size),
        operationId: String(operationId),
        userId: String(options.userId || 'anonymous'),
        sessionId: String(this.logger.sessionId),
        ...extraMetadata,
      };

      const abortController = new AbortController();
      const parentSignal = options.signal;
      const forwardAbort = () => abortController.abort();
      if (parentSignal) {
        if (parentSignal.aborted) abortController.abort();
        else parentSignal.addEventListener?.('abort', forwardAbort, { once: true });
      }

      // Start upload log
      this.logger.startUploadLog(uploadId, fileToUpload, options.userId);
      this.activeUploads.set(uploadId, {
        startTime,
        path: finalPath,
        task: { cancel: () => abortController.abort() },
      });

      let uploaded;
      try {
        uploaded = await uploadMediaToSupabase(fileToUpload, finalPath, {
          contentType,
          idToken: typeof idToken === 'string' ? idToken : '',
          visibility: options.visibility || 'public',
          replace: Boolean(options.replace),
          entityId: options.entityId || '',
          postId: options.postId || '',
          communityId: options.communityId || '',
          expiresIn: options.expiresIn || 1800,
          maxRetries: STORAGE_CONFIG.PERFORMANCE.MAX_UPLOAD_RETRIES,
          timeoutMs: STORAGE_CONFIG.PERFORMANCE.TIMEOUT,
          signal: abortController.signal,
          onStateChange: options.onStateChange,
          skipMagicCheck: true,
          metadata: customMeta,
        });
      } finally {
        parentSignal?.removeEventListener?.('abort', forwardAbort);
      }

      const actualPath = uploaded.path || finalPath;
      const downloadURL = uploaded.downloadURL;

      auditLogger.log('storage.upload', { userId: options.userId || null, meta: { path: actualPath, size: fileToUpload.size, operationId } });

      // Update metrics
      this.metrics.uploads.count++;
      this.metrics.uploads.totalSize += fileToUpload.size;
      this.metrics.uploads.totalDuration += (Date.now() - startTime);

      this.cacheManager.setFileMetadata(actualPath, uploaded.metadata);

      const elapsedMs = Math.max(1, Date.now() - startTime);
      this.logger.completeUploadLog(uploadId, {
        path: actualPath,
        downloadURL,
        size: fileToUpload.size,
        duration: elapsedMs,
      });

      this.activeUploads.delete(uploadId);

      const result = {
        success: true,
        operationId,
        uploadId,
        path: actualPath,
        bucket: uploaded.bucket,
        isPublic: uploaded.isPublic,
        downloadURL,
        metadata: uploaded.metadata,
        size: fileToUpload.size,
        name: validation.safeFileName,
        type: contentType,
        originalName: validation.originalName,
        duration: elapsedMs,
        transferRate: (fileToUpload.size / elapsedMs * 1000).toFixed(2),
      };

      this.cacheManager.cacheUpload(uploadId, result);

      this.logger.info('File uploaded successfully', {
        operationId,
        path: actualPath,
        fileName: validation.safeFileName,
        size: fileToUpload.size,
        duration: Date.now() - startTime,
      });

      return result;
      
    } catch (error) {
      this.metrics.errors.count++;
      this.metrics.errors.byType[error.code || 'unknown'] = 
        (this.metrics.errors.byType[error.code || 'unknown'] || 0) + 1;
      
      // Fail upload log
      this.logger.failUploadLog(uploadId, error);
      this.activeUploads.delete(uploadId);
      
      this.logger.error('File upload failed', {
        operationId,
        fileName: file?.name || 'blob',
        error: error?.message,
        duration: Date.now() - startTime
      });

      throw this.enhanceError(error, `Failed to upload file: ${error?.message || 'Unknown error'}`);
    }
  }

  uploadFileWithProgress(file, path, options = {}) {
    return new Promise((resolve, reject) => {
      (async () => {
        const startTime = Date.now();
        const operationId = this.generateOperationId();
        const uploadId = `${operationId}_progress`;

        try {
          this.logger.audit('upload_with_progress_start', {
            operationId,
            fileName: file?.name || 'blob',
            fileSize: file?.size || 0,
            path
          });
          
          const magicAwareFile =
            options.allowedTypes === 'IMAGES' || isSupportedImageFile(file) || !file?.type || file?.type === 'application/octet-stream'
              ? await normalizeImageFileWithMagic(file)
              : file;

          // Validate & normalize file
          const validation = this.securityService.validateFile(magicAwareFile, {
            maxSize: options.maxSize,
            allowedTypes: options.allowedTypes,
            compressImages: options.compressImages,
          });
          
          if (!validation.valid) {
            throw new Error(`File validation failed: ${validation.errors.join(', ')}`);
          }
          const normalizedFile = validation.normalizedFile || magicAwareFile;

          // Rate limit check matching uploadFile parity
          const rateKey = `storage:upload:${options.userId || 'anonymous'}`;
          const rl = rateLimiter.checkAndHit(rateKey, { max: STORAGE_CONFIG.RATE_LIMITS.UPLOADS_PER_HOUR, windowMs: 60 * 60 * 1000 });
          if (!rl.allowed) {
            throw new Error('Upload limit reached. Please try again later.');
          }

          if (options.onProgress) {
            options.onProgress({
              progress: 1,
              bytesTransferred: 0,
              totalBytes: Number(normalizedFile.size || 0),
              phase: 'preparing',
              state: 'running',
              operationId,
              uploadId,
            });
          }

          const authTask = this.getFirebaseInfrastructure().then((fb) =>
            this.ensureAuthSessionForUpload(fb, options.userId)
          );
          const magicTask = inspectUploadMagicBytes(normalizedFile, normalizedFile.type || validation.fileType);
          const compressTask =
            options.compressImages !== false && normalizedFile.type.startsWith('image/')
              ? this.securityService.compressImageIfNeeded(normalizedFile, { maxSize: options.maxSize }).catch((compressError) => {
                  this.logger.warn('Image compression failed, using original', { error: compressError.message });
                  return normalizedFile;
                })
              : Promise.resolve(normalizedFile);

          const [magicCheck, fileToUpload, idToken] = await Promise.all([
            magicTask,
            compressTask,
            authTask.catch((err) => ({ __authError: err })),
          ]);

          if (!magicCheck.valid) {
            throw new Error(`File validation failed: ${magicCheck.reason || 'Suspicious file signature'}`);
          }
          if (idToken && typeof idToken === 'object' && idToken.__authError) {
            throw idToken.__authError;
          }

        const maxLimit = options.maxSize || (fileToUpload.type.startsWith('image/') ? STORAGE_CONFIG.SECURITY.MAX_IMAGE_SIZE : STORAGE_CONFIG.SECURITY.MAX_FILE_SIZE);
        if (fileToUpload.size > maxLimit) {
          const maxSizeMB = (maxLimit / (1024 * 1024)).toFixed(2);
          const fileSizeMB = (fileToUpload.size / (1024 * 1024)).toFixed(2);
          throw new Error(`File size (${fileSizeMB}MB) exceeds maximum allowed (${maxSizeMB}MB)`);
        }
        
        // Generate secure path if not provided
        const finalPath = path || this.securityService.generateSecurePath(
          options.userId || 'anonymous',
          fileToUpload.type,
          validation.safeFileName
        );

        const extraMetadata = Object.fromEntries(
          Object.entries(options.metadata || {})
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)])
        );

        const contentType = fileToUpload.type || validation.fileType || 'application/octet-stream';
        const customMeta = {
          originalName: String(validation.originalName || 'upload'),
          safeName: String(validation.safeFileName || 'upload'),
          uploadedAt: new Date().toISOString(),
          size: String(fileToUpload.size),
          operationId: String(operationId),
          userId: String(options.userId || 'anonymous'),
          sessionId: String(this.logger.sessionId),
          ...extraMetadata,
        };

        // Start upload log
        this.logger.startUploadLog(uploadId, fileToUpload, options.userId);

        const signal = options.signal;
        if (signal?.aborted) {
          this.activeUploads.delete(uploadId);
          const abortErr = new Error('Upload cancelled');
          abortErr.name = 'AbortError';
          abortErr.code = 'storage/canceled';
          this.logger.failUploadLog(uploadId, abortErr);
          reject(abortErr);
          return;
        }

        const abortController = new AbortController();
        const onAbort = () => abortController.abort();
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        const cleanupSignal = () => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
        };

        this.activeUploads.set(uploadId, {
          startTime,
          path: finalPath,
          task: { cancel: () => abortController.abort() },
        });

        let lastProgress = 1;
        let lastPhase = 'preparing';
        let lastUpdate = Date.now();

        try {
          const emitProgressSnapshot = (snap) => {
            const rawPct = Number(snap.progress || 0);
            const boundedPct = Math.min(100, Math.max(lastProgress, Math.round(rawPct)));
            const phase = snap.phase || 'uploading';
            const currentTime = Date.now();
            if (
              currentTime - lastUpdate >= 40 ||
              boundedPct > lastProgress ||
              phase !== lastPhase ||
              boundedPct === 100 ||
              snap.state === 'success'
            ) {
              this.logger.updateUploadProgress(uploadId, boundedPct, snap.bytesTransferred);
              if (options.onProgress) {
                options.onProgress({
                  progress: boundedPct,
                  bytesTransferred: snap.bytesTransferred,
                  totalBytes: snap.totalBytes,
                  phase,
                  state: snap.state || 'running',
                  operationId,
                  uploadId,
                });
              }
              lastProgress = boundedPct;
              lastPhase = phase;
              lastUpdate = currentTime;
            }
          };

          const uploaded = await uploadMediaToSupabase(fileToUpload, finalPath, {
            contentType,
            idToken: typeof idToken === 'string' ? idToken : '',
            visibility: options.visibility || 'public',
            replace: Boolean(options.replace),
            entityId: options.entityId || '',
            postId: options.postId || '',
            communityId: options.communityId || '',
            expiresIn: options.expiresIn || 1800,
            maxRetries: STORAGE_CONFIG.PERFORMANCE.MAX_UPLOAD_RETRIES,
            timeoutMs: STORAGE_CONFIG.PERFORMANCE.TIMEOUT,
            signal: abortController.signal,
            onStateChange: options.onStateChange,
            skipMagicCheck: true,
            metadata: customMeta,
            onProgress: emitProgressSnapshot,
          });

          cleanupSignal();
          const actualPath = uploaded.path || finalPath;
          const downloadURL = uploaded.downloadURL;

          auditLogger.log('storage.upload', {
            userId: options.userId || null,
            meta: { path: actualPath, size: fileToUpload.size, operationId },
          });

          this.metrics.uploads.count++;
          this.metrics.uploads.totalSize += fileToUpload.size;
          this.metrics.uploads.totalDuration += (Date.now() - startTime);

          this.cacheManager.setFileMetadata(actualPath, uploaded.metadata);

          const elapsedMs = Math.max(1, Date.now() - startTime);
          this.logger.completeUploadLog(uploadId, {
            path: actualPath,
            downloadURL,
            size: fileToUpload.size,
            duration: elapsedMs,
          });

          this.activeUploads.delete(uploadId);

          const result = {
            success: true,
            operationId,
            uploadId,
            path: actualPath,
            bucket: uploaded.bucket,
            isPublic: uploaded.isPublic,
            downloadURL,
            metadata: uploaded.metadata,
            size: fileToUpload.size,
            name: validation.safeFileName,
            type: contentType,
            originalName: validation.originalName,
            duration: elapsedMs,
            transferRate: (fileToUpload.size / elapsedMs * 1000).toFixed(2),
          };

          this.cacheManager.cacheUpload(uploadId, result);
          this.logger.info('File uploaded successfully with progress', {
            operationId,
            path: actualPath,
            fileName: validation.safeFileName,
            size: fileToUpload.size,
            duration: Date.now() - startTime,
          });
          resolve(result);
        } catch (error) {
          cleanupSignal();
          this.metrics.errors.count++;
          this.metrics.errors.byType[error?.code || 'unknown'] =
            (this.metrics.errors.byType[error?.code || 'unknown'] || 0) + 1;
          this.logger.failUploadLog(uploadId, error);
          this.activeUploads.delete(uploadId);

          if (error?.code === 'storage/canceled' || signal?.aborted || abortController.signal.aborted) {
            const abortErr = new Error('Upload cancelled');
            abortErr.name = 'AbortError';
            abortErr.code = 'storage/canceled';
            reject(abortErr);
            return;
          }
          reject(this.enhanceError(error, `Upload failed: ${error?.message || 'Unknown error'}`));
        }
        
      } catch (error) {
        this.metrics.errors.count++;
        this.logger.failUploadLog(uploadId, error);
        this.activeUploads.delete(uploadId);

        this.logger.error('Upload with progress initialization failed', {
          operationId,
          fileName: file?.name || 'blob',
          error: error?.message
        });

        reject(this.enhanceError(error, `Upload initialization failed: ${error?.message || 'Unknown error'}`));
      }
      })().catch(reject);
    });
  }

  async getFileURL(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();

    try {
      this.logger.audit('get_file_url', { operationId, path });
      if (!path) throw new Error('File path is required');

      if (isLegacyFirebaseStorageUrl(path)) {
        if (/^https?:\/\//i.test(path)) {
          return {
            success: true,
            url: path,
            path,
            cached: true,
            operationId,
            duration: Date.now() - startTime,
          };
        }
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, path);
        const url = await this.withTimeout(getDownloadURL(storageRef), STORAGE_CONFIG.PERFORMANCE.TIMEOUT);
        return { success: true, url, path, cached: false, operationId, duration: Date.now() - startTime };
      }

      const supabasePath = extractSupabaseStoragePath(path);
      if (supabasePath) {
        const resolved = await this.withTimeout(
          resolveMediaUrlWithMeta(path, options),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
        if (!resolved?.url) {
          return {
            success: false,
            error: 'File not found',
            url: null,
            path: supabasePath,
            operationId,
          };
        }
        this.metrics.downloads.count++;
        this.metrics.downloads.totalDuration += (Date.now() - startTime);
        return {
          success: true,
          url: resolved.url,
          path: resolved.path || supabasePath,
          isPublic: Boolean(resolved.isPublic),
          expiresAt: resolved.expiresAt || null,
          cached: false,
          operationId,
          duration: Date.now() - startTime,
        };
      }

      // Legacy relative Firebase Storage paths passthrough
      await this.ensureStorageModules();
      if (!options.forceRefresh) {
        const cachedURL = await this.cacheManager.getFileURL(path, async () => {
          const storage = await this.getStorageInstance();
          const storageRef = ref(storage, path);
          return await getDownloadURL(storageRef);
        });
        if (cachedURL) {
          this.metrics.cache.hits++;
          return { success: true, url: cachedURL, path, cached: true, operationId, duration: Date.now() - startTime };
        }
      }

      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      const url = await this.withTimeout(getDownloadURL(storageRef), STORAGE_CONFIG.PERFORMANCE.TIMEOUT);
      this.metrics.downloads.count++;
      this.metrics.downloads.totalDuration += (Date.now() - startTime);
      return { success: true, url, path, cached: false, operationId, duration: Date.now() - startTime };
    } catch (error) {
      this.metrics.errors.count++;
      this.logger.error('Get file URL failed', {
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime,
      });
      if (error.code === 'storage/object-not-found') {
        return { success: false, error: 'File not found', url: null, path, operationId };
      }
      throw this.enhanceError(error, `Failed to get file URL: ${error.message}`);
    }
  }

  async deleteFile(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();

    try {
      this.logger.audit('delete_file', { operationId, path, options });
      if (!path) throw new Error('File path is required');

      if (isLegacyFirebaseStorageUrl(path)) {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, path);
        await this.withTimeout(deleteObject(storageRef), STORAGE_CONFIG.PERFORMANCE.TIMEOUT);
      } else if (extractSupabaseStoragePath(path)) {
        await this.withTimeout(deleteMediaFromSupabase(path), STORAGE_CONFIG.PERFORMANCE.TIMEOUT);
      } else if (/^[a-z0-9_-]+\/.+/i.test(String(path).trim())) {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        await this.withTimeout(deleteObject(ref(storage, path)), STORAGE_CONFIG.PERFORMANCE.TIMEOUT);
      } else {
        throw new Error(`Unsupported or unrecognized media path for deletion: ${path}`);
      }

      this.cacheManager.invalidatePath(path);
      invalidateCachedMediaUrl(path);
      if (options.userId) cacheManager.invalidateUser(options.userId);
      auditLogger.log('storage.delete', { userId: options.userId || null, meta: { path, operationId } });

      if (options.userId) {
        await this.logStorageActivity(options.userId, 'FILE_DELETED', {
          operationId,
          path,
          deletedBy: options.deletedBy || 'user',
        });
      }

      this.logger.info('File deleted successfully', {
        operationId,
        path,
        duration: Date.now() - startTime,
      });

      return {
        success: true,
        operationId,
        path,
        message: 'File deleted successfully',
        duration: Date.now() - startTime,
      };
    } catch (error) {
      this.metrics.errors.count++;
      this.logger.error('Delete file failed', {
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime,
      });
      if (error.code === 'storage/object-not-found') {
        return { success: false, error: 'File not found', path, operationId };
      }
      throw this.enhanceError(error, `Failed to delete file: ${error.message}`);
    }
  }

  async getFileMetadata(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();

    try {
      this.logger.audit('get_file_metadata', { operationId, path });
      if (!path) throw new Error('File path is required');

      if (!options.forceRefresh) {
        const cachedMetadata = this.cacheManager.getFileMetadata(path);
        if (cachedMetadata) {
          this.metrics.cache.hits++;
          return {
            success: true,
            metadata: cachedMetadata,
            path,
            cached: true,
            operationId,
            duration: Date.now() - startTime,
          };
        }
      }

      this.metrics.cache.misses++;

      let metadata = null;
      if (!isLegacyFirebaseStorageUrl(path) && extractSupabaseStoragePath(path)) {
        metadata = await this.withTimeout(
          getMediaMetadataFromSupabase(path),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
      } else {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, path);
        metadata = await this.withTimeout(
          getStorageMetadata(storageRef),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
      }

      this.cacheManager.setFileMetadata(path, metadata);
      return {
        success: true,
        metadata,
        path,
        cached: false,
        operationId,
        duration: Date.now() - startTime,
      };
    } catch (error) {
      this.metrics.errors.count++;
      if (error.code === 'storage/object-not-found') {
        return { success: false, error: 'File not found', metadata: null, path, operationId };
      }
      throw this.enhanceError(error, `Failed to get file metadata: ${error.message}`);
    }
  }

  async updateFileMetadata(path, metadata, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    
    try {
      this.logger.audit('update_file_metadata', { 
        operationId, 
        path,
        metadata: Object.keys(metadata) 
      });
      
      if (!path || !metadata) {
        throw new Error('File path and metadata are required');
      }
      
      let updatedMetadata;
      if (!isLegacyFirebaseStorageUrl(path) && extractSupabaseStoragePath(path)) {
        const currentMeta = await this.withTimeout(
          getMediaMetadataFromSupabase(path),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
        updatedMetadata = { ...(currentMeta || {}), customMetadata: { ...(currentMeta?.customMetadata || {}), ...(metadata?.customMetadata || metadata || {}) } };
      } else {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, path);
        updatedMetadata = await this.withTimeout(
          updateMetadata(storageRef, metadata),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
      }
      
      // Update cache
      this.cacheManager.setFileMetadata(path, updatedMetadata);
      
      // Log activity
      if (options.userId) {
        await this.logStorageActivity(options.userId, 'METADATA_UPDATED', {
          operationId,
          path,
          updatedFields: Object.keys(metadata)
        });
      }
      
      this.logger.info('File metadata updated successfully', { 
        operationId,
        path,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        operationId,
        metadata: updatedMetadata,
        path,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Update file metadata failed', { 
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      throw this.enhanceError(error, `Failed to update file metadata: ${error.message}`);
    }
  }

  async batchDeleteFiles(paths, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();

    try {
      this.logger.audit('batch_delete_files', { operationId, fileCount: paths.length });
      if (!Array.isArray(paths) || paths.length === 0) throw new Error('File paths array is required');
      if (paths.length > 100) throw new Error('Batch size exceeds maximum of 100 files');

      const supabasePaths = [];
      const legacyPaths = [];
      for (const p of paths) {
        if (!isLegacyFirebaseStorageUrl(p) && extractSupabaseStoragePath(p)) {
          supabasePaths.push(p);
        } else {
          legacyPaths.push(p);
        }
      }

      const results = [];
      const errors = [];

      if (supabasePaths.length > 0) {
        const res = await batchDeleteMediaFromSupabase(supabasePaths);
        for (const r of res?.results || []) {
          this.cacheManager.invalidatePath(r.path);
          results.push(r);
        }
        for (const e of res?.errors || []) errors.push(e);
      }

      if (legacyPaths.length > 0) {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const chunks = this.chunkArray(legacyPaths, 10);
        for (const chunk of chunks) {
          await Promise.all(
            chunk.map(async (p) => {
              try {
                await deleteObject(ref(storage, p));
                this.cacheManager.invalidatePath(p);
                results.push({ path: p, success: true });
              } catch (err) {
                errors.push({ path: p, error: err.message });
              }
            })
          );
        }
      }

      if (options.userId) {
        await this.logStorageActivity(options.userId, 'BATCH_DELETED', {
          operationId,
          fileCount: paths.length,
          successful: results.length,
          failed: errors.length,
        });
      }

      return {
        success: true,
        operationId,
        results,
        errors,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime,
      };
    } catch (error) {
      this.metrics.errors.count++;
      throw this.enhanceError(error, `Failed to batch delete files: ${error.message}`);
    }
  }

  async batchGetFileURLs(paths, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();

    try {
      this.logger.audit('batch_get_file_urls', { operationId, fileCount: paths.length });
      if (!Array.isArray(paths) || paths.length === 0) throw new Error('File paths array is required');
      if (paths.length > 50) throw new Error('Batch size exceeds maximum of 50 files');

      const resolved = await resolveMediaUrls(paths, options);
      const results = [];
      const errors = [];

      const unresolvedIndices = [];
      paths.forEach((p, idx) => {
        if (resolved[idx]) {
          results.push({ path: p, success: true, url: resolved[idx] });
        } else {
          unresolvedIndices.push(idx);
        }
      });

      if (unresolvedIndices.length > 0) {
        await Promise.all(
          unresolvedIndices.map(async (idx) => {
            const p = paths[idx];
            try {
              const fbRes = await this.getFileURL(p, options);
              if (fbRes?.success && fbRes?.url) {
                results.push({ path: p, success: true, url: fbRes.url });
                return;
              }
            } catch (error) { logIgnored('src/services/storageService.js:2066')(error);
              // Report failure below
            }
            errors.push({ path: p, error: 'Failed to resolve URL' });
          })
        );
      }

      return {
        success: true,
        operationId,
        results,
        errors,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime,
      };
    } catch (error) {
      this.metrics.errors.count++;
      throw this.enhanceError(error, `Failed to batch get file URLs: ${error.message}`);
    }
  }

  async listFiles(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    
    try {
      this.logger.audit('list_files', { 
        operationId, 
        path,
        options 
      });
      
      if (!path) {
        throw new Error('Directory path is required');
      }
      
      const files = [];
      const prefixes = [];

      if (!isLegacyFirebaseStorageUrl(path) && path.includes('/')) {
        const items = await this.withTimeout(
          listMediaFromSupabase(path, options),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );
        for (const item of items) {
          if (!item?.name) continue;
          const cleanPrefix = String(path).replace(/\/+$/, '');
          files.push({
            name: item.name,
            fullPath: `${cleanPrefix}/${item.name}`,
            type: item.id ? 'file' : 'folder',
          });
        }
      } else {
        await this.ensureStorageModules();
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, path);

        const listResult = await this.withTimeout(
          options.recursive ? listAll(storageRef) : list(storageRef, options),
          STORAGE_CONFIG.PERFORMANCE.TIMEOUT
        );

        listResult.items.forEach((itemRef) => {
          files.push({
            name: itemRef.name,
            fullPath: itemRef.fullPath,
            type: 'file',
          });
        });

        listResult.prefixes.forEach((folderRef) => {
          prefixes.push({
            name: folderRef.name,
            fullPath: folderRef.fullPath,
            type: 'folder',
          });
        });
      }
      
      this.logger.info('Files listed successfully', { 
        operationId,
        path,
        fileCount: files.length,
        folderCount: prefixes.length,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        operationId,
        path,
        files,
        folders: prefixes,
        totalFiles: files.length,
        totalFolders: prefixes.length,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('List files failed', { 
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      throw this.enhanceError(error, `Failed to list files: ${error.message}`);
    }
  }

  generateOperationId() {
    return `storage_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  async withTimeout(promise, timeout) {
    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Operation timeout')), timeout);
    });
    
    return Promise.race([promise, timeoutPromise]);
  }

  chunkArray(array, size) {
    const chunks = [];
    for (let i = 0; i < array.length; i += size) {
      chunks.push(array.slice(i, i + size));
    }
    return chunks;
  }

  enhanceError(error, defaultMessage) {
    const errorMap = {
      'storage/unauthorized': 'You do not have permission to access this file.',
      'storage/canceled': 'Operation was canceled.',
      'storage/unknown': 'An unknown error occurred.',
      'storage/invalid-argument': 'Invalid file or path specified.',
      'storage/not-found': 'File not found.',
      'storage/quota-exceeded': 'Storage quota exceeded.',
      'storage/unauthenticated': 'You must be signed in.',
      'storage/retry-limit-exceeded': 'Operation failed after multiple attempts.',
      'storage/invalid-checksum': 'File corrupted during upload.',
      'storage/server-file-wrong-size': 'File size mismatch with server.',
      'storage/app-deleted': 'Storage application deleted.',
      'storage/bucket-not-found': 'Storage bucket not found.',
      'storage/project-not-found': 'Storage project not found.'
    };
    
    const errObj = error || {};
    const errorCode = errObj.code || 'unknown';
    const errorMessage = errorMap[errorCode] || errObj.message || defaultMessage;

    const enhancedError = new Error(errorMessage);
    enhancedError.code = errorCode;
    enhancedError.originalError = error;
    enhancedError.timestamp = new Date().toISOString();

    return enhancedError;
  }

  async logStorageActivity(userId, activityType, data = {}) {
    try {
      // In production, this would log to a database
      this.logger.audit(`storage_activity_${activityType.toLowerCase()}`, {
        userId,
        ...data
      });
    } catch (error) {
      this.logger.warn('Failed to log storage activity', { error: error.message });
    }
  }

  async checkHealth() {
    try {
      const configReport = getPlatformConfigReport();
      const gatewayHealth = await checkMediaGatewayHealth();
      const cacheStats = this.cacheManager.getStats();
      const uploadStats = this.logger.getUploadStats();
      const healthy = Boolean(gatewayHealth?.healthy);

      return {
        status: healthy ? 'healthy' : (gatewayHealth?.status || 'unconfigured'),
        service: 'EnterpriseStorageService',
        gateway: gatewayHealth,
        fallbackProvider: null,
        activeProvider: healthy ? 'supabase' : 'none',
        healthy,
        configReport,
        metrics: {
          ...this.metrics,
          uptime: Date.now() - this.metrics.startTime,
          cacheStats,
          uploadStats,
          activeUploads: this.activeUploads.size,
          activeDownloads: this.activeDownloads.size,
        },
        firebaseInitialized: this.firebaseInitialized,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      return {
        status: 'unhealthy',
        service: 'EnterpriseStorageService',
        error: error.message,
        healthy: false,
        activeProvider: 'none',
        fallbackProvider: null,
        metrics: this.metrics,
        firebaseInitialized: this.firebaseInitialized,
        timestamp: new Date().toISOString(),
      };
    }
  }

  getMetrics() {
    return {
      ...this.metrics,
      uptime: Date.now() - this.metrics.startTime,
      cacheStats: this.cacheManager.getStats(),
      uploadStats: this.logger.getUploadStats(),
      activeUploads: this.activeUploads.size,
      activeDownloads: this.activeDownloads.size
    };
  }

  resetMetrics() {
    this.metrics = {
      uploads: { count: 0, totalSize: 0, totalDuration: 0 },
      downloads: { count: 0, totalSize: 0, totalDuration: 0 },
      errors: { count: 0, byType: {} },
      cache: { hits: 0, misses: 0 },
      startTime: Date.now()
    };
    
    this.cacheManager.hits = 0;
    this.cacheManager.misses = 0;
    
    this.logger.info('Metrics reset');
  }

  cancelUpload(uploadId) {
    const upload = this.activeUploads.get(uploadId);
    if (upload && upload.task) {
      upload.task.cancel();
      this.activeUploads.delete(uploadId);
      this.logger.info('Upload canceled', { uploadId });
      return true;
    }
    return false;
  }

  cancelAllUploads() {
    let canceled = 0;
    for (const [_uploadId, upload] of this.activeUploads) {
      if (upload.task) {
        upload.task.cancel();
        canceled++;
      }
    }
    this.activeUploads.clear();
    this.logger.info('All uploads canceled', { canceled });
    return canceled;
  }

  clearCache() {
    this.cacheManager.clear();
    this.logger.info('Cache cleared');
  }

  destroy() {
    if (this._logCleanupTimer) {
      clearInterval(this._logCleanupTimer);
      this._logCleanupTimer = null;
    }

    // Cancel all active operations
    this.cancelAllUploads();
    
    // Clear caches
    this.clearCache();
    
    // Clear logs
    this.logger.clearOldLogs(0); // Clear all logs
    
    // Reset state
    this.firebaseInitialized = false;
    
    this.logger.info('Enterprise Storage Service destroyed');
  }
}

let storageServiceInstance = null;

function getStorageService() {
  if (!storageServiceInstance) {
    storageServiceInstance = new EnterpriseStorageService();
  }
  return storageServiceInstance;
}

const STORAGE_OPTION_KEYS = [
  'metadata',
  'userId',
  'onProgress',
  'onStateChange',
  'entityId',
  'signal',
  'maxSize',
  'allowedTypes',
  'compressImages',
  'idempotent',
  'forceRefresh',
  'visibility',
  'replace',
  'postId',
  'communityId',
  'expiresIn',
  'queueWhenOffline',
];

function normalizeUploadOptions(optionsOrMetadata) {
  if (!optionsOrMetadata || typeof optionsOrMetadata !== 'object') return {};
  const keys = Object.keys(optionsOrMetadata);
  if (keys.some((k) => STORAGE_OPTION_KEYS.includes(k))) {
    return optionsOrMetadata;
  }
  return { metadata: optionsOrMetadata };
}

// Top-level facade wrappers (accept full options object or legacy customMetadata map)
async function uploadFile(file, path, optionsOrMetadata) {
  const service = getStorageService();
  return service.uploadFile(file, path, normalizeUploadOptions(optionsOrMetadata));
}

async function uploadFileWithProgress(file, path, optionsOrMetadata) {
  const service = getStorageService();
  return service.uploadFileWithProgress(file, path, normalizeUploadOptions(optionsOrMetadata));
}

async function getFileURL(path, options = {}) {
  const service = getStorageService();
  return service.getFileURL(path, options);
}

async function deleteFile(path, options = {}) {
  const service = getStorageService();
  return service.deleteFile(path, options);
}

async function getFileMetadata(path, options = {}) {
  const service = getStorageService();
  return service.getFileMetadata(path, options);
}

async function uploadVerificationDocument(file, userId, options = {}) {
  if (!userId) throw new Error('User ID is required for verification document upload.');
  const ext = getFileExtensionForMime(file?.type) || 'pdf';
  const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const path = `verification-documents/${userId}/${safeName}`;
  const uploader = typeof options?.onProgress === 'function' ? uploadFileWithProgress : uploadFile;
  return uploader(file, path, {
    ...options,
    userId,
    visibility: 'private',
    maxSize: 10 * 1024 * 1024,
    allowedTypes: [...SAFE_RASTER_IMAGE_MIMES, 'application/pdf'],
  });
}

async function uploadModerationEvidence(file, userId, reportId = '', options = {}) {
  if (!userId) throw new Error('User ID is required for moderation evidence upload.');
  const ext = getFileExtensionForMime(file?.type) || 'jpg';
  const safeName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const path = reportId
    ? `moderation-evidence/${userId}/${String(reportId).replace(/[^A-Za-z0-9_-]/g, '')}/${safeName}`
    : `moderation-evidence/${userId}/${safeName}`;
  const uploader = typeof options?.onProgress === 'function' ? uploadFileWithProgress : uploadFile;
  return uploader(file, path, {
    ...options,
    userId,
    entityId: reportId || '',
    visibility: 'private',
    maxSize: 20 * 1024 * 1024,
    allowedTypes: [...SAFE_RASTER_IMAGE_MIMES, 'video/mp4', 'video/webm', 'application/pdf'],
  });
}

async function rollbackUpload(pathOrUrl) {
  if (!pathOrUrl) return { success: false, skipped: true };
  try {
    return await deleteFile(pathOrUrl);
  } catch (err) {
    try {
      return await rollbackUploadedMedia(pathOrUrl);
    } catch {
      return { success: false, error: err?.message || 'Rollback failed' };
    }
  }
}

const storageService = {
  UPLOAD_STATES,
  // File Operations
  uploadFile,
  uploadFileWithProgress,
  uploadVerificationDocument,
  uploadModerationEvidence,
  rollbackUpload,
  getFileURL,
  deleteFile,
  getFileMetadata,
  getMetadata: getFileMetadata,
  updateFileMetadata: async (path, metadata, options = {}) => {
    const service = getStorageService();
    return service.updateFileMetadata(path, metadata, options);
  },
  
  // Batch Operations
  batchDeleteFiles: async (paths, options = {}) => {
    const service = getStorageService();
    return service.batchDeleteFiles(paths, options);
  },
  batchGetFileURLs: async (paths, options = {}) => {
    const service = getStorageService();
    return service.batchGetFileURLs(paths, options);
  },
  
  // Listing Operations
  listFiles: async (path, options) => {
    const service = getStorageService();
    return service.listFiles(path, options);
  },
  
  // Health & Monitoring
  checkHealth: async () => {
    const service = getStorageService();
    return service.checkHealth();
  },
  getMetrics: () => {
    const service = getStorageService();
    return service.getMetrics();
  },
  resetMetrics: () => {
    const service = getStorageService();
    return service.resetMetrics();
  },
  
  // Advanced Operations
  getService: getStorageService,
  getSecurityService: () => {
    const service = getStorageService();
    return service.securityService;
  },
  
  // Management
  cancelUpload: (uploadId) => {
    const service = getStorageService();
    return service.cancelUpload(uploadId);
  },
  cancelAllUploads: () => {
    const service = getStorageService();
    return service.cancelAllUploads();
  },
  clearCache: () => {
    const service = getStorageService();
    return service.clearCache();
  },
  
  // Initialization
  initialize: async () => {
    const service = getStorageService();
    return service.initialize();
  },
  ensureInitialized: async () => {
    const service = getStorageService();
    return service.ensureInitialized();
  },
  // Destruction
  destroy: () => {
    const service = getStorageService();
    return service.destroy();
  }
};

export default storageService;

export {
  UPLOAD_STATES,
  // Core Functions
  uploadFile,
  uploadFileWithProgress,
  uploadVerificationDocument,
  uploadModerationEvidence,
  rollbackUpload,
  getFileURL,
  deleteFile,
  getFileMetadata,
  getFileMetadata as getMetadata,
  
  // Service Instance
  getStorageService,
  storageService,
};

// Auto-initialize in production (optional-chained: never crash when
if (import.meta.env?.PROD) {
  setTimeout(() => {
    getStorageService().initialize().catch(_error => {
    });
  }, 3000);
}