import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import api from '../services/api';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { ThemeProvider } from '../context/ThemeContext';
import { ProtectedRoute, AdminRoute } from '../router/index';
import OAuthCallback from '../pages/Auth/OAuthCallback';
import Login from '../pages/Auth/Login';

vi.mock('../services/api', () => {
  return {
    default: {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      defaults: { headers: { common: {} } },
    },
  };
});

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('AuthContext, Route Guards & OAuth Callback', () => {
  beforeEach(() => {
    localStorage.clear();
    delete api.defaults.headers.common.Authorization;
  });

  it('ProtectedRoute redirects unauthenticated users to /login', async () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<div>Login Screen</div>} />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <div>Secret Dashboard</div>
                </ProtectedRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Login Screen')).toBeInTheDocument();
    });
    expect(screen.queryByText('Secret Dashboard')).not.toBeInTheDocument();
  });

  it('AdminRoute blocks non-admin users and allows admin users', async () => {
    localStorage.setItem('vanishlink_token', 'fake-jwt');
    localStorage.setItem(
      'vanishlink_user',
      JSON.stringify({ id: 'u1', email: 'u1@test.com', name: 'U1', role: 'user' })
    );
    api.get.mockResolvedValueOnce({
      data: { user: { id: 'u1', email: 'u1@test.com', name: 'U1', role: 'user' } },
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/admin']}>
        <AuthProvider>
          <Routes>
            <Route path="/dashboard" element={<div>User Dashboard</div>} />
            <Route
              path="/admin"
              element={
                <AdminRoute>
                  <div>Admin Console</div>
                </AdminRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('User Dashboard')).toBeInTheDocument();
    });
    unmount();

    localStorage.setItem('vanishlink_token', 'admin-jwt');
    localStorage.setItem(
      'vanishlink_user',
      JSON.stringify({ id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'admin' })
    );
    api.get.mockResolvedValueOnce({
      data: { user: { id: 'a1', email: 'admin@test.com', name: 'Admin', role: 'admin' } },
    });

    render(
      <MemoryRouter initialEntries={['/admin']}>
        <AuthProvider>
          <Routes>
            <Route path="/dashboard" element={<div>User Dashboard</div>} />
            <Route
              path="/admin"
              element={
                <AdminRoute>
                  <div>Admin Console</div>
                </AdminRoute>
              }
            />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Admin Console')).toBeInTheDocument();
    });
  });

  it('AuthProvider invalidates banned or revoked sessions when /auth/me returns 403', async () => {
    localStorage.setItem('vanishlink_token', 'banned-jwt');
    localStorage.setItem(
      'vanishlink_user',
      JSON.stringify({ id: 'u2', email: 'banned@test.com', role: 'user' })
    );
    api.get.mockRejectedValueOnce({ response: { status: 403 } });

    const StatusProbe = () => {
      const { user, loading } = useAuth();
      if (loading) return <div>Loading</div>;
      return <div>{user ? `User:${user.email}` : 'Anonymous'}</div>;
    };

    render(
      <AuthProvider>
        <StatusProbe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Anonymous')).toBeInTheDocument();
    });
    expect(localStorage.getItem('vanishlink_token')).toBeNull();
    expect(localStorage.getItem('vanishlink_user')).toBeNull();
  });

  it('OAuthCallback exchanges opaque ?code= via POST /auth/oauth/exchange rather than trusting URL token', async () => {
    api.post.mockResolvedValueOnce({
      data: {
        token: 'exchanged-jwt',
        user: { id: 'u9', name: 'OAuth User', email: 'oauth@test.com', role: 'user' },
      },
    });

    render(
      <MemoryRouter initialEntries={['/oauth/callback?code=opaque-one-time-code']}>
        <AuthProvider>
          <Routes>
            <Route path="/oauth/callback" element={<OAuthCallback />} />
            <Route path="/dashboard" element={<div>Dashboard Landing</div>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Dashboard Landing')).toBeInTheDocument();
    });

    expect(api.post).toHaveBeenCalledWith('/auth/oauth/exchange', {
      code: 'opaque-one-time-code',
    });
    expect(localStorage.getItem('vanishlink_token')).toBe('exchanged-jwt');
  });

  it('Login transitions to two-factor OTP verification when backend returns requiresTwoFactor', async () => {
    const user = userEvent.setup();
    api.post
      .mockResolvedValueOnce({
        data: {
          requiresTwoFactor: true,
          email: 'twofa@test.com',
          message: 'Two-factor authentication code sent to your email.',
        },
      })
      .mockResolvedValueOnce({
        data: {
          token: 'twofa-verified-jwt',
          user: { id: 'u2fa', name: '2FA User', email: 'twofa@test.com', role: 'user' },
        },
      });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <ThemeProvider>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/dashboard" element={<div>2FA Dashboard Landing</div>} />
            </Routes>
          </AuthProvider>
        </ThemeProvider>
      </MemoryRouter>
    );

    await user.type(screen.getByPlaceholderText('you@example.com'), 'twofa@test.com');
    await user.type(screen.getByPlaceholderText('••••••••'), 'Password123');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(screen.getByPlaceholderText('123456')).toBeInTheDocument();
    });

    await user.type(screen.getByPlaceholderText('123456'), '654321');
    await user.click(screen.getByRole('button', { name: /verify & sign in/i }));

    await waitFor(() => {
      expect(screen.getByText('2FA Dashboard Landing')).toBeInTheDocument();
    });
    expect(api.post).toHaveBeenLastCalledWith('/auth/login/verify-2fa', {
      email: 'twofa@test.com',
      code: '654321',
    });
  });
});
