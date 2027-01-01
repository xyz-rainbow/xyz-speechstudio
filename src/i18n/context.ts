import { createContext } from "react";

export type LanguageCode = "en" | "es";

export interface I18nContextValue {
  lang: LanguageCode;
  setLang: (lang: LanguageCode) => void;
  t: (path: string) => string;
}

// Keep context identity independent of hot-reloaded locale dictionaries.
export const I18nContext = createContext<I18nContextValue | null>(null);
