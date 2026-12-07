import React, { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Loader2, ShieldAlert, Lock, Eye, Ban } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Card } from '../../components/ui/Card';
import { ReportLinkButton } from '../../components/links/ReportLinkButton';
import { useAuth } from '../../hooks/useAuth';
import api from '../../services/api';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:5050/api';
const REDIRECT_BASE = API_BASE.replace(/\/api\/?$/, '');

function buildRedirectUrl(slug, { confirm = false, unlockToken = '' } = {}) {
  const params = new URLSearchParams();
  if (confirm) params.set('confirm', '1');
  if (unlockToken) params.set('unlockToken', unlockToken);
  const qs = params.toString();
  return `${REDIRECT_BASE}/r/${encodeURIComponent(slug)}${qs ? `?${qs}` : ''}`;
}

const RedirectHandler = () => {
  const { slug } = useParams();
  const auth = useAuth();
  const user = auth?.user || null;

  // loading | redirect | not_found | expired | scheduled | blocked | password | preview | error
  const [status, setStatus] = useState('loading');
  const [linkData, setLinkData] = useState(null);
  const [reason, setReason] = useState('');
  const [startsAt, setStartsAt] = useState(null);

  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockToken, setUnlockToken] = useState('');

  useEffect(() => {
    let isMounted = true;

    const fetchLink = async () => {
      try {
        setStatus('loading');
        const res = await api.get(`/links/${slug}`);
        if (!isMounted) return;

        if (res.data.status === 'not_found') {
          setStatus('not_found');
          return;
        }
        if (res.data.status === 'expired') {
          setStatus('expired');
          setReason(res.data.reason || 'Link has self-destructed.');
          return;
        }
        if (res.data.status === 'blocked') {
          setStatus('blocked');
          setReason(res.data.reason || 'This link has been blocked or removed.');
          return;
        }
        if (res.data.status === 'scheduled') {
          setStatus('scheduled');
          setReason(res.data.reason || 'Link is not active yet.');
          if (res.data.startsAt) setStartsAt(res.data.startsAt);
          return;
        }

        const link = res.data.link;
        setLinkData(link);

        if (link?.hasPassword) {
          setStatus('password');
          return;
        }

        if (link?.showPreview) {
          setStatus('preview');
          return;
        }

        setStatus('redirect');
        setTimeout(() => {
          window.location.href = buildRedirectUrl(slug);
        }, 600);
      } catch (err) {
        if (!isMounted) return;
        const httpStatus = err?.response?.status;
        const data = err?.response?.data || {};
        const errStatus = data.status;

        if (httpStatus === 404 || errStatus === 'not_found') {
          setStatus('not_found');
          return;
        }
        if (httpStatus === 410 || errStatus === 'expired') {
          setStatus('expired');
          setReason(data.reason || data.message || 'This link has expired.');
          return;
        }
        if (errStatus === 'scheduled') {
          setStatus('scheduled');
          setReason(data.reason || data.message || 'Link is not active yet.');
          if (data.startsAt) setStartsAt(data.startsAt);
          return;
        }
        if (httpStatus === 403 || errStatus === 'blocked') {
          setStatus('blocked');
          setReason(data.reason || data.message || 'This link has been blocked or removed.');
          return;
        }

        console.error(err);
        setStatus('error');
      }
    };

    fetchLink();
    return () => {
      isMounted = false;
    };
  }, [slug]);

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    if (!linkData) return;

    if (!passwordInput.trim()) {
      setPasswordError('Password is required.');
      return;
    }

    try {
      setUnlocking(true);
      setPasswordError('');
      const res = await api.post(`/links/${slug}/unlock`, {
        password: passwordInput,
      });

      const unlockedLink = res.data.link || linkData;
      const token = res.data.unlockToken || '';
      setLinkData(unlockedLink);
      setUnlockToken(token);

      if (unlockedLink.showPreview) {
        setStatus('preview');
      } else {
        setStatus('redirect');
        setTimeout(() => {
          window.location.href = buildRedirectUrl(slug, { unlockToken: token });
        }, 500);
      }
    } catch (err) {
      const msg =
        err?.response?.data?.message || 'Incorrect password. Try again.';
      setPasswordError(msg);
    } finally {
      setUnlocking(false);
    }
  };

  if (status === 'loading' || status === 'redirect') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col items-center justify-center text-slate-900 dark:text-white relative">
        <div className="absolute top-6 left-6 md:top-8 md:left-8 z-50">
          <a href="/" className="flex items-center gap-2 text-emerald-500 font-bold text-xl tracking-tighter group cursor-pointer hover:scale-105 transition-transform">
            <ShieldAlert className="w-6 h-6 fill-emerald-500/20 group-hover:rotate-12 transition-transform duration-500" />
            <span className="tracking-[0.2em]">VANISHLINK</span>
          </a>
        </div>
        <Loader2 className="w-12 h-12 text-emerald-500 animate-spin mb-4" />
        <p className="text-slate-600 dark:text-slate-400 font-mono text-sm animate-pulse">
          {status === 'loading'
            ? 'Establishing Secure Handshake...'
            : 'Decryption Complete. Redirecting...'}
        </p>
      </div>
    );
  }

  if (status === 'not_found') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center border-red-500/20 bg-white dark:bg-slate-900">
          <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-6 text-red-500">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">Link Not Found</h1>
          <p className="text-slate-600 dark:text-slate-400">
            This VanishLink link does not exist or was removed.
          </p>
        </Card>
      </div>
    );
  }

  if (status === 'blocked') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center border-red-500/30 bg-white dark:bg-slate-900">
          <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-6 text-red-500">
            <Ban className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">Access Blocked</h1>
          <p className="text-slate-600 dark:text-slate-400">
            {reason || 'This link has been blocked by moderation or requires authorization.'}
          </p>
        </Card>
      </div>
    );
  }

  if (status === 'expired') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center border-red-500/20 bg-white dark:bg-slate-900">
          <div className="w-16 h-16 bg-red-500/10 rounded-full flex items-center justify-center mx-auto mb-6 text-red-500">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">Connection Terminated</h1>
          <p className="text-slate-600 dark:text-slate-400">
            {reason || 'This VanishLink link has expired or self-destructed.'}
          </p>
        </Card>
      </div>
    );
  }

  if (status === 'scheduled') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900">
          <div className="w-16 h-16 bg-blue-500/10 rounded-full flex items-center justify-center mx-auto mb-6 text-blue-400">
            <Eye className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">Link Not Active Yet</h1>
          <p className="text-slate-600 dark:text-slate-400 text-sm">
            {reason || 'This VanishLink link is scheduled to activate later.'}
          </p>
          {startsAt && (
            <p className="text-xs text-slate-500 mt-2">
              Activation time: {new Date(startsAt).toLocaleString()}
            </p>
          )}
        </Card>
      </div>
    );
  }

  if (status === 'password') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-center mb-6">
            <div className="w-12 h-12 bg-emerald-500/10 rounded-full flex items-center justify-center mx-auto mb-4 text-emerald-500">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">Encrypted Payload</h2>
            <p className="text-slate-600 dark:text-slate-400 text-sm mt-1">
              Enter password to decrypt destination.
            </p>
          </div>

          <form onSubmit={handlePasswordSubmit} className="space-y-3">
            <Input
              type="password"
              placeholder="Enter Password..."
              value={passwordInput}
              onChange={(e) => {
                setPasswordInput(e.target.value);
                setPasswordError('');
              }}
              className="text-center tracking-widest font-mono"
              autoFocus
            />
            {passwordError && (
              <p className="text-xs text-red-400 text-center" role="alert">
                {passwordError}
              </p>
            )}
            <Button className="mt-2 w-full" type="submit" isLoading={unlocking} disabled={unlocking}>
              {unlocking ? 'Verifying...' : 'Unlock'}
            </Button>
          </form>
        </Card>
      </div>
    );
  }

  if (status === 'preview' && linkData) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="text-center mb-6">
            <div className="w-12 h-12 bg-blue-500/10 rounded-full flex items-center justify-center mx-auto mb-4 text-blue-500">
              <Eye className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">Safety Preview</h2>
          </div>

          <div className="my-4 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded text-emerald-400 font-mono text-sm truncate">
            {linkData.targetUrl}
          </div>

          <div className="space-y-3">
            <Button
              className="w-full"
              onClick={() => {
                setStatus('redirect');
                setTimeout(() => {
                  window.location.href = buildRedirectUrl(slug, {
                    confirm: true,
                    unlockToken,
                  });
                }, 500);
              }}
            >
              Proceed to Destination
            </Button>

            <Button
              variant="secondary"
              type="button"
              className="w-full"
              onClick={() => {
                window.history.back();
              }}
            >
              Cancel
            </Button>

            <div className="pt-4 border-t border-gray-800 flex justify-center">
              {user ? (
                <ReportLinkButton linkId={linkData._id} linkSlug={slug} />
              ) : (
                <Link
                  to="/login"
                  className="text-xs text-slate-400 hover:text-emerald-400 underline transition-colors"
                >
                  Sign in to report abusive links
                </Link>
              )}
            </div>
          </div>
        </Card>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-8 text-center border-red-500/20 bg-white dark:bg-slate-900">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">Something went wrong</h1>
          <p className="text-slate-600 dark:text-slate-400 text-sm">Please try again later.</p>
        </Card>
      </div>
    );
  }

  return null;
};

export default RedirectHandler;
