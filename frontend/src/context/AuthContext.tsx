import React, { createContext, useContext, useEffect, useState } from 'react';
import { ShopSettingsDTO, UserRole } from '@balaji/shared';
import { API_BASE, apiFetch } from '../lib/api';

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  mustChangePassword?: boolean;
}

export interface SetupStatusResponse {
  needsSetup: boolean;
  userCount: number;
  appName: string;
  database: 'sqlite' | 'mongodb';
  dbLabel: string;
}

export interface CompleteSetupInput {
  shopName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateName: string;
  stateCode: string;
  gstin: string;
  dlNo: string;
  phone: string;
  jurisdiction: string;
  challanPrefix: string;
  invoicePrefix: string;
  defaultIsGst: boolean;
  ownerName: string;
  username: string;
  password: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  settings: ShopSettingsDTO | null;
  needsSetup: boolean;
  appName: string;
  dbLabel: string | null;
  apiError: string | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  completeSetup: (payload: CompleteSetupInput) => Promise<void>;
  logout: () => void;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  refreshSettings: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [needsSetup, setNeedsSetup] = useState<boolean>(false);
  const [appName, setAppName] = useState<string>('Billing ERP');
  const [dbLabel, setDbLabel] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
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
    let active = true;
    const bootstrap = async () => {
      try {
        console.log(`[Billing ERP] Checking backend & DB status at ${API_BASE}/setup/status`);
        const status = await apiFetch<SetupStatusResponse>('/setup/status');
        if (!active) return;
        setApiError(null);
        if (status.appName?.trim()) setAppName(status.appName.trim());
        setDbLabel(status.dbLabel || (status.database === 'mongodb' ? 'MongoDB' : 'SQLite'));
        setNeedsSetup(Boolean(status.needsSetup));
        console.log(
          `[Billing ERP] Connected | DB: ${status.dbLabel || status.database} | Users: ${status.userCount} | Mode: ${status.needsSetup ? 'FIRST-TIME SETUP (/setup)' : 'LOGIN (/login)'}`
        );

        if (status.needsSetup) {
          localStorage.removeItem('balaji_token');
          setUser(null);
          setSettings(null);
          return;
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : 'Unable to reach backend API';
        setApiError(`Backend unreachable (${API_BASE}/setup/status): ${msg}`);
        console.error(
          `[Billing ERP] Backend/DB status check FAILED at ${API_BASE}/setup/status ->`,
          msg
        );
        if (API_BASE === '/api' && !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
          console.warn(
            '[Billing ERP] Static frontend detected with default API_BASE="/api". Set VITE_API_URL in Vercel Environment Variables to your backend URL (e.g. https://<your-backend>.onrender.com/api) and redeploy.'
          );
        }
      }

      const token = localStorage.getItem('balaji_token');
      if (!token) return;

      try {
        const res = await apiFetch<{ user: AuthUser }>('/auth/me');
        if (!active) return;
        setUser(res.user);
        await refreshSettings();
      } catch {
        localStorage.removeItem('balaji_token');
      }
    };

    bootstrap().finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, []);

  const login = async (username: string, password: string) => {
    const res = await apiFetch<{ token: string; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    localStorage.setItem('balaji_token', res.token);
    setNeedsSetup(false);
    setUser(res.user);
    await refreshSettings();
  };

  const completeSetup = async (payload: CompleteSetupInput) => {
    const res = await apiFetch<{
      token: string;
      user: AuthUser;
      settings: ShopSettingsDTO;
    }>('/setup/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    localStorage.setItem('balaji_token', res.token);
    setNeedsSetup(false);
    setUser(res.user);
    setSettings(res.settings);
    if (res.settings?.shopName?.trim()) {
      setAppName(res.settings.shopName.trim());
    }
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
    <AuthContext.Provider
      value={{
        user,
        settings,
        needsSetup,
        appName,
        dbLabel,
        apiError,
        loading,
        login,
        completeSetup,
        logout,
        changePassword,
        refreshSettings,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
