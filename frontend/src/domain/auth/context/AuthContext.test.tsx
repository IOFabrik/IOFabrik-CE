import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { AuthProvider, useAuth } from './AuthContext';

const mockLoadSession = vi.fn();
const mockSaveSession = vi.fn();
const mockClearSession = vi.fn();

const mockSignOut = vi.fn();
const mockHydrateSession = vi.fn();
const mockSerialiseSession = vi.fn();
const mockIsSupabaseConfigured = vi.fn();

vi.mock('../supabaseClient', () => ({
  signOut: (...args: unknown[]) => mockSignOut(...args),
  hydrateSession: (...args: unknown[]) => mockHydrateSession(...args),
  serialiseSession: (...args: unknown[]) => mockSerialiseSession(...args),
  isSupabaseConfigured: (...args: unknown[]) => mockIsSupabaseConfigured(...args),
}));

vi.mock('../../../../bindings/iofabrik/services/authservice', () => ({
  LoadSession: (...args: unknown[]) => mockLoadSession(...args),
  SaveSession: (...args: unknown[]) => mockSaveSession(...args),
  ClearSession: (...args: unknown[]) => mockClearSession(...args),
}));

function TestState(): JSX.Element {
  const { isLoading, isAuthenticated, userEmail } = useAuth();
  return (
    <div>
      <div data-testid="loading">{String(isLoading)}</div>
      <div data-testid="auth">{String(isAuthenticated)}</div>
      <div data-testid="email">{userEmail ?? ''}</div>
    </div>
  );
}

let capturedLogout: (() => Promise<{ success: boolean; error: string | null }>) | null = null;

function CaptureActions(): JSX.Element {
  const { logout } = useAuth();
  capturedLogout = logout;
  return <div />;
}

const mockSession = {
  access_token: 'access',
  refresh_token: 'refresh',
  expires_at: 123,
  expires_in: 3600,
  token_type: 'bearer',
  user: { email: 'user@iofabrik.com', user_metadata: {} },
} as unknown;

beforeEach(() => {
  mockLoadSession.mockReset();
  mockSaveSession.mockReset();
  mockClearSession.mockReset();
  mockSignOut.mockReset();
  mockHydrateSession.mockReset();
  mockSerialiseSession.mockReset();
  mockIsSupabaseConfigured.mockReset();
  mockIsSupabaseConfigured.mockReturnValue(true);
  capturedLogout = null;
});

describe('AuthContext', () => {
  it('hydrates session from keychain and marks authenticated', async () => {
    mockLoadSession.mockResolvedValue('stored-session');
    mockHydrateSession.mockResolvedValue({ success: true, session: mockSession, error: null });
    mockSerialiseSession.mockReturnValue('serialized-session');

    render(
      <AuthProvider>
        <TestState />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(screen.getByTestId('email')).toHaveTextContent('user@iofabrik.com');
    expect(mockSaveSession).toHaveBeenCalledWith('serialized-session');
  });

  it.each(['load', 'save'])('preserves stored credentials when keychain %s fails', async (operation) => {
    if (operation === 'load') {
      mockLoadSession.mockRejectedValue(new Error('keychain migration failed'));
    } else {
      mockLoadSession.mockResolvedValue('stored-session');
      mockHydrateSession.mockResolvedValue({ success: true, session: mockSession, error: null });
      mockSerialiseSession.mockReturnValue('serialized-session');
      mockSaveSession.mockRejectedValue(new Error('keychain write failed'));
    }

    render(<AuthProvider><TestState /></AuthProvider>);
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(mockClearSession).not.toHaveBeenCalled();
  });

  it('clears session when hydration fails', async () => {
    mockLoadSession.mockResolvedValue('stored-session');
    mockHydrateSession.mockResolvedValue({ success: false, session: null, error: 'expired' });

    render(
      <AuthProvider>
        <TestState />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(mockClearSession).toHaveBeenCalled();
  });

  it('stays signed out when the build has no account service', async () => {
    mockIsSupabaseConfigured.mockReturnValue(false);

    render(
      <AuthProvider>
        <TestState />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(mockLoadSession).not.toHaveBeenCalled();
  });

  it('logs out and clears session', async () => {
    mockLoadSession.mockResolvedValue('');
    mockSignOut.mockResolvedValue({ success: true, error: null });

    render(
      <AuthProvider>
        <CaptureActions />
        <TestState />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    await act(async () => {
      await capturedLogout?.();
    });

    expect(mockSignOut).toHaveBeenCalled();
    expect(mockClearSession).toHaveBeenCalled();
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
  });
});
