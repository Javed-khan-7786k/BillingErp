import React, { useEffect, useState } from 'react';
import { Download, HardDrive, KeyRound, Pencil, Plus, Save, UserPlus } from 'lucide-react';
import { ShopSettingsDTO, getFinancialYear } from '@balaji/shared';
import { apiFetch, apiFetchBlob } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';

interface UserRow {
  id: string;
  username: string;
  name: string;
  role: 'OWNER' | 'OPERATOR';
  isActive: boolean;
}

interface BackupRow {
  file: string;
  sizeBytes: number;
  createdAt: string;
}

interface SeriesRow {
  id: string;
  docType: string;
  financialYear: string;
  prefix: string;
  nextSeq: number;
}

interface AuditRow {
  id: string;
  username: string;
  entityType: string;
  entityId: string;
  action: string;
  createdAt: string;
}

export const SettingsPage: React.FC = () => {
  const { user, settings, changePassword, refreshSettings } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';

  const [form, setForm] = useState<ShopSettingsDTO | null>(settings);
  const [series, setSeries] = useState<SeriesRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [backupDir, setBackupDir] = useState<string | null>(null);
  const [dbEngine, setDbEngine] = useState<'sqlite' | 'mongodb'>('sqlite');
  const [runningBackup, setRunningBackup] = useState(false);
  const [pwdForm, setPwdForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [newUser, setNewUser] = useState({
    username: '',
    name: '',
    password: '',
    role: 'OPERATOR' as 'OWNER' | 'OPERATOR',
  });
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [togglingGst, setTogglingGst] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [seriesDraft, setSeriesDraft] = useState({
    financialYear: '',
    prefix: '',
    nextSeq: '1',
  });
  const [addingSeries, setAddingSeries] = useState(false);
  const [newSeries, setNewSeries] = useState({
    docType: 'CHALLAN' as 'CHALLAN' | 'INVOICE',
    financialYear: getFinancialYear(new Date()),
    prefix: 'A',
    nextSeq: '1',
  });

  const loadAll = async () => {
    const s = await apiFetch<ShopSettingsDTO>('/settings');
    setForm(s);
    const ser = await apiFetch<SeriesRow[]>('/settings/series');
    setSeries(ser);
    if (isOwner) {
      const [uList, aList, bRes] = await Promise.all([
        apiFetch<UserRow[]>('/auth/users'),
        apiFetch<AuditRow[]>('/audit-logs'),
        apiFetch<{ backupDir: string | null; backups: BackupRow[]; engine?: 'sqlite' | 'mongodb' }>('/backup/list'),
      ]);
      setUsers(uList);
      setLogs(aList);
      setBackups(bRes.backups);
      setBackupDir(bRes.backupDir);
      if (bRes.engine) setDbEngine(bRes.engine);
    }
  };

  useEffect(() => {
    loadAll();
  }, [isOwner]);

  const handleSaveShop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setMsg('');
    setErr('');
    try {
      await apiFetch('/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      await refreshSettings();
      setMsg('Shop settings saved');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to save');
    }
  };

  const handleToggleGst = async () => {
    if (!form || !isOwner || togglingGst) return;
    setMsg('');
    setErr('');
    setTogglingGst(true);
    const nextGst = !form.defaultIsGst;
    const nextForm = { ...form, defaultIsGst: nextGst };
    try {
      const saved = await apiFetch<ShopSettingsDTO>('/settings', {
        method: 'PUT',
        body: JSON.stringify(nextForm),
      });
      setForm(saved);
      await refreshSettings();
      setMsg(nextGst ? t.settings.gstEnabled : t.settings.gstDisabled);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to update GST setting');
    } finally {
      setTogglingGst(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    try {
      await apiFetch('/auth/users', {
        method: 'POST',
        body: JSON.stringify(newUser),
      });
      setNewUser({ username: '', name: '', password: '', role: 'OPERATOR' });
      await loadAll();
      setMsg('User created');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to create user');
    }
  };

  const handleToggleUser = async (
    target: UserRow,
    patch: Partial<{ role: 'OWNER' | 'OPERATOR'; isActive: boolean }>
  ) => {
    setMsg('');
    setErr('');
    try {
      await apiFetch(`/auth/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
      setMsg(`Updated user ${target.username}`);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to update user');
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    if (pwdForm.newPassword.length < 8) {
      setErr('New password must be at least 8 characters');
      return;
    }
    if (pwdForm.newPassword !== pwdForm.confirmPassword) {
      setErr('New password and confirmation do not match');
      return;
    }
    try {
      await changePassword(pwdForm.currentPassword, pwdForm.newPassword);
      setPwdForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setMsg('Password updated successfully');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to change password');
    }
  };

  const handleRunBackup = async () => {
    setMsg('');
    setErr('');
    setRunningBackup(true);
    try {
      const res = await apiFetch<{
        file: string;
        sizeBytes: number;
        copiedTo?: string;
        copyWarning?: string;
      }>('/backup/run', { method: 'POST' });
      await loadAll();
      setMsg(
        `Backup created: ${res.file}${res.copiedTo ? ` (copied to ${res.copiedTo})` : ''}${
          res.copyWarning ? ` — Warning: ${res.copyWarning}` : ''
        }`
      );
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Backup failed');
    } finally {
      setRunningBackup(false);
    }
  };

  const handleDownloadBackup = async (file: string) => {
    setErr('');
    try {
      const blob = await apiFetchBlob(`/backup/${encodeURIComponent(file)}/download`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Download failed');
    }
  };

  const handleSaveSeries = async (s: SeriesRow) => {
    if (!isOwner) return;
    setMsg('');
    setErr('');
    const seqNum = Number(seriesDraft.nextSeq);
    if (!Number.isInteger(seqNum) || seqNum < 1) {
      setErr('Next sequence must be a positive integer');
      return;
    }
    try {
      await apiFetch(`/settings/series/${s.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          docType: s.docType,
          financialYear: seriesDraft.financialYear.trim(),
          prefix: seriesDraft.prefix.trim(),
          nextSeq: seqNum,
        }),
      });
      setEditingSeriesId(null);
      await Promise.all([loadAll(), refreshSettings()]);
      setMsg('Bill series updated');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to update series');
    }
  };

  const handleAddSeries = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    setMsg('');
    setErr('');
    const seqNum = Number(newSeries.nextSeq);
    if (!Number.isInteger(seqNum) || seqNum < 1) {
      setErr('Next sequence must be a positive integer');
      return;
    }
    try {
      await apiFetch('/settings/series', {
        method: 'POST',
        body: JSON.stringify({
          docType: newSeries.docType,
          financialYear: newSeries.financialYear.trim(),
          prefix: newSeries.prefix.trim(),
          nextSeq: seqNum,
        }),
      });
      setAddingSeries(false);
      await Promise.all([loadAll(), refreshSettings()]);
      setMsg('Bill series added');
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Failed to add bill series');
    }
  };

  if (!form) return <div className="p-4 text-zinc-500">{t.common.loading}</div>;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-zinc-900">{t.settings.title}</h1>

      {msg && <div className="rounded bg-zinc-50 border border-zinc-200 p-3 text-sm text-zinc-700">{msg}</div>}
      {err && <div className="rounded bg-zinc-50 border border-zinc-200 p-3 text-sm text-zinc-700">{err}</div>}

      {/* Shop Profile */}
      <form
        onSubmit={handleSaveShop}
        className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-4"
      >
        <div className="flex items-center justify-between border-b pb-2">
          <h2 className="font-semibold text-zinc-800">{t.settings.shopProfile}</h2>
          {isOwner && (
            <button
              type="submit"
        data-shortcut-save
              className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-zinc-800"
            >
              <Save className="h-4 w-4" />
              {t.common.save}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.settings.shopName}
            </label>
            <input
              disabled={!isOwner}
              value={form.shopName}
              onChange={(e) => setForm({ ...form, shopName: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              State Code
            </label>
            <input
              disabled={!isOwner}
              maxLength={2}
              value={form.stateCode}
              onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.settings.jurisdiction}
            </label>
            <input
              disabled={!isOwner}
              value={form.jurisdiction}
              onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              GSTIN
            </label>
            <input
              disabled={!isOwner}
              value={form.gstin}
              onChange={(e) => setForm({ ...form, gstin: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              DL No.
            </label>
            <input
              disabled={!isOwner}
              value={form.dlNo}
              onChange={(e) => setForm({ ...form, dlNo: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              Phone
            </label>
            <input
              disabled={!isOwner}
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              Address Line 1
            </label>
            <input
              disabled={!isOwner}
              value={form.addressLine1}
              onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              City
            </label>
            <input
              disabled={!isOwner}
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.settings.challanPrefix}
              </label>
              <input
                disabled={!isOwner}
                value={form.challanPrefix}
                onChange={(e) => setForm({ ...form, challanPrefix: e.target.value })}
                className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.settings.invoicePrefix}
              </label>
              <input
                disabled={!isOwner}
                value={form.invoicePrefix}
                onChange={(e) => setForm({ ...form, invoicePrefix: e.target.value })}
                className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm font-mono"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-zinc-800">
              {t.settings.gstBilling}:
            </span>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
                form.defaultIsGst
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-zinc-200 text-zinc-700'
              }`}
            >
              {form.defaultIsGst ? t.settings.gstEnabled : t.settings.gstDisabled}
            </span>
          </div>
          <button
            type="button"
            onClick={handleToggleGst}
            disabled={!isOwner || togglingGst}
            title={isOwner ? undefined : t.common.ownerOnly}
            className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              form.defaultIsGst
                ? 'border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100'
                : 'bg-zinc-900 text-white hover:bg-zinc-800'
            }`}
          >
            {form.defaultIsGst ? t.settings.disableGst : t.settings.enableGst}
          </button>
        </div>
      </form>

      {/* Bill Series */}
      <div className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold text-zinc-800">Financial Year Bill Series</h2>
          {isOwner && (
            <button
              type="button"
              onClick={() => setAddingSeries((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2.5 py-1 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
            >
              <Plus className="h-3.5 w-3.5" />
              {addingSeries ? t.common.cancel : 'Add Year Series'}
            </button>
          )}
        </div>

        {addingSeries && isOwner && (
          <form onSubmit={handleAddSeries} className="grid grid-cols-1 sm:grid-cols-5 gap-2 rounded border border-zinc-200 bg-zinc-50 p-3">
            <select
              value={newSeries.docType}
              onChange={(e) =>
                setNewSeries({
                  ...newSeries,
                  docType: e.target.value as 'CHALLAN' | 'INVOICE',
                  prefix: e.target.value === 'INVOICE' ? form.invoicePrefix : form.challanPrefix,
                })
              }
              className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm"
            >
              <option value="CHALLAN">CHALLAN</option>
              <option value="INVOICE">INVOICE</option>
            </select>
            <input
              required
              placeholder="YYYY-YY (e.g. 2026-27)"
              value={newSeries.financialYear}
              onChange={(e) => setNewSeries({ ...newSeries, financialYear: e.target.value })}
              className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm font-mono"
            />
            <input
              required
              placeholder="Prefix (e.g. A)"
              value={newSeries.prefix}
              onChange={(e) => setNewSeries({ ...newSeries, prefix: e.target.value })}
              className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm font-mono"
            />
            <input
              required
              type="number"
              min={1}
              placeholder="Next Seq"
              value={newSeries.nextSeq}
              onChange={(e) => setNewSeries({ ...newSeries, nextSeq: e.target.value })}
              className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm font-mono"
            />
            <button
              type="submit"
              className="rounded bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800"
            >
              {t.common.save}
            </button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-3 py-2 text-left">Type</th>
                <th className="px-3 py-2 text-left">F.Y.</th>
                <th className="px-3 py-2 text-left">Prefix</th>
                <th className="px-3 py-2 text-right">Next Sequence</th>
                <th className="px-3 py-2 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {series.map((s) => {
                const isEditing = editingSeriesId === s.id;
                return (
                  <tr key={s.id}>
                    <td className="px-3 py-2 font-semibold">{s.docType}</td>
                    <td className="px-3 py-2 font-mono">
                      {isEditing ? (
                        <input
                          value={seriesDraft.financialYear}
                          onChange={(e) =>
                            setSeriesDraft({ ...seriesDraft, financialYear: e.target.value })
                          }
                          className="w-24 rounded border border-zinc-300 px-2 py-1 text-xs font-mono"
                        />
                      ) : (
                        s.financialYear
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono">
                      {isEditing ? (
                        <input
                          value={seriesDraft.prefix}
                          onChange={(e) =>
                            setSeriesDraft({ ...seriesDraft, prefix: e.target.value })
                          }
                          className="w-20 rounded border border-zinc-300 px-2 py-1 text-xs font-mono"
                        />
                      ) : (
                        s.prefix
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-bold">
                      {isEditing ? (
                        <input
                          type="number"
                          min={1}
                          value={seriesDraft.nextSeq}
                          onChange={(e) =>
                            setSeriesDraft({ ...seriesDraft, nextSeq: e.target.value })
                          }
                          className="w-28 rounded border border-zinc-300 px-2 py-1 text-right text-xs font-mono"
                        />
                      ) : (
                        <>
                          {s.prefix}
                          {String(s.nextSeq).padStart(6, '0')}
                        </>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right space-x-1">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleSaveSeries(s)}
                            className="rounded bg-zinc-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-zinc-800"
                          >
                            {t.common.save}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingSeriesId(null)}
                            className="rounded border border-zinc-300 px-2.5 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
                          >
                            {t.common.cancel}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={!isOwner}
                          title={isOwner ? t.common.edit : t.common.ownerOnly}
                          onClick={() => {
                            setEditingSeriesId(s.id);
                            setSeriesDraft({
                              financialYear: s.financialYear,
                              prefix: s.prefix,
                              nextSeq: String(s.nextSeq),
                            });
                          }}
                          className={`inline-flex items-center gap-1 rounded bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-700 ${
                            isOwner ? 'hover:bg-zinc-200' : 'opacity-40 cursor-not-allowed'
                          }`}
                        >
                          <Pencil className="h-3 w-3" />
                          {t.common.edit}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Change Password (All users) */}
      <form
        onSubmit={handleChangePassword}
        className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-3"
      >
        <div className="flex items-center justify-between border-b pb-2">
          <h2 className="font-semibold text-zinc-800 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-zinc-600" />
            {t.settings.changePassword}
          </h2>
          <button
            type="submit"
            className="rounded bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800"
          >
            {t.settings.changePassword}
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <input
            type="password"
            required
            placeholder={t.settings.currentPassword}
            value={pwdForm.currentPassword}
            onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            required
            minLength={8}
            placeholder={t.settings.newPassword}
            value={pwdForm.newPassword}
            onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm"
          />
          <input
            type="password"
            required
            minLength={8}
            placeholder={t.settings.confirmPassword}
            value={pwdForm.confirmPassword}
            onChange={(e) => setPwdForm({ ...pwdForm, confirmPassword: e.target.value })}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm"
          />
        </div>
      </form>

      {/* Database Backup (Owner only) */}
      {isOwner && (
        <div className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-2">
            <div>
              <h2 className="font-semibold text-zinc-800 flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-zinc-600" />
                {t.settings.backupTitle}
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                    dbEngine === 'mongodb'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-zinc-200 text-zinc-700'
                  }`}
                >
                  {dbEngine === 'mongodb' ? 'MongoDB (.json)' : 'SQLite (.db)'}
                </span>
              </h2>
              {backupDir && (
                <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                  Folder: {backupDir}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={handleRunBackup}
              disabled={runningBackup}
              className="rounded bg-zinc-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
            >
              {runningBackup ? t.common.loading : t.settings.runBackup}
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[240px]">
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.settings.backupCopyDir}
              </label>
              <input
                value={form.backupCopyDir || ''}
                onChange={(e) => setForm({ ...form, backupCopyDir: e.target.value })}
                placeholder="e.g. D:\BalajiBackups"
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <button
              type="button"
              onClick={handleSaveShop}
              className="rounded border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
            >
              {t.common.save}
            </button>
          </div>

          <div className="max-h-56 overflow-y-auto border rounded">
            <table className="w-full text-xs">
              <thead className="bg-zinc-50 uppercase text-zinc-500 border-b sticky top-0">
                <tr>
                  <th className="px-3 py-2 text-left">File</th>
                  <th className="px-3 py-2 text-left">Created</th>
                  <th className="px-3 py-2 text-right">Size</th>
                  <th className="px-3 py-2 text-right">{t.common.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {backups.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-3 py-4 text-center text-zinc-400">
                      {t.settings.noBackups}
                    </td>
                  </tr>
                ) : (
                  backups.map((b) => (
                    <tr key={b.file}>
                      <td className="px-3 py-1.5 font-mono font-semibold">{b.file}</td>
                      <td className="px-3 py-1.5 text-zinc-600">
                        {new Date(b.createdAt).toLocaleString('en-IN')}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono">
                        {(b.sizeBytes / 1024).toFixed(1)} KB
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDownloadBackup(b.file)}
                          className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-1 font-semibold text-zinc-800 hover:bg-zinc-200"
                        >
                          <Download className="h-3 w-3" />
                          {t.settings.backupDownload}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Users & Audit Log (Owner only) */}
      {isOwner && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-4">
            <h2 className="font-semibold text-zinc-800">{t.settings.users}</h2>
            <form onSubmit={handleCreateUser} className="grid grid-cols-2 gap-2">
              <input
                required
                minLength={3}
                placeholder="Username"
                value={newUser.username}
                onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
              <input
                required
                placeholder="Full Name"
                value={newUser.name}
                onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
                className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
              <input
                required
                minLength={8}
                type="password"
                placeholder="Password (min 8 chars)"
                value={newUser.password}
                onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm"
              />
              <div className="flex gap-2">
                <select
                  value={newUser.role}
                  onChange={(e) =>
                    setNewUser({
                      ...newUser,
                      role: e.target.value as 'OWNER' | 'OPERATOR',
                    })
                  }
                  className="flex-1 rounded border border-zinc-300 px-2 py-1.5 text-sm"
                >
                  <option value="OPERATOR">OPERATOR</option>
                  <option value="OWNER">OWNER</option>
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <UserPlus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
            </form>

            <table className="w-full text-sm">
              <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
                <tr>
                  <th className="px-3 py-2 text-left">Username</th>
                  <th className="px-3 py-2 text-left">Name</th>
                  <th className="px-3 py-2 text-left">Role</th>
                  <th className="px-3 py-2 text-right">Account</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-3 py-2 font-mono">{u.username}</td>
                    <td className="px-3 py-2">{u.name}</td>
                    <td className="px-3 py-2">
                      <select
                        value={u.role}
                        onChange={(e) =>
                          handleToggleUser(u, {
                            role: e.target.value as 'OWNER' | 'OPERATOR',
                          })
                        }
                        className="rounded border border-zinc-300 px-1.5 py-0.5 text-xs font-semibold"
                      >
                        <option value="OPERATOR">OPERATOR</option>
                        <option value="OWNER">OWNER</option>
                      </select>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleUser(u, { isActive: !u.isActive })}
                        className={`rounded px-2 py-0.5 text-xs font-semibold ${
                          u.isActive
                            ? 'bg-zinc-900 text-white'
                            : 'bg-zinc-200 text-zinc-600'
                        }`}
                      >
                        {u.isActive ? 'Active' : 'Disabled'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-lg bg-white p-5 border border-zinc-200 shadow-sm space-y-3">
            <h2 className="font-semibold text-zinc-800">{t.settings.auditLog}</h2>
            <div className="max-h-80 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-zinc-50 uppercase text-zinc-500 border-b sticky top-0">
                  <tr>
                    <th className="px-2 py-2 text-left">When</th>
                    <th className="px-2 py-2 text-left">User</th>
                    <th className="px-2 py-2 text-left">Entity</th>
                    <th className="px-2 py-2 text-left">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-2 py-1.5 text-zinc-500">
                        {new Date(l.createdAt).toLocaleString('en-IN')}
                      </td>
                      <td className="px-2 py-1.5 font-mono">{l.username}</td>
                      <td className="px-2 py-1.5">{l.entityType}</td>
                      <td className="px-2 py-1.5 font-semibold">{l.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
