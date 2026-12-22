import { jest, describe, it, expect, beforeAll } from '@jest/globals';

const invokeEdge = jest.fn();
const httpsCallable = jest.fn();

jest.unstable_mockModule('../services/supabaseEdgeClient.js', () => ({
  invokeSupabaseEdgeRpc: invokeEdge,
  isSupabaseEdgeRoutingEnabled: () => true,
  resolveEdgeRoute: () => ({ path: '/rpc/test' }),
}));

jest.unstable_mockModule('../firebase/firebase.js', () => ({
  getFunctionsInstance: async () => ({ app: 'test' }),
}));

jest.unstable_mockModule('firebase/functions', () => ({ httpsCallable }));

let callFunction;

beforeAll(async () => {
  ({ callFunction } = await import('../services/callableService.js'));
});

describe('ambiguous Edge financial failures', () => {
  it('does not replay a financial mutation on Firebase after the Edge request was sent', async () => {
    invokeEdge.mockRejectedValueOnce(Object.assign(new Error('edge failed after commit'), {
      code: 'functions/internal',
      status: 500,
    }));

    await expect(callFunction('sendGift', { postId: 'p1', giftId: 'rose' }))
      .rejects.toMatchObject({ code: 'functions/internal' });
    expect(httpsCallable).not.toHaveBeenCalled();
  });

  it('surfaces a non-500 ambiguous financial failure instead of replaying it', async () => {
    invokeEdge.mockRejectedValueOnce(Object.assign(new Error('network reset'), {
      code: 'functions/unavailable',
      status: 0,
    }));

    await expect(callFunction('purchaseCoins', { packageId: 'coins_100' }))
      .rejects.toMatchObject({ edgeAttempted: true, edgeSingleAuthority: true });
    expect(httpsCallable).not.toHaveBeenCalled();
  });

  it('still allows an explicitly read-only callable to use the Firebase fallback', async () => {
    invokeEdge.mockRejectedValueOnce(Object.assign(new Error('edge down'), {
      code: 'functions/unavailable',
      status: 503,
    }));
    httpsCallable.mockReturnValueOnce(async () => ({ data: { ok: true } }));

    await expect(callFunction('getAdminStatus')).resolves.toEqual({ ok: true });
    expect(httpsCallable).toHaveBeenCalledWith({ app: 'test' }, 'getAdminStatus');
  });
});
