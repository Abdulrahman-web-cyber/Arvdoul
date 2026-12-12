import { createContext, useContext } from 'react';

// Identity context lives in its own dependency-light module so hooks that only
// need the current viewer (e.g. useSearch) do not pull the full AuthProvider
// graph (services, stores, Firebase bootstrap) into their import cycle.
export const AuthContext = createContext(null);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

export function useOptionalAuth() {
  return useContext(AuthContext);
}
