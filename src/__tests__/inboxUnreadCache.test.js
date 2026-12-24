import { describe, expect, it, jest } from '@jest/globals';
import { getMessagingService } from '../services/messagesService.js';

describe('inbox unread cache', () => {
  it('reuses a conversation count until its activity changes or the read state is reset', async () => {
    const service = getMessagingService();
    service.clearCache();
    service.firestore = {};
    const getDocs = jest.fn(async () => ({
      forEach: (fn) => fn({ data: () => ({ count: 3 }) }),
    }));
    service.fs = {
      collection: () => ({}),
      query: () => ({}),
      limit: () => ({}),
      getDocs,
      doc: () => ({}),
      getDoc: jest.fn(),
    };

    const activity = new Map([['c1', 100]]);
    const first = await service._fetchUnreadCounts('u1', ['c1'], { activityById: activity });
    expect(first.get('c1')).toBe(3);
    expect(getDocs).toHaveBeenCalledTimes(1);

    const cached = await service._fetchUnreadCounts('u1', ['c1'], { activityById: activity });
    expect(cached.get('c1')).toBe(3);
    expect(getDocs).toHaveBeenCalledTimes(1);

    activity.set('c1', 200);
    const moved = await service._fetchUnreadCounts('u1', ['c1'], { activityById: activity });
    expect(moved.get('c1')).toBe(3);
    expect(getDocs).toHaveBeenCalledTimes(2);

    service._invalidateUnreadCountCache('c1');
    const reset = await service._fetchUnreadCounts('u1', ['c1'], { activityById: activity });
    expect(reset.get('c1')).toBe(3);
    expect(getDocs).toHaveBeenCalledTimes(3);
  });

  it('clearCache drops unlocked private keys instead of throwing past the rest of the reset', () => {
    const service = getMessagingService();
    service.unlockedPrivateKeys.set('u1', 'private-key');
    expect(service.unlockedPrivateKeys.get('u1')).toBe('private-key');

    expect(() => service.clearCache()).not.toThrow();
    expect(service.unlockedPrivateKeys.get('u1')).toBeNull();
  });
});
