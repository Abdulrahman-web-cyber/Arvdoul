/**
 * Event attendee announcements (N627).
 *
 * `eventService.notifyAttendees` existed but had no caller, and the only path
 * that reached it (event cancellation) fanned out one `sendNotification`
 * callable per attendee — an N-invocation client loop any signed-in user could
 * have driven. The organizer broadcast is now one server callable.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('N627 · organizer broadcast is one server callable', () => {
  const server = read('functions/events.js');
  const body = (() => {
    const start = server.indexOf('exports.notifyEventAttendees');
    expect(start).toBeGreaterThan(-1);
    const rest = server.slice(start + 10);
    const next = rest.indexOf('\nexports.');
    return next === -1 ? rest : rest.slice(0, next);
  })();

  test('it authenticates, rate-limits and verifies the organizer', () => {
    expect(body).toMatch(/getUserIdFromContext\(context\)/);
    expect(body).toMatch(/checkRateLimit\(uid, 'notifyEventAttendees'/);
    expect(body).toMatch(/event\.organizerId !== uid/);
    expect(body).toMatch(/permission-denied/);
  });

  test('it notifies holders only, with a bound and an honest cap report', () => {
    expect(server).toMatch(/EVENT_NOTIFY_MAX = 200/);
    expect(body).toMatch(/a\.status !== 'waitlisted'/);
    expect(body).toMatch(/writeNotification\(recipientId/);
    expect(body).toMatch(/capped: Object\.keys\(attendees\)\.length > EVENT_NOTIFY_MAX/);
    expect(body).toMatch(/\.slice\(0, EVENT_NOTIFY_MAX\)/);
  });

  test('the client delegates instead of looping callables', () => {
    const client = read('src/services/eventService.js');
    const fn = client.slice(client.indexOf('async notifyAttendees('));
    const end = fn.indexOf('  getEventShareReference(');
    const bodyClient = end === -1 ? fn : fn.slice(0, end);
    expect(bodyClient).toMatch(/FUNCTIONS\.NOTIFY_EVENT_ATTENDEES/);
    expect(bodyClient).not.toMatch(/for \(const userId/);
    expect(read('src/services/callableService.js')).toMatch(/NOTIFY_EVENT_ATTENDEES: 'notifyEventAttendees'/);
  });

  test('a committed cancellation is not turned into a reported error', () => {
    const client = read('src/services/eventService.js');
    const fn = client.slice(client.indexOf('async deleteEvent('));
    const body = fn.slice(0, fn.indexOf('async publishEvent('));
    expect(body).toMatch(/notifyAttendees\(eventId, 'Event Cancelled'/);
    expect(body).toMatch(/\.catch\(\(err\) => logger\.warn\('Event cancellation notice failed'/);
  });

  test('the organizer has a real control for it', () => {
    const screen = read('src/screens/Event/EventDetailScreen.jsx');
    expect(screen).toMatch(/handleNotifyAttendees/);
    expect(screen).toMatch(/eventService\.notifyAttendees\(eventId, title, message\)/);
    expect(screen).toMatch(/aria-label="Announcement title"/);
    expect(screen).toMatch(/aria-label="Announcement message"/);
  });
});
