import en from './en.json';
import hi from './hi.json';
import ur from './ur.json';
// Hinglish: Hindi and English as people text it, in Roman script, heard in the Hindi voice; any string not written yet
// falls back to English (owner 2026-11-28: "keep hinglish option as well")
import hl from './hl.json';

export type Lang = 'en' | 'hi' | 'ur' | 'hl';
type Dict = Record<string, string>;

const DICTS: Record<Lang, Dict> = { en, hi, ur, hl };
export const LANGS: Lang[] = ['en', 'hi', 'ur', 'hl'];
export const RTL: Record<Lang, boolean> = { en: false, hi: false, ur: true, hl: false };

/** More strings from a module that keeps its own (src/combat/strings.ts). */
export function addStrings(d: Partial<Record<Lang, Dict>>) { for (const l of LANGS) Object.assign(DICTS[l], d[l] ?? {}); }
/** Strings for keys no dictionary has yet (src/game/branch/l10n.ts): whatever addStrings brings, before or after, wins. */
export function addMissingStrings(d: Partial<Record<Lang, Dict>>) {
  for (const l of LANGS) for (const [k, v] of Object.entries(d[l] ?? {})) if (!(k in DICTS[l])) DICTS[l][k] = v;
}

let current: Lang = 'en';
const listeners = new Set<() => void>();
/** Player-chosen strings that win over every dictionary (custom crew names). */
let overrides: Record<string, string> = {};

/**
 * Translate a key. Besides `{param}` placeholders, strings may reference crew
 * names: `{n:medic}` is the full name and `{f:medic}` the first name, so
 * player-customised names flow into every line of dialogue.
 */
export function t(key: string, params?: Record<string, string | number>): string { return tIn(current, key, params); }

/** Is there a string for this key? */
export function has(key: string) { return key in DICTS[current] || key in DICTS.en; }

/** Keys shown in English because the chosen language has no text for them (missing data: logged once per key, and
 *  read by tools/l10n_smoke.py, which wants none). */
export const englishShown: { key: string; lang: Lang }[] = [];
function english(lang: Lang, key: string): string | undefined {
  const s = DICTS.en[key];
  if (s !== undefined && lang !== 'en' && !englishShown.some((e) => e.key === key && e.lang === lang)) {
    englishShown.push({ key, lang });
    console.warn(`[i18n] no ${lang} text for ${key}: English shown`);
  }
  return s;
}

/** Same as t() in a chosen language: subtitles can differ from the game language. */
export function tIn(lang: Lang, key: string, params?: Record<string, string | number>): string {
  let s = overrides[key] ?? (female ? DICTS[lang][`g.f.${key}`] : undefined) ?? DICTS[lang][key] ?? english(lang, key) ?? key;
  if (s.includes('{lin}')) s = s.split('{lin}').join(tIn(lang, `lin.${lineage}`));
  if (params) for (const k in params) s = s.split(`{${k}}`).join(String(params[k]));
  if (s.includes('{n:') || s.includes('{f:')) {
    s = s.replace(/\{([nf]):([a-z]+)\}/g, (_, kind: string, id: string) => {
      const full = tIn(lang, `crew.${id}.name`);
      return kind === 'n' ? full : full.trim().split(/\s+/)[0];
    });
  }
  return s;
}

/** Replace the active override table (e.g. custom names) and refresh the UI. */
export function setOverrides(o: Record<string, string>) {
  overrides = { ...o };
  applyI18n(document.body);
  listeners.forEach((f) => f());
}

let female = false;
let lineage = 'ulari';
/** Player's grammar and lineage: `g.f.<key>` entries win for a female player. */
export function setPlayer(p: { gender: 'm' | 'f'; lineage: string }) {
  female = p.gender === 'f'; lineage = p.lineage;
  applyI18n(document.body);
  listeners.forEach((f) => f());
}
export function playerFemale() { return female; }

/** Has the player given this crewmate a custom name? */
export function isRenamed(id: string): boolean { return `crew.${id}.name` in overrides; }

/** Dictionary value, ignoring overrides (used to show defaults). */
export function tDefault(key: string): string {
  return DICTS[current][key] ?? DICTS.en[key] ?? key;
}

export function langName(l: Lang) {
  return DICTS[l]['lang.name'];
}

export function getLang() {
  return current;
}

export function setLang(l: Lang) {
  current = l;
  const html = document.documentElement;
  html.lang = l;
  html.dir = RTL[l] ? 'rtl' : 'ltr';
  document.body.classList.remove('lang-en', 'lang-hi', 'lang-ur', 'lang-hl');
  document.body.classList.add(`lang-${l}`);
  applyI18n(document.body);
  listeners.forEach((f) => f());
}

export function onLangChange(f: () => void) {
  listeners.add(f);
}

/** Fill every [data-i18n] element under root with its translated text. */
export function applyI18n(root: ParentNode) {
  root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n!);
  });
}
