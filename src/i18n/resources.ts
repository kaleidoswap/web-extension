// Assembles the per-language files in ./locales into the i18next resource
// bundle. Edit translations in ./locales/<lang>.ts, not here.
import { en } from "./locales/en";
import { phoneWalletScreenEn } from "./locales/phone-wallet-en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { de } from "./locales/de";
import { pt } from "./locales/pt";
import { ja } from "./locales/ja";
import { it } from "./locales/it";
import { ko } from "./locales/ko";
import { zh } from "./locales/zh";

export const resources = {
  en: { translation: { ...en, phoneWallet: { ...en.phoneWallet, ...phoneWalletScreenEn } } },
  es: { translation: es },
  fr: { translation: fr },
  de: { translation: de },
  pt: { translation: pt },
  ja: { translation: ja },
  it: { translation: it },
  ko: { translation: ko },
  zh: { translation: zh },
} as const;
