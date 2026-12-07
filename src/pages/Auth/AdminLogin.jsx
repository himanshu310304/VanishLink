import React, { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { Card } from '../../components/ui/Card';
import { Shield, Terminal, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';

const AdminLogin = () => {
  const [formData, setFormData] = useState({ email: '', password: '' });
  const [twoFactorState, setTwoFactorState] = useState(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [searchParams] = useSearchParams();

  const { login } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    const error = searchParams.get('error');
    if (error === 'no_account') {
      setErrorMessage('⚠️ No admin account found. Access denied.');
      toast.error('No admin account found. Access denied.');
    } else if (error === 'account_banned') {
      setErrorMessage('🚫 Your account has been banned. Contact support.');
      toast.error('Your account has been banned.');
    } else if (error === 'oauth_failed') {
      setErrorMessage('❌ Authentication failed. Access denied.');
      toast.error('Authentication failed. Access denied.');
    }
  }, [searchParams]);

  const completeAdminSession = (user, token) => {
    if (user.role !== 'admin') {
      const message = '🚫 ACCESS DENIED: Insufficient privileges (lacks admin privileges)';
      setErrorMessage(message);
      toast.error('ACCESS DENIED: Insufficient privileges');
      return;
    }
    login(user, token);
    toast.success(`Root access granted. Welcome, ${user.name}`);
    navigate('/admin');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage(''); // Clear previous errors

    if (twoFactorState) {
      if (!twoFactorCode.trim()) {
        setErrorMessage('⚠️ Verification code required');
        toast.error('Verification code required');
        return;
      }
      setLoading(true);
      try {
        const res = await api.post('/auth/login/verify-2fa', {
          email: twoFactorState.email,
          code: twoFactorCode.trim(),
        });
        completeAdminSession(res.data.user, res.data.token);
      } catch (err) {
        const message = err.response?.data?.message || 'Two-factor verification failed';
        setErrorMessage('❌ ' + message);
        toast.error(message);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!formData.email || !formData.password) {
      const message = '⚠️ Access credentials required';
      setErrorMessage(message);
      toast.error('Access credentials required');
      return;
    }

    setLoading(true);
    try {
      const res = await api.post('/auth/login', {
        email: formData.email,
        password: formData.password,
      });

      if (res.data?.requiresTwoFactor) {
        setTwoFactorState({
          email: res.data.email || formData.email,
          devCode: import.meta.env.DEV ? res.data.devCode : undefined,
        });
        toast.success(res.data.message || 'Verification code sent.');
        return;
      }

      completeAdminSession(res.data.user, res.data.token);
    } catch (err) {
      const message = err.response?.data?.message || 'Authentication failed';
      setErrorMessage('❌ ' + message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-black px-4 relative overflow-hidden">
      {/* Universal Home Logo */}
      <div className="absolute top-6 left-6 md:top-8 md:left-8 z-50">
        <Link to="/" className="flex items-center gap-2 text-emerald-500 font-bold text-xl tracking-tighter group cursor-pointer hover:scale-105 transition-transform">
          <Shield className="w-6 h-6 fill-emerald-500/20 group-hover:rotate-12 transition-transform duration-500" />
          <span className="tracking-[0.2em]">VANISHLINK</span>
        </Link>
      </div>

      {/* Matrix-style background effect */}
      <div className="absolute inset-0 opacity-10">
        <div className="absolute top-0 left-0 w-full h-full bg-linear-to-b from-red-900/20 to-black"></div>
      </div>

      {/* Glitch effect bar */}
      <div className="absolute top-0 left-0 w-full h-1 bg-linear-to-r from-red-600 via-orange-500 to-red-600 animate-pulse"></div>

      <Card className="w-full max-w-md p-8 border-red-200 dark:border-red-900/50 bg-slate-50 dark:bg-slate-950 z-10 shadow-2xl shadow-red-900/20">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full mb-4 bg-red-600/20 text-red-500 border border-red-600/50 animate-pulse">
            <Shield className="w-8 h-8" />
          </div>

          <h1 className="text-2xl font-bold text-red-500 tracking-wider font-mono mb-2">
            [ADMIN ACCESS]
          </h1>
          <p className="text-red-400/70 text-xs font-mono uppercase tracking-widest">
            ⚠ RESTRICTED ZONE ⚠
          </p>
          <div className="mt-3 flex items-center justify-center gap-2 text-[10px] text-slate-500 font-mono">
            <Terminal className="w-3 h-3" />
            <span>ENCRYPTED CONNECTION ACTIVE</span>
          </div>
        </div>

        {/* Error Message Display */}
        {errorMessage && (
          <div className="bg-red-950/50 border-2 border-red-600/50 rounded-xl p-4 mb-6 animate-pulse">
            <div className="flex items-start gap-3">
              <div className="shrink-0 mt-0.5">
                <AlertTriangle className="w-5 h-5 text-red-400" />
              </div>
              <div className="flex-1">
                <p className="text-sm text-red-200 font-mono font-bold">{errorMessage}</p>
                {errorMessage.includes('lacks admin privileges') && (
                  <Link 
                    to="/login" 
                    className="inline-flex items-center gap-1 text-xs text-red-300 hover:text-red-200 mt-2 font-mono"
                  >
                    → USE STANDARD LOGIN
                  </Link>
                )}
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          {twoFactorState ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-red-950/40 border border-red-700/50 p-3 text-xs text-red-200 font-mono">
                Enter 2FA OTP dispatched to <span className="font-bold">{twoFactorState.email}</span>.
                {twoFactorState.devCode && (
                  <p className="mt-1">Dev OTP: {twoFactorState.devCode}</p>
                )}
              </div>
              <Input
                type="text"
                inputMode="numeric"
                placeholder="6-digit OTP"
                value={twoFactorCode}
                onChange={(e) => setTwoFactorCode(e.target.value)}
                className="font-mono bg-slate-50 dark:bg-black/50 border-red-200 dark:border-red-900/50 text-red-100 placeholder:text-slate-600"
                required
              />
              <Button
                type="submit"
                isLoading={loading}
                className="w-full bg-red-600 hover:bg-red-700 text-white font-mono uppercase tracking-wider"
              >
                {loading ? 'Verifying...' : 'Verify OTP & Grant Access'}
              </Button>
              <button
                type="button"
                onClick={() => {
                  setTwoFactorState(null);
                  setTwoFactorCode('');
                }}
                className="w-full text-xs text-slate-400 hover:text-red-300 font-mono"
              >
                ← Back to Admin Credentials
              </button>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-mono text-red-400/80 mb-2 uppercase tracking-wider">
                  Admin Email
                </label>
                <Input
                  type="email"
                  placeholder="root@vanishlink.sys"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className="font-mono bg-slate-50 dark:bg-black/50 border-red-200 dark:border-red-900/50 text-red-100 placeholder:text-slate-600"
                  required
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-xs font-mono text-red-400/80 uppercase tracking-wider">
                    Admin Password
                  </label>
                  <Link to="/admin/forgot-password" className="text-[10px] text-red-500 hover:text-red-400 font-mono">
                    Forgot Password?
                  </Link>
                </div>
                <Input
                  type="password"
                  placeholder="Your personal password"
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  className="font-mono bg-slate-50 dark:bg-black/50 border-red-200 dark:border-red-900/50 text-red-100 placeholder:text-slate-600"
                  required
                />
              </div>

              <Button 
                type="submit" 
                isLoading={loading}
                className="w-full bg-red-600 hover:bg-red-700 text-white font-mono uppercase tracking-wider"
              >
                {loading ? 'Authenticating...' : 'Grant Access'}
              </Button>
            </>
          )}
        </form>


        <div className="mt-6 pt-6 border-t border-red-200 dark:border-red-900/30">
          <div className="flex items-center justify-center gap-2 text-xs text-slate-600">
            <AlertTriangle className="w-3 h-3" />
            <p className="font-mono">
              Need clearance?{' '}
              <Link to="/admin/register" className="text-red-500 hover:text-red-400 font-semibold">
                Request Access
              </Link>
            </p>
          </div>
          <div className="text-center mt-3">
            <Link to="/login" className="text-xs text-slate-600 hover:text-slate-500 font-mono">
              ← Return to User Login
            </Link>
          </div>
        </div>

        {/* Warning banner */}
        <div className="mt-4 p-2 bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded text-center">
          <p className="text-[10px] text-red-400/70 font-mono uppercase tracking-wider">
            All access attempts are logged and monitored
          </p>
        </div>
      </Card>
    </div>
  );
};

export default AdminLogin;
