/**
 * N683 — a push notification must open the content it is about.
 *
 * `sendPushNotification` used to derive the FCM link from `clickAction` and
 * `conversationId` only. Producers that stamp `postId`/`videoId`/`storyId`/
 * `communityId` (or `data.actionUrl`) produced an empty link, so the service
 * worker fell back to `/notifications` for the tap.
 */

import pushLinks from '../../functions/pushLinks.js';

const { derivePushLink } = pushLinks;

describe('derivePushLink', () => {
  test('an explicit in-app clickAction wins', () => {
    expect(derivePushLink({ clickAction: '/messages/c1' })).toBe('/messages/c1');
  });

  test('a comment mention opens its post', () => {
    expect(derivePushLink({ type: 'mention', data: { postId: 'p1', commentId: 'c1' } })).toBe('/post/p1');
  });

  test('a Spark like, purchase or tip opens the Spark', () => {
    expect(derivePushLink({ type: 'like', postId: 'p1', videoId: 'v1' })).toBe('/sparks/v1');
  });

  test('a Vibe push uses the actionUrl nested in metadata', () => {
    expect(derivePushLink({ type: 'vibe_reaction', data: { actionUrl: '/stories?vibeId=s1', storyId: 's1' } }))
      .toBe('/stories?vibeId=s1');
  });

  test('a Vibe push without an actionUrl still resolves from storyId', () => {
    expect(derivePushLink({ type: 'vibe_reply', data: { storyId: 's 1' } })).toBe('/stories?vibeId=s%201');
  });

  test('a community notification opens its channel', () => {
    expect(derivePushLink({ data: { communityId: 'c1', channelId: 'general' } }))
      .toBe('/community/c1?tab=channels&channel=general');
  });

  test('a message push falls back to its conversation', () => {
    expect(derivePushLink({ data: { conversationId: 'conv1' } })).toBe('/messages/conv1');
  });

  test('an off-site actionUrl is not used as a deep link', () => {
    expect(derivePushLink({ actionUrl: 'https://evil.example/x' })).toBe('');
  });

  test('no target id produces an empty link', () => {
    expect(derivePushLink({ type: 'system' })).toBe('');
  });
});
