import React, { createContext, useContext, useState } from 'react';
import { Lang, translations } from './translations';

type TranslationDict = (typeof translations)['en'];

interface I18nContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
  t: TranslationDict;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Lang>(() => {
    const saved = localStorage.getItem('balaji_lang');
    return saved === 'hi' ? 'hi' : 'en';
  });

  const setLang = (next: Lang) => {
    setLangState(next);
    localStorage.setItem('balaji_lang', next);
  };

  const toggleLang = () => setLang(lang === 'en' ? 'hi' : 'en');

  return (
    <I18nContext.Provider
      value={{
        lang,
        setLang,
        toggleLang,
        t: translations[lang] as unknown as TranslationDict,
      }}
    >
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
