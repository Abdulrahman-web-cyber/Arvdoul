import { logger } from './Logger.js';

/**
 * Error handler for failures a flow deliberately survives (optional cleanup,
 * a toast library that failed to load, an audio node that already closed).
 *
 * "Survived" is not "unobserved": the previous empty-arrow catch made a
 * failed hide/decline/cleanup indistinguishable from a successful one in every
 * log, so a user-visible action could fail silently. Pass a scope and the
 * failure is recorded at debug level with its message.
 */
export const logIgnored = (scope) => (error) => {
  logger.debug(`[ignored] ${scope}`, { error: error?.message || String(error) });
};

export default logIgnored;
