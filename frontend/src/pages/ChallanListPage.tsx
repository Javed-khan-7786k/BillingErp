import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FilePlus2, Pencil, Printer, Trash2, Search } from 'lucide-react';
import { formatIndianPaise } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';

interface ChallanRow {
  id: string;
  billNo: string;
  billDate: string;
  billTime: string;
  partyId: string;
  partyNameSnapshot: string;
  isGst: boolean;
  netTotalPaise: number;
  status: 'CONFIRMED' | 'INVOICED' | 'CANCELLED';
  items: Array<{ id: string }>;
}

interface PartyOption {
  id: string;
  name: string;
}

export const ChallanListPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';

  const [challans, setChallans] = useState<ChallanRow[]>([]);
  const [parties, setParties] = useState<PartyOption[]>([]);
  const [search, setSearch] = useState('');
  const [partyId, setPartyId] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [error, setError] = useState('');

  const load = async (filters?: {
    q?: string;
    partyId?: string;
    from?: string;
    to?: string;
  }) => {
    const q = filters?.q !== undefined ? filters.q : search;
    const pId = filters?.partyId !== undefined ? filters.partyId : partyId;
    const from = filters?.from !== undefined ? filters.from : fromDate;
    const to = filters?.to !== undefined ? filters.to : toDate;

    const params = new URLSearchParams({ excludeCancelled: '1' });
    if (q) params.set('q', q);
    if (pId) params.set('partyId', pId);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const data = await apiFetch<ChallanRow[]>(`/challans?${params.toString()}`);
    setChallans(data);
  };

  useEffect(() => {
    apiFetch<PartyOption[]>('/parties')
      .then(setParties)
      .catch(() => {});
    load({ q: '', partyId: '', from: '', to: '' });
  }, []);

  const handleDelete = async (ch: ChallanRow) => {
    if (!isOwner) return;
    if (!window.confirm(`Delete Challan ${ch.billNo}? Stock and ledger will be reversed.`)) {
      return;
    }
    setError('');
    try {
      await apiFetch(`/challans/${ch.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-zinc-900">{t.challan.listTitle}</h1>
        <Link
          to="/challans/new"
          data-shortcut-new
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
        >
          <FilePlus2 className="h-4 w-4" />
          {t.nav.challanEntry}
        </Link>
      </div>

      {error && (
        <div className="rounded bg-zinc-50 border border-zinc-200 px-3 py-2 text-sm text-zinc-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <label className="block text-[11px] font-semibold text-zinc-500 mb-1">
            {t.common.search}
          </label>
          <div className="relative">
            <Search className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
            <input
              type="text"
              data-shortcut-search
              value={search}
              onChange={(e) => {
                const val = e.target.value;
                setSearch(val);
                load({ q: val });
              }}
              placeholder={t.common.search}
              className="w-full rounded-md border border-zinc-300 bg-white pl-9 pr-3 py-1.5 text-sm"
            />
          </div>
        </div>

        <div className="min-w-[200px]">
          <label className="block text-[11px] font-semibold text-zinc-500 mb-1">
            {t.party.name}
          </label>
          <select
            aria-label={t.party.name}
            value={partyId}
            onChange={(e) => {
              const val = e.target.value;
              setPartyId(val);
              load({ partyId: val });
            }}
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm"
          >
            <option value="">{t.common.all}</option>
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-zinc-500 mb-1">
            {t.common.from}
          </label>
          <input
            type="date"
            aria-label={t.common.from}
            value={fromDate}
            onChange={(e) => {
              const val = e.target.value;
              setFromDate(val);
              load({ from: val });
            }}
            className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm font-mono"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-zinc-500 mb-1">
            {t.common.to}
          </label>
          <input
            type="date"
            aria-label={t.common.to}
            value={toDate}
            onChange={(e) => {
              const val = e.target.value;
              setToDate(val);
              load({ to: val });
            }}
            className="rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 text-sm font-mono"
          />
        </div>

        {(search || partyId || fromDate || toDate) && (
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setPartyId('');
              setFromDate('');
              setToDate('');
              load({ q: '', partyId: '', from: '', to: '' });
            }}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-semibold text-zinc-700 hover:bg-zinc-100"
          >
            {t.common.reset}
          </button>
        )}
      </div>

      <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left">Bill No</th>
              <th className="px-3 py-2.5 text-left">{t.common.date}</th>
              <th className="px-3 py-2.5 text-left">{t.party.name}</th>
              <th className="px-3 py-2.5 text-center">GST</th>
              <th className="px-3 py-2.5 text-center">Items</th>
              <th className="px-3 py-2.5 text-right">{t.common.amount}</th>
              <th className="px-4 py-2.5 text-right">{t.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {challans.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.noData}
                </td>
              </tr>
            ) : (
              challans.map((ch) => (
                <tr
                  key={ch.id}
                  tabIndex={0}
                  data-shortcut-row
                  className="hover:bg-zinc-50 focus:bg-zinc-50 focus:outline-none"
                >
                  <td className="px-4 py-2.5 font-mono font-bold text-zinc-900">
                    {ch.billNo}
                  </td>
                  <td className="px-3 py-2.5 text-zinc-600">
                    {new Date(ch.billDate).toLocaleDateString('en-IN')} {ch.billTime}
                  </td>
                  <td className="px-3 py-2.5 font-medium">{ch.partyNameSnapshot}</td>
                  <td className="px-3 py-2.5 text-center text-xs">
                    {ch.isGst ? (
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700 font-semibold">
                        GST
                      </span>
                    ) : (
                      <span className="text-zinc-400">Non-GST</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono">
                    {ch.items.length}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono font-bold">
                    {formatIndianPaise(ch.netTotalPaise, true)}
                  </td>
                  <td className="px-4 py-2.5 text-right space-x-1">
                    <Link
                      to={`/challans/${ch.id}/edit`}
                      className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-1 text-xs font-semibold text-white hover:bg-zinc-800"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {t.common.edit}
                    </Link>
                    <Link
                      to={`/print/challan/${ch.id}`}
                      data-shortcut-open
                      className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-200"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      {t.common.print}
                    </Link>
                    <button
                      onClick={() => handleDelete(ch)}
                      disabled={!isOwner}
                      title={isOwner ? t.common.delete : t.common.ownerOnly}
                      className={`inline-flex items-center gap-1 rounded bg-zinc-50 px-2 py-1 text-xs font-semibold text-zinc-700 ${
                        isOwner ? 'hover:bg-zinc-100 hover:text-red-600' : 'opacity-40 cursor-not-allowed'
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
