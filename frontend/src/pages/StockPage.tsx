import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { formatQtyMilli } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { Modal } from '../components/Modal';

interface ItemSummary {
  id: string;
  name: string;
  unit: string;
  packSize: string;
  stockMilli: number;
}

interface StockEntry {
  id: string;
  txType: string;
  qtyDeltaMilli: number;
  balanceAfterMilli: number;
  refNo: string | null;
  remarks: string;
  createdAt: string;
  item: { id: string; name: string; unit: string; packSize: string };
}

export const StockPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';
  const [items, setItems] = useState<ItemSummary[]>([]);
  const [entries, setEntries] = useState<StockEntry[]>([]);
  const [filterItemId, setFilterItemId] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({
    itemId: '',
    mode: 'IN' as 'IN' | 'OUT' | 'ADJ_ADD' | 'ADJ_SUB',
    qty: '',
    remarks: '',
  });
  const [error, setError] = useState('');

  const load = async (itemId = filterItemId) => {
    const [iList, lList] = await Promise.all([
      apiFetch<ItemSummary[]>('/items'),
      apiFetch<StockEntry[]>(
        `/stock/ledger${itemId ? `?itemId=${encodeURIComponent(itemId)}` : ''}`
      ),
    ]);
    setItems(iList);
    setEntries(lList);
    if (!form.itemId && iList.length > 0) {
      setForm((f) => ({ ...f, itemId: iList[0].id }));
    }
  };

  useEffect(() => {
    load('');
  }, []);

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const txType =
        form.mode === 'IN' ? 'IN' : form.mode === 'OUT' ? 'OUT' : 'ADJUSTMENT';
      const sign = form.mode === 'ADJ_SUB' ? 'SUBTRACT' : 'ADD';
      await apiFetch('/stock/adjust', {
        method: 'POST',
        body: JSON.stringify({
          itemId: form.itemId,
          txType,
          sign,
          qty: form.qty,
          remarks: form.remarks || 'Stock entry',
        }),
      });
      setModalOpen(false);
      setForm((f) => ({ ...f, qty: '', remarks: '' }));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-zinc-900">{t.stock.title}</h1>
          {!isOwner && (
            <p className="text-xs text-zinc-500 mt-0.5">{t.common.ownerOnly}</p>
          )}
        </div>
        <button
          onClick={() => {
            if (!isOwner) return;
            setError('');
            setModalOpen(true);
          }}
          disabled={!isOwner}
          title={isOwner ? t.stock.adjustStock : t.common.ownerOnly}
          data-shortcut-new
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Plus className="h-4 w-4" />
          {t.stock.adjustStock}
        </button>
      </div>

      <div className="max-w-sm">
        <select
          value={filterItemId}
          onChange={(e) => {
            setFilterItemId(e.target.value);
            load(e.target.value);
          }}
          className="w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm"
        >
          <option value="">{t.common.all} Items</option>
          {items.map((it) => (
            <option key={it.id} value={it.id}>
              {it.name} (Stock: {formatQtyMilli(it.stockMilli)} {it.unit})
            </option>
          ))}
        </select>
      </div>

      <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left">{t.common.date}</th>
              <th className="px-3 py-2.5 text-left">{t.item.name}</th>
              <th className="px-3 py-2.5 text-left">{t.stock.txType}</th>
              <th className="px-3 py-2.5 text-left">Ref</th>
              <th className="px-3 py-2.5 text-left">{t.common.remarks}</th>
              <th className="px-3 py-2.5 text-right">{t.stock.delta}</th>
              <th className="px-4 py-2.5 text-right">{t.stock.balanceAfter}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.noData}
                </td>
              </tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id} className="hover:bg-zinc-50">
                  <td className="px-4 py-2 text-zinc-600 text-xs">
                    {new Date(e.createdAt).toLocaleString('en-IN')}
                  </td>
                  <td className="px-3 py-2 font-semibold">{e.item.name}</td>
                  <td className="px-3 py-2 font-mono text-xs">{e.txType}</td>
                  <td className="px-3 py-2 font-mono text-xs">{e.refNo || '-'}</td>
                  <td className="px-3 py-2 text-zinc-600">{e.remarks}</td>
                  <td
                    className={`px-3 py-2 text-right font-mono font-bold ${
                      e.qtyDeltaMilli >= 0 ? 'text-zinc-700' : 'text-zinc-700'
                    }`}
                  >
                    {e.qtyDeltaMilli >= 0 ? '+' : '-'}
                    {formatQtyMilli(Math.abs(e.qtyDeltaMilli))} {e.item.unit}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-bold">
                    {formatQtyMilli(e.balanceAfterMilli)} {e.item.unit}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={modalOpen}
        title={t.stock.adjustStock}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleAdjust} className="space-y-3">
          {error && <div className="rounded bg-zinc-50 p-2 text-xs text-zinc-700">{error}</div>}
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.item.name}
            </label>
            <select
              value={form.itemId}
              onChange={(e) => setForm({ ...form, itemId: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            >
              {items.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.name} ({formatQtyMilli(it.stockMilli)} {it.unit})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.stock.txType}
              </label>
              <select
                value={form.mode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    mode: e.target.value as 'IN' | 'OUT' | 'ADJ_ADD' | 'ADJ_SUB',
                  })
                }
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
              >
                <option value="IN">{t.stock.stockIn}</option>
                <option value="OUT">{t.stock.stockOut}</option>
                <option value="ADJ_ADD">{t.stock.adjustmentAdd}</option>
                <option value="ADJ_SUB">{t.stock.adjustmentSub}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.stock.qty} *
              </label>
              <input
                type="number"
                step="1"
                min="1"
                required
                value={form.qty}
                onKeyDown={(e) => {
                  if (['.', ',', '-', '+', 'e', 'E'].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => setForm({ ...form, qty: e.target.value.replace(/[^\d]/g, '') })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono font-bold"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.common.remarks}
            </label>
            <input
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
              placeholder="Purchase bill no / Damage / Audit"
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
              className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-semibold text-white"
            >
              {t.common.save}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
