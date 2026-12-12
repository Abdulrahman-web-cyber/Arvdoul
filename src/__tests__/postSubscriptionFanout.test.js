import { getFirestoreService } from '../services/firestoreService.js';

describe('post subscription fan-out', () => {
  test('multiple consumers share one underlying listener and all receive snapshots', () => {
    const svc = getFirestoreService();
    svc.firestore = {};
    let listener = null;
    let unsubscribeCalls = 0;
    svc.firestoreMethods = {
      doc: () => ({ path: 'posts/p1' }),
      onSnapshot: (_ref, cb) => {
        listener = cb;
        return () => { unsubscribeCalls += 1; };
      },
    };

    const a = [];
    const b = [];
    const unsubA = svc.subscribeToPost('p1', (data) => a.push(data));
    const unsubB = svc.subscribeToPost('p1', (data) => b.push(data));

    expect(svc.subscriptions.size).toBe(1);
    expect(typeof listener).toBe('function');

    listener({ exists: () => true, id: 'p1', data: () => ({ content: 'hello' }) });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0].content).toBe('hello');

    unsubA();
    expect(unsubscribeCalls).toBe(0);
    listener({ exists: () => true, id: 'p1', data: () => ({ content: 'still-live' }) });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);

    unsubB();
    expect(unsubscribeCalls).toBe(1);
    expect(svc.subscriptions.size).toBe(0);
  });
});
