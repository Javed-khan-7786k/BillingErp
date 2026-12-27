import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Command, Keyboard, Search, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { isEditableTarget, nextListRowIndex } from '../lib/keyboard';

const click = (selector: string) => (document.querySelector(selector) as HTMLButtonElement | HTMLAnchorElement | null)?.click();

export const KeyboardShortcuts: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [query, setQuery] = useState('');

  const commands = useMemo(() => [
    { label: t.nav.dashboard, to: '/' }, { label: t.nav.challanEntry, to: '/challans/new' },
    { label: t.nav.challansAndInvoices, to: '/challans' },
    { label: t.nav.parties, to: '/parties' }, { label: t.nav.items, to: '/items' },
    { label: t.nav.stock, to: '/stock' }, { label: t.nav.ledger, to: '/ledger' },
    { label: t.nav.reports, to: '/reports' }, { label: t.nav.settings, to: '/settings' },
  ], [t]);
  const visibleCommands = commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));
  const listScreen = ['/parties', '/items', '/challans', '/invoices'].includes(location.pathname);
  const help = [
    ['Ctrl + K', t.shortcuts.commandPalette], ['Ctrl + /', t.shortcuts.help],
    ...(document.querySelector('[data-shortcut-search]') ? [['Ctrl + F', t.shortcuts.focusSearch]] : []),
    ...(document.querySelector('[data-shortcut-save]') ? [['Ctrl + S', t.shortcuts.save]] : []),
    ...(document.querySelector('[data-shortcut-new]') ? [['F2', t.shortcuts.new]] : []),
    ...(listScreen ? [['↑ / ↓ + Enter', t.shortcuts.navigateList]] : []),
    ...(location.pathname === '/challans/new' ? [['F2 / F5 / F9', t.shortcuts.challanKeys]] : []),
    ['Esc', t.shortcuts.close],
  ];

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.key.toLowerCase() === 'k') { event.preventDefault(); setPaletteOpen(true); setHelpOpen(false); return; }
      if (ctrl && event.key === '/') { event.preventDefault(); setHelpOpen(true); setPaletteOpen(false); return; }
      if (event.key === 'Escape') {
        if (paletteOpen) { event.preventDefault(); setPaletteOpen(false); return; }
        if (helpOpen) { event.preventDefault(); setHelpOpen(false); return; }
        const close = document.querySelector('[data-shortcut-close]') as HTMLButtonElement | null;
        if (close) { event.preventDefault(); close.click(); }
        return;
      }
      if (ctrl && event.key.toLowerCase() === 'f') {
        const input = document.querySelector<HTMLInputElement>('[data-shortcut-search]');
        if (input) { event.preventDefault(); input.focus(); input.select(); }
        return;
      }
      if (ctrl && event.key.toLowerCase() === 's') {
        const save = document.querySelector<HTMLButtonElement>('[data-shortcut-save]:not(:disabled)');
        if (save) { event.preventDefault(); save.click(); }
        return;
      }
      if (event.key === 'F2' && location.pathname !== '/challans/new' && !isEditableTarget(event.target)) {
        const add = document.querySelector<HTMLButtonElement | HTMLAnchorElement>('[data-shortcut-new]:not(:disabled)');
        if (add) { event.preventDefault(); add.click(); }
        return;
      }
      if (listScreen && !isEditableTarget(event.target) && ['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-shortcut-row]'));
        const active = document.activeElement as HTMLElement | null;
        const current = rows.findIndex((row) => row === active || row.contains(active));
        if (event.key === 'Enter' && current >= 0) { event.preventDefault(); click('[data-shortcut-row]:focus [data-shortcut-open]'); return; }
        if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && rows.length) {
          event.preventDefault();
          const next = nextListRowIndex(current, rows.length, event.key === 'ArrowDown' ? 'down' : 'up');
          rows[next].focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, helpOpen, location.pathname, listScreen]);

  return <>{children}
    {paletteOpen && <div className="fixed inset-0 z-[60] flex items-start justify-center bg-zinc-950/45 p-4 pt-[12vh] backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl">
        <div className="flex items-center gap-2 border-b border-zinc-200 px-4"><Search className="h-4 w-4 text-zinc-400" /><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.shortcuts.commandPlaceholder} className="w-full border-0 py-4 text-sm outline-none" /></div>
        <div className="max-h-72 overflow-auto p-2">{visibleCommands.map((command) => <button key={command.to} onClick={() => { navigate(command.to); setPaletteOpen(false); setQuery(''); }} className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium text-zinc-700 hover:bg-zinc-50"><span>{command.label}</span><Command className="h-3.5 w-3.5 text-zinc-400" /></button>)}</div>
      </div>
    </div>}
    {helpOpen && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-5 shadow-2xl"><div className="mb-4 flex items-center justify-between"><h2 className="flex items-center gap-2 text-base font-bold text-zinc-900"><Keyboard className="h-4 w-4 text-zinc-600" />{t.shortcuts.title}</h2><button onClick={() => setHelpOpen(false)} className="rounded p-1 text-zinc-400 hover:bg-zinc-100"><X className="h-5 w-5" /></button></div><div className="space-y-2">{help.map(([key, label]) => <div key={key} className="flex items-center justify-between rounded-lg bg-zinc-50 px-3 py-2 text-sm"><span className="text-zinc-600">{label}</span><kbd className="rounded border border-zinc-300 bg-white px-2 py-0.5 font-mono text-xs font-semibold text-zinc-700">{key}</kbd></div>)}</div></div>
    </div>}
  </>;
};
