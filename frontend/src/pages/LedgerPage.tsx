import React, { useEffect, useRef, useState } from 'react';
import { Plus, XCircle } from 'lucide-react';
import { formatIndianPaise, rupeesToPaise } from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { Modal } from '../components/Modal';

interface PartySummary {
  id: string;
  name: string;
  stateCode: string;
  currentBalancePaise: number;
}

interface LedgerResponse {
  party: { id: string; name: string; phone: string; gstin: string | null };
  openingPaise: number;
  closingPaise: number;
  entries: Array<{
    id: string;
    txDate: string;
    txType: string;
    refNo: string | null;
    remarks: string;
    debitPaise: number;
    creditPaise: number;
    runningBalancePaise: number;
  }>;
}

interface PaymentRow {
  id: string;
  voucherNo: string;
  paymentDate: string;
  direction: string;
  mode: string;
  amountPaise: number;
  referenceNo: string;
  remarks: string;
  status: string;
  party: { id: string; name: string };
}

export const LedgerPage: React.FC = () => {
  const { user } = useAuth();
  const { t } = useI18n();
  const isOwner = user?.role === 'OWNER';
  const [parties, setParties] = useState<PartySummary[]>([]);
  const [partyId, setPartyId] = useState('');
  const [ledger, setLedger] = useState<LedgerResponse | null>(null);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [savingPayment, setSavingPayment] = useState(false);
  const payKeyRef = useRef<string | null>(null);

  const [payForm, setPayForm] = useState({
    partyId: '',
    paymentDate: new Date().toISOString().slice(0, 10),
    direction: 'RECEIPT' as 'RECEIPT' | 'PAYMENT',
    mode: 'CASH' as 'CASH' | 'BANK' | 'UPI' | 'CHEQUE',
    amount: '',
    referenceNo: '',
    remarks: '',
  });
  const [error, setError] = useState('');

  const loadParties = async () => {
    const data = await apiFetch<PartySummary[]>('/parties');
    setParties(data);
    if (!partyId && data.length > 0) setPartyId(data[0].id);
  };

  const loadLedgerAndPayments = async (pid: string) => {
    if (!pid) return;
    const [lData, pData] = await Promise.all([
      apiFetch<LedgerResponse>(`/parties/${pid}/ledger`),
      apiFetch<PaymentRow[]>(`/payments?partyId=${pid}`),
    ]);
    setLedger(lData);
    setPayments(pData);
  };

  useEffect(() => {
    loadParties();
  }, []);

  useEffect(() => {
    if (partyId) loadLedgerAndPayments(partyId);
  }, [partyId]);

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPayment) return;
    setError('');
    if (!payKeyRef.current) {
      payKeyRef.current = crypto.randomUUID();
    }
    setSavingPayment(true);
    try {
      const targetParty = payForm.partyId || partyId;
      await apiFetch('/payments', {
        method: 'POST',
        headers: { 'Idempotency-Key': payKeyRef.current },
        body: JSON.stringify({
          partyId: targetParty,
          paymentDate: payForm.paymentDate,
          direction: payForm.direction,
          mode: payForm.mode,
          amountPaise: rupeesToPaise(payForm.amount),
          referenceNo: payForm.referenceNo,
          remarks: payForm.remarks,
        }),
      });
      payKeyRef.current = null;
      setModalOpen(false);
      setPayForm((f) => ({ ...f, amount: '', referenceNo: '', remarks: '' }));
      await loadParties();
      await loadLedgerAndPayments(partyId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setSavingPayment(false);
    }
  };

  const handleCancelPayment = async (id: string) => {
    if (!isOwner) return;
    if (!window.confirm('Cancel this voucher and reverse ledger entry?')) return;
    setError('');
    try {
      await apiFetch(`/payments/${id}/cancel`, { method: 'POST' });
      await loadParties();
      await loadLedgerAndPayments(partyId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const formatBal = (paise: number) =>
    `${formatIndianPaise(Math.abs(paise), true)} ${paise > 0 ? 'Dr' : paise < 0 ? 'Cr' : ''}`;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-zinc-900">{t.ledger.title}</h1>
        <button
          onClick={() => {
            payKeyRef.current = null;
            setPayForm((f) => ({ ...f, partyId }));
            setError('');
            setModalOpen(true);
          }}
          data-shortcut-new
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-zinc-500"
        >
          <Plus className="h-4 w-4" />
          {t.ledger.recordEntry}
        </button>
      </div>

      {/* Party Selector + Summary */}
      <div className="rounded-lg bg-white p-4 border border-zinc-200 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-[280px] flex-1 max-w-md">
          <label className="block text-xs font-semibold text-zinc-600 mb-1">
            {t.ledger.selectParty}
          </label>
          <select
            value={partyId}
            onChange={(e) => setPartyId(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-semibold"
          >
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {formatBal(p.currentBalancePaise)}
              </option>
            ))}
          </select>
        </div>

        {ledger && (
          <div className="flex gap-6 text-right">
            <div>
              <div className="text-xs text-zinc-500">{t.ledger.openingBal}</div>
              <div className="font-mono font-bold text-zinc-800">
                {formatBal(ledger.openingPaise)}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">{t.ledger.closingBal}</div>
              <div
                className={`font-mono text-lg font-extrabold ${
                  ledger.closingPaise > 0 ? 'text-zinc-700' : 'text-zinc-700'
                }`}
              >
                {formatBal(ledger.closingPaise)}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Ledger Table */}
      <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
            <tr>
              <th className="px-4 py-2.5 text-left">{t.common.date}</th>
              <th className="px-3 py-2.5 text-left">Type / Ref</th>
              <th className="px-3 py-2.5 text-left">{t.common.remarks}</th>
              <th className="px-3 py-2.5 text-right">{t.ledger.debit}</th>
              <th className="px-3 py-2.5 text-right">{t.ledger.credit}</th>
              <th className="px-4 py-2.5 text-right">{t.ledger.balance}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {ledger && (
              <tr className="bg-zinc-50/70 font-medium">
                <td className="px-4 py-2">-</td>
                <td className="px-3 py-2">OPENING</td>
                <td className="px-3 py-2 text-zinc-500">Opening Balance</td>
                <td className="px-3 py-2 text-right font-mono">-</td>
                <td className="px-3 py-2 text-right font-mono">-</td>
                <td className="px-4 py-2 text-right font-mono font-bold">
                  {formatBal(ledger.openingPaise)}
                </td>
              </tr>
            )}
            {ledger?.entries.map((e) => (
              <tr key={e.id} className="hover:bg-zinc-50">
                <td className="px-4 py-2 text-zinc-600">
                  {new Date(e.txDate).toLocaleDateString('en-IN')}
                </td>
                <td className="px-3 py-2 font-mono text-xs font-semibold">
                  {e.txType} {e.refNo ? `(${e.refNo})` : ''}
                </td>
                <td className="px-3 py-2 text-zinc-700">{e.remarks}</td>
                <td className="px-3 py-2 text-right font-mono text-zinc-900">
                  {e.debitPaise > 0 ? formatIndianPaise(e.debitPaise, true) : '-'}
                </td>
                <td className="px-3 py-2 text-right font-mono text-zinc-700">
                  {e.creditPaise > 0 ? formatIndianPaise(e.creditPaise, true) : '-'}
                </td>
                <td className="px-4 py-2 text-right font-mono font-bold">
                  {formatBal(e.runningBalancePaise)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Recent Vouchers */}
      {payments.some((p) => p.status !== 'CANCELLED') && (
        <div className="rounded-lg bg-white border border-zinc-200 shadow-sm overflow-x-auto">
          <div className="px-4 py-2.5 border-b font-semibold text-sm text-zinc-800">
            Payment / Receipt Vouchers
          </div>
          <table className="w-full text-sm">
            <thead className="bg-zinc-50 text-xs uppercase text-zinc-500 border-b">
              <tr>
                <th className="px-4 py-2 text-left">Voucher</th>
                <th className="px-3 py-2 text-left">{t.common.date}</th>
                <th className="px-3 py-2 text-left">Type / Mode</th>
                <th className="px-3 py-2 text-right">{t.common.amount}</th>
                <th className="px-4 py-2 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {payments
                .filter((p) => p.status !== 'CANCELLED')
                .map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-2 font-mono font-bold">{p.voucherNo}</td>
                  <td className="px-3 py-2">
                    {new Date(p.paymentDate).toLocaleDateString('en-IN')}
                  </td>
                  <td className="px-3 py-2">
                    {p.direction} • {p.mode} {p.referenceNo ? `(${p.referenceNo})` : ''}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold">
                    {formatIndianPaise(p.amountPaise, true)}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button
                      onClick={() => handleCancelPayment(p.id)}
                      disabled={!isOwner}
                      title={isOwner ? t.common.cancel : t.common.ownerOnly}
                      className={`rounded p-1 text-zinc-600 ${
                        isOwner ? 'hover:bg-zinc-50' : 'opacity-40 cursor-not-allowed'
                      }`}
                    >
                      <XCircle className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={modalOpen}
        title={t.ledger.recordEntry}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleRecordPayment} className="space-y-3">
          {error && <div className="rounded bg-zinc-50 p-2 text-xs text-zinc-700">{error}</div>}
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.party.name}
            </label>
            <select
              value={payForm.partyId || partyId}
              onChange={(e) => setPayForm({ ...payForm, partyId: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            >
              {parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                Type
              </label>
              <select
                value={payForm.direction}
                onChange={(e) =>
                  setPayForm({
                    ...payForm,
                    direction: e.target.value as 'RECEIPT' | 'PAYMENT',
                  })
                }
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
              >
                <option value="RECEIPT">{t.ledger.receipt}</option>
                <option value="PAYMENT">{t.ledger.payment}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.ledger.mode}
              </label>
              <select
                value={payForm.mode}
                onChange={(e) =>
                  setPayForm({
                    ...payForm,
                    mode: e.target.value as 'CASH' | 'BANK' | 'UPI' | 'CHEQUE',
                  })
                }
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
              >
                <option value="CASH">CASH</option>
                <option value="UPI">UPI</option>
                <option value="BANK">BANK / NEFT</option>
                <option value="CHEQUE">CHEQUE</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.common.date}
              </label>
              <input
                type="date"
                required
                value={payForm.paymentDate}
                onChange={(e) => setPayForm({ ...payForm, paymentDate: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1">
                {t.ledger.amountRupees} *
              </label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={payForm.amount}
                onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm font-mono font-bold"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.ledger.refNo}
            </label>
            <input
              value={payForm.referenceNo}
              onChange={(e) => setPayForm({ ...payForm, referenceNo: e.target.value })}
              className="w-full rounded border border-zinc-300 px-3 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.common.remarks}
            </label>
            <input
              value={payForm.remarks}
              onChange={(e) => setPayForm({ ...payForm, remarks: e.target.value })}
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
              disabled={savingPayment}
              data-shortcut-save
              className="rounded bg-zinc-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-zinc-500 disabled:opacity-50"
            >
              {savingPayment ? t.common.loading : t.common.save}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
