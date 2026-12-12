import { be } from "./locales/be.ts";
import { de } from "./locales/de.ts";
import { en, type Key } from "./locales/en.ts";
import { pl } from "./locales/pl.ts";
import { ru } from "./locales/ru.ts";

export type { Key };

export const dictionaries: Record<string, Record<Key, string>> = { en, ru, pl, de, be };
export const LANGUAGE_NAMES = { en: "English", ru: "Русский", pl: "Polski", de: "Deutsch", be: "Biełaruskaja" };
let current: Record<Key, string> = en;

export function setLanguage(choice: string, appLanguage: string) {
  const code = choice === "auto" ? appLanguage : choice;
  current = dictionaries[code.slice(0, 2)] ?? en;
}

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  // {{title}} stays as is, only {title} is replaced
  return current[key].replace(/(?<!\{)\{(\w+)\}(?!\})/g, (all, name) => String(vars[name] ?? all));
}

// the heading may have been written in another UI language
export function allLanguages(key: Key): string[] {
  return Object.values(dictionaries).map((dictionary) => dictionary[key]);
}
