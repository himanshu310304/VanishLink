import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import api from '../services/api';
import { AuthContext } from '../context/AuthContext';
import { EditLinkForm } from '../components/links/EditLinkForm';
import Security from '../pages/Admin/Security';
import AuditLogs from '../pages/Admin/AuditLogs';
import Moderation from '../pages/Admin/Moderation';
import Settings from '../pages/Dashboard/Settings';
import SystemSettings from '../pages/Admin/SystemSettings';
import AdminLayout from '../components/layout/AdminLayout';
import { Navbar } from '../components/layout/Navbar';
import { isLinkActiveClient } from '../utils/linkLifecycle';
import { ThemeProvider } from '../context/ThemeContext';
import { Modal } from '../components/ui/Modal';

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    defaults: { headers: { common: {} } },
  },
}));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  default: toastMock,
  toast: toastMock,
}));

describe('Dashboard, Admin & Accessibility Component Behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('EditLinkForm never prefills existing password and supports explicit password removal', async () => {
    const user = userEvent.setup();
    api.put.mockResolvedValueOnce({ data: { _id: 'link1', title: 'Updated' } });

    render(
      <EditLinkForm
        link={{
          _id: 'link1',
          title: 'Initial Title',
          targetUrl: 'https://example.com/path',
          hasPassword: true,
          visibility: 'public',
        }}
      />
    );

    await user.click(screen.getByRole('tab', { name: /security/i }));
    const pwInput = screen.getByPlaceholderText(/unchanged unless entered/i);
    expect(pwInput).toHaveValue('');

    const clearCheckbox = screen.getByLabelText(/remove existing password protection/i);
    await user.click(clearCheckbox);
    expect(pwInput).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /update link/i }));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/links/link1',
        expect.objectContaining({
          title: 'Initial Title',
          clearPassword: true,
        })
      );
    });
  });

  it('Security validates IPv4/IPv6 inputs and renders blocked IP metadata cards', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValue({
      data: {
        blockedIPs: [
          {
            ip: '203.0.113.10',
            reason: 'Abuse',
            blockedAt: '2026-01-01T10:00:00.000Z',
          },
        ],
        suspiciousActivity: [],
      },
    });
    api.post.mockResolvedValueOnce({ data: { success: true } });

    render(<Security />);

    await waitFor(() => {
      expect(screen.getByText('203.0.113.10')).toBeInTheDocument();
      expect(screen.getByText(/Reason: Abuse/)).toBeInTheDocument();
    });

    const ipInput = screen.getByPlaceholderText('e.g., 192.168.1.100');
    await user.type(ipInput, '999.999.999.999');
    await user.click(screen.getByRole('button', { name: /block ip address/i }));
    expect(toastMock.error).toHaveBeenCalledWith('Invalid IPv4 or IPv6 address format');

    await user.clear(ipInput);
    await user.type(ipInput, '2001:db8::1');
    await user.click(screen.getByRole('button', { name: /block ip address/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/security/block-ip', {
        ip: '2001:db8::1',
        reason: 'Manually blocked by admin',
      });
    });
  });

  it('AuditLogs uses valid backend enum filter options and renders table rows', async () => {
    api.get.mockResolvedValueOnce({
      data: {
        logs: [
          {
            _id: 'log1',
            timestamp: '2026-01-01T12:00:00.000Z',
            action: 'UPDATE_SETTINGS',
            target: 'System configuration',
            adminName: 'Root Admin',
            ip: '127.0.0.1',
          },
        ],
        page: 1,
        totalPages: 1,
      },
    });

    render(<AuditLogs />);

    await waitFor(() => {
      expect(screen.getByText('System configuration')).toBeInTheDocument();
      expect(screen.getByText('Root Admin')).toBeInTheDocument();
    });

    expect(screen.getByRole('option', { name: 'Update Settings' })).toHaveValue('UPDATE_SETTINGS');
    expect(screen.queryByRole('option', { name: 'Update Config' })).not.toBeInTheDocument();
  });

  it('Moderation displays targetUrl on reported links', async () => {
    api.get
      .mockResolvedValueOnce({
        data: {
          reports: [
            {
              _id: 'rep1',
              priority: 'HIGH',
              reason: 'PHISHING',
              status: 'PENDING',
              description: 'Phishing lure',
              createdAt: '2026-01-01T00:00:00.000Z',
              linkId: { slug: 'phish-1', targetUrl: 'https://evil.example.com/login' },
            },
          ],
          pagination: { page: 1, pages: 1, total: 1 },
        },
      })
      .mockResolvedValueOnce({
        data: { totalReports: 1, pendingReports: 1, underReview: 0, highPriority: 1 },
      });

    render(<Moderation />);

    await waitFor(() => {
      expect(screen.getByText(/\/phish-1/)).toBeInTheDocument();
      expect(screen.getByText(/https:\/\/evil\.example\.com\/login/)).toBeInTheDocument();
    });
  });

  it('Settings calls authenticated /settings endpoints without relying on email params and logs out on delete account', async () => {
    const user = userEvent.setup();
    const logoutMock = vi.fn().mockResolvedValueOnce();
    const loginMock = vi.fn();

    api.get.mockResolvedValueOnce({
      data: {
        name: 'Alice',
        email: 'alice@test.com',
        avatarColor: '#10B981',
        timezone: 'UTC',
        notifications: { emailOnDestruction: true, suspiciousActivity: true },
        defaultSettings: { collection: 'General', showPreview: true, maxClicks: 0, isOneTime: false },
        privacy: { showCreatorName: true, enableReferrerTracking: true, allowLinkSuggestions: true },
        autoDestructRules: { expireAfterDays: null, destroyOnFirstClick: false },
        securitySettings: { notifyNewDevice: true, notifyFailedAttempt: true },
        twoFactorEnabled: false,
        sessions: [{ id: 'current-jwt', current: true, provider: 'local' }],
      },
    });
    api.delete.mockResolvedValueOnce({ data: { message: 'Account deleted' } });
    vi.spyOn(window, 'prompt').mockReturnValueOnce('DELETE');

    render(
      <MemoryRouter>
        <AuthContext.Provider
          value={{
            user: { id: 'u1', name: 'Alice', email: 'alice@test.com', role: 'user' },
            login: loginMock,
            logout: logoutMock,
          }}
        >
          <Settings />
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/settings');
    });

    await user.click(screen.getByRole('button', { name: /delete account/i }));
    await waitFor(() => {
      expect(api.delete).toHaveBeenCalledWith('/settings/delete-account');
      expect(logoutMock).toHaveBeenCalled();
    });
  });

  it('Modal renders ARIA dialog attributes and invokes onClose on Escape key', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <Modal isOpen={true} onClose={onClose} title="Confirm Box">
        <p>Body text</p>
      </Modal>
    );

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Settings rotates JWT token via AuthContext login() after password change', async () => {
    const user = userEvent.setup();
    const loginMock = vi.fn();
    const logoutMock = vi.fn();
    const userObj = { id: 'u1', name: 'Alice', email: 'alice@test.com', role: 'user' };

    api.get.mockResolvedValueOnce({
      data: {
        name: 'Alice',
        email: 'alice@test.com',
        avatarColor: '#10B981',
        timezone: 'UTC',
        notifications: { emailOnDestruction: true, suspiciousActivity: true },
        defaultSettings: { collection: 'General', showPreview: true, maxClicks: 0, isOneTime: false },
        privacy: { showCreatorName: true, enableReferrerTracking: true, allowLinkSuggestions: true },
        autoDestructRules: { expireAfterDays: null, destroyOnFirstClick: false },
        securitySettings: { notifyNewDevice: true, notifyFailedAttempt: true },
        twoFactorEnabled: false,
        sessions: [],
      },
    });
    api.patch.mockResolvedValueOnce({
      data: { message: 'Password updated', token: 'rotated-fresh-jwt' },
    });

    render(
      <MemoryRouter>
        <AuthContext.Provider value={{ user: userObj, login: loginMock, logout: logoutMock }}>
          <Settings />
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/settings');
    });

    const [curPwInput, newPwInput] = screen.getAllByPlaceholderText('••••••');
    await user.type(curPwInput, 'OldPassword123');
    await user.type(newPwInput, 'NewPassword123');
    await user.click(screen.getByRole('button', { name: /change password/i }));

    await waitFor(() => {
      expect(loginMock).toHaveBeenCalledWith(userObj, 'rotated-fresh-jwt');
    });
  });

  it('AdminLayout renders raster data URL avatar as <img> instead of raw base64 text', () => {
    const dataAvatar = 'data:image/png;base64,iVBORw0KGgo=';
    render(
      <MemoryRouter initialEntries={['/admin']}>
        <ThemeProvider>
          <AuthContext.Provider
            value={{
              user: { id: 'a1', name: 'Root Admin', email: 'admin@test.com', role: 'admin', avatar: dataAvatar },
              logout: vi.fn(),
            }}
          >
            <AdminLayout />
          </AuthContext.Provider>
        </ThemeProvider>
      </MemoryRouter>
    );

    const img = screen.getByRole('img', { name: 'Root Admin' });
    expect(img).toHaveAttribute('src', dataAvatar);
    expect(screen.queryByText(/data:image\/png/i)).not.toBeInTheDocument();
  });

  it('SystemSettings exposes live feature toggles, removes inert email verification checkbox, and persists explicit payload', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValue({
      data: {
        _id: 'system_settings',
        maxLinkTTL: 30,
        slugRegex: '^[a-zA-Z0-9-_]+$',
        allowAnonymousLinks: false,
        enableAnalytics: true,
        enableQRCodes: true,
        ipBlockingEnabled: true,
        suspiciousThreshold: 500,
        blockDuration: 10,
        rateLimitGeneral: { windowMs: 900000, max: 1000 },
        rateLimitAuth: { windowMs: 900000, max: 20 },
        rateLimitLinkCreation: { windowMs: 3600000, max: 100 },
        bannedKeywords: ['spam'],
        autoFlagBannedKeywords: true,
        autoModeration: false,
        requireEmailVerification: true,
      },
    });
    api.patch.mockResolvedValueOnce({ data: { success: true } });

    render(<SystemSettings />);

    await waitFor(() => {
      expect(screen.getByLabelText('Allow Anonymous Link Creation')).toBeInTheDocument();
    });

    expect(screen.queryByRole('checkbox', { name: /require email verification/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Always required during account registration/i)).toBeInTheDocument();

    const anonCheckbox = screen.getByLabelText('Allow Anonymous Link Creation');
    const analyticsCheckbox = screen.getByLabelText('Enable Click Analytics');
    const qrCheckbox = screen.getByLabelText('Enable QR Code Generation');
    const autoModCheckbox = screen.getByLabelText('Auto-Moderation Escalation');

    await user.click(anonCheckbox);
    await user.click(analyticsCheckbox);
    await user.click(qrCheckbox);
    await user.click(autoModCheckbox);
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith(
        '/admin/settings',
        expect.objectContaining({
          allowAnonymousLinks: true,
          enableAnalytics: false,
          enableQRCodes: false,
          autoModeration: true,
        })
      );
      const sentPayload = api.patch.mock.calls[0][1];
      expect(sentPayload.requireEmailVerification).toBeUndefined();
      expect(sentPayload._id).toBeUndefined();
    });
  });

  it('AuditLogs populates CREATE_USER, LOGIN_FAILED, BULK_* and unknown legacy actions dynamically', async () => {
    const user = userEvent.setup();
    api.get
      .mockResolvedValueOnce({
        data: {
          logs: [],
          page: 1,
          totalPages: 1,
          availableActions: [
            'CREATE_USER',
            'LOGIN_FAILED',
            'BULK_DELETE',
            'BULK_FLAG_LINKS',
            'BULK_REMOVE_LINKS',
            'UNKNOWN_HISTORICAL_ACT',
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          logs: [
            {
              _id: 'log-cu',
              timestamp: '2026-01-01T12:00:00.000Z',
              action: 'CREATE_USER',
              target: 'Created premium user',
              adminName: 'Root Admin',
              ip: '127.0.0.1',
            },
          ],
          page: 1,
          totalPages: 1,
          availableActions: ['CREATE_USER', 'LOGIN_FAILED'],
        },
      });

    render(<AuditLogs />);

    const select = await screen.findByLabelText('Filter by audit action');
    expect(screen.getByRole('option', { name: 'Create User' })).toHaveValue('CREATE_USER');
    expect(screen.getByRole('option', { name: 'Login Failed' })).toHaveValue('LOGIN_FAILED');
    expect(screen.getByRole('option', { name: 'Bulk Flag Links' })).toHaveValue('BULK_FLAG_LINKS');
    expect(screen.getByRole('option', { name: 'Unknown Historical Act' })).toHaveValue('UNKNOWN_HISTORICAL_ACT');

    await user.selectOptions(select, 'CREATE_USER');
    await waitFor(() => {
      expect(api.get).toHaveBeenLastCalledWith('/admin/audit-logs', {
        params: { page: 1, limit: 20, action: 'CREATE_USER' },
      });
    });
  });

  it('Settings shows honest stateless notice instead of fake new-device checkbox and renders Navbar avatar safely', async () => {
    api.get.mockResolvedValueOnce({
      data: {
        name: 'Alice',
        email: 'alice@test.com',
        avatar: 'data:image/png;base64,iVBORw0KGgo=',
        avatarColor: '#10B981',
        timezone: 'UTC',
        notifications: { emailOnDestruction: true, suspiciousActivity: true },
        defaultSettings: { collection: 'General', showPreview: true, maxClicks: 0, isOneTime: false },
        privacy: { showCreatorName: true, enableReferrerTracking: true, allowLinkSuggestions: true },
        autoDestructRules: { expireAfterDays: null, destroyOnFirstClick: false },
        securitySettings: { notifyFailedAttempt: true },
        twoFactorEnabled: false,
        sessions: [],
      },
    });

    const userObj = {
      id: 'u1',
      name: 'Alice',
      email: 'alice@test.com',
      role: 'user',
      avatar: 'data:image/png;base64,iVBORw0KGgo=',
    };

    render(
      <MemoryRouter>
        <ThemeProvider>
          <AuthContext.Provider value={{ user: userObj, login: vi.fn(), logout: vi.fn() }}>
            <Navbar />
            <Settings />
          </AuthContext.Provider>
        </ThemeProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/upload profile picture/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /remove photo/i })).toBeInTheDocument();
      expect(screen.getByText(/New-device login email alerts are not supported/i)).toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: /alert on new device login/i })).not.toBeInTheDocument();
      expect(screen.getAllByRole('img', { name: /Alice/i }).length).toBeGreaterThanOrEqual(2);
    });
  });

  it('isLinkActiveClient matches backend expiration, scheduleStart, quota, and blocked boundaries', () => {
    const now = new Date('2027-03-15T12:00:00.000Z');
    expect(isLinkActiveClient({ status: 'active', expiresAt: '2027-03-15T12:00:00.001Z' }, now)).toBe(true);
    expect(isLinkActiveClient({ status: 'active', expiresAt: '2027-03-15T12:00:00.000Z' }, now)).toBe(false);
    expect(isLinkActiveClient({ status: 'active', scheduleStart: '2027-03-15T12:00:00.000Z' }, now)).toBe(true);
    expect(isLinkActiveClient({ status: 'active', scheduleStart: '2027-03-15T12:00:01.000Z' }, now)).toBe(false);
    expect(isLinkActiveClient({ status: 'active', maxClicks: 2, clicks: 2 }, now)).toBe(false);
    expect(isLinkActiveClient({ status: 'active', isOneTime: true, clicks: 1 }, now)).toBe(false);
    expect(isLinkActiveClient({ status: 'blocked', moderationStatus: 'removed' }, now)).toBe(false);
  });
});
