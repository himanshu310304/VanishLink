import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import api from '../services/api';
import RedirectHandler from '../pages/Public/RedirectHandler';

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    defaults: { headers: { common: {} } },
  },
}));

vi.mock('../components/links/ReportLinkButton', () => ({
  ReportLinkButton: ({ linkSlug }) => <button type="button">Report {linkSlug}</button>,
}));

describe('RedirectHandler Public Access States', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders Link Not Found on 404 response', async () => {
    api.get.mockRejectedValueOnce({ response: { status: 404, data: { status: 'not_found' } } });

    render(
      <MemoryRouter initialEntries={['/missing-slug']}>
        <Routes>
          <Route path="/:slug" element={<RedirectHandler />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Link Not Found')).toBeInTheDocument();
    });
  });

  it('renders Access Blocked on 403 blocked link response', async () => {
    api.get.mockRejectedValueOnce({
      response: { status: 403, data: { status: 'blocked', reason: 'Moderation blocked.' } },
    });

    render(
      <MemoryRouter initialEntries={['/bad-slug']}>
        <Routes>
          <Route path="/:slug" element={<RedirectHandler />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Access Blocked')).toBeInTheDocument();
      expect(screen.getByText('Moderation blocked.')).toBeInTheDocument();
    });
  });

  it('prompts for password without exposing destination and unlocks via backend /unlock', async () => {
    const user = userEvent.setup();
    api.get.mockResolvedValueOnce({
      data: {
        status: 'active',
        link: {
          _id: 'l1',
          slug: 'secret-slug',
          hasPassword: true,
          showPreview: true,
        },
      },
    });

    api.post
      .mockRejectedValueOnce({ response: { status: 401, data: { message: 'Incorrect password' } } })
      .mockResolvedValueOnce({
        data: {
          unlocked: true,
          unlockToken: 'hmac-unlock-tok',
          link: {
            _id: 'l1',
            slug: 'secret-slug',
            hasPassword: true,
            showPreview: true,
            targetUrl: 'https://example.com/decrypted-dest',
          },
        },
      });

    render(
      <MemoryRouter initialEntries={['/secret-slug']}>
        <Routes>
          <Route path="/:slug" element={<RedirectHandler />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Encrypted Payload')).toBeInTheDocument();
    });
    expect(screen.queryByText('https://example.com/decrypted-dest')).not.toBeInTheDocument();

    const input = screen.getByPlaceholderText('Enter Password...');
    await user.type(input, 'wrongpass');
    await user.click(screen.getByRole('button', { name: /unlock/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Incorrect password');
    });

    await user.clear(input);
    await user.type(input, 'correctpass');
    await user.click(screen.getByRole('button', { name: /unlock/i }));

    await waitFor(() => {
      expect(screen.getByText('Safety Preview')).toBeInTheDocument();
      expect(screen.getByText('https://example.com/decrypted-dest')).toBeInTheDocument();
    });
    expect(api.post).toHaveBeenLastCalledWith('/links/secret-slug/unlock', {
      password: 'correctpass',
    });
  });

  it('shows Sign in link instead of report modal for anonymous preview and renders ReportLinkButton when signed in', async () => {
    api.get.mockResolvedValue({
      data: {
        status: 'active',
        link: {
          _id: 'l2',
          slug: 'open-preview',
          hasPassword: false,
          showPreview: true,
          targetUrl: 'https://example.com/open-dest',
        },
      },
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/open-preview']}>
        <Routes>
          <Route path="/:slug" element={<RedirectHandler />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Sign in to report abusive links')).toBeInTheDocument();
    });
    expect(screen.queryByText('Report open-preview')).not.toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter initialEntries={['/open-preview']}>
        <AuthContext.Provider value={{ user: { id: 'u1', email: 'u1@test.com', role: 'user' } }}>
          <Routes>
            <Route path="/:slug" element={<RedirectHandler />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Report open-preview')).toBeInTheDocument();
    });
  });
});
