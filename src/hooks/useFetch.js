// src/hooks/useFetch.js
import { useState, useEffect, useRef, useCallback } from 'react';
import api from '../services/api';

/**
 * Simple data-fetching hook using our axios instance.
 * Usage: const { data, loading, error, refetch } = useFetch('/analytics');
 */
export const useFetch = (url, config = {}) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadTick, setReloadTick] = useState(0);
  const configRef = useRef(config);
  configRef.current = config;

  const refetch = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const fetchData = async () => {
      setLoading(true);
      setError(null);

      try {
        const res = await api.get(url, configRef.current);
        if (!cancelled) {
          setData(res.data);
        }
      } catch (err) {
        if (!cancelled) {
          console.error('useFetch error for', url, err);
          setError(err);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    fetchData();

    return () => {
      cancelled = true;
    };
  }, [url, reloadTick]);

  return { data, loading, error, refetch };
};

export default useFetch;
