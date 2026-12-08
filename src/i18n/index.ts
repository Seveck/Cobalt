import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import type { Language } from "@/types/contracts";
import en from "./locales/en.json";
import es from "./locales/es.json";

export const SUPPORTED_LANGUAGES: readonly Language[] = ["es", "en"];

/**
 * Detect OS/browser preferred language using the same rule as the Rust backend:
 * Spanish if the locale starts with `"es"`, otherwise English.
 */
export function detectOsLanguage(): Language {
  if (typeof navigator === "undefined") return "en";
  const raw = (navigator.language || navigator.languages?.[0] || "").trim().toLowerCase();
  return raw.startsWith("es") ? "es" : "en";
}

const initialLanguage = detectOsLanguage();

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
