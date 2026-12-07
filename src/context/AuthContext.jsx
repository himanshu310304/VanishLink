/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../services/api';

const STORAGE_USER = 'vanishlink_user';
const STORAGE_TOKEN = 'vanishlink_token';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;

    const clearStoredSession = () => {
      delete api.defaults.headers.common.Authorization;
      localStorage.removeItem(STORAGE_USER);
      localStorage.removeItem(STORAGE_TOKEN);
    };

    const bootstrap = async () => {
      try {
        const storedUser = localStorage.getItem(STORAGE_USER);
        const storedToken = localStorage.getItem(STORAGE_TOKEN);

        if (!storedToken) {
          if (storedUser) localStorage.removeItem(STORAGE_USER);
          return;
        }

        api.defaults.headers.common.Authorization = `Bearer ${storedToken}`;
        if (storedUser && isMounted) {
          setUser(JSON.parse(storedUser));
        }

        // Verify JWT integrity, revocation, and account status with the backend
        const res = await api.get('/auth/me');
        if (isMounted && res.data?.user) {
          setUser(res.data.user);
          localStorage.setItem(STORAGE_USER, JSON.stringify(res.data.user));
        }
      } catch (error) {
        const status = error?.response?.status;
        if (status === 401 || status === 403 || status === 404) {
          clearStoredSession();
          if (isMounted) setUser(null);
        } else {
          console.error('Auth bootstrap verification error', error);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    bootstrap();
    return () => {
      isMounted = false;
    };
  }, []);

  const login = useCallback((userData, token) => {
    setUser(userData);
    if (token) {
      api.defaults.headers.common.Authorization = `Bearer ${token}`;
      localStorage.setItem(STORAGE_TOKEN, token);
    }
    localStorage.setItem(STORAGE_USER, JSON.stringify(userData));
  }, []);

  const logout = useCallback(async () => {
    const token = localStorage.getItem(STORAGE_TOKEN);
    if (token) {
      try {
        await api.post('/auth/logout');
      } catch {
        // Proceed with local cleanup even if backend session was already invalidated
      }
    }
    setUser(null);
    delete api.defaults.headers.common.Authorization;
    localStorage.removeItem(STORAGE_USER);
    localStorage.removeItem(STORAGE_TOKEN);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
