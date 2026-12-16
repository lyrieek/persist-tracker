import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import enUS from "./locales/en-US.json";
import zhCN from "./locales/zh-CN.json";

export const LANG_STORAGE_KEY = "persist-tracker:lang";
export const SUPPORTED_LANGS = ["zh-CN", "en-US"] as const;
export type SupportedLang = (typeof SUPPORTED_LANGS)[number];

export function detectLang(): SupportedLang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "zh-CN" || saved === "en-US") return saved;
  } catch {
    /* storage unavailable (e.g. file:// with blocked storage) */
  }
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return nav.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

void i18next.use(initReactI18next).init({
  lng: detectLang(),
  fallbackLng: "zh-CN",
  interpolation: { escapeValue: false },
  resources: {
    "zh-CN": { translation: zhCN },
    "en-US": { translation: enUS },
  },
});

i18next.on("languageChanged", (lng) => {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lng);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = lng;
});

export { default as i18n } from "i18next";

export function setLanguage(lang: SupportedLang): void {
  void i18next.changeLanguage(lang);
}
