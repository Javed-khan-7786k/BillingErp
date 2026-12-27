import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Search } from 'lucide-react';
import {
  formatIndianPaise,
  formatQtyMilli,
  paiseToRupeesStr,
  qtyToMilli,
  rupeesToPaise,
} from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { Modal } from '../components/Modal';

export interface ItemRow {
  id: string;
  name: string;
  hsnCode: string | null;
  unit: string;
  packSize: string;
  defaultRatePaise: number;
  mrpPaise: number;
  invRatePaise: number;
  gstPctBps: number;
  stockMilli: number;
  minStockMilli: number;
}

const emptyForm = {
  name: '',
  hsnCode: '',
  unit: 'PCS',
  packSize: '1',
  defaultRate: '0',
  mrp: '0',
  invRate: '0',
  gstPct: '0',
  stock: '0',
  minStock: '0',
};

export const ItemPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';
  const [items, setItems] = useState<ItemRow[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');

  const load = async (q = search) => {
    setLoading(true);
    try {
      const data = await apiFetch<ItemRow[]>(
        `/items${q ? `?q=${encodeURIComponent(q)}` : ''}`
      );
      setItems(data);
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

  const openEdit = (it: ItemRow) => {
    setEditingId(it.id);
    setForm({
      name: it.name,
      hsnCode: it.hsnCode || '',
      unit: it.unit,
      packSize: it.packSize,
      defaultRate: paiseToRupeesStr(it.defaultRatePaise),
      mrp: paiseToRupeesStr(it.mrpPaise),
      invRate: paiseToRupeesStr(it.invRatePaise),
      gstPct: String(it.gstPctBps / 100),
      stock: formatQtyMilli(it.stockMilli),
      minStock: formatQtyMilli(it.minStockMilli),
    });
    setError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const base = {
        name: form.name,
        hsnCode: form.hsnCode || null,
        unit: form.unit,
        packSize: form.packSize,
        defaultRatePaise: rupeesToPaise(form.defaultRate || '0'),
        mrpPaise: rupeesToPaise(form.mrp || '0'),
        invRatePaise: rupeesToPaise(form.invRate || '0'),
        gstPctBps: Math.round(Number(form.gstPct || 0) * 100),
        minStockMilli: qtyToMilli(form.minStock || '0'),
      };
      if (editingId) {
        await apiFetch(`/items/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(base),
        });
      } else {
        await apiFetch('/items', {
          method: 'POST',
          body: JSON.stringify({
            ...base,
            stockMilli: qtyToMilli(form.stock || '0'),
          }),
        });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    }
  };

  const handleDelete = async (it: ItemRow) => {
    if (!isOwner) return;
    if (!window.confirm(`Soft delete "${it.name}"?`)) return;
    setError('');
    try {
      await apiFetch(`/items/${it.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-zinc-900">{t.item.title}</h1>
        <button
          onClick={openAdd} data-shortcut-new
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
        >
          <Plus className="h-4 w-4" />
          {t.item.addItem}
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
              <th className="px-4 py-2.5 text-left">{t.item.name}</th>
              <th className="px-3 py-2.5 text-left">{t.item.hsn}</th>
              <th className="px-3 py-2.5 text-center">{t.item.packSize}</th>
              <th className="px-3 py-2.5 text-center">{t.item.unit}</th>
              <th className="px-3 py-2.5 text-right">{t.item.rate}</th>
              <th className="px-3 py-2.5 text-right">{t.item.mrp}</th>
              <th className="px-3 py-2.5 text-right">{t.item.gstPct}</th>
              <th className="px-3 py-2.5 text-right">{t.item.stock}</th>
              <th className="px-4 py-2.5 text-right">{t.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {loading ? (
              <tr>
                <td colSpan={9} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.loading}
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.noData}
                </td>
              </tr>
            ) : (
              items.map((it) => {
                const low = it.stockMilli <= it.minStockMilli;
                return (
                <tr key={it.id} tabIndex={0} data-shortcut-row className="hover:bg-zinc-50 focus:bg-zinc-50 focus:outline-none">
                    <td className="px-4 py-2.5 font-semibold text-zinc-900">
                      {it.name}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs">{it.hsnCode || '-'}</td>
                    <td className="px-3 py-2.5 text-center font-mono">{it.packSize}</td>
                    <td className="px-3 py-2.5 text-center">{it.unit}</td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {formatIndianPaise(it.defaultRatePaise, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {formatIndianPaise(it.mrpPaise, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {(it.gstPctBps / 100).toFixed(1)}%
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      <span
                        className={`rounded px-2 py-0.5 font-bold ${
                          low
                            ? 'bg-zinc-100 text-zinc-800'
                            : 'bg-zinc-50 text-zinc-700'
                        }`}
                      >
                        {formatQtyMilli(it.stockMilli)} {it.unit}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-1">
                      <button
                        onClick={() => openEdit(it)}
                      data-shortcut-open
                        className="rounded p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => handleDelete(it)}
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
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={modalOpen}
        title={editingId ? t.item.editItem : t.item.addItem}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-3">
          {error && (
            <div className="rounded bg-zinc-50 p-2 text-xs text-zinc-700">{error}</div>
          )}
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.item.name} *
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
                {t.item.hsn}
              </label>
              <input
                value={form.hsnCode}
                onChange={(e) => setForm({ ...form, hsnCode: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.packSize}
              </label>
              <input
                value={form.packSize}
                onChange={(e) => setForm({ ...form, packSize: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.unit}
              </label>
              <input
                required
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value.toUpperCase() })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.rate}
              </label>
              <input
                type="number"
                step="0.01"
                value={form.defaultRate}
                onChange={(e) => setForm({ ...form, defaultRate: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.mrp}
              </label>
              <input
                type="number"
                step="0.01"
                value={form.mrp}
                onChange={(e) => setForm({ ...form, mrp: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.invRate}
              </label>
              <input
                type="number"
                step="0.01"
                value={form.invRate}
                onChange={(e) => setForm({ ...form, invRate: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.gstPct}
              </label>
              <select
                value={form.gstPct}
                onChange={(e) => setForm({ ...form, gstPct: e.target.value })}
                className="w-full rounded border border-zinc-300 px-2 py-1.5 text-sm font-mono"
              >
                <option value="0">0%</option>
                <option value="5">5%</option>
                <option value="12">12%</option>
                <option value="18">18%</option>
                <option value="28">28%</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            {!editingId && (
              <div>
                <label className="block text-xs font-semibold text-zinc-600 mb-1">
                  Opening Stock
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={form.stock}
                  onKeyDown={(e) => {
                    if (['.', ',', '-', '+', 'e', 'E'].includes(e.key)) e.preventDefault();
                  }}
                  onChange={(e) => setForm({ ...form, stock: e.target.value.replace(/[^\d]/g, '') })}
                  className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.item.minStock}
              </label>
              <input
                type="number"
                step="1"
                min="0"
                value={form.minStock}
                onKeyDown={(e) => {
                  if (['.', ',', '-', '+', 'e', 'E'].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => setForm({ ...form, minStock: e.target.value.replace(/[^\d]/g, '') })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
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
