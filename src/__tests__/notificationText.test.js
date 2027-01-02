/**
 * Aggregated notifications must compose sentences at render time from actor
 * documents, and the same document must render in the active locale. Storing a
 * formatted English sentence in Firestore would freeze the recipient's language.
 */
import { formatNotificationActors, formatNotificationActionMessage } from '../utils/notificationText.js';

const translations = {
  'notifications.actions.like': 'le gustó tu publicación',
  'notifications.actors.pair': '{{latest}} y {{previous}} {{action}}',
  'notifications.actors.others': '{{latest}} y {{count}} personas más {{action}}',
  'notifications.actors.unknown': 'Un miembro',
  'notifications.actors.single': '{{name}} {{action}}',
};

const t = (key, options = {}) => {
  let value = translations[key] || options.defaultValue || key;
  for (const [name, replacement] of Object.entries(options)) {
    if (name !== 'defaultValue') value = value.replaceAll(`{{${name}}}`, String(replacement));
  }
  return value;
};

describe('formatNotificationActors', () => {
  test('composes an aggregated sentence in the supplied locale', () => {
    const sentence = formatNotificationActors({
      type: 'like',
      actorCount: 3,
      actors: [{ name: 'Ada' }, { name: 'Bola' }, { name: 'Chidi' }],
    }, t);
    expect(sentence).toBe('Chidi y 2 personas más le gustó tu publicación');
  });

  test('uses locale-aware compact counts for large aggregates', () => {
    const sentence = formatNotificationActors({
      type: 'like',
      actorCount: 1200,
      actors: [{ name: 'Ada' }, { name: 'Bola' }],
    }, t, { locale: 'en-NG' });
    expect(sentence).toContain('1.2K');
  });
  test('uses the pair form for exactly two people', () => {
    const sentence = formatNotificationActors({
      type: 'like',
      actorCount: 2,
      actors: [{ name: 'Ada' }, { name: 'Bola' }],
    }, t);
    expect(sentence).toContain('Bola y Ada');
  });

  test('falls back to English composition when no translator is supplied', () => {
    const sentence = formatNotificationActors({
      type: 'comment',
      actorCount: 2,
      actors: [{ name: 'Ada' }, { name: 'Bola' }],
    });
    expect(sentence).toBe('Bola and Ada commented on your post');
  });

  test('returns null for a single actor or a non-aggregated document', () => {
    expect(formatNotificationActors({ type: 'like', actorCount: 1, actors: [{ name: 'Ada' }] })).toBeNull();
    expect(formatNotificationActors(null)).toBeNull();
  });

  test('composes a single actor action in the active locale', () => {
    expect(formatNotificationActionMessage(
      'notifications.actions.like',
      'Ada',
      t,
    )).toBe('Ada le gustó tu publicación');
  });

  test('returns null for an unknown action so the caller can use a localized generic', () => {
    expect(formatNotificationActionMessage(null, 'Ada', t)).toBeNull();
    expect(formatNotificationActionMessage(undefined, 'Ada', t)).toBeNull();
  });
});
