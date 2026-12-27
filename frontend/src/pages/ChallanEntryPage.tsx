import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Save, Printer, Trash2, Keyboard, ChevronDown, Search } from 'lucide-react';
import {
  calculateBill,
  formatIndianPaise,
  formatQtyMilli,
  paiseToRupeesStr,
  qtyToMilli,
  rupeesToPaise,
} from '@balaji/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';

interface PartyOption {
  id: string;
  name: string;
  stateCode: string;
  gstin: string | null;
  dlNo: string | null;
}

interface ItemOption {
  id: string;
  name: string;
  hsnCode: string | null;
  packSize: string;
  defaultRatePaise: number;
  mrpPaise: number;
  invRatePaise: number;
  gstPctBps: number;
  stockMilli: number;
}

interface GridRow {
  key: string;
  itemId: string;
  particulars: string;
  pack: string;
  hsnCode: string;
  qty: string;
  rate: string;
  discPct: string;
  mrp: string;
  invRate: string;
  gstPct: string;
}

function makeRowFromItem(master: ItemOption, qty = '1'): GridRow {
  return {
    key: Math.random().toString(36).slice(2, 9),
    itemId: master.id,
    particulars: master.name,
    pack: master.packSize,
    hsnCode: master.hsnCode || '',
    qty,
    rate: paiseToRupeesStr(master.defaultRatePaise),
    discPct: '0',
    mrp: paiseToRupeesStr(master.mrpPaise),
    invRate: paiseToRupeesStr(master.invRatePaise),
    gstPct: String(master.gstPctBps / 100),
  };
}

function nowTimeHHmm(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function todayDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const ChallanEntryPage: React.FC<{
  mode?: 'create-challan' | 'edit-challan' | 'edit-invoice';
}> = ({ mode = 'create-challan' }) => {
  const { settings } = useAuth();
  const { t } = useI18n();
  const navigate = useNavigate();
  const { id: editId } = useParams<{ id: string }>();
  const isEditInvoice = mode === 'edit-invoice' && Boolean(editId);
  const isEditChallan = mode === 'edit-challan' && Boolean(editId);
  const isEditMode = isEditInvoice || isEditChallan;

  const [parties, setParties] = useState<PartyOption[]>([]);
  const [items, setItems] = useState<ItemOption[]>([]);
  const [partyId, setPartyId] = useState('');
  const [editingBillNo, setEditingBillNo] = useState('');
  const [loadingDoc, setLoadingDoc] = useState(isEditMode);
  const [billDate, setBillDate] = useState(todayDateStr());
  const [billTime, setBillTime] = useState(nowTimeHHmm());
  const [isGst, setIsGst] = useState<boolean>(settings?.defaultIsGst ?? false);
  const [extraDiscountPct, setExtraDiscountPct] = useState('0');
  const [rows, setRows] = useState<GridRow[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [itemQuery, setItemQuery] = useState('');
  const [highlightedIdx, setHighlightedIdx] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const gridRef = useRef<HTMLTableElement>(null);
  const partySelectRef = useRef<HTMLSelectElement>(null);
  const pickerContainerRef = useRef<HTMLDivElement>(null);
  const itemInputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const submitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    submitKeyRef.current = null;
  }, [partyId, billDate, billTime, isGst, extraDiscountPct, rows]);

  useEffect(() => {
    if (isEditMode && editId) {
      setLoadingDoc(true);
      const endpoint = isEditInvoice ? `/invoices/${editId}` : `/challans/${editId}`;
      Promise.all([
        apiFetch<PartyOption[]>('/parties'),
        apiFetch<ItemOption[]>('/items'),
        apiFetch<{
          id: string;
          billNo: string;
          partyId: string;
          billDate: string;
          billTime: string;
          isGst: boolean;
          subTotalPaise?: number;
          lineDiscountTotalPaise?: number;
          extraDiscountPaise: number;
          extraDiscountPctBps?: number;
          status: string;
          items: Array<{
            id: string;
            itemId: string | null;
            particulars: string;
            pack: string;
            hsnCode: string | null;
            qtyMilli: number;
            ratePaise: number;
            discPctBps: number;
            gstPctBps: number;
            mrpPaise: number;
            invRatePaise: number;
          }>;
        }>(endpoint),
      ])
        .then(([pList, iList, doc]) => {
          setParties(pList);
          setItems(iList);
          setEditingBillNo(doc.billNo);
          setPartyId(doc.partyId);
          setBillDate(String(doc.billDate).slice(0, 10));
          setBillTime(doc.billTime);
          setIsGst(Boolean(doc.isGst));
          const pctBps = Number(doc.extraDiscountPctBps || 0);
          if (pctBps > 0) {
            setExtraDiscountPct(String(pctBps / 100));
          } else if (Number(doc.extraDiscountPaise || 0) > 0) {
            const base = Number(doc.subTotalPaise || 0) - Number(doc.lineDiscountTotalPaise || 0);
            setExtraDiscountPct(base > 0 ? ((Number(doc.extraDiscountPaise) / base) * 100).toFixed(2) : '0');
          } else {
            setExtraDiscountPct('0');
          }
          setRows(
            doc.items.map((it) => ({
              key: it.id || Math.random().toString(36).slice(2, 9),
              itemId: it.itemId || '',
              particulars: it.particulars,
              pack: it.pack || '',
              hsnCode: it.hsnCode || '',
              qty: formatQtyMilli(Number(it.qtyMilli)),
              rate: paiseToRupeesStr(Number(it.ratePaise)),
              discPct: String(Number(it.discPctBps) / 100),
              mrp: paiseToRupeesStr(Number(it.mrpPaise)),
              invRate: paiseToRupeesStr(Number(it.invRatePaise)),
              gstPct: String(Number(it.gstPctBps) / 100),
            }))
          );
          if (doc.status === 'CANCELLED') {
            setError(`This ${isEditInvoice ? 'invoice' : 'challan'} is cancelled and cannot be edited.`);
          }
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : 'Failed to load document');
        })
        .finally(() => setLoadingDoc(false));
      return;
    }

    Promise.all([
      apiFetch<PartyOption[]>('/parties'),
      apiFetch<ItemOption[]>('/items'),
    ]).then(([pList, iList]) => {
      setParties(pList);
      setItems(iList);
    });
  }, [isEditMode, isEditInvoice, editId]);

  useEffect(() => {
    if (!isEditMode && settings) {
      setIsGst(settings.defaultIsGst);
    }
  }, [settings, isEditMode]);

  const selectedParty = useMemo(
    () => parties.find((p) => p.id === partyId),
    [parties, partyId]
  );

  const calc = useMemo(() => {
    const validLines = rows
      .filter((r) => r.particulars.trim() && Number(r.qty) > 0)
      .map((r) => ({
        itemId: r.itemId || null,
        particulars: r.particulars,
        pack: r.pack,
        hsnCode: r.hsnCode || null,
        qty: r.qty || '0',
        ratePaise: rupeesToPaise(r.rate || '0'),
        discPctBps: Math.round(Number(r.discPct || 0) * 100),
        gstPctBps: Math.round(Number(r.gstPct || 0) * 100),
        mrpPaise: rupeesToPaise(r.mrp || '0'),
        invRatePaise: rupeesToPaise(r.invRate || '0'),
      }));

    try {
      const pctBps = Math.min(10000, Math.max(0, Math.round(Number(extraDiscountPct || 0) * 100)));
      return calculateBill({
        items: validLines,
        sellerStateCode: settings?.stateCode || '09',
        partyStateCode: selectedParty?.stateCode || '09',
        isGst,
        extraDiscountPctBps: pctBps,
      });
    } catch {
      return null;
    }
  }, [rows, settings, selectedParty, isGst, extraDiscountPct]);

  const filteredItems = useMemo(() => {
    const q = itemQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        (it.hsnCode || '').toLowerCase().includes(q)
    );
  }, [items, itemQuery]);

  useEffect(() => {
    setHighlightedIdx(0);
  }, [itemQuery]);

  useEffect(() => {
    if (!pickerOpen) return;
    optionRefs.current[highlightedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [pickerOpen, highlightedIdx]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        pickerContainerRef.current &&
        !pickerContainerRef.current.contains(e.target as Node)
      ) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [pickerOpen]);

  const openItemPicker = useCallback(() => {
    setPickerOpen(true);
    setItemQuery('');
    setHighlightedIdx(0);
    setTimeout(() => {
      itemInputRef.current?.focus();
    }, 0);
  }, []);

  const handleSelectItem = useCallback((master: ItemOption) => {
    setError('');
    setRows((prev) => [...prev, makeRowFromItem(master)]);
    setPickerOpen(false);
    setItemQuery('');
    setHighlightedIdx(0);
    setTimeout(() => {
      const qtyInputs = gridRef.current?.querySelectorAll<HTMLInputElement>('[data-grid-cell]');
      if (qtyInputs && qtyInputs.length > 0) {
        const lastQty = qtyInputs[qtyInputs.length - 1];
        lastQty.focus();
        lastQty.select();
      }
    }, 20);
  }, []);

  const handlePickerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!pickerOpen) {
        setPickerOpen(true);
        setHighlightedIdx(0);
        return;
      }
      setHighlightedIdx((idx) =>
        filteredItems.length === 0 ? 0 : Math.min(idx + 1, filteredItems.length - 1)
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!pickerOpen) {
        setPickerOpen(true);
        setHighlightedIdx(Math.max(filteredItems.length - 1, 0));
        return;
      }
      setHighlightedIdx((idx) => Math.max(idx - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!pickerOpen) {
        setPickerOpen(true);
        return;
      }
      const chosen = filteredItems[highlightedIdx];
      if (chosen) {
        handleSelectItem(chosen);
      }
      return;
    }
    if (e.key === 'Escape') {
      if (pickerOpen) {
        e.preventDefault();
        e.stopPropagation();
        setPickerOpen(false);
        setItemQuery('');
      }
      return;
    }
    if (e.key === 'Tab') {
      setPickerOpen(false);
    }
  };

  const handleSave = useCallback(
    async (andPrint: boolean) => {
      if (saving) return;
      setError('');
      if (!partyId) {
        setError('Please select a party');
        partySelectRef.current?.focus();
        return;
      }
      const validLines = rows
        .filter((r) => r.particulars.trim() && Number(r.qty) > 0)
        .map((r) => ({
          itemId: r.itemId || null,
          particulars: r.particulars.trim(),
          pack: r.pack.trim(),
          hsnCode: r.hsnCode.trim() || null,
          qty: r.qty,
          ratePaise: rupeesToPaise(r.rate || '0'),
          discPctBps: Math.round(Number(r.discPct || 0) * 100),
          gstPctBps: Math.round(Number(r.gstPct || 0) * 100),
          mrpPaise: rupeesToPaise(r.mrp || '0'),
          invRatePaise: rupeesToPaise(r.invRate || '0'),
        }));

      if (validLines.length === 0) {
        setError('Add at least one item row with valid quantity');
        return;
      }

      if (!submitKeyRef.current) {
        submitKeyRef.current = crypto.randomUUID();
      }
      const extraDiscountPctBps = Math.min(
        10000,
        Math.max(0, Math.round(Number(extraDiscountPct || 0) * 100))
      );
      setSaving(true);
      try {
        if (isEditMode && editId) {
          const endpoint = isEditInvoice ? `/invoices/${editId}` : `/challans/${editId}`;
          await apiFetch<{ id: string }>(endpoint, {
            method: 'PUT',
            body: JSON.stringify({
              billDate,
              billTime,
              isGst,
              extraDiscountPctBps,
              items: validLines,
            }),
          });
          if (andPrint) {
            navigate(`/print/${isEditInvoice ? 'invoice' : 'challan'}/${editId}`);
          } else {
            navigate(isEditInvoice ? '/invoices' : '/challans');
          }
          return;
        }

        const created = await apiFetch<{ id: string }>('/challans', {
          method: 'POST',
          headers: { 'Idempotency-Key': submitKeyRef.current },
          body: JSON.stringify({
            partyId,
            billDate,
            billTime,
            isGst,
            extraDiscountPctBps,
            items: validLines,
          }),
        });
        submitKeyRef.current = null;
        if (andPrint) {
          navigate(`/print/challan/${created.id}`);
        } else {
          navigate('/challans');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save');
      } finally {
        setSaving(false);
      }
    },
    [saving, isEditMode, isEditInvoice, editId, partyId, rows, billDate, billTime, isGst, extraDiscountPct, navigate]
  );

  // Global keyboard shortcuts: F2 = open item picker options, F5 = save, F9 = save & print
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        openItemPicker();
      } else if (e.key === 'F5') {
        e.preventDefault();
        handleSave(false);
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleSave(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openItemPicker, handleSave]);

  const handleCellKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const cells = Array.from(
        gridRef.current?.querySelectorAll<HTMLInputElement>('[data-grid-cell]') ?? []
      );
      const idx = cells.indexOf(e.currentTarget);
      if (idx >= 0 && idx < cells.length - 1) {
        cells[idx + 1].focus();
        cells[idx + 1].select();
      } else {
        openItemPicker();
      }
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const numericCells = Array.from(
        gridRef.current?.querySelectorAll<HTMLInputElement>('input[data-grid-cell][type="number"]') ?? []
      );
      const position = numericCells.indexOf(e.currentTarget);
      const next = numericCells[position + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        e.preventDefault();
        next.focus();
        next.select();
      }
    }
  };

  const updateRow = (idx: number, patch: Partial<GridRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const sameState =
    (settings?.stateCode || '09') === (selectedParty?.stateCode || '09');

  if (loadingDoc) {
    return <div className="p-4 text-zinc-500">{t.common.loading}</div>;
  }

  return (
    <div className="space-y-4">
      {/* Header + Shortcuts bar */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="app-page-title">
            {isEditInvoice
              ? `${t.challan.editInvoiceTitle}: ${editingBillNo}`
              : isEditChallan
                ? `${t.challan.editChallanTitle}: ${editingBillNo}`
                : t.challan.entryTitle}
          </h1>
          <div className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-semibold text-zinc-900">
            <Keyboard className="h-3.5 w-3.5" />
            {t.challan.shortcutsHint}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleSave(false)}
            data-shortcut-save
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {isEditInvoice ? t.challan.saveInvoice : t.challan.saveChallan}
          </button>
          <button
            type="button"
            onClick={() => handleSave(true)}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm font-bold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            <Printer className="h-4 w-4" />
            {t.challan.saveAndPrint}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-md bg-zinc-50 border border-zinc-200 px-3 py-2 text-sm text-zinc-700">
          {error}
        </div>
      )}

      {/* Party & Bill Header Card */}
      <div className="app-card p-5 grid grid-cols-1 md:grid-cols-12 gap-4">
        <div className="md:col-span-8">
          <label className="block text-xs font-semibold text-zinc-600 mb-1">
            {t.challan.selectParty} *
          </label>
          <select
            ref={partySelectRef}
            value={partyId}
            disabled={isEditMode}
            onChange={(e) => setPartyId(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-semibold focus:border-zinc-500 focus:outline-none disabled:bg-zinc-100 disabled:text-zinc-600"
          >
            <option value="">-- {t.challan.selectParty} --</option>
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (State: {p.stateCode}
                {p.gstin ? ` | ${p.gstin}` : ' | Unreg'})
              </option>
            ))}
          </select>
        </div>

          

        <div className="md:col-span-2">
          <label className="block text-xs font-semibold text-zinc-600 mb-1">
            {t.challan.billDate}
          </label>
          <input
            type="date"
            value={billDate}
            onChange={(e) => setBillDate(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-2.5 py-2 text-sm font-mono"
          />
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-semibold text-zinc-600 mb-1">
            {t.challan.billTime}
          </label>
          <input
            type="time"
            value={billTime}
            onChange={(e) => setBillTime(e.target.value)}
            className="w-full rounded-md border border-zinc-300 px-2.5 py-2 text-sm font-mono"
          />
        </div>

        {/* <div className="md:col-span-3 flex flex-col justify-center">
          <div className="inline-flex items-center gap-2">
            <span className="text-xs font-semibold text-zinc-600">
              {t.settings.gstBilling}:
            </span>
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold ${
                isGst
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-zinc-200 text-zinc-700'
              }`}
            >
              {isGst ? t.settings.gstEnabled : t.settings.gstDisabled}
            </span>
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">
            {isGst
              ? sameState
                ? t.challan.sameStateHint
                : t.challan.diffStateHint
              : 'GST = 0.00 (Settings)'}
          </div>
        </div> */}
      </div>

      {/* Single Item Selector + Read-only Grid (only Qty editable) */}
      <div className="app-card overflow-visible">
        <div className="border-b border-zinc-200 px-4 py-3 bg-zinc-50/60 flex flex-wrap items-center justify-between gap-3 rounded-t-xl">
          <span className="text-xs text-zinc-500">
            {t.challan.itemsCount}: <strong>{calc?.itemsCount ?? 0}</strong>
          </span>
          <div ref={pickerContainerRef} className="relative w-full sm:w-96">
            <div className="relative flex items-center">
              <Search className="h-4 w-4 text-zinc-400 absolute left-3 pointer-events-none" />
              <input
                ref={itemInputRef}
                type="text"
                role="combobox"
                aria-expanded={pickerOpen}
                aria-autocomplete="list"
                aria-label={t.challan.selectItem}
                value={itemQuery}
                onFocus={() => setPickerOpen(true)}
                onChange={(e) => {
                  setItemQuery(e.target.value);
                  setPickerOpen(true);
                }}
                onKeyDown={handlePickerKeyDown}
                placeholder={t.challan.selectItemPlaceholder}
                className="w-full rounded-md border border-zinc-300 bg-white pl-9 pr-14 py-1.5 text-sm font-medium focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900"
              />
              <span className="absolute right-8 rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-500 pointer-events-none">
                F2
              </span>
              <button
                type="button"
                tabIndex={-1}
                onClick={() => (pickerOpen ? setPickerOpen(false) : openItemPicker())}
                aria-label="Toggle item options"
                className="absolute right-2 p-0.5 text-zinc-400 hover:text-zinc-700"
              >
                <ChevronDown className="h-4 w-4" />
              </button>
            </div>

            {pickerOpen && (
              <div
                role="listbox"
                className="absolute right-0 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-zinc-200 bg-white shadow-xl z-50 divide-y divide-zinc-100"
              >
                {filteredItems.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-zinc-400 text-center">
                    {t.common.noData}
                  </div>
                ) : (
                  filteredItems.map((it, idx) => {
                    const active = idx === highlightedIdx;
                    return (
                      <button
                        key={it.id}
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseEnter={() => setHighlightedIdx(idx)}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectItem(it);
                        }}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-sm transition-colors ${
                          active
                            ? 'bg-zinc-900 text-white'
                            : 'text-zinc-800 hover:bg-zinc-50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold truncate">{it.name}</div>
                          <div
                            className={`text-[11px] font-mono ${
                              active ? 'text-zinc-300' : 'text-zinc-500'
                            }`}
                          >
                            Pack: {it.packSize} | Rate: ₹{paiseToRupeesStr(it.defaultRatePaise)}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                            active
                              ? 'bg-white/15 text-white'
                              : 'bg-zinc-100 text-zinc-600'
                          }`}
                        >
                          Stk: {(it.stockMilli / 1000).toFixed(0)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
        <table ref={gridRef} className="w-full text-sm border-collapse">
          <thead className="bg-[#111111] text-zinc-100 text-xs uppercase tracking-wide">
            <tr>
              <th className="px-2 py-2.5 text-center w-8">#</th>
              <th className="px-2 py-2.5 text-left min-w-[230px]">
                {t.challan.particulars}
              </th>
              <th className="px-2 py-2.5 text-right w-20">{t.challan.pack}</th>
              <th className="px-2 py-2.5 text-right w-24">{t.challan.qty}</th>
              <th className="px-2 py-2.5 text-right w-24">{t.challan.rate}</th>
              <th className="px-2 py-2.5 text-right w-28">{t.challan.amount}</th>
              <th className="px-2 py-2.5 text-right w-20">{t.challan.discPct}</th>
              <th className="px-2 py-2.5 text-right w-24">{t.challan.mrp}</th>
              <th className="px-2 py-2.5 text-right w-24">{t.challan.invRate}</th>
              {isGst && (
                <th className="px-2 py-2.5 text-right w-20">{t.challan.gstCol}</th>
              )}
              <th className="px-2 py-2.5 w-10"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={isGst ? 11 : 10}
                  className="px-4 py-6 text-center text-sm text-zinc-400"
                >
                  {t.challan.noItemsAdded}
                </td>
              </tr>
            ) : (
              rows.map((row, idx) => {
                let grossPaise = 0;
                try {
                  const milli = qtyToMilli(row.qty || '0');
                  const rate = rupeesToPaise(row.rate || '0');
                  grossPaise = Math.round((milli * rate) / 1000);
                } catch {
                  grossPaise = 0;
                }
                return (
                  <tr key={row.key} className="hover:bg-zinc-50/40">
                    <td className="px-2 py-2 text-center font-mono text-xs text-zinc-400">
                      {idx + 1}
                    </td>
                    <td className="px-2 py-2 font-medium text-zinc-900">
                      {row.particulars}
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-zinc-600">
                      {row.pack}
                    </td>
                    <td className="px-1.5 py-1.5">
                      <input
                        data-grid-cell
                        type="number"
                        step="1"
                        min="1"
                        value={row.qty}
                        onChange={(e) =>
                          updateRow(idx, { qty: e.target.value.replace(/[^\d]/g, '') })
                        }
                        onKeyDown={(e) => {
                          if (['.', ',', '-', '+', 'e', 'E'].includes(e.key)) {
                            e.preventDefault();
                            return;
                          }
                          handleCellKeyDown(e);
                        }}
                        className="w-full rounded border border-zinc-300 px-2 py-1 text-right font-mono text-sm font-semibold focus:border-zinc-500 focus:outline-none"
                      />
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-zinc-600">
                      {row.rate}
                    </td>
                    <td className="px-2 py-2 text-right font-mono font-bold text-zinc-900">
                      {paiseToRupeesStr(grossPaise)}
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-zinc-600">
                      {row.discPct}
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-zinc-600">
                      {row.mrp}
                    </td>
                    <td className="px-2 py-2 text-right font-mono text-zinc-600">
                      {row.invRate}
                    </td>
                    {isGst && (
                      <td className="px-2 py-2 text-right font-mono text-zinc-600">
                        {row.gstPct}%
                      </td>
                    )}
                    <td className="px-1.5 py-1.5 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          setRows((prev) => prev.filter((_, i) => i !== idx))
                        }
                        title={t.challan.removeRow}
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-50 hover:text-zinc-600"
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
      </div>

      {/* Live Footer Totals */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 app-card p-5 space-y-3 flex flex-col justify-between">
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.challan.extraDiscount}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[120px]">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  value={extraDiscountPct}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '' || Number(val) <= 100) {
                      setExtraDiscountPct(val);
                    }
                  }}
                  className="w-full rounded border border-zinc-300 px-3 py-1.5 pr-8 text-sm font-mono"
                />
                <span className="absolute right-3 top-1.5 text-sm font-mono text-zinc-400 pointer-events-none">
                  %
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {[10, 15, 20, 30].map((pct) => {
                  const isActive = Number(extraDiscountPct || 0) === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() =>
                        setExtraDiscountPct(isActive ? '0' : String(pct))
                      }
                      className={`rounded border px-2.5 py-1.5 text-xs font-mono font-bold transition-colors ${
                        isActive
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100'
                      }`}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>
            </div>
            {(calc?.extraDiscountPaise ?? 0) > 0 && (
              <div className="text-[11px] font-mono text-zinc-500 mt-1">
                Discount Amount: - {formatIndianPaise(calc?.extraDiscountPaise ?? 0, true)}
              </div>
            )}
          </div>
          <div className="rounded bg-zinc-50 border border-zinc-200 p-2.5">
            <div className="text-[11px] font-semibold text-zinc-500 uppercase">
              {t.challan.amountInWords}
            </div>
            <div className="text-sm font-bold text-zinc-900 mt-0.5">
              {calc?.amountInWords || 'Rs. Zero only'}
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 rounded-xl bg-[#111111] text-zinc-100 p-5 shadow-lg shadow-zinc-900/10 space-y-2 font-mono text-sm">
          <div className="flex justify-between">
            <span className="text-zinc-400">{t.challan.subTotal}</span>
            <span>{formatIndianPaise(calc?.subTotalPaise ?? 0, true)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-zinc-400">{t.challan.discount}</span>
            <span className="text-zinc-300">
              - {formatIndianPaise(calc?.totalDiscountPaise ?? 0, true)}
            </span>
          </div>
          {isGst && (
            <>
              <div className="flex justify-between">
                <span className="text-zinc-400">{t.challan.sgst}</span>
                <span>{formatIndianPaise(calc?.sgstTotalPaise ?? 0, true)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">{t.challan.cgst}</span>
                <span>{formatIndianPaise(calc?.cgstTotalPaise ?? 0, true)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-400">{t.challan.igst}</span>
                <span>{formatIndianPaise(calc?.igstTotalPaise ?? 0, true)}</span>
              </div>
            </>
          )}
          <div className="flex justify-between">
            <span className="text-zinc-400">{t.challan.roundOff}</span>
            <span>{paiseToRupeesStr(calc?.roundOffPaise ?? 0)}</span>
          </div>
          <div className="border-t border-zinc-700 pt-2 flex justify-between items-baseline text-lg font-extrabold text-zinc-400">
            <span>{t.challan.netTotal}</span>
            <span>{formatIndianPaise(calc?.netTotalPaise ?? 0, true)}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
