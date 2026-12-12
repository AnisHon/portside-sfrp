import type { LocaleCode } from '../shared/types';
import languages from './languages.json';
import type en from './locales/en.json';

type DotNestedKeys<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : DotNestedKeys<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type TranslationKey = DotNestedKeys<typeof en>;

export interface LocaleMeta {
  code: LocaleCode;
  label: string;
}

export const SUPPORTED_LOCALES: LocaleMeta[] = Object.entries(languages).map(([code, label]) => ({
  code: code as LocaleCode,
  label,
}));

const catalogs = import.meta.glob<Record<string, unknown>>('./locales/*.json', {
  eager: true,
  import: 'default',
});
const MESSAGES = Object.fromEntries(SUPPORTED_LOCALES.map(({ code }) => [
  code, catalogs[`./locales/${code}.json`],
])) as Record<LocaleCode, Record<string, unknown>>;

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

export function translator(locale: LocaleCode): TranslateFn {
  return (key, vars) => {
    const template = resolveKey(MESSAGES[locale], key) ?? resolveKey(MESSAGES.en, key) ?? key;
    if (!vars) return template;
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, name) =>
      Object.hasOwn(vars, name) ? String(vars[name]) : token
    );
  };
}

export function translate(key: TranslationKey, vars?: Record<string, string | number>) {
  const code = document.documentElement.lang;
  return translator(Object.hasOwn(languages, code) ? code as LocaleCode : 'en')(key, vars);
}
