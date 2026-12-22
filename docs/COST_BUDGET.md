# Cost guard — measured ceilings, not invented per-user targets

Last reviewed: 2026-12-22. The old numbers (100K reads/day/user, 100MB/day/user)
were not derived from a provider quota and could never be enforced. Use the
published no-cost ceilings and the fixed plan prices in `docs/ENVIRONMENT.md` §6.

## Binding no-cost ceilings

- Firestore: 1 GiB, 50,000 reads/day, 20,000 writes/day, 20,000 deletes/day,
  10 GiB/month egress, 200 composite indexes without billing.
- Firebase Hosting: 10 GB stored, 360 MB/day transfer.
- Firebase Storage: 5 GB stored, 1 GB/day download (legacy bucket).
- Supabase Free: 500 MB database, 1 GB file storage, 5 GB egress, 50 MB max
  object, 500,000 Edge invocations, 2M realtime messages, 200 peak connections.
- Supabase Pro: $25/month, 8 GB disk, 100 GB file storage, 250 GB egress,
  100,000 MAU, 2M Edge invocations.

## Guard rules

1. A new unbounded `getDocs`, realtime listener or runtime dependency is a
   billing change. `firebaseCostGuard.test.js` freezes the measured counts.
2. The cost baseline may only shrink unless the same diff adds a justified
   read/listener.
3. Do not write a per-user budget that no provider quota or meter enforces.
   Put the budget on the provider (budget alert, hard cap) and record it here.
4. Media is the binding cost: one 50 MB video is 5% of Supabase Free storage.
   Model storage/egress before enabling video uploads for a cohort.
