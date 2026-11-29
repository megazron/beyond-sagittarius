// localStorage persistence for game progress and player settings.
import { migrateNames } from './crew';
import type { Binds } from '../game/input';
import { defaultLook, PlayerLook, CrewSkins } from '../characters/custom';
import { emptyBranch, normaliseBranch } from '../game/branch/engine';
import type { BranchState } from '../game/branch/types';

export interface SaveData {
  version: 1;
  level: number; // current level index (1-based)
  completed: number[];
  stats: { health: number; thirst: number; hunger: number; stamina: number };
  inventory: Record<string, number>;
  /** What the crew's work on their own stages bought you: map pins, a sure build, a tireless day. */
  favours?: { pins?: [number, number][]; sure?: boolean; tirelessDay?: number };
  pos: [number, number, number];
  yaw: number;
  timeOfDay: number; // hours 0-24
  day: number;
  flags: Record<string, boolean>;
  /** What the arrivals did to each of the six and how far it has healed (game/injury.ts): `<crew>.<part>` = 0..1. */
  wounds?: Record<string, number>;
  collected: string[]; // ids of picked-up world items
  /** Custom crew names chosen on the pre-game screen (missing = default). */
  names?: Partial<Record<string, string>>;
  /** The player's character-creator choices. */
  player?: PlayerLook;
  /** Cosmetic skins for the crew. */
  skins?: CrewSkins;
  /** Number of times the night predator was driven off (level 7). */
  houndHits?: number;
  /** Bites taken from the predator; deaths so far (the narrator keeps score). */
  bites?: number;
  deaths?: number;
  /** Tech ids discovered so far, in order (game/tech/data.ts). */
  discoveries?: string[];
  /** Minigames ruined; the crew and the narrator keep score. */
  crafts?: { failed: number };
  /** Trust, the personality record, the decisions log and who is still alive. */
  branch: BranchState;
  /** Set on a chapter replay, which lives in its own slot. */
  replay?: number;
  savedAt: number;
}

export interface Settings {
  lang: 'en' | 'hi' | 'ur' | 'hl';
  sensitivity: number;
  invertY: boolean;
  volume: number;
  voiceVolume: number;
  musicVolume: number;
  sfxVolume: number;
  muted: boolean;
  subtitles: boolean;
  /** Subtitle language, independent of the game: 'same', en, hi, ur or off. */
  subLang: 'same' | 'en' | 'hi' | 'ur' | 'hl' | 'off';
  /** Spoken language: 'same' follows the game language. */
  voiceLang: 'same' | 'en' | 'hi' | 'ur' | 'hl';
  /** Skins opened with a code; stays open for every save on this device. */
  unlocked?: string[];
  /** Chosen crew skins, used for new games. */
  skins?: CrewSkins;
  showFps: boolean;
  /** Remapped keys and pad buttons (missing = defaults). */
  binds?: Binds;
  /** Controller rumble. */
  vibration?: boolean;
  /** Accessibility: choices and quick-time moments wait for the player. */
  noTimers?: boolean;
  /** Accessibility, the choice layer's look (ui/moment.css): large text, high contrast, calm motion. */
  moLarge?: boolean;
  moContrast?: boolean;
  moStill?: boolean;
  /** "Previously" on Continue: always, after a break of 20 minutes (the default), or never. */
  recap?: 'always' | 'break' | 'never';
  /** Path branches taken in any run on this device (the path tree unmasks them). */
  paths?: string[];
  /** Skip the playable Zenvora prologue on new games (for replays). */
  skipPrologue?: boolean;
  /** Fights: difficulty and the accessibility switches (src/combat/combat.ts). */
  combat?: { difficulty: 'story' | 'normal' | 'hard'; aim: 0 | 1 | 2; hold: boolean; slowMo: boolean; numbers: boolean; shake: boolean; asked?: boolean };
  /** Frames a second at most: 0 or missing = the preset's own (phones 60, Low 30, computers the display's), else 30 or 60. */
  fpsCap?: number;
  /** Set from the title-screen settings: run the tutorial on the next session. */
  replayTutorial?: boolean;
}

const SAVE_KEY = 'bs-save-v1';
const REPLAY_KEY = 'bs-save-replay-v1';
/** The cheat menu's jumps (src/cheat): their own slot, so a test session never writes the real save. */
const CHEAT_KEY = 'bs-save-cheat-v1';
const SETTINGS_KEY = 'bs-settings-v1';

/**
 * A chapter replay writes to its own slot, so a second run through a chapter
 * can never rewrite the choices of the main story.
 */
let slotKey = SAVE_KEY;
export function useSlot(slot: 'main' | 'replay' | 'cheat') { slotKey = slot === 'main' ? SAVE_KEY : slot === 'cheat' ? CHEAT_KEY : REPLAY_KEY; }
/** A cheat session is on while the cheat slot is in use (the title screen goes back to the main slot). */
export const inCheatSlot = () => slotKey === CHEAT_KEY;

export function loadSave(): SaveData | null {
  try {
    const raw = localStorage.getItem(slotKey);
    if (!raw) return null;
    const d = JSON.parse(raw) as SaveData;
    if (d.version !== 1) return null;
    // saves from the 0.1 slice predate these fields
    d.inventory = { ...emptyInventory(), ...d.inventory };
    d.flags ??= {};
    d.collected ??= [];
    // only the player names themselves now; the crew keep their call-signs
    const own = migrateNames(d.names).scientist;
    d.names = own ? { scientist: own } : {};
    d.player = { ...defaultLook(), ...(d.player ?? {}), name: d.player?.name ?? own ?? '' };
    d.skins ??= {};
    d.discoveries ??= [];
    d.crafts ??= { failed: 0 };
    d.branch = normaliseBranch(d.branch);
    return d;
  } catch {
    return null;
  }
}

export function writeSave(d: SaveData) {
  d.savedAt = Date.now();
  localStorage.setItem(slotKey, JSON.stringify(d));
}

export function clearSave() {
  localStorage.removeItem(slotKey);
}

export function emptyInventory(): Record<string, number> {
  return { stone: 0, branch: 0, fruit: 0, tinder: 0, frond: 0, flint: 0, vine: 0, scrap: 0 };
}

export function newSave(): SaveData {
  return {
    version: 1,
    level: 1,
    completed: [],
    stats: { health: 82, thirst: 38, hunger: 55, stamina: 100 },
    inventory: emptyInventory(),
    pos: [0, 0, 0],
    yaw: 0,
    timeOfDay: 12.5, // he came down at dusk and wakes at midday (the card says "The next day")
    day: 1,
    flags: {},
    collected: [],
    names: {},
    houndHits: 0,
    discoveries: [],
    crafts: { failed: 0 },
    branch: emptyBranch(),
    savedAt: 0,
  };
}

export function loadSettings(): Settings {
  const def: Settings = { lang: 'en', sensitivity: 1, invertY: false, volume: 0.8, voiceVolume: 1, musicVolume: 0.6, sfxVolume: 0.8, muted: false, subtitles: true, subLang: 'same', voiceLang: 'same', showFps: false };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const s = { ...def, ...JSON.parse(raw) } as Settings;
      if (s.subtitles === false && !JSON.parse(raw).subLang) s.subLang = 'off'; // older settings
      return s;
    }
  } catch { /* ignore */ }
  const nav = navigator.language || '';
  if (nav.startsWith('hi')) def.lang = 'hi';
  else if (nav.startsWith('ur')) def.lang = 'ur';
  return def;
}

export function writeSettings(s: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
