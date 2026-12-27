import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Languages, Lock, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { MicronsollFooter } from '../components/MicronsollFooter';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const { lang, toggleLang, t } = useI18n();
  const navigate = useNavigate();

  const [username, setUsername] = useState('owner');
  const [password, setPassword] = useState('owner123');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username, password);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#111111]" style={{ backgroundImage: 'radial-gradient(circle at 20% 10%, rgba(255, 255, 255, .16), transparent 28%)' }}>
      <div className="flex-1 flex items-center justify-center px-4 py-8">
      <div className="w-full max-w-md rounded-2xl bg-white p-7 shadow-2xl border border-white/30">
        <div className="flex items-start justify-between">
          <div>
            <div className="mb-3 h-1 w-10 rounded-full bg-zinc-400" />
            <h1 className="text-2xl font-extrabold text-zinc-900 tracking-wide">
              {t.appTitle}
            </h1>
            <p className="text-sm text-zinc-500">{t.appSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={toggleLang}
            className="flex items-center gap-1 rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
          >
            <Languages className="h-3.5 w-3.5 text-zinc-600" />
            {lang === 'en' ? 'हिन्दी' : 'English'}
          </button>
        </div>

        <h2 className="mt-6 text-base font-semibold text-zinc-800">{t.loginTitle}</h2>

        {error && (
          <div className="mt-3 rounded-md bg-zinc-50 border border-zinc-200 px-3 py-2 text-sm text-zinc-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.username}
            </label>
            <div className="relative">
              <User className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
                className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-zinc-600 mb-1">
              {t.password}
            </label>
            <div className="relative">
              <Lock className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-[#111111] py-2.5 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
          >
            {submitting ? t.signingIn : t.signIn}
          </button>
        </form>

        <div className="mt-5 rounded-md bg-zinc-50 border border-zinc-200 p-3 text-xs text-zinc-600">
          <div className="font-semibold text-zinc-700 mb-1">Default Seed Credentials:</div>
          <div>Owner: <code className="font-mono">owner / owner123</code></div>
          <div>Operator: <code className="font-mono">operator / oper123</code></div>
        </div>
      </div>
      </div>
      <MicronsollFooter tone="dark" showDbBadge className="border-t border-white/10" />
    </div>
  );
};
