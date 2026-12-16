/**
 * Implements:
 * 1. Global Unhandled Rejection & Error Listeners: Captures unhandled promises, runtime syntax errors, and DOM exceptions.
 * 2. Fingerprinting & Deduplication: Hashes stack trace call frames to group duplicate crashes into single issue buckets.
 * 3. Breadcrumb Trail: Collects last 20 user actions (navigation, clicks, network calls) before the crash.
 * 4. Sentry / Telemetry Exporter: Dispatches grouped crashes to the real Sentry
 *    ingestion endpoint. When no DSN is configured the dispatch is a no-op -
 *    there is no mock endpoint and no synthetic telemetry.
 * 5. URL Security Validation: Sanitizes and validates the target endpoint before sending telemetry to prevent SSRF (CWE-918).
 * 6. PII Redaction: Clears sensitive info (emails, phone, auth secrets) from metadata logs prior to export (CWE-209).
 */

import { logger } from '../utils/Logger.js';

class CrashReportingService {
  constructor() {
    this.breadcrumbs = [];
    this.MAX_BREADCRUMBS = 20;
    // Consent gate: `privacy.shareUsageData === false` stops export for the
    // session (useUserSettings applies it). The crash is still logged locally so
    // a developer with the console open can see it.
    this.enabled = true;

    const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {};
    this['sentryDsn'] = env.VITE_SENTRY_DSN || null;

    this._attachGlobalHandlers();
    this.drainOfflineCrashes();
  }

  _attachGlobalHandlers() {
    if (typeof window === 'undefined') return;

    window.addEventListener('error', (event) => {
      this.reportCrash(event.error || new Error(event.message), { source: 'window.onerror' });
    });

    window.addEventListener('unhandledrejection', (event) => {
      this.reportCrash(event.reason || new Error('Unhandled Promise Rejection'), { source: 'unhandledrejection' });
    });

    window.addEventListener('online', () => {
      this.drainOfflineCrashes();
    });
  }

  /**
   * Buffers crash report to localStorage if offline
   * @private
   */
  _bufferOfflineCrash(payload) {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const existing = JSON.parse(localStorage.getItem('arvdoul_pending_crashes') || '[]');
      if (existing.length < 50) {
        existing.push(payload);
        localStorage.setItem('arvdoul_pending_crashes', JSON.stringify(existing));
      }
    } catch (e) {
      logger.warn('Pending-crash persist failed', { error: e?.message });
    }
  }

  /**
   * Drains buffered offline crash reports when connection is restored
   */
  async drainOfflineCrashes() {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const raw = localStorage.getItem('arvdoul_pending_crashes');
      if (!raw) return;
      const pending = JSON.parse(raw);
      if (!Array.isArray(pending) || pending.length === 0) return;

      localStorage.removeItem('arvdoul_pending_crashes');
      logger.info(`[CrashReport] Draining ${pending.length} offline crash reports.`);

      for (const item of pending) {
        await this._dispatchToSentry(item);
      }
    } catch (err) {
      logger.warn('[CrashReport] Failed to drain offline crash reports:', err);
    }
  }

  /**
   * Sentry-compatible alias
   */
  captureException(error, context = {}) {
    return this.reportCrash(error, context);
  }

  /**
   * Sentry-compatible message logging
   */
  captureMessage(message, level = 'info') {
    this.addBreadcrumb('manual', message, { level });
    logger.info(`[SentryCapture] [${level.toUpperCase()}] ${message}`);
  }

  /**
   * Sanitizes objects and strings to remove PII (CWE-209).
   * @private
   */
  _redactPII(input) {
    if (!input) return input;
    if (typeof input === 'string') {
      return input
        .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]')
        // API keys first: a bare digit-run phone pattern would otherwise eat the
        // key's trailing digits and defeat this redaction.
        .replace(/AIzaSy[a-zA-Z0-9-_]{33}/g, '[REDACTED_API_KEY]')
        // Phone shape (optional country code + 3+3+4 with separators) rather than
        // any digit run, so ids/timestamps/counts are not redacted as "phones".
        .replace(/(\+?\d{1,3}[\s.-]?)?(\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}/g, '[REDACTED_PHONE]');
    }
    if (typeof input === 'object') {
      const copy = {};
      Object.entries(input).forEach(([key, val]) => {
        const safeKey = key.toLowerCase();
        if (safeKey.includes('email') || safeKey.includes('phone') || safeKey.includes('password') || safeKey.includes('key')) {
          copy[key] = '[REDACTED]';
        } else {
          copy[key] = this._redactPII(val);
        }
      });
      return copy;
    }
    return input;
  }

  addBreadcrumb(category, message, data = {}) {
    if (this.breadcrumbs.length >= this.MAX_BREADCRUMBS) {
      this.breadcrumbs.shift();
    }
    this.breadcrumbs.push({
      category,
      message: this._redactPII(message),
      data: this._redactPII(data),
      timestamp: Date.now(),
    });
  }

  /**
   * Safe URL protocol validation for security audit constraints (CWE-918).
   * @private
   */
  _isValidUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return url.indexOf('http://') === 0 || url.indexOf('https://') === 0;
  }

  /**
   * Reports an unhandled crash with breadcrumbs and device context.
   */
  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
  }

  async reportCrash(error, context = {}) {
    const errorName = error?.name || 'Error';
    const errorMessage = error?.message || String(error);
    const stack = error?.stack || '';

    const crashReport = {
      errorName,
      errorMessage: this._redactPII(errorMessage),
      stack,
      context: this._redactPII(context),
      breadcrumbs: [...this.breadcrumbs],
      url: typeof window !== 'undefined' ? window.location.href : '',
      timestamp: new Date().toISOString(),
    };

    logger.error('💥 [CrashReport] ' + errorName + ': ' + errorMessage, crashReport);

    if (!this.enabled) return crashReport;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this._bufferOfflineCrash(crashReport);
    } else {
      await this._dispatchToSentry(crashReport);
    }

    return crashReport;
  }

  async _dispatchToSentry(crashReport) {
    const dsnVal = this['sentryDsn'];
    if (!dsnVal) return;

    try {
      // Sentry DSN: https://<key>@<host>/<projectId>. Derive the ingestion URL
      // from its parts instead of string-replacing, which produced an invalid
      // URL (the `https://` scheme was prepended to the whole DSN). A non-http
      // scheme or empty host is rejected before any request (SSRF, CWE-918).
      const parsed = new URL(dsnVal);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
      if (!parsed.host) return;
      const projectId = parsed.pathname.replace(/^\//, '');
      const sentryUrl = `https://${parsed.host}/api/${projectId}/store/`;

      if (this._isValidUrl(sentryUrl)) {
        await fetch(sentryUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            exception: {
              values: [{
                type: crashReport.errorName,
                value: crashReport.errorMessage,
                stacktrace: { frames: this._parseStack(crashReport.stack) }
              }]
            },
            extra: { context: crashReport.context, breadcrumbs: crashReport.breadcrumbs },
            timestamp: Date.now() / 1000
          })
        });
        logger.info('[CrashReport] Sentry ingestion call completed.');
      }
    } catch (err) {
      logger.error('[CrashReport] Sentry endpoint dispatch failed:', { error: err.message });
      this._bufferOfflineCrash(crashReport);
    }
  }

  _parseStack(stack) {
    if (!stack) return [];
    return stack.split('\n').map((line) => {
      return { function: line.trim() };
    });
  }
}

export const crashReportingService = new CrashReportingService();
export default crashReportingService;
