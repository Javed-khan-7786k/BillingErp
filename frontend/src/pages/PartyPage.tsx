import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Search } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { Modal } from '../components/Modal';

interface PartyRow {
  id: string;
  name: string;
  gstin: string | null;
  dlNo: string | null;
  stateCode: string;
  address: string;
  phone: string;
}

const emptyForm = {
  name: '',
  gstin: '',
  dlNo: '',
  stateCode: '09',
  address: '',
  phone: '',
};

export const PartyPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';
  const [parties, setParties] = useState<PartyRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');

  const load = async (q = search) => {
    setLoading(true);
    try {
      const data = await apiFetch<PartyRow[]>(
        `/parties${q ? `?q=${encodeURIComponent(q)}` : ''}`
      );
      setParties(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load('');
  }, []);

  const openAdd = () => {
    setEditingId(null);
    setForm(emptyForm);
    setError('');
    setModalOpen(true);
  };

  const openEdit = (p: PartyRow) => {
    setEditingId(p.id);
    setForm({
      name: p.name,
      gstin: p.gstin || '',
      dlNo: p.dlNo || '',
      stateCode: p.stateCode,
      address: p.address,
      phone: p.phone,
    });
    setError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const payload = {
        name: form.name,
        gstin: form.gstin || null,
        dlNo: form.dlNo || null,
        stateCode: form.stateCode,
        address: form.address,
        phone: form.phone,
      };
      if (editingId) {
        await apiFetch(`/parties/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/parties', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleDelete = async (p: PartyRow) => {
    if (!isOwner) return;
    if (!window.confirm(`Soft delete "${p.name}"?`)) return;
    setError('');
    try {
      await apiFetch(`/parties/${p.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-zinc-900">{t.party.title}</h1>
        <button
          onClick={openAdd} data-shortcut-new
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
        >
          <Plus className="h-4 w-4" />
          {t.party.addParty}
        </button>
      </div>

      <div className="flex items-center gap-2 max-w-md">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
          <input
            type="text"
            data-shortcut-search
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              load(e.target.value);
            }}
            placeholder={t.common.search}
            className="w-full rounded-md border border-zinc-300 bg-white pl-9 pr-3 py-1.5 text-sm focus:border-zinc-500 focus:outline-none"
          />
        </div>
      </div>

      <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left">{t.party.name}</th>
              <th className="px-3 py-2.5 text-center">{t.party.stateCode}</th>
              <th className="px-3 py-2.5 text-left">{t.party.gstin}</th>
              <th className="px-3 py-2.5 text-left">{t.party.dlNo}</th>
              <th className="px-3 py-2.5 text-left">{t.party.phone}</th>
              <th className="px-4 py-2.5 text-right">{t.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.loading}
                </td>
              </tr>
            ) : parties.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.noData}
                </td>
              </tr>
            ) : (
              parties.map((p) => (
                <tr key={p.id} tabIndex={0} data-shortcut-row className="hover:bg-zinc-50 focus:bg-zinc-50 focus:outline-none">
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-zinc-900">{p.name}</div>
                    {p.address && (
                      <div className="text-xs text-zinc-500">{p.address}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono">{p.stateCode}</td>
                  <td className="px-3 py-2.5 font-mono text-xs">
                    {p.gstin || <span className="text-zinc-400">UNREGISTERED</span>}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-xs">{p.dlNo || '-'}</td>
                  <td className="px-3 py-2.5">{p.phone || '-'}</td>
                  <td className="px-4 py-2.5 text-right space-x-1">
                    <button
                      onClick={() => openEdit(p)}
                      data-shortcut-open
                      className="rounded p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleDelete(p)}
                      disabled={!isOwner}
                      title={isOwner ? t.common.delete : t.common.ownerOnly}
                      className={`rounded p-1.5 text-zinc-500 ${
                        isOwner ? 'hover:bg-zinc-50 hover:text-zinc-600' : 'opacity-40 cursor-not-allowed'
                      }`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={modalOpen}
        title={editingId ? t.party.editParty : t.party.addParty}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-3">
          {error && (
            <div className="rounded bg-zinc-50 p-2 text-xs text-zinc-700">{error}</div>
          )}
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.party.name} *
            </label>
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.party.stateCode} *
              </label>
              <input
                required
                maxLength={2}
                value={form.stateCode}
                onChange={(e) => setForm({ ...form, stateCode: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.party.gstin}
              </label>
              <input
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                placeholder="Optional (leave blank if unregistered)"
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.party.dlNo}
              </label>
              <input
                value={form.dlNo}
                onChange={(e) => setForm({ ...form, dlNo: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.party.phone}
              </label>
              <input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.party.address}
            </label>
            <input
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded border border-zinc-300 px-3 py-1.5 text-sm"
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              data-shortcut-save
              className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-zinc-800"
            >
              {t.common.save}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
