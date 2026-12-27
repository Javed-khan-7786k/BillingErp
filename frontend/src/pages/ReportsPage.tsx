import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { formatIndianPaise, formatQtyMilli, paiseToRupeesStr } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useI18n } from '../i18n';

type ReportTab = 'sales' | 'party' | 'item' | 'stock' | 'gst';

export const ReportsPage: React.FC = () => {
  const { t } = useI18n();
  const [tab, setTab] = useState<ReportTab>('sales');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [docType, setDocType] = useState<'CHALLAN' | 'INVOICE'>('CHALLAN');
  const [data, setData] = useState<unknown>(null);

  const load = async () => {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (tab === 'sales') params.set('docType', docType);

    const endpoint =
      tab === 'sales'
        ? '/reports/sales'
        : tab === 'party'
          ? '/reports/party-wise'
          : tab === 'item'
            ? '/reports/item-wise'
            : tab === 'stock'
              ? '/reports/stock'
              : '/reports/gst-summary';

    const res = await apiFetch<unknown>(`${endpoint}?${params.toString()}`);
    setData(res);
  };

  useEffect(() => {
    load();
  }, [tab, docType]);

  const exportCsv = () => {
    let csv = '';
    if (tab === 'sales' && data && typeof data === 'object' && 'rows' in data) {
      const rows = (data as { rows: Array<Record<string, unknown>> }).rows.filter(
        (r) => r.status !== 'CANCELLED'
      );
      csv = 'Bill No,Date,Party,Sub Total,Discount,CGST,SGST,IGST,Round Off,Net Total\n';
      for (const r of rows) {
        csv += `"${r.billNo}","${String(r.billDate).slice(0, 10)}","${r.partyNameSnapshot}",${paiseToRupeesStr(Number(r.subTotalPaise))},${paiseToRupeesStr(Number(r.totalDiscountPaise))},${paiseToRupeesStr(Number(r.cgstTotalPaise))},${paiseToRupeesStr(Number(r.sgstTotalPaise))},${paiseToRupeesStr(Number(r.igstTotalPaise))},${paiseToRupeesStr(Number(r.roundOffPaise))},${paiseToRupeesStr(Number(r.netTotalPaise))}\n`;
      }
    } else if (tab === 'party' && Array.isArray(data)) {
      csv = 'Party,State,GSTIN,Bills,Billed Amount,Outstanding\n';
      for (const r of data as Array<Record<string, unknown>>) {
        csv += `"${r.name}","${r.stateCode}","${r.gstin || ''}",${r.billCount},${paiseToRupeesStr(Number(r.billedPaise))},${paiseToRupeesStr(Number(r.outstandingPaise))}\n`;
      }
    } else if (tab === 'item' && Array.isArray(data)) {
      csv = 'Particulars,Pack,Qty,Gross Amount,Discount,Taxable Amount\n';
      for (const r of data as Array<Record<string, unknown>>) {
        csv += `"${r.particulars}","${r.pack}",${formatQtyMilli(Number(r.qtyMilli))},${paiseToRupeesStr(Number(r.grossAmountPaise))},${paiseToRupeesStr(Number(r.discAmountPaise))},${paiseToRupeesStr(Number(r.taxableAmountPaise))}\n`;
      }
    } else if (tab === 'stock' && Array.isArray(data)) {
      csv = 'Item,HSN,Pack,Unit,Stock,Rate,Valuation\n';
      for (const r of data as Array<Record<string, unknown>>) {
        csv += `"${r.name}","${r.hsnCode || ''}","${r.packSize}","${r.unit}",${formatQtyMilli(Number(r.stockMilli))},${paiseToRupeesStr(Number(r.defaultRatePaise))},${paiseToRupeesStr(Number(r.valuationPaise))}\n`;
      }
    } else if (tab === 'gst' && Array.isArray(data)) {
      csv = 'GST %,Taxable,CGST,SGST,IGST,Total Tax\n';
      for (const r of data as Array<Record<string, unknown>>) {
        csv += `${(Number(r.gstPctBps) / 100).toFixed(2)}%,${paiseToRupeesStr(Number(r.taxablePaise))},${paiseToRupeesStr(Number(r.cgstPaise))},${paiseToRupeesStr(Number(r.sgstPaise))},${paiseToRupeesStr(Number(r.igstPaise))},${paiseToRupeesStr(Number(r.totalTaxPaise))}\n`;
      }
    }

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `report-${tab}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-zinc-900">{t.reports.title}</h1>
        <button
          onClick={exportCsv}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm font-semibold text-zinc-800 hover:bg-zinc-100"
        >
          <Download className="h-4 w-4" />
          {t.common.exportCsv}
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-zinc-200 pb-2">
        {(
          [
            { k: 'sales', label: t.reports.sales },
            { k: 'party', label: t.reports.partyWise },
            { k: 'item', label: t.reports.itemWise },
            { k: 'stock', label: t.reports.stockReport },
            { k: 'gst', label: t.reports.gstSummary },
          ] as Array<{ k: ReportTab; label: string }>
        ).map((item) => (
          <button
            key={item.k}
            onClick={() => {
              setData(null);
              setTab(item.k);
            }}
            className={`rounded-md px-3.5 py-1.5 text-sm font-semibold ${
              tab === item.k
                ? 'bg-zinc-900 text-white'
                : 'bg-white border border-zinc-200 text-zinc-700 hover:bg-zinc-50'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Date Filter */}
      {tab !== 'stock' && (
        <div className="flex flex-wrap items-end gap-3 rounded-lg bg-white p-3 border border-zinc-200">
          {tab === 'sales' && (
            <div>
              <label className="block text-xs font-semibold text-zinc-500 mb-1">
                Document
              </label>
              <select
                value={docType}
                onChange={(e) => setDocType(e.target.value as 'CHALLAN' | 'INVOICE')}
                className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm"
              >
                <option value="CHALLAN">Challans</option>
                <option value="INVOICE">Invoices</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-zinc-500 mb-1">
              {t.common.from}
            </label>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-500 mb-1">
              {t.common.to}
            </label>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="rounded border border-zinc-300 px-2.5 py-1.5 text-sm font-mono"
            />
          </div>
          <button
            onClick={load}
            className="rounded bg-zinc-500 px-3.5 py-1.5 text-sm font-bold text-zinc-950 hover:bg-zinc-400"
          >
            {t.common.filter}
          </button>
          <button
            onClick={() => {
              setFrom('');
              setTo('');
              setTimeout(load, 0);
            }}
            className="rounded border border-zinc-300 px-3 py-1.5 text-sm text-zinc-600"
          >
            {t.common.reset}
          </button>
        </div>
      )}

      {/* Report Tables */}
      {tab === 'sales' &&
      data !== null &&
      typeof data === 'object' &&
      'summary' in data ? (
        <SalesTable data={data as SalesReportResponse} />
      ) : null}

      {tab === 'party' && Array.isArray(data) && (
        <div className="rounded-lg bg-white border border-zinc-200 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-4 py-2.5 text-left">Party</th>
                <th className="px-3 py-2.5 text-center">State</th>
                <th className="px-3 py-2.5 text-left">GSTIN</th>
                <th className="px-3 py-2.5 text-right">Bills</th>
                <th className="px-3 py-2.5 text-right">Total Billed</th>
                <th className="px-4 py-2.5 text-right">Outstanding</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data as Array<Record<string, unknown>>).map((r) => (
                <tr key={String(r.partyId)}>
                  <td className="px-4 py-2 font-semibold">{String(r.name)}</td>
                  <td className="px-3 py-2 text-center font-mono">{String(r.stateCode)}</td>
                  <td className="px-3 py-2 font-mono text-xs">{String(r.gstin || '-')}</td>
                  <td className="px-3 py-2 text-right font-mono">{Number(r.billCount)}</td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatIndianPaise(Number(r.billedPaise), true)}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-bold">
                    {formatIndianPaise(Number(r.outstandingPaise), true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'item' && Array.isArray(data) && (
        <div className="rounded-lg bg-white border border-zinc-200 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-4 py-2.5 text-left">Particulars</th>
                <th className="px-3 py-2.5 text-center">Pack</th>
                <th className="px-3 py-2.5 text-right">Qty Sold</th>
                <th className="px-3 py-2.5 text-right">Gross Amount</th>
                <th className="px-3 py-2.5 text-right">Discount</th>
                <th className="px-4 py-2.5 text-right">Net Taxable</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data as Array<Record<string, unknown>>).map((r, i) => (
                <tr key={i}>
                  <td className="px-4 py-2 font-semibold">{String(r.particulars)}</td>
                  <td className="px-3 py-2 text-center font-mono">{String(r.pack || '-')}</td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatQtyMilli(Number(r.qtyMilli))}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatIndianPaise(Number(r.grossAmountPaise), true)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatIndianPaise(Number(r.discAmountPaise), true)}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-bold">
                    {formatIndianPaise(Number(r.taxableAmountPaise), true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'stock' && Array.isArray(data) && (
        <div className="rounded-lg bg-white border border-zinc-200 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-4 py-2.5 text-left">Item</th>
                <th className="px-3 py-2.5 text-left">HSN</th>
                <th className="px-3 py-2.5 text-center">Pack</th>
                <th className="px-3 py-2.5 text-right">Stock</th>
                <th className="px-3 py-2.5 text-right">Rate</th>
                <th className="px-4 py-2.5 text-right">Stock Valuation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data as Array<Record<string, unknown>>).map((r) => (
                <tr key={String(r.id)}>
                  <td className="px-4 py-2 font-semibold">{String(r.name)}</td>
                  <td className="px-3 py-2 font-mono text-xs">{String(r.hsnCode || '-')}</td>
                  <td className="px-3 py-2 text-center font-mono">{String(r.packSize)}</td>
                  <td className="px-3 py-2 text-right font-mono font-bold">
                    {formatQtyMilli(Number(r.stockMilli))} {String(r.unit)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {formatIndianPaise(Number(r.defaultRatePaise), true)}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-bold">
                    {formatIndianPaise(Number(r.valuationPaise), true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'gst' && Array.isArray(data) && (
        <div className="rounded-lg bg-white border border-zinc-200 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-4 py-2.5 text-left">GST Slab</th>
                <th className="px-3 py-2.5 text-right">Taxable Value</th>
                <th className="px-3 py-2.5 text-right">CGST</th>
                <th className="px-3 py-2.5 text-right">SGST</th>
                <th className="px-3 py-2.5 text-right">IGST</th>
                <th className="px-4 py-2.5 text-right">Total GST</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(data as Array<Record<string, unknown>>).length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-zinc-400">
                    No GST transactions in selected range
                  </td>
                </tr>
              ) : (
                (data as Array<Record<string, unknown>>).map((r) => (
                  <tr key={Number(r.gstPctBps)}>
                    <td className="px-4 py-2 font-mono font-bold">
                      {(Number(r.gstPctBps) / 100).toFixed(2)}%
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {formatIndianPaise(Number(r.taxablePaise), true)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {formatIndianPaise(Number(r.cgstPaise), true)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {formatIndianPaise(Number(r.sgstPaise), true)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono">
                      {formatIndianPaise(Number(r.igstPaise), true)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold">
                      {formatIndianPaise(Number(r.totalTaxPaise), true)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

interface SalesReportResponse {
  summary: {
    count: number;
    subTotalPaise: number;
    discountPaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    netTotalPaise: number;
  };
  rows: Array<{
    id: string;
    billNo: string;
    billDate: string;
    partyNameSnapshot: string;
    status: string;
    subTotalPaise: number;
    totalDiscountPaise: number;
    cgstTotalPaise: number;
    sgstTotalPaise: number;
    igstTotalPaise: number;
    netTotalPaise: number;
  }>;
}

const SalesTable: React.FC<{ data: SalesReportResponse }> = ({ data }) => (
  <div className="space-y-3">
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <div className="rounded bg-white p-3 border border-zinc-200">
        <div className="text-xs text-zinc-500">Active Bills</div>
        <div className="text-lg font-bold font-mono">{data.summary.count}</div>
      </div>
      <div className="rounded bg-white p-3 border border-zinc-200">
        <div className="text-xs text-zinc-500">Sub Total</div>
        <div className="text-lg font-bold font-mono">
          {formatIndianPaise(data.summary.subTotalPaise, true)}
        </div>
      </div>
      <div className="rounded bg-white p-3 border border-zinc-200">
        <div className="text-xs text-zinc-500">Total GST</div>
        <div className="text-lg font-bold font-mono">
          {formatIndianPaise(
            data.summary.cgstPaise + data.summary.sgstPaise + data.summary.igstPaise,
            true
          )}
        </div>
      </div>
      <div className="rounded bg-white p-3 border border-zinc-200">
        <div className="text-xs text-zinc-500">Net Total</div>
        <div className="text-lg font-bold font-mono text-zinc-700">
          {formatIndianPaise(data.summary.netTotalPaise, true)}
        </div>
      </div>
    </div>

    <div className="rounded-lg bg-white border border-zinc-200 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
          <tr>
            <th className="px-4 py-2.5 text-left">Bill No</th>
            <th className="px-3 py-2.5 text-left">Date</th>
            <th className="px-3 py-2.5 text-left">Party</th>
            <th className="px-3 py-2.5 text-right">Sub Total</th>
            <th className="px-3 py-2.5 text-right">GST</th>
            <th className="px-4 py-2.5 text-right">Net Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {data.rows
            .filter((r) => r.status !== 'CANCELLED')
            .map((r) => (
            <tr key={r.id}>
              <td className="px-4 py-2 font-mono font-bold">{r.billNo}</td>
              <td className="px-3 py-2">
                {new Date(r.billDate).toLocaleDateString('en-IN')}
              </td>
              <td className="px-3 py-2 font-medium">{r.partyNameSnapshot}</td>
              <td className="px-3 py-2 text-right font-mono">
                {formatIndianPaise(r.subTotalPaise, true)}
              </td>
              <td className="px-3 py-2 text-right font-mono">
                {formatIndianPaise(
                  r.cgstTotalPaise + r.sgstTotalPaise + r.igstTotalPaise,
                  true
                )}
              </td>
              <td className="px-4 py-2 text-right font-mono font-bold">
                {formatIndianPaise(r.netTotalPaise, true)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);
