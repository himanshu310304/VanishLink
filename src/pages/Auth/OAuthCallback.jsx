import React, { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { Loader } from '../../components/ui/Loader';
import toast from 'react-hot-toast';
import api from '../../services/api';

const OAuthCallback = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { login } = useAuth();
  const hasRun = useRef(false);

  useEffect(() => {
    if (hasRun.current) return;
    hasRun.current = true;

    const handleOAuth = async () => {
      const code = searchParams.get('code');
      const error = searchParams.get('error');

      if (error) {
        if (error === 'account_banned') {
          toast.error('Your account has been banned. Please contact support.');
        } else {
          toast.error('OAuth login failed');
        }
        navigate('/login', { replace: true });
        return;
      }

      if (!code) {
        toast.error('Invalid OAuth callback parameters');
        navigate('/login', { replace: true });
        return;
      }

      try {
        const res = await api.post('/auth/oauth/exchange', { code });
        const { token, user } = res.data || {};
        if (!token || !user) throw new Error('Invalid exchange response');

        login(user, token);
        const destination = user.role === 'admin' ? '/admin' : '/dashboard';
        toast.success(`Welcome, ${user.name}!`);
        navigate(destination, { replace: true });
      } catch (err) {
        console.error('OAuth exchange error:', err);
        toast.error(err.response?.data?.message || 'Authentication failed');
        navigate('/login', { replace: true });
      }
    };

    handleOAuth();
  }, [login, navigate, searchParams]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
      <Loader />
    </div>
  );
};

export default OAuthCallback;
