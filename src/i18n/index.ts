import React, { useContext } from "react";
import en from "./locales/en.json";
import es from "./locales/es.json";
import { I18nContext, type LanguageCode, type I18nContextValue } from "./context";
import { resolveTranslation } from "./translate";

export type { LanguageCode } from "./context";

const LOCALES: Record<LanguageCode, typeof en> = { en, es };

export const AVAILABLE_LANGUAGES: { code: LanguageCode; label: string }[] = [
  { code: "en", label: "English" },
  { code: "es", label: "Español" },
];

const fallbackContext: I18nContextValue = {
  lang: "en",
  setLang: () => {},
  t: (path) => resolveTranslation(en, en, path),
};

export function I18nProvider({
  lang,
  setLang,
  children,
}: {
  lang: LanguageCode;
  setLang: (lang: LanguageCode) => void;
  children: React.ReactNode;
}) {
  const dict = LOCALES[lang] ?? en;
  const t = (path: string): string => resolveTranslation(dict, en, path);
  return React.createElement(
    I18nContext.Provider,
    { value: { lang, setLang, t } },
    children
  );
}

export function useI18n() {
  // A transient missing provider must not turn every known UI label into a raw key.
  return useContext(I18nContext) ?? fallbackContext;
}
