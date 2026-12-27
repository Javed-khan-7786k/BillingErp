import React, { useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { I18nProvider, useI18n } from './i18n';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { SetupPage } from './pages/SetupPage';
import { DashboardPage } from './pages/DashboardPage';
import { PartyPage } from './pages/PartyPage';
import { ItemPage } from './pages/ItemPage';
import { ChallanEntryPage } from './pages/ChallanEntryPage';
import { ChallanListPage } from './pages/ChallanListPage';
import { PrintPreviewPage } from './pages/PrintPreviewPage';
import { LedgerPage } from './pages/LedgerPage';
import { StockPage } from './pages/StockPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { KeyboardShortcuts } from './components/KeyboardShortcuts';
import { MicronsollFooter } from './components/MicronsollFooter';

const ForceChangePasswordView: React.FC = () => {
  const { user, changePassword, logout } = useAuth();
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setSaving(true);
    try {
      await changePassword(currentPassword, newPassword);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#111111]">
      <div className="flex-1 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-2xl bg-white p-7 shadow-2xl space-y-4">
        <div>
          <h1 className="text-xl font-bold text-zinc-900">
            {t.settings.mustChangePasswordTitle}
          </h1>
          <p className="text-xs text-zinc-600 mt-1">
            {t.settings.mustChangePasswordHint} ({user?.username})
          </p>
        </div>

        {error && (
          <div className="rounded bg-zinc-50 border border-zinc-200 px-3 py-2 text-sm text-zinc-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.settings.currentPassword}
            </label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full rounded border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.settings.newPassword}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.settings.confirmPassword}
            </label>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded border border-zinc-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={logout}
              className="rounded border border-zinc-300 px-3 py-2 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
            >
              {t.logout}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {t.settings.changePassword}
            </button>
          </div>
        </form>
      </div>
      </div>
      <MicronsollFooter tone="dark" showDbBadge className="border-t border-white/10" />
    </div>
  );
};

const SetupRoute: React.FC = () => {
  const { needsSetup, user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#111111] text-zinc-300 text-sm">
        Loading...
      </div>
    );
  }
  if (!needsSetup) {
    return <Navigate to={user ? '/' : '/login'} replace />;
  }
  return <SetupPage />;
};

const LoginRoute: React.FC = () => {
  const { needsSetup, user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#111111] text-zinc-300 text-sm">
        Loading...
      </div>
    );
  }
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (user) return <Navigate to="/" replace />;
  return <LoginPage />;
};

const ProtectedRoutes: React.FC = () => {
  const { user, needsSetup, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-zinc-500">
        Loading...
      </div>
    );
  }
  if (needsSetup) return <Navigate to="/setup" replace />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.mustChangePassword) return <ForceChangePasswordView />;
  return <Layout />;
};

export const App: React.FC = () => {
  return (
    <I18nProvider>
      <AuthProvider>
        <HashRouter>
          <KeyboardShortcuts>
          <Routes>
            <Route path="/setup" element={<SetupRoute />} />
            <Route path="/login" element={<LoginRoute />} />
            <Route element={<ProtectedRoutes />}>
              <Route path="/" element={<DashboardPage />} />
              <Route path="/challans/new" element={<ChallanEntryPage />} />
              <Route path="/challans/:id/edit" element={<ChallanEntryPage mode="edit-challan" />} />
              <Route path="/challans" element={<ChallanListPage />} />
              <Route path="/invoices" element={<Navigate to="/challans" replace />} />
              <Route path="/invoices/:id/edit" element={<ChallanEntryPage mode="edit-invoice" />} />
              <Route path="/parties" element={<PartyPage />} />
              <Route path="/items" element={<ItemPage />} />
              <Route path="/stock" element={<StockPage />} />
              <Route path="/ledger" element={<LedgerPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/print/:docType/:id" element={<PrintPreviewPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </KeyboardShortcuts>
        </HashRouter>
      </AuthProvider>
    </I18nProvider>
  );
};

export default App;
