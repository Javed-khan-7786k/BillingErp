import React, { createContext, useContext, useEffect, useState } from 'react';
import { ShopSettingsDTO, UserRole } from '@balaji/shared';
import { apiFetch } from '../lib/api';

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  mustChangePassword?: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  settings: ShopSettingsDTO | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  refreshSettings: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSettings = async () => {
    try {
      const s = await apiFetch<ShopSettingsDTO>('/settings');
      setSettings(s);
    } catch {
      // ignore if not logged in yet
    }
  };

  useEffect(() => {
    const token = localStorage.getItem('balaji_token');
    if (!token) {
      setLoading(false);
      return;
    }
    apiFetch<{ user: AuthUser }>('/auth/me')
      .then(async (res) => {
        setUser(res.user);
        await refreshSettings();
      })
      .catch(() => {
        localStorage.removeItem('balaji_token');
      })
      .finally(() => setLoading(false));
  }, []);

  const login = async (username: string, password: string) => {
    const res = await apiFetch<{ token: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    localStorage.setItem('balaji_token', res.token);
    setUser(res.user);
    await refreshSettings();
  };

  const logout = () => {
    localStorage.removeItem('balaji_token');
    setUser(null);
    setSettings(null);
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const res = await apiFetch<{ ok: boolean; user: AuthUser }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setUser(res.user);
    await refreshSettings();
  };

  return (
    <AuthContext.Provider value={{ user, settings, loading, login, logout, changePassword, refreshSettings }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
