import React, { useEffect, useState } from 'react';
import { Database } from 'lucide-react';

interface MicronsollFooterProps {
  tone?: 'light' | 'dark';
  showDbBadge?: boolean;
  brandName?: string;
  className?: string;
}

interface HealthResponse {
  ok?: boolean;
  appName?: string;
  database?: 'sqlite' | 'mongodb';
  dbLabel?: string;
}

const DEFAULT_APP_NAME = 'Billing ERP';

const API_BASE = import.meta.env.VITE_API_URL || '/api';

export const MicronsollLogo: React.FC<{ tone?: 'light' | 'dark'; size?: number }> = ({
  tone = 'light',
  size = 20,
}) => {
  const isDark = tone === 'dark';
  const tileFill = isDark ? '#27272a' : '#111111';
  const tileStroke = isDark ? 'rgba(255,255,255,0.16)' : 'rgba(17,17,17,0.15)';
  const accent = isDark ? '#f4f4f5' : '#ffffff';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="1"
        y="1"
        width="26"
        height="26"
        rx="7"
        fill={tileFill}
        stroke={tileStroke}
        strokeWidth="1.2"
      />
      {/* Stylized geometric "M" circuit/prism emblem for Micronsoll */}
      <path
        d="M7 19.5V8.5L14 15L21 8.5V19.5"
        stroke={accent}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="14" cy="19.2" r="1.7" fill="#38bdf8" />
    </svg>
  );
};

export const MicronsollFooter: React.FC<MicronsollFooterProps> = ({
  tone = 'light',
  showDbBadge = false,
  brandName,
  className = '',
}) => {
  const [dbLabel, setDbLabel] = useState<string | null>(null);
  const [dbEngine, setDbEngine] = useState<'sqlite' | 'mongodb' | null>(null);
  const [healthAppName, setHealthAppName] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE}/health`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthResponse | null) => {
        if (!active || !data) return;
        const engine = data.database === 'mongodb' ? 'mongodb' : 'sqlite';
        setDbEngine(engine);
        setDbLabel(data.dbLabel || (engine === 'mongodb' ? 'MongoDB' : 'SQLite'));
        if (typeof data.appName === 'string' && data.appName.trim()) {
          setHealthAppName(data.appName.trim());
        }
      })
      .catch(() => {
        // leave silent when offline
      });
    return () => {
      active = false;
    };
  }, []);

  const displayName = (brandName || '').trim() || healthAppName || DEFAULT_APP_NAME;
  const isDark = tone === 'dark';

  return (
    <footer
      className={`no-print flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3 text-xs ${
        isDark
          ? 'text-zinc-400'
          : 'border-t border-zinc-200/80 bg-white/75 backdrop-blur text-zinc-500'
      } ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {showDbBadge && dbLabel && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              isDark
                ? 'border-white/15 bg-white/5 text-zinc-300'
                : dbEngine === 'mongodb'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-zinc-200 bg-zinc-50 text-zinc-600'
            }`}
          >
            <Database className="h-3 w-3 shrink-0" />
            <span>DB: {dbLabel}</span>
          </span>
        )}
        <span className={isDark ? 'text-zinc-500' : 'text-zinc-400'}>
          © {new Date().getFullYear()} {displayName}
        </span>
      </div>

      <div className="inline-flex items-center gap-2 ml-auto">
        <span className={isDark ? 'text-zinc-400' : 'text-zinc-500'}>Powered by</span>
        <span className="inline-flex items-center gap-1.5">
          <MicronsollLogo tone={tone} size={20} />
          <span
            className={`font-bold tracking-wide ${
              isDark ? 'text-zinc-100' : 'text-zinc-900'
            }`}
          >
            Micronsole
          </span>
        </span>
      </div>
    </footer>
  );
};
