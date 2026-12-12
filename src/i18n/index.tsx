import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import type { LocaleCode } from '../shared/types';
import languages from './languages.json';
import { SUPPORTED_LOCALES, translator, type LocaleMeta, type TranslateFn } from './messages';
export type { TranslationKey, TranslateFn } from './messages';

const STORAGE_KEY = 'portside-locale';

export function detectInitialLocale(): LocaleCode {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && Object.hasOwn(languages, saved)) return saved as LocaleCode;
    } catch {
      // Ignore storage access errors
    }
    for (const lang of navigator.languages) {
      const match = SUPPORTED_LOCALES.find(item => item.code === lang)
        ?? SUPPORTED_LOCALES.find(item => item.code.split('-')[0] === lang.split('-')[0]);
      if (match) return match.code;
    }
  }
  return 'en';
}

interface I18nContextValue {
  locale: LocaleCode;
  setLocale: (code: LocaleCode) => void;
  t: TranslateFn;
  locales: LocaleMeta[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<LocaleCode>(detectInitialLocale);

  const setLocale = useCallback((code: LocaleCode) => {
    document.documentElement.lang = code;
    setLocaleState(code);
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const t = useMemo(() => translator(locale), [locale]);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
    document.title = t('app.title');
  }, [locale, t]);

  const value = useMemo(
    () => ({ locale, setLocale, t, locales: SUPPORTED_LOCALES }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}
