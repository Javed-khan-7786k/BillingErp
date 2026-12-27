import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, Languages, Lock, ShieldCheck, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { MicronsollFooter } from '../components/MicronsollFooter';

export const SetupPage: React.FC = () => {
  const { completeSetup, appName } = useAuth();
  const { lang, toggleLang } = useI18n();
  const navigate = useNavigate();

  const [step, setStep] = useState<1 | 2>(1);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    shopName: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    stateName: 'UTTAR PRADESH',
    stateCode: '09',
    gstin: '',
    dlNo: '',
    phone: '',
    jurisdiction: '',
    challanPrefix: 'A',
    invoicePrefix: 'INV',
    defaultIsGst: false,
    ownerName: '',
    username: '',
    password: '',
    confirmPassword: '',
  });

  const handleNext = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!form.shopName.trim()) {
      setError('Business / Shop name is required.');
      return;
    }
    if (!/^\d{2}$/.test(form.stateCode.trim())) {
      setError('State Code must be a 2-digit GST code (e.g. 09, 07, 27).');
      return;
    }
    if (!form.jurisdiction.trim() && !form.city.trim()) {
      setError('Please enter City or Jurisdiction City.');
      return;
    }
    if (!form.jurisdiction.trim() && form.city.trim()) {
      setForm((prev) => ({ ...prev, jurisdiction: prev.city.trim().toUpperCase() }));
    }
    setStep(2);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!form.ownerName.trim()) {
      setError('Owner full name is required.');
      return;
    }
    if (form.username.trim().length < 3) {
      setError('Username must be at least 3 characters.');
      return;
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(form.username.trim())) {
      setError('Username can only contain letters, numbers, dot, underscore, or hyphen.');
      return;
    }
    if (form.password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (form.password !== form.confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await completeSetup({
        shopName: form.shopName.trim(),
        addressLine1: form.addressLine1.trim(),
        addressLine2: form.addressLine2.trim(),
        city: form.city.trim(),
        stateName: form.stateName.trim(),
        stateCode: form.stateCode.trim(),
        gstin: form.gstin.trim(),
        dlNo: form.dlNo.trim(),
        phone: form.phone.trim(),
        jurisdiction: (form.jurisdiction || form.city).trim().toUpperCase(),
        challanPrefix: form.challanPrefix.trim() || 'A',
        invoicePrefix: form.invoicePrefix.trim() || 'INV',
        defaultIsGst: form.defaultIsGst,
        ownerName: form.ownerName.trim(),
        username: form.username.trim().toLowerCase(),
        password: form.password,
      });
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col bg-[#111111]"
      style={{
        backgroundImage:
          'radial-gradient(circle at 20% 10%, rgba(255, 255, 255, .14), transparent 30%)',
      }}
    >
      <div className="flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-2xl rounded-2xl bg-white p-6 sm:p-8 shadow-2xl border border-white/30">
          {/* Header */}
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700 mb-3">
                <ShieldCheck className="h-3.5 w-3.5" />
                {lang === 'hi' ? 'प्रथम बार सेटअप' : 'First-Time Setup'}
              </div>
              <h1 className="text-2xl font-extrabold text-zinc-900 tracking-tight">
                {lang === 'hi' ? `${appName} सेटअप करें` : `Set up ${appName}`}
              </h1>
              <p className="text-sm text-zinc-500 mt-1">
                {lang === 'hi'
                  ? 'डेटाबेस में कोई यूज़र नहीं मिला। शुरू करने के लिए अपनी दुकान और मालिक खाता बनाएं।'
                  : 'No user found in the database. Configure your business profile and create the owner account to get started.'}
              </p>
            </div>
            <button
              type="button"
              onClick={toggleLang}
              className="shrink-0 flex items-center gap-1 rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-100"
            >
              <Languages className="h-3.5 w-3.5 text-zinc-600" />
              {lang === 'en' ? 'हिन्दी' : 'English'}
            </button>
          </div>

          {/* Step Indicator */}
          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={() => setStep(1)}
              className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                step === 1
                  ? 'bg-[#111111] text-white'
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              }`}
            >
              {step === 2 ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Building2 className="h-3.5 w-3.5" />}
              1. {lang === 'hi' ? 'दुकान विवरण' : 'Business Profile'}
            </button>
            <div className="h-px flex-1 bg-zinc-200" />
            <div
              className={`flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold ${
                step === 2
                  ? 'bg-[#111111] text-white'
                  : 'bg-zinc-100 text-zinc-500'
              }`}
            >
              <User className="h-3.5 w-3.5" />
              2. {lang === 'hi' ? 'मालिक खाता' : 'Owner Account'}
            </div>
          </div>

          {error && (
            <div className="mt-4 rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          {step === 1 ? (
            <form onSubmit={handleNext} className="mt-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'व्यवसाय / दुकान का नाम *' : 'Business / Shop Name *'}
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Sharma Trading Co."
                    value={form.shopName}
                    onChange={(e) => setForm({ ...form, shopName: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'पता (लाइन 1)' : 'Address Line 1'}
                  </label>
                  <input
                    type="text"
                    placeholder="Main Market"
                    value={form.addressLine1}
                    onChange={(e) => setForm({ ...form, addressLine1: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'फ़ोन नंबर' : 'Phone'}
                  </label>
                  <input
                    type="text"
                    placeholder="+91 98XXXXXXXX"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'शहर *' : 'City *'}
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. GORAKHPUR"
                    value={form.city}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        city: e.target.value,
                        jurisdiction: form.jurisdiction || e.target.value.toUpperCase(),
                      })
                    }
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'न्यायालय क्षेत्र (Jurisdiction) *' : 'Jurisdiction City *'}
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. GORAKHPUR"
                    value={form.jurisdiction}
                    onChange={(e) => setForm({ ...form, jurisdiction: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'राज्य का नाम' : 'State Name'}
                  </label>
                  <input
                    type="text"
                    value={form.stateName}
                    onChange={(e) => setForm({ ...form, stateName: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'GST राज्य कोड (2 अंक) *' : 'GST State Code (2 digits) *'}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={2}
                    placeholder="09"
                    value={form.stateCode}
                    onChange={(e) => setForm({ ...form, stateCode: e.target.value.replace(/\D/g, '') })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    GSTIN (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="09XXXXX0000X1ZX"
                    value={form.gstin}
                    onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    DL No. (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Drug License / Reg. No."
                    value={form.dlNo}
                    onChange={(e) => setForm({ ...form, dlNo: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'चालान उपसर्ग' : 'Challan Prefix'}
                  </label>
                  <input
                    type="text"
                    maxLength={10}
                    value={form.challanPrefix}
                    onChange={(e) => setForm({ ...form, challanPrefix: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'इनवॉइस उपसर्ग' : 'Invoice Prefix'}
                  </label>
                  <input
                    type="text"
                    maxLength={10}
                    value={form.invoicePrefix}
                    onChange={(e) => setForm({ ...form, invoicePrefix: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.defaultIsGst}
                  onChange={(e) => setForm({ ...form, defaultIsGst: e.target.checked })}
                  className="h-4 w-4 rounded border-zinc-300 text-zinc-900"
                />
                <span>
                  {lang === 'hi'
                    ? 'नए चालान में GST डिफ़ॉल्ट रूप से चालू रखें'
                    : 'Enable GST by default on new challans'}
                </span>
              </label>

              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-lg bg-[#111111] px-5 py-2.5 text-sm font-semibold text-white hover:bg-zinc-800"
                >
                  {lang === 'hi' ? 'आगे बढ़ें' : 'Next: Owner Account'}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-zinc-700 mb-1">
                  {lang === 'hi' ? 'मालिक का पूरा नाम *' : 'Owner Full Name *'}
                </label>
                <div className="relative">
                  <User className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    placeholder="e.g. Rajesh Sharma"
                    value={form.ownerName}
                    onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-zinc-700 mb-1">
                  {lang === 'hi' ? 'लॉगिन यूज़रनेम *' : 'Admin Username *'}
                </label>
                <div className="relative">
                  <User className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
                  <input
                    type="text"
                    required
                    minLength={3}
                    placeholder="e.g. admin"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'पासवर्ड (न्यूनतम 8 अक्षर) *' : 'Password (min 8 chars) *'}
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                      className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-zinc-700 mb-1">
                    {lang === 'hi' ? 'पासवर्ड पुष्टि करें *' : 'Confirm Password *'}
                  </label>
                  <div className="relative">
                    <Lock className="h-4 w-4 text-zinc-400 absolute left-3 top-2.5" />
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={form.confirmPassword}
                      onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
                      className="w-full rounded-md border border-zinc-300 pl-9 pr-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setStep(1);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-4 py-2.5 text-sm font-semibold text-zinc-700 hover:bg-zinc-100"
                >
                  <ArrowLeft className="h-4 w-4" />
                  {lang === 'hi' ? 'पीछे' : 'Back'}
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#111111] px-5 py-2.5 text-sm font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {submitting
                    ? lang === 'hi'
                      ? 'सेटअप हो रहा है...'
                      : 'Finishing Setup...'
                    : lang === 'hi'
                      ? 'सेटअप पूरा करें'
                      : 'Complete Setup & Launch'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
      <MicronsollFooter tone="dark" showDbBadge brandName={form.shopName || appName} className="border-t border-white/10" />
    </div>
  );
};
