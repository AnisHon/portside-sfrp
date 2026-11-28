import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { LocaleCode } from '../shared/types';
import { en } from './locales/en';
import { zhCN } from './locales/zh-CN';

type DotNestedKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : DotNestedKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type TranslationKey = DotNestedKeys<typeof en>;

export interface LocaleMeta {
  code: LocaleCode;
  label: string;
  shortLabel: string;
}

export const SUPPORTED_LOCALES: LocaleMeta[] = [
  { code: 'zh-CN', label: '简体中文', shortLabel: '中文' },
  { code: 'en', label: 'English', shortLabel: 'EN' },
];

const MESSAGES: Record<LocaleCode, Record<string, unknown>> = {
  en: en as unknown as Record<string, unknown>,
  'zh-CN': zhCN as unknown as Record<string, unknown>,
};

const STORAGE_KEY = 'portside-locale';

export function detectInitialLocale(): LocaleCode {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'zh-CN') return saved;
    } catch {
      // Ignore storage access errors
    }
    const navLang = (navigator.language || '').toLowerCase();
    if (navLang.startsWith('zh')) return 'zh-CN';
    if (navLang) return 'en';
  }
  return 'zh-CN';
}

function resolveKey(dict: Record<string, unknown>, key: string): string | undefined {
  const parts = key.split('.');
  let current: unknown = dict;
  for (const part of parts) {
    if (current && typeof current === 'object' && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof current === 'string' ? current : undefined;
}

export type TranslateFn = (key: TranslationKey, vars?: Record<string, string | number>) => string;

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
    setLocaleState(code);
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const t = useCallback<TranslateFn>(
    (key, vars) => {
      const template =
        resolveKey(MESSAGES[locale], key) ??
        resolveKey(MESSAGES.en, key) ??
        key;
      if (!vars) return template;
      return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
        k in vars ? String(vars[k]) : `{${k}}`
      );
    },
    [locale]
  );

  useEffect(() => {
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
