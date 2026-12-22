/**
 * Background Sync wiring (Phase A5).
 *
 * `registration.sync.register(...)` was called by the app but `public/sw.js`
 * had no `sync` listener and the page had no message listener, so the feature
 * never ran. The worker now wakes clients, and the page drains the canonical
 * offline queue.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sw = readFileSync(path.join(__dirname, '../../public/sw.js'), 'utf8');
const main = readFileSync(path.join(__dirname, '../main.jsx'), 'utf8');
const service = readFileSync(path.join(__dirname, '../services/BackgroundSyncService.js'), 'utf8');

describe('background sync', () => {
  it('the service worker handles the sync event and wakes clients', () => {
    expect(sw).toContain("addEventListener('sync'");
    expect(sw).toContain('ARVDOUL_BACKGROUND_SYNC');
    expect(sw).toContain('clients.matchAll');
    // The worker waits for the page to finish draining instead of resolving the
    // sync event immediately (which would report success before the queue ran).
    expect(sw).toContain('MessageChannel');
    expect(main).toContain('ARVDOUL_BACKGROUND_SYNC_DONE');
  });

  it('the page listens for the wake-up and registers the tag', () => {
    expect(main).toContain("event.data?.type !== 'ARVDOUL_BACKGROUND_SYNC'");
    expect(main).toContain('backgroundSyncService.triggerQueueDrain()');
    expect(main).toContain('backgroundSyncService.registerBackgroundSync()');
  });

  it('the drain delegates to the single sync engine', () => {
    expect(service).toContain('syncQueue({ ownerUid: uid })');
  });
});
