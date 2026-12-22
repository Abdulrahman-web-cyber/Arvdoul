/**
 * A long-lived interval that keeps the Node process alive after its consumer
 * is gone leaks a test worker and, in a server runtime, survives teardown.
 * Every service/utility timer below is wrapped with `unrefTimer`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, jest } from '@jest/globals';
import { unrefTimer } from '../utils/timerHandle.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TIMER_FILES = [
  'src/services/storageService.js',
  'src/services/userService.js',
  'src/services/notificationsService.js',
  'src/services/storyService.js',
  'src/services/monetizationService.js',
  'src/services/commentService.js',
  'src/services/analyticsService.js',
  'src/services/socialGraphService.js',
  'src/services/callService.js',
  'src/services/realtimeRoomClient.js',
  'src/utils/AuditLogger.js',
];

describe('timer handles', () => {
  it('returns the original handle and tolerates browser numeric timers', () => {
    const handle = { unref: jest.fn() };
    expect(unrefTimer(handle)).toBe(handle);
    expect(handle.unref).toHaveBeenCalled();
    expect(unrefTimer(1)).toBe(1);
    expect(unrefTimer(null)).toBe(null);
  });

  it('wraps every interval in the service lifecycle files', () => {
    for (const rel of TIMER_FILES) {
      const src = fs.readFileSync(path.join(root, rel), 'utf8');
      const intervals = (src.match(/\bsetInterval\s*\(/g) || []).length;
      const wrapped = (src.match(/unrefTimer\(setInterval\s*\(/g) || []).length;
      expect({ rel, intervals, wrapped }).toEqual({ rel, intervals, wrapped: intervals });
    }
  });
});
