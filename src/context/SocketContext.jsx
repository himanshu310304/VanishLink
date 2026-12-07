/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext';

const SocketContext = createContext(null);

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5050/api';
const SOCKET_URL = API_URL.replace(/\/api\/?$/, '');

export const SocketProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const { user } = useAuth();

  useEffect(() => {
    const token = localStorage.getItem('vanishlink_token');
    if (!user || !token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSocket(null);
      return undefined;
    }

    const userId = user._id || user.id || user.sub;
    const newSocket = io(SOCKET_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    const handleConnect = () => {
      if (userId) {
        newSocket.emit('join-user-room', { userId });
      }
    };

    newSocket.on('connect', handleConnect);
    setSocket(newSocket);

    return () => {
      newSocket.off('connect', handleConnect);
      newSocket.disconnect();
    };
  }, [user]);

  return (
    <SocketContext.Provider value={socket}>
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => useContext(SocketContext);
