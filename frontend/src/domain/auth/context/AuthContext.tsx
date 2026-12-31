/**
 * AuthContext - Supabase authentication state + actions for IOFabrik.
 *
 * Handles:
 * - Session hydration from backend keychain
 * - Sign-out
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
  type ReactNode,
} from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  signOut,
  hydrateSession,
  serialiseSession,
  isSupabaseConfigured,
} from '../supabaseClient';
import {
  LoadSession,
  SaveSession,
  ClearSession,
} from '../../../../bindings/iofabrik/services/authservice';

interface AuthContextValue {
  isLoading: boolean;
  isAuthenticated: boolean;
  userEmail: string | null;
  userName: string | null;
  logout: () => Promise<{ success: boolean; error: string | null }>;
}

interface AuthProviderProps {
  children: ReactNode;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: AuthProviderProps): JSX.Element {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const authAvailable = isSupabaseConfigured();

  const hydrateFromKeychain = useCallback(async () => {
    setIsLoading(true);
    try {
      if (!authAvailable) {
        setSession(null);
        return;
      }

      const stored = await LoadSession();
      if (!stored) {
        setSession(null);
        return;
      }

      const result = await hydrateSession(stored);
      if (result.success && result.session) {
        setSession(result.session);
        await SaveSession(serialiseSession(result.session));
      } else {
        await ClearSession();
        setSession(null);
      }
    } catch (err) {
      console.error('Failed to hydrate auth session:', err);
      // A keychain or storage failure does not invalidate the saved credential.
      // Keep it available for a later retry; only rejected sessions are cleared.
      setSession(null);
    } finally {
      setIsLoading(false);
    }
  }, [authAvailable]);

  useEffect(() => {
    void hydrateFromKeychain();
  }, [hydrateFromKeychain]);

  const logout = useCallback(async () => {
    try {
      const result = await signOut();
      await ClearSession();
      setSession(null);

      return result;
    } catch (err) {
      console.error('Logout failed:', err);
      // Always clear local state even if remote sign-out fails
      await ClearSession().catch(() => {});
      setSession(null);
      return { success: false, error: 'Sign out failed. Session cleared locally.' };
    }
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    const userEmail = session?.user?.email ?? null;
    const userName =
      (session?.user?.user_metadata?.full_name as string | undefined) ||
      (session?.user?.user_metadata?.name as string | undefined) ||
      userEmail;

    return {
      isLoading,
      isAuthenticated: Boolean(session),
      userEmail,
      userName,
      logout,
    };
  }, [session, isLoading, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    if (import.meta.hot) {
      import.meta.hot.invalidate('AuthContext identity changed during HMR');
      return {} as AuthContextValue;
    }
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
