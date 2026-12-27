import React, { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  LayoutDashboard,
  FilePlus2,
  Files,
  Users,
  Package,
  ArrowLeftRight,
  BookOpen,
  BarChart3,
  Settings,
  LogOut,
  Languages,
  Menu,
  X,
} from 'lucide-react';
import { getFinancialYear } from '@balaji/shared';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { MicronsollFooter } from './MicronsollFooter';

export const Layout: React.FC = () => {
  const { user, settings, logout } = useAuth();
  const { lang, toggleLang, t } = useI18n();
  const fy = getFinancialYear(new Date());
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { to: '/', label: t.nav.dashboard, icon: LayoutDashboard, end: true },
    { to: '/challans/new', label: t.nav.challanEntry, icon: FilePlus2 },
    {
      to: '/challans',
      label: t.nav.challansAndInvoices,
      icon: Files,
      end: true,
    },
    { to: '/parties', label: t.nav.parties, icon: Users },
    { to: '/items', label: t.nav.items, icon: Package },
    { to: '/stock', label: t.nav.stock, icon: ArrowLeftRight },
    { to: '/ledger', label: t.nav.ledger, icon: BookOpen },
    { to: '/reports', label: t.nav.reports, icon: BarChart3 },
    { to: '/settings', label: t.nav.settings, icon: Settings },
  ];

  return (
    <div className="min-h-screen flex app-surface">
      {mobileOpen && <button aria-label="Close navigation" onClick={() => setMobileOpen(false)} className="no-print fixed inset-0 z-30 bg-zinc-950/45 lg:hidden" />}
      {/* Sidebar - Tally/Marg inspired dark slate */}
      <aside className={`no-print fixed inset-y-0 left-0 z-40 flex w-72 shrink-0 flex-col bg-[#111111] text-zinc-100 shadow-2xl transition-transform duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="px-5 py-5 border-b border-white/10">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
          <div className="text-lg font-extrabold tracking-wide text-zinc-400 truncate">
            {settings?.shopName || t.appTitle}
          </div>
          <div className="text-xs text-zinc-400 mt-1">{t.appSubtitle}</div>
            </div>
            <button onClick={() => setMobileOpen(false)} className="rounded-md p-1 text-zinc-400 hover:bg-white/10 lg:hidden"><X className="h-5 w-5" /></button>
          </div>
          <div className="mt-3 inline-block rounded-md border border-zinc-400/15 bg-zinc-400/10 px-2 py-1 text-[11px] font-mono text-zinc-200">
            {t.fyLabel} {fy} | State: {settings?.stateCode || '09'}
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-zinc-400 text-zinc-950 shadow-sm'
                      : 'text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="border-t border-white/10 p-3 space-y-2">
          <button
            onClick={toggleLang}
            className="w-full flex items-center justify-between rounded bg-zinc-800 hover:bg-zinc-700 px-3 py-1.5 text-xs text-zinc-200"
          >
            <span className="flex items-center gap-1.5">
              <Languages className="h-3.5 w-3.5 text-zinc-400" />
              {lang === 'en' ? 'English / हिन्दी' : 'हिन्दी / English'}
            </span>
            <span className="rounded bg-zinc-500/20 px-1.5 py-0.5 text-[10px] font-bold text-zinc-300">
              {lang.toUpperCase()}
            </span>
          </button>

          <div className="flex items-center justify-between text-xs px-1">
            <div className="truncate">
              <div className="font-semibold text-white truncate">{user?.name}</div>
              <div className="text-zinc-400">
                {user?.role === 'OWNER' ? t.roleOwner : t.roleOperator}
              </div>
            </div>
            <button
              onClick={logout}
              title={t.logout}
              className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 flex flex-col">
        <header className="no-print sticky top-0 z-20 flex h-16 items-center border-b border-zinc-200/80 bg-[#fafafa]/90 px-4 backdrop-blur lg:hidden">
          <button onClick={() => setMobileOpen(true)} className="rounded-lg p-2 text-zinc-700 hover:bg-white" aria-label="Open navigation"><Menu className="h-5 w-5" /></button>
          <div className="ml-2 truncate text-sm font-bold text-zinc-900">{settings?.shopName || t.appTitle}</div>
        </header>
        <div className="flex-1 p-4 sm:p-6 lg:p-7 overflow-auto">
          <Outlet />
        </div>
        <MicronsollFooter tone="light" showDbBadge brandName={settings?.shopName} />
      </main>
    </div>
  );
};
