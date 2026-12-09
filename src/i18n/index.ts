import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import type { Language } from "@/types/contracts";
import en from "./locales/en.json";
import es from "./locales/es.json";

export const SUPPORTED_LANGUAGES: readonly Language[] = ["es", "en"];

/** New installs start in English; the welcome screen has the language picker at the top. */
export const DEFAULT_LANGUAGE: Language = "en";
/** Last language applied, so the window opens in it before the settings arrive (no flash). */
export const LANGUAGE_STORAGE_KEY = "cobalt.language";

function rememberedLanguage(): Language {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return saved === "es" || saved === "en" ? saved : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

const initialLanguage = rememberedLanguage();

function groupThousands(value: number, lng?: string): string {
  const locale = lng?.startsWith("es") ? "es-ES" : "en-US";
  return new Intl.NumberFormat(locale, { useGrouping: "always" }).format(value);
}

/**
 * i18next formatter module (replaces the built-in one, unused here: no `{{x, fmt}}` in the
 * locales). With `alwaysFormat` it sees every interpolated value.
 */
const countFormatter = {
  type: "formatter" as const,
  init() {},
  add() {},
  addCached() {},
  format(value: unknown, _format: string | undefined, lng: string | undefined, options?: { interpolationkey?: string }) {
    return typeof value === "number" &&
      Number.isInteger(value) &&
      Math.abs(value) >= 1000 &&
      !RAW_NUMBER_KEYS.has(options?.interpolationkey ?? "")
      ? groupThousands(value, lng)
      : value;
  },
};

/** Interpolation keys whose numbers are identifiers, not amounts. */
const RAW_NUMBER_KEYS = new Set(["year", "version", "id", "line", "start", "end", "page", "port"]);

if (typeof document !== "undefined") {
  document.documentElement.lang = initialLanguage;
}

void i18n.use(initReactI18next).use(countFormatter).init({
  resources: { es: { translation: es }, en: { translation: en } },
  lng: initialLanguage,
  fallbackLng: "en",
  supportedLngs: [...SUPPORTED_LANGUAGES],
  // Every interpolated count shows the locale's thousands separator ("12.633" in ES) through
  // the formatter module above; years, line numbers, ids and versions stay raw.
  interpolation: { escapeValue: false, alwaysFormat: true },
  returnNull: false,
});

export default i18n;
