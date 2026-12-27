import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, Printer, Trash2, Search } from 'lucide-react';
import { formatIndianPaise } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';

interface InvoiceRow {
  id: string;
  billNo: string;
  billDate: string;
  billTime: string;
  partyNameSnapshot: string;
  isGst: boolean;
  gstType: string;
  cgstTotalPaise: number;
  sgstTotalPaise: number;
  igstTotalPaise: number;
  netTotalPaise: number;
  status: 'CONFIRMED' | 'CANCELLED';
  challans: Array<{ id: string; billNo: string }>;
}

export const InvoiceListPage: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const load = async (q = search) => {
    const params = new URLSearchParams({ excludeCancelled: '1' });
    if (q) params.set('q', q);
    const data = await apiFetch<InvoiceRow[]>(`/invoices?${params.toString()}`);
    setInvoices(data);
  };

  useEffect(() => {
    load('');
  }, []);

  const handleDelete = async (inv: InvoiceRow) => {
    if (!isOwner) return;
    if (!window.confirm(`Delete Invoice ${inv.billNo}? Ledger and linked challans will be restored.`)) {
      return;
    }
    setError('');
    try {
      await apiFetch(`/invoices/${inv.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold text-zinc-900">{t.nav.invoices}</h1>
          <Link
            to="/challans"
            className="rounded-md bg-zinc-900 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
          >
            Convert Challans →
          </Link>
        </div>
      )}

      {error && (
        <div className="rounded bg-zinc-50 p-3 text-sm text-zinc-700">{error}</div>
      )}

      <div className="relative max-w-sm">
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
          className="w-full rounded-md border border-zinc-300 bg-white pl-9 pr-3 py-1.5 text-sm"
        />
      </div>

      <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
            <tr>
              <th className="px-3 py-2.5 text-left">Invoice No</th>
              <th className="px-3 py-2.5 text-left">{t.common.date}</th>
              <th className="px-3 py-2.5 text-left">{t.party.name}</th>
              <th className="px-3 py-2.5 text-left">Challans</th>
              <th className="px-3 py-2.5 text-right">GST</th>
              <th className="px-3 py-2.5 text-right">{t.common.amount}</th>
              <th className="px-4 py-2.5 text-right">{t.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {invoices.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-zinc-400">
                  {t.common.noData}
                </td>
              </tr>
            ) : (
              invoices.map((inv) => {
                const gstTotal =
                  inv.cgstTotalPaise + inv.sgstTotalPaise + inv.igstTotalPaise;
                return (
                <tr key={inv.id} tabIndex={0} data-shortcut-row className="hover:bg-zinc-50 focus:bg-zinc-50 focus:outline-none">
                    <td className="px-3 py-2.5 font-mono font-bold text-zinc-900">
                      {inv.billNo}
                    </td>
                    <td className="px-3 py-2.5 text-zinc-600">
                      {new Date(inv.billDate).toLocaleDateString('en-IN')}
                    </td>
                    <td className="px-3 py-2.5 font-medium">{inv.partyNameSnapshot}</td>
                    <td className="px-3 py-2.5 font-mono text-xs text-zinc-600">
                      {inv.challans.map((c) => c.billNo).join(', ') || '-'}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {formatIndianPaise(gstTotal, true)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-bold">
                      {formatIndianPaise(inv.netTotalPaise, true)}
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-1">
                      {inv.status === 'CONFIRMED' && (
                        <Link
                          to={`/invoices/${inv.id}/edit`}
                          className="inline-flex items-center gap-1 rounded bg-zinc-900 px-2 py-1 text-xs font-semibold text-white hover:bg-zinc-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {t.common.edit}
                        </Link>
                      )}
                      <Link
                        to={`/print/invoice/${inv.id}`}
                        data-shortcut-open
                        className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-200"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        {t.common.print}
                      </Link>
                      <button
                        onClick={() => handleDelete(inv)}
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
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
