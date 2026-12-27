import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FileText, Printer } from 'lucide-react';
import { CopyType } from '@balaji/shared';
import { apiFetch, apiFetchBlob, apiFetchText } from '../lib/api';
import { getDesktopBridge } from '../lib/desktopBridge';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import {
  ChallanPrintDocument,
  PrintDocModel,
} from '../components/ChallanPrintDocument';

type PrintMode = 'A4' | 'A5' | 'DOT_MATRIX';
type CopySelection = CopyType | 'ALL';

export const PrintPreviewPage: React.FC = () => {
  const { docType, id } = useParams<{ docType: 'challan' | 'invoice'; id: string }>();
  const { settings } = useAuth();
  const { t } = useI18n();

  const [doc, setDoc] = useState<PrintDocModel | null>(null);
  const [mode, setMode] = useState<PrintMode>('A4');
  const [copy, setCopy] = useState<CopySelection>('ORIGINAL');
  const [escpText, setEscpText] = useState('');
  const [printers, setPrinters] = useState<Array<{ name: string; displayName?: string }>>([]);
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const desktopBridge = getDesktopBridge();
  const basePath = docType === 'invoice' ? `/invoices/${id}` : `/challans/${id}`;

  useEffect(() => {
    if (!id) return;
    apiFetch<Omit<PrintDocModel, 'docType'>>(basePath)
      .then((res) =>
        setDoc({
          ...res,
          docType: docType === 'invoice' ? 'INVOICE' : 'CHALLAN',
        })
      )
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load'));
  }, [id, docType, basePath]);

  useEffect(() => {
    if (mode === 'DOT_MATRIX' && id) {
      apiFetchText(`${basePath}/print/escp?copy=${copy}&format=text`)
        .then(setEscpText)
        .catch(() => setEscpText('Failed to load 80-column preview'));
    }
  }, [mode, copy, id, basePath]);

  useEffect(() => {
    if (desktopBridge) {
      desktopBridge.listPrinters().then((list) => {
        setPrinters(list);
        const def = list.find((p) => p.isDefault) || list[0];
        if (def) setSelectedPrinter(def.name);
      });
    }
  }, [desktopBridge]);

  const handleDownloadPdf = async () => {
    const size = mode === 'A5' ? 'A5' : 'A4';
    const blob = await apiFetchBlob(`${basePath}/print/pdf?size=${size}&copy=${copy}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${docType}-${doc?.billNo || id}-${size}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadRawEscp = async () => {
    const blob = await apiFetchBlob(`${basePath}/print/escp?copy=${copy}&format=raw`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${docType}-${doc?.billNo || id}.prn`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSendToDotMatrix = async () => {
    if (!desktopBridge) return;
    setStatusMsg('');
    const blob = await apiFetchBlob(`${basePath}/print/escp?copy=${copy}&format=raw`);
    const arrBuf = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrBuf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const base64 = btoa(bin);
    const res = await desktopBridge.printRawEscp(selectedPrinter, base64);
    setStatusMsg(res.ok ? `Sent to ${selectedPrinter}` : `Error: ${res.error}`);
  };

  if (error) return <div className="rounded bg-zinc-50 p-4 text-zinc-700">{error}</div>;
  if (!doc || !settings) return <div className="p-4 text-zinc-500">{t.common.loading}</div>;

  const copiesToRender: CopyType[] =
    copy === 'ALL' ? ['ORIGINAL', 'DUPLICATE', 'TRIPLICATE'] : [copy];

  return (
    <div className="space-y-4">
      {/* Toolbar (hidden on print) */}
      <div className="no-print rounded-lg bg-white p-4 border border-zinc-200 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              to={docType === 'invoice' ? '/invoices' : '/challans'}
              className="inline-flex items-center gap-1 rounded border border-zinc-300 px-2.5 py-1.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {t.print.backToList}
            </Link>
            <h1 className="text-lg font-bold text-zinc-900">
              {t.print.title}: <span className="font-mono">{doc.billNo}</span>
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800"
            >
              <Printer className="h-3.5 w-3.5" />
              {t.print.printBrowser}
            </button>
            <button
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 rounded bg-zinc-500 px-3 py-1.5 text-xs font-bold text-zinc-950 hover:bg-zinc-400"
            >
              <Download className="h-3.5 w-3.5" />
              {t.print.downloadPdf} ({mode === 'A5' ? 'A5' : 'A4'})
            </button>
            <button
              onClick={handleDownloadRawEscp}
              className="inline-flex items-center gap-1.5 rounded border border-zinc-300 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
            >
              <FileText className="h-3.5 w-3.5" />
              {t.print.downloadEscp}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-100">
          {/* Print Mode */}
          <div className="flex items-center gap-1.5">
            {(['A4', 'A5', 'DOT_MATRIX'] as PrintMode[]).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={`rounded px-3 py-1.5 text-xs font-semibold ${
                  mode === m
                    ? 'bg-zinc-900 text-white'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                }`}
              >
                {m === 'DOT_MATRIX'
                  ? t.print.modeDotMatrix
                  : m === 'A4'
                    ? t.print.modeA4
                    : t.print.modeA5}
              </button>
            ))}
          </div>

          {/* Copy Selector */}
          <div className="flex items-center gap-1.5">
            {(
              [
                { k: 'ORIGINAL', label: t.print.copyOriginal },
                { k: 'DUPLICATE', label: t.print.copyDuplicate },
                { k: 'TRIPLICATE', label: t.print.copyTriplicate },
                { k: 'ALL', label: t.print.copyAll },
              ] as Array<{ k: CopySelection; label: string }>
            ).map((c) => (
              <button
                key={c.k}
                onClick={() => setCopy(c.k)}
                className={`rounded px-2.5 py-1 text-xs font-semibold ${
                  copy === c.k
                    ? 'bg-zinc-500 text-zinc-950'
                    : 'bg-zinc-100 text-zinc-700 hover:bg-zinc-200'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>

        {/* Native C++ Win32 Printer Bar (active inside CEF Desktop App) */}
        {desktopBridge && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-100">
            <span className="text-xs font-semibold text-zinc-600">Local Printer:</span>
            <select
              value={selectedPrinter}
              onChange={(e) => setSelectedPrinter(e.target.value)}
              className="rounded border border-zinc-300 px-2 py-1 text-xs"
            >
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.displayName || p.name}
                </option>
              ))}
            </select>
            <button
              onClick={handleSendToDotMatrix}
              disabled={!selectedPrinter}
              className="rounded bg-zinc-600 px-3 py-1 text-xs font-semibold text-white hover:bg-zinc-500 disabled:opacity-50"
            >
              {t.print.sendToDotMatrix}
            </button>
            {statusMsg && (
              <span className="text-xs font-semibold text-zinc-700">{statusMsg}</span>
            )}
          </div>
        )}
      </div>

      {/* Preview Canvas */}
      <div className="print-only-area">
        {mode === 'DOT_MATRIX' ? (
          <div className="mx-auto max-w-[780px] rounded-lg border border-zinc-300 bg-[#fafafa] p-5 shadow-inner overflow-x-auto">
            <div className="no-print text-[11px] font-mono text-zinc-400 mb-1">
              12345678901234567890123456789012345678901234567890123456789012345678901234567890 (80 cols)
            </div>
            <pre className="font-mono text-[13px] leading-[1.35] text-zinc-900 whitespace-pre">
              {escpText}
            </pre>
          </div>
        ) : (
          <div className="space-y-6">
            {copiesToRender.map((c) => (
              <div key={c} className="break-after-page">
                <ChallanPrintDocument
                  doc={doc}
                  settings={settings}
                  copy={c}
                  paperSize={mode}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
