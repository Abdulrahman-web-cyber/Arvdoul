import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const queryKeys = {
  videoAnalytics: (uid, range) => ['videoAnalytics', uid || 'anonymous', range],
};

export function clearUserQueries(uid) {
  if (!uid) return;
  queryClient.removeQueries({ predicate: (query) => query.queryKey.includes(uid) });
}
