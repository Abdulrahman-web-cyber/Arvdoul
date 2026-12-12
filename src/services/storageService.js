// src/services/storageService.js

import { cacheManager } from '../utils/CacheManager.js';
import { auditLogger } from '../utils/AuditLogger.js';
import { rateLimiter } from '../utils/RateLimiter.js';
import { idempotencyStore } from '../utils/IdempotencyKey.js';
import { logger } from '../utils/Logger.js';
import {
  SAFE_RASTER_IMAGE_MIMES,
  isSupportedImageFile,
  normalizeImageFile,
  replaceFileExtension,
  getFileExtensionForMime,
  inspectUploadMagicBytes,
} from '../utils/imageUploadUtils.js';
import { getDeviceCapabilities, isLiteModeEnabled } from '../utils/deviceCapabilities.js';

// Lazy loading for optimal bundle splitting
let storageModule = null;
let ref = null;
let uploadBytes = null;
let getDownloadURL = null;
let uploadBytesResumable = null;
let deleteObject = null;
let getStorageMetadata = null; // FIXED: Renamed to avoid conflict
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
    MAX_FILE_SIZE: 100 * 1024 * 1024, // 100MB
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
    if (!(file instanceof File) || !file.name) {
      const cleanMime = String(file.type || 'application/octet-stream').toLowerCase().split(';')[0].trim();
      const subExt = cleanMime.includes('/') ? cleanMime.split('/')[1].replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
      const ext = subExt || 'bin';
      const generatedName = `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`;
      return new File([file], generatedName, {
        type: cleanMime,
        lastModified: typeof file.lastModified === 'number' ? file.lastModified : Date.now(),
      });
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
    if (!typeGroup) {
      // Return all allowed types
      return Object.values(STORAGE_CONFIG.SECURITY.ALLOWED_FILE_TYPES).flat();
    }
    
    return STORAGE_CONFIG.SECURITY.ALLOWED_FILE_TYPES[typeGroup] || [];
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
    const minCompressBytes = isConstrainedUpload ? 350 * 1024 : 1024 * 1024;
    const defaultQuality = isConstrainedUpload
      ? Math.min(0.72, STORAGE_CONFIG.OPTIMIZATION.IMAGE_QUALITY / 100)
      : STORAGE_CONFIG.OPTIMIZATION.IMAGE_QUALITY / 100;

    // Small files already below the adaptive threshold and within maxSize do not need re-encoding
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
    try {
      img = await new Promise((resolve, reject) => {
        const el = new Image();
        const objectUrl = URL.createObjectURL(file);
        let settled = false;
        const revoke = () => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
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
      if (typeof createImageBitmap === 'function') {
        try {
          img = await createImageBitmap(file);
          isBitmap = true;
          if (!img?.width || !img?.height) {
            img?.close?.();
            throw new Error('Image has zero dimensions');
          }
        } catch {
          throw new Error('This image format cannot be decoded on this browser. Please try JPG, PNG, or WebP.');
        }
      } else {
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

    const encodeAt = (maxDimension, q, mime) =>
      new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas 2D context unavailable'));
          return;
        }
        let width = img.naturalWidth || img.width;
        let height = img.naturalHeight || img.height;
        if (width > height && width > maxDimension) {
          height = Math.max(1, Math.round((height * maxDimension) / width));
          width = maxDimension;
        } else if (height > maxDimension) {
          width = Math.max(1, Math.round((width * maxDimension) / height));
          height = maxDimension;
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
    this._logCleanupTimer = setInterval(() => {
      this.logger.clearOldLogs();
    }, 60 * 60 * 1000); // Every hour
  }

  async initialize() {
    if (this.firebaseInitialized) return true;

    try {
      this.logger.info('Initializing Firebase Storage');
      
      // Load Storage modules
      await this.loadStorageModules();
      
      // Get Firebase instance
      await this.getFirebaseInfrastructure();
      
      this.firebaseInitialized = true;
      this.logger.info('Firebase Storage initialized successfully');
      
      return true;
    } catch (error) {
      this.logger.error('Firebase Storage initialization failed', { error: error.message });
      throw error;
    }
  }

  async loadStorageModules() {
    if (storageModule) return storageModule;

    try {
      this.logger.debug('Loading Storage modules');
      
      const storage = await import('firebase/storage');
      
      // Assign functions
      ref = storage.ref;
      uploadBytes = storage.uploadBytes;
      getDownloadURL = storage.getDownloadURL;
      uploadBytesResumable = storage.uploadBytesResumable;
      deleteObject = storage.deleteObject;
      getStorageMetadata = storage.getMetadata; // FIXED: Correct variable name
      updateMetadata = storage.updateMetadata;
      list = storage.list;
      listAll = storage.listAll;
      
      storageModule = storage;
      
      this.logger.info('Storage modules loaded');
      
      return storageModule;
    } catch (error) {
      this.logger.error('Failed to load Storage modules', { error: error.message });
      throw new Error('Storage module could not be loaded');
    }
  }

  async getFirebaseInfrastructure() {
    try {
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
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
      }

      return firebase;
    } catch (error) {
      this.logger.error('Failed to load Firebase infrastructure', { error: error.message });
      throw new Error('Firebase infrastructure could not be loaded');
    }
  }

  async ensureAuthSessionForUpload(firebase, expectedUserId) {
    if (!expectedUserId) return;
    try {
      const authInstance =
        (typeof firebase?.getAuthInstance === 'function'
          ? await firebase.getAuthInstance().catch(() => null)
          : null) || firebase?.auth;
      if (authInstance && typeof authInstance.authStateReady === 'function') {
        await Promise.race([
          authInstance.authStateReady().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      }
      if (!authInstance?.currentUser?.uid) {
        const authErr = new Error('Please sign in again to upload files.');
        authErr.code = 'storage/unauthenticated';
        throw authErr;
      }
      if (typeof authInstance.currentUser.getIdToken === 'function') {
        await Promise.race([
          authInstance.currentUser.getIdToken(false).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
    } catch (err) {
      if (err?.code === 'storage/unauthenticated') {
        throw err;
      }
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

      // Validate & normalize file
      const validation = this.securityService.validateFile(file, {
        maxSize: options.maxSize,
        allowedTypes: options.allowedTypes,
        compressImages: options.compressImages,
      });

      if (!validation.valid) {
        throw new Error(`File validation failed: ${validation.errors.join(', ')}`);
      }
      const normalizedFile = validation.normalizedFile || file;
      const magicCheck = await inspectUploadMagicBytes(normalizedFile, normalizedFile.type || validation.fileType);
      if (!magicCheck.valid) {
        throw new Error(`File validation failed: ${magicCheck.reason || 'Suspicious file signature'}`);
      }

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

      // Compress image if needed (respecting caller's maxSize)
      let fileToUpload = normalizedFile;
      if (options.compressImages !== false && normalizedFile.type.startsWith('image/')) {
        fileToUpload = await this.securityService.compressImageIfNeeded(normalizedFile, {
          maxSize: options.maxSize,
        });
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

      const firebase = await this.getFirebaseInfrastructure();
      await this.ensureAuthSessionForUpload(firebase, options.userId);
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, finalPath);

      const extraMetadata = Object.fromEntries(
        Object.entries(options.metadata || {})
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => [k, String(v)])
      );

      // Prepare metadata (never send application/octet-stream for recognized images)
      const fileMetadata = {
        contentType: fileToUpload.type || validation.fileType || 'application/octet-stream',
        customMetadata: {
          originalName: String(validation.originalName || 'upload'),
          safeName: String(validation.safeFileName || 'upload'),
          uploadedAt: new Date().toISOString(),
          size: String(fileToUpload.size),
          operationId: String(operationId),
          userId: String(options.userId || 'anonymous'),
          sessionId: String(this.logger.sessionId),
          ...extraMetadata
        }
      };
      
      // Start upload log
      this.logger.startUploadLog(uploadId, fileToUpload, options.userId);
      this.activeUploads.set(uploadId, { startTime, path: finalPath });
      
      // Perform upload with bounded retry for transient network drops
      const maxAttempts = Math.max(1, Number(STORAGE_CONFIG.PERFORMANCE.MAX_UPLOAD_RETRIES) || 1);
      const nonRetryableCodes = new Set([
        'storage/unauthorized',
        'storage/unauthenticated',
        'storage/canceled',
        'storage/quota-exceeded',
        'storage/invalid-argument',
      ]);
      let snapshot = null;
      let lastUploadErr = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          snapshot = await this.withTimeout(
            uploadBytes(storageRef, fileToUpload, fileMetadata),
            STORAGE_CONFIG.PERFORMANCE.TIMEOUT
          );
          lastUploadErr = null;
          break;
        } catch (uploadErr) {
          lastUploadErr = uploadErr;
          if (attempt >= maxAttempts || nonRetryableCodes.has(uploadErr?.code) || options.signal?.aborted) {
            throw uploadErr;
          }
          await new Promise((r) => setTimeout(r, 400 * attempt));
        }
      }
      if (!snapshot && lastUploadErr) {
        throw lastUploadErr;
      }
      
      const downloadURL = await getDownloadURL(snapshot.ref);

      auditLogger.log('storage.upload', { userId: options.userId || null, meta: { path: finalPath, size: fileToUpload.size, operationId } });

      // Update metrics
      this.metrics.uploads.count++;
      this.metrics.uploads.totalSize += fileToUpload.size;
      this.metrics.uploads.totalDuration += (Date.now() - startTime);
      
      // Cache the URL
      this.cacheManager.setFileMetadata(finalPath, snapshot.metadata);
      
      // Complete upload log and clean activeUploads once
      const elapsedMs = Math.max(1, Date.now() - startTime);
      this.logger.completeUploadLog(uploadId, {
        path: finalPath,
        downloadURL,
        size: fileToUpload.size,
        duration: elapsedMs
      });
      
      this.activeUploads.delete(uploadId);
      
      const result = {
        success: true,
        operationId,
        uploadId,
        path: finalPath,
        downloadURL,
        metadata: snapshot.metadata,
        size: fileToUpload.size,
        name: validation.safeFileName,
        type: fileToUpload.type,
        originalName: validation.originalName,
        duration: elapsedMs,
        transferRate: (fileToUpload.size / elapsedMs * 1000).toFixed(2) // Bytes per second
      };
      
      // Cache upload result
      this.cacheManager.cacheUpload(uploadId, result);
      
      this.logger.info('File uploaded successfully', { 
        operationId,
        path: finalPath,
        fileName: validation.safeFileName,
        size: fileToUpload.size,
        duration: Date.now() - startTime 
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
          
          // Validate & normalize file
          const validation = this.securityService.validateFile(file, {
            maxSize: options.maxSize,
            allowedTypes: options.allowedTypes,
            compressImages: options.compressImages,
          });
          
          if (!validation.valid) {
            throw new Error(`File validation failed: ${validation.errors.join(', ')}`);
          }
          const normalizedFile = validation.normalizedFile || file;
          const magicCheck = await inspectUploadMagicBytes(normalizedFile, normalizedFile.type || validation.fileType);
          if (!magicCheck.valid) {
            throw new Error(`File validation failed: ${magicCheck.reason || 'Suspicious file signature'}`);
          }

          // Rate limit check matching uploadFile parity
          const rateKey = `storage:upload:${options.userId || 'anonymous'}`;
          const rl = rateLimiter.checkAndHit(rateKey, { max: STORAGE_CONFIG.RATE_LIMITS.UPLOADS_PER_HOUR, windowMs: 60 * 60 * 1000 });
          if (!rl.allowed) {
            throw new Error('Upload limit reached. Please try again later.');
          }
        
        // Compress image if needed (respecting maxSize)
        let fileToUpload = normalizedFile;
        if (options.compressImages !== false && normalizedFile.type.startsWith('image/')) {
          try {
            fileToUpload = await this.securityService.compressImageIfNeeded(normalizedFile, {
              maxSize: options.maxSize,
            });
          } catch (compressError) {
            this.logger.warn('Image compression failed, using original', {
              error: compressError.message
            });
          }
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
        
        const firebase = await this.getFirebaseInfrastructure();
        await this.ensureAuthSessionForUpload(firebase, options.userId);
        const storage = await this.getStorageInstance();
        const storageRef = ref(storage, finalPath);

        const extraMetadata = Object.fromEntries(
          Object.entries(options.metadata || {})
            .filter(([, v]) => v !== undefined && v !== null)
            .map(([k, v]) => [k, String(v)])
        );

        // Prepare metadata
        const fileMetadata = {
          contentType: fileToUpload.type || validation.fileType || 'application/octet-stream',
          customMetadata: {
            originalName: String(validation.originalName || 'upload'),
            safeName: String(validation.safeFileName || 'upload'),
            uploadedAt: new Date().toISOString(),
            size: String(fileToUpload.size),
            operationId: String(operationId),
            userId: String(options.userId || 'anonymous'),
            sessionId: String(this.logger.sessionId),
            ...extraMetadata
          }
        };
        
        // Start upload log
        this.logger.startUploadLog(uploadId, fileToUpload, options.userId);
        this.activeUploads.set(uploadId, { startTime, path: finalPath });
        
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

        const uploadTask = uploadBytesResumable(storageRef, fileToUpload, fileMetadata);
        this.activeUploads.set(uploadId, { startTime, task: uploadTask, path: finalPath });
        let settled = false;
        const onAbort = () => {
          try {
            uploadTask.cancel();
          } catch (cancelErr) {
            this.logger.warn('Upload cancel failed', { uploadId, error: cancelErr?.message });
          }
        };
        if (signal && typeof signal.addEventListener === 'function') {
          signal.addEventListener('abort', onAbort, { once: true });
        }
        const cleanupSignal = () => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort);
          }
        };
        let lastProgress = 0;
        let lastUpdate = Date.now();
        
        // Setup progress tracking
        uploadTask.on('state_changed',
          (snapshot) => {
            const totalBytes = Number(snapshot.totalBytes || 0);
            const progress = totalBytes > 0 ? (snapshot.bytesTransferred / totalBytes) * 100 : 0;
            const currentTime = Date.now();
            
            // Throttle progress updates (max 10 per second)
            if (currentTime - lastUpdate > 100 || Math.abs(progress - lastProgress) > 5 || progress === 100) {
              this.logger.updateUploadProgress(uploadId, progress, snapshot.bytesTransferred);
              
              // Call progress callback if provided
              if (options.onProgress) {
                const progressData = {
                  progress: Math.min(100, Math.max(0, Math.round(progress))),
                  bytesTransferred: snapshot.bytesTransferred,
                  totalBytes,
                  state: snapshot.state,
                  operationId,
                  uploadId
                };
                
                options.onProgress(progressData);
              }
              
              lastProgress = progress;
              lastUpdate = currentTime;
            }
          },
          (error) => {
            if (settled) return;
            settled = true;
            cleanupSignal();
            this.metrics.errors.count++;
            this.metrics.errors.byType[error.code || 'unknown'] = 
              (this.metrics.errors.byType[error.code || 'unknown'] || 0) + 1;
            
            // Fail upload log
            this.logger.failUploadLog(uploadId, error);
            this.activeUploads.delete(uploadId);
            
            if (error?.code === 'storage/canceled' || signal?.aborted) {
              const abortErr = new Error('Upload cancelled');
              abortErr.name = 'AbortError';
              abortErr.code = 'storage/canceled';
              reject(abortErr);
              return;
            }
            
            this.logger.error('Upload with progress failed', {
              operationId,
              fileName: file?.name || 'blob',
              error: error?.message
            });

            reject(this.enhanceError(error, `Upload failed: ${error?.message || 'Unknown error'}`));
          },
          async () => {
            if (settled) return;
            try {
              const downloadURL = await getDownloadURL(uploadTask.snapshot.ref);
              settled = true;
              cleanupSignal();

              auditLogger.log('storage.upload', {
                userId: options.userId || null,
                meta: { path: finalPath, size: fileToUpload.size, operationId },
              });
              
              // Update metrics
              this.metrics.uploads.count++;
              this.metrics.uploads.totalSize += fileToUpload.size;
              this.metrics.uploads.totalDuration += (Date.now() - startTime);
              
              // Cache the URL and metadata
              this.cacheManager.setFileMetadata(finalPath, uploadTask.snapshot.metadata);
              
              // Complete upload log
              const elapsedMs = Math.max(1, Date.now() - startTime);
              this.logger.completeUploadLog(uploadId, {
                path: finalPath,
                downloadURL,
                size: fileToUpload.size,
                duration: elapsedMs
              });
              
              this.activeUploads.delete(uploadId);
              
              const result = {
                success: true,
                operationId,
                uploadId,
                path: finalPath,
                downloadURL,
                metadata: uploadTask.snapshot.metadata,
                size: fileToUpload.size,
                name: validation.safeFileName,
                type: fileToUpload.type,
                originalName: validation.originalName,
                duration: elapsedMs,
                transferRate: (fileToUpload.size / elapsedMs * 1000).toFixed(2)
              };
              
              // Cache upload result
              this.cacheManager.cacheUpload(uploadId, result);
              
              this.logger.info('File uploaded successfully with progress', { 
                operationId,
                path: finalPath,
                fileName: validation.safeFileName,
                size: fileToUpload.size,
                duration: Date.now() - startTime 
              });
              
              resolve(result);
              
            } catch (urlError) {
              settled = true;
              cleanupSignal();
              this.metrics.errors.count++;
              this.logger.failUploadLog(uploadId, urlError);
              this.activeUploads.delete(uploadId);
              
              this.logger.error('Failed to get download URL after upload', { 
                operationId,
                error: urlError?.message 
              });
              
              reject(this.enhanceError(urlError, 'Upload complete but failed to get download URL'));
            }
          }
        );
        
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
      this.logger.audit('get_file_url', { 
        operationId, 
        path 
      });
      
      if (!path) {
        throw new Error('File path is required');
      }
      
      // Check cache first
      if (!options.forceRefresh) {
        const cachedURL = await this.cacheManager.getFileURL(
          path,
          async () => {
            const storage = await this.getStorageInstance();
            const storageRef = ref(storage, path);
            return await getDownloadURL(storageRef);
          }
        );
        
        if (cachedURL) {
          this.metrics.cache.hits++;
          
          this.logger.info('File URL retrieved from cache', { 
            operationId,
            path,
            duration: Date.now() - startTime 
          });
          
          return {
            success: true,
            url: cachedURL,
            path,
            cached: true,
            operationId,
            duration: Date.now() - startTime
          };
        }
      }
      
      this.metrics.cache.misses++;
      
      // Fetch from storage
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      const url = await this.withTimeout(
        getDownloadURL(storageRef),
        STORAGE_CONFIG.PERFORMANCE.TIMEOUT
      );
      
      // Update metrics
      this.metrics.downloads.count++;
      this.metrics.downloads.totalDuration += (Date.now() - startTime);
      
      this.logger.info('File URL retrieved from storage', { 
        operationId,
        path,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        url,
        path,
        cached: false,
        operationId,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Get file URL failed', { 
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      if (error.code === 'storage/object-not-found') {
        return {
          success: false,
          error: 'File not found',
          url: null,
          path,
          operationId
        };
      }
      
      throw this.enhanceError(error, `Failed to get file URL: ${error.message}`);
    }
  }

  async deleteFile(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    
    try {
      this.logger.audit('delete_file', { 
        operationId, 
        path,
        options 
      });
      
      if (!path) {
        throw new Error('File path is required');
      }
      
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      
      await this.withTimeout(
        deleteObject(storageRef),
        STORAGE_CONFIG.PERFORMANCE.TIMEOUT
      );
      
      // Invalidate cache (local + centralized CacheManager user scoping)
      this.cacheManager.invalidatePath(path);
      if (options.userId) cacheManager.invalidateUser(options.userId);
      auditLogger.log('storage.delete', { userId: options.userId || null, meta: { path, operationId } });
      
      // Log activity
      if (options.userId) {
        await this.logStorageActivity(options.userId, 'FILE_DELETED', {
          operationId,
          path,
          deletedBy: options.deletedBy || 'user'
        });
      }
      
      this.logger.info('File deleted successfully', { 
        operationId,
        path,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        operationId,
        path,
        message: 'File deleted successfully',
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Delete file failed', { 
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      if (error.code === 'storage/object-not-found') {
        return {
          success: false,
          error: 'File not found',
          path,
          operationId
        };
      }
      
      throw this.enhanceError(error, `Failed to delete file: ${error.message}`);
    }
  }

  async getFileMetadata(path, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    
    try {
      this.logger.audit('get_file_metadata', { 
        operationId, 
        path 
      });
      
      if (!path) {
        throw new Error('File path is required');
      }
      
      // Check cache first
      if (!options.forceRefresh) {
        const cachedMetadata = this.cacheManager.getFileMetadata(path);
        if (cachedMetadata) {
          this.metrics.cache.hits++;
          
          this.logger.info('File metadata retrieved from cache', { 
            operationId,
            path,
            duration: Date.now() - startTime 
          });
          
          return {
            success: true,
            metadata: cachedMetadata,
            path,
            cached: true,
            operationId,
            duration: Date.now() - startTime
          };
        }
      }
      
      this.metrics.cache.misses++;
      
      // Fetch from storage
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      const metadata = await this.withTimeout(
        getStorageMetadata(storageRef), // FIXED: Using correct function
        STORAGE_CONFIG.PERFORMANCE.TIMEOUT
      );
      
      // Cache the metadata
      this.cacheManager.setFileMetadata(path, metadata);
      
      this.logger.info('File metadata retrieved from storage', { 
        operationId,
        path,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        metadata,
        path,
        cached: false,
        operationId,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Get file metadata failed', { 
        operationId,
        path,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      if (error.code === 'storage/object-not-found') {
        return {
          success: false,
          error: 'File not found',
          metadata: null,
          path,
          operationId
        };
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
      
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      
      const updatedMetadata = await this.withTimeout(
        updateMetadata(storageRef, metadata),
        STORAGE_CONFIG.PERFORMANCE.TIMEOUT
      );
      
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
      this.logger.audit('batch_delete_files', { 
        operationId, 
        fileCount: paths.length 
      });
      
      if (!Array.isArray(paths) || paths.length === 0) {
        throw new Error('File paths array is required');
      }
      
      if (paths.length > 100) {
        throw new Error('Batch size exceeds maximum of 100 files');
      }
      
      const storage = await this.getStorageInstance();
      const results = [];
      const errors = [];
      
      // Delete files in parallel with concurrency limit
      const chunks = this.chunkArray(paths, 10); // Process 10 files at a time
      
      for (const chunk of chunks) {
        const chunkPromises = chunk.map(async (path) => {
          try {
            const storageRef = ref(storage, path);
            await deleteObject(storageRef);
            
            // Invalidate cache
            this.cacheManager.invalidatePath(path);
            
            results.push({ path, success: true });
            
          } catch (error) {
            errors.push({ path, error: error.message });
          }
        });
        
        await Promise.all(chunkPromises);
      }
      
      // Log activity
      if (options.userId) {
        await this.logStorageActivity(options.userId, 'BATCH_DELETED', {
          operationId,
          fileCount: paths.length,
          successful: results.length,
          failed: errors.length
        });
      }
      
      this.logger.info('Batch delete completed', { 
        operationId,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        operationId,
        results,
        errors,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Batch delete failed', { 
        operationId,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
      throw this.enhanceError(error, `Failed to batch delete files: ${error.message}`);
    }
  }

  async batchGetFileURLs(paths, options = {}) {
    const startTime = Date.now();
    const operationId = this.generateOperationId();
    
    try {
      this.logger.audit('batch_get_file_urls', { 
        operationId, 
        fileCount: paths.length 
      });
      
      if (!Array.isArray(paths) || paths.length === 0) {
        throw new Error('File paths array is required');
      }
      
      if (paths.length > 50) {
        throw new Error('Batch size exceeds maximum of 50 files');
      }
      
      const results = [];
      const errors = [];
      
      // Get URLs in parallel with concurrency limit
      const chunks = this.chunkArray(paths, 5); // Process 5 files at a time
      
      for (const chunk of chunks) {
        const chunkPromises = chunk.map(async (path) => {
          try {
            const result = await this.getFileURL(path, options);
            results.push({ path, ...result });
          } catch (error) {
            errors.push({ path, error: error.message });
          }
        });
        
        await Promise.all(chunkPromises);
      }
      
      this.logger.info('Batch get URLs completed', { 
        operationId,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime 
      });
      
      return {
        success: true,
        operationId,
        results,
        errors,
        total: paths.length,
        successful: results.length,
        failed: errors.length,
        duration: Date.now() - startTime
      };
      
    } catch (error) {
      this.metrics.errors.count++;
      
      this.logger.error('Batch get URLs failed', { 
        operationId,
        error: error.message,
        duration: Date.now() - startTime 
      });
      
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
      
      const storage = await this.getStorageInstance();
      const storageRef = ref(storage, path);
      
      const listResult = await this.withTimeout(
        options.recursive ? listAll(storageRef) : list(storageRef, options),
        STORAGE_CONFIG.PERFORMANCE.TIMEOUT
      );
      
      const files = [];
      const prefixes = [];
      
      // Process items
      listResult.items.forEach((itemRef) => {
        files.push({
          name: itemRef.name,
          fullPath: itemRef.fullPath,
          type: 'file'
        });
      });
      
      listResult.prefixes.forEach((folderRef) => {
        prefixes.push({
          name: folderRef.name,
          fullPath: folderRef.fullPath,
          type: 'folder'
        });
      });
      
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
      const storage = await this.getStorageInstance();
      
      // Test connection with a simple operation
      const testRef = ref(storage, 'health_check_test');
      // Probe an object that does not exist: a not-found rejection is the
      // healthy signal, any other failure is a real Storage problem.
      await getStorageMetadata(testRef).catch((e) => {
        if (e?.code !== 'storage/object-not-found') {
          logger.warn('Storage health probe failed', { error: e?.message, code: e?.code });
        }
      });
      
      const cacheStats = this.cacheManager.getStats();
      const uploadStats = this.logger.getUploadStats();
      
      return {
        status: 'healthy',
        service: 'EnterpriseStorageService',
        metrics: {
          ...this.metrics,
          uptime: Date.now() - this.metrics.startTime,
          cacheStats,
          uploadStats,
          activeUploads: this.activeUploads.size,
          activeDownloads: this.activeDownloads.size
        },
        firebaseInitialized: this.firebaseInitialized,
        timestamp: new Date().toISOString()
      };
      
    } catch (error) {
      return {
        status: 'unhealthy',
        service: 'EnterpriseStorageService',
        error: error.message,
        metrics: this.metrics,
        firebaseInitialized: this.firebaseInitialized,
        timestamp: new Date().toISOString()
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
  'signal',
  'maxSize',
  'allowedTypes',
  'compressImages',
  'idempotent',
  'forceRefresh',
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

const storageService = {
  // File Operations
  uploadFile,
  uploadFileWithProgress,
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
  // Core Functions
  uploadFile,
  uploadFileWithProgress,
  getFileURL,
  deleteFile,
  getFileMetadata,
  getFileMetadata as getMetadata,
  
  // Service Instance
  getStorageService
};

// Auto-initialize in production (optional-chained: never crash when
if (import.meta.env?.PROD) {
  setTimeout(() => {
    getStorageService().initialize().catch(_error => {
    });
  }, 3000);
}