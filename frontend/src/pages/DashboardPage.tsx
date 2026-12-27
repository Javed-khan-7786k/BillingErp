import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FilePlus2, CalendarDays, WalletCards, PackageSearch,
  IndianRupee,
  AlertTriangle,
  Printer,
} from 'lucide-react';
import { formatIndianPaise, formatQtyMilli } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useI18n } from '../i18n';

interface DashboardData {
  todaySalesPaise: number;
  todayCount: number;
  monthSalesPaise: number;
  monthCount: number;
  totalReceivablePaise: number;
  totalPayablePaise: number;
  totalParties: number;
  totalItems: number;
  lowStockCount: number;
  lowStockItems: Array<{
    id: string;
    name: string;
    unit: string;
    stockMilli: number;
    minStockMilli: number;
  }>;
  recentChallans: Array<{
    id: string;
    billNo: string;
    billDate: string;
    partyNameSnapshot: string;
    netTotalPaise: number;
    status: string;
  }>;
}

export const DashboardPage: React.FC = () => {
  const { t } = useI18n();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<DashboardData>('/reports/dashboard')
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'));
  }, []);

  if (error) {
    return <div className="app-card border-zinc-200 bg-zinc-50 p-4 text-zinc-700">{error}</div>;
  }
  if (!data) {
    return <div className="app-card p-8 text-center text-zinc-500">{t.common.loading}</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="app-page-title">{t.dashboard.title}</h1></div>
        <Link
          to="/challans/new"
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-950 px-4 py-2.5 text-sm font-bold text-zinc-100 hover:bg-zinc-800 shadow-sm"
        >
          <FilePlus2 className="h-4 w-4" />
          {t.dashboard.quickChallan}
        </Link>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="app-card p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-500 uppercase tracking-wide">
            {t.dashboard.todaySales}
            <CalendarDays className="h-4 w-4 text-zinc-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-zinc-900">
            {formatIndianPaise(data.todaySalesPaise, true)}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {data.todayCount} {t.dashboard.bills}
          </div>
        </div>

        <div className="app-card p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-500 uppercase tracking-wide">
            {t.dashboard.monthSales}
            <IndianRupee className="h-4 w-4 text-zinc-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-zinc-900">
            {formatIndianPaise(data.monthSalesPaise, true)}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {data.monthCount} {t.dashboard.bills}
          </div>
        </div>

        <div className="app-card p-4">
          <div className="flex items-center justify-between text-xs font-semibold text-zinc-700 uppercase tracking-wide">
            <span>{t.dashboard.lowStock}</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-bold text-zinc-600">
            {data.lowStockCount}
          </div>
          <div className="mt-1 text-xs text-zinc-500">{t.dashboard.itemsAlert}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
        {/* Recent Challans */}
        <div className="xl:col-span-2 app-card overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-semibold text-zinc-800"><WalletCards className="h-4 w-4 text-zinc-600" />{t.dashboard.recentChallans}</h2>
            <Link to="/challans" className="text-xs font-semibold text-zinc-600 hover:underline">
              View All →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
                <tr>
                  <th className="px-4 py-2 text-left">Bill No</th>
                  <th className="px-4 py-2 text-left">{t.common.date}</th>
                  <th className="px-4 py-2 text-left">{t.party.name}</th>
                  <th className="px-4 py-2 text-right">{t.common.amount}</th>
                  <th className="px-4 py-2 text-right">{t.common.print}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {data.recentChallans.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-zinc-400">
                      {t.common.noData}
                    </td>
                  </tr>
                ) : (
                  data.recentChallans.map((ch) => (
                    <tr key={ch.id} className="hover:bg-zinc-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-zinc-900">
                        {ch.billNo}
                      </td>
                      <td className="px-4 py-2.5 text-zinc-600">
                        {new Date(ch.billDate).toLocaleDateString('en-IN')}
                      </td>
                      <td className="px-4 py-2.5 font-medium text-zinc-800">
                        {ch.partyNameSnapshot}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">
                        {formatIndianPaise(ch.netTotalPaise, true)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <Link
                          to={`/print/challan/${ch.id}`}
                          className="inline-flex items-center gap-1 rounded bg-zinc-100 px-2 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-200"
                        >
                          <Printer className="h-3.5 w-3.5" />
                          {t.common.preview}
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Low Stock Alerts */}
        <div className="app-card overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-semibold text-zinc-800"><PackageSearch className="h-4 w-4 text-zinc-600" />{t.dashboard.lowStock}</h2>
            <Link to="/stock" className="text-xs font-semibold text-zinc-600 hover:underline">
              Stock →
            </Link>
          </div>
          <div className="divide-y divide-zinc-100">
            {data.lowStockItems.length === 0 ? (
              <div className="p-6 text-center text-sm text-zinc-400">
                All stock levels healthy
              </div>
            ) : (
              data.lowStockItems.map((it) => (
                <div key={it.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-zinc-800">{it.name}</div>
                    <div className="text-xs text-zinc-500">
                      Min: {formatQtyMilli(it.minStockMilli)} {it.unit}
                    </div>
                  </div>
                  <span className="rounded bg-zinc-100 px-2 py-0.5 font-mono text-xs font-bold text-zinc-800">
                    {formatQtyMilli(it.stockMilli)} {it.unit}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
