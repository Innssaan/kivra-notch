import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LANG_KEY } from "./strings";

export const inTauri = "__TAURI_INTERNALS__" in window; // false when the UI is opened in a plain browser

export const WIDGET_KINDS = ["prayer", "weather", "clock", "moon", "hijri", "sun", "devices"] as const;
export type WidgetKind = (typeof WIDGET_KINDS)[number];

export type Settings = {
  model: string;
  city: string;
  lat: number;
  lon: number;
  /** Online features. Defaults on by the user's decision (PRD v0.11 §9.3); disclosed in Settings. */
  weather: boolean;
  lyrics: boolean;
  prayerAlerts: boolean;
  clocks: [string, string];
  widgets: [WidgetKind, WidgetKind];
  translateFrom: string;
  translateTo: string;
  /** Size of the compact notch (clock, lyric line), 1 = default. */
  scale: number;
  /** Size of the opened panel and everything in it, 1 = default. */
  panelScale: number;
  /** "primary", "all", or a monitor name such as \\.\DISPLAY2. */
  monitor: string;
  /** Hide the Island on a monitor while a fullscreen app or game fills it. */
  hideFullscreen: boolean;
  /** Text clipboard history, kept in memory only. */
  clipboardHistory: boolean;
  language: "auto" | "id" | "en";
  /** Global shortcuts in plugin syntax, e.g. "ctrl+alt+k", or "off". */
  shortcutToggle: string;
  shortcutAsk: string;
  shortcutVoice: string;
  /** Recording device name for voice commands; "" = Windows default. */
  microphone: string;
  /** Little animated eyes in the compact notch. */
  petEyes: boolean;
  /** Show the lyrics column on the media page (lyrics are still fetched for the compact line). */
  lyricsPanel: boolean;
  /** Show other apps' notifications on the notch. */
  appNotifications: boolean;
  /** Show the message text, not only app and title. */
  notifPreviews: boolean;
  /** Notch color theme. */
  theme: Theme;
  /** Where the notch sits along the top edge. */
  notchAlign: "left" | "center" | "right";
  /** How the notch grows and shrinks. */
  motion: "smooth" | "gentle" | "snappy";
  /** Idle notch: eyes take turns with the clock (false = eyes only). */
  idleClock: boolean;
  /** Start KIVRA when Windows signs in. */
  autostart: boolean;
  /** Hidden notch: a thin line at the top edge that grows into the notch under the cursor. */
  lineMode: boolean;
};

export const THEMES = ["navy", "black", "crimson", "violet", "emerald", "sunset", "graphite"] as const;
export type Theme = (typeof THEMES)[number];

export const SHORTCUT_TOGGLE_CHOICES = ["ctrl+alt+k", "ctrl+shift+space", "ctrl+alt+space", "alt+backquote", "off"];
export const SHORTCUT_ASK_CHOICES = ["ctrl+alt+a", "ctrl+shift+a", "ctrl+alt+j", "off"];
export const SHORTCUT_VOICE_CHOICES = ["ctrl+alt+v", "ctrl+alt+space", "ctrl+alt+m", "off"];
/** "ctrl+alt+k" -> "Ctrl + Alt + K" */
export const prettyShortcut = (s: string) =>
  s.split("+").map((k) => (k === "backquote" ? "`" : k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1))).join(" + ");

export const SCALE_MIN = 0.6;
export const SCALE_MAX = 1.6;
export const clampScale = (v: number) => (Number.isFinite(v) ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, v)) : 1);

export const CITIES: { name: string; lat: number; lon: number }[] = [
  { name: "Bandung", lat: -6.9175, lon: 107.6191 },
  { name: "Jakarta", lat: -6.2088, lon: 106.8456 },
  { name: "Kuningan", lat: -6.9759, lon: 108.4831 },
  { name: "Bogor", lat: -6.5971, lon: 106.806 },
  { name: "Yogyakarta", lat: -7.7956, lon: 110.3695 },
  { name: "Surabaya", lat: -7.2575, lon: 112.7521 },
  { name: "Medan", lat: 3.5952, lon: 98.6722 },
  { name: "Makassar", lat: -5.1477, lon: 119.4327 },
  { name: "Denpasar", lat: -8.6705, lon: 115.2126 },
];

export const ZONES = [
  "Asia/Jakarta",
  "Asia/Makassar",
  "Asia/Jayapura",
  "Asia/Riyadh",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "Asia/Kuala_Lumpur",
  "Asia/Dubai",
  "Australia/Sydney",
  "Europe/London",
  "Europe/Paris",
  "Europe/Istanbul",
  "America/New_York",
  "America/Los_Angeles",
];

export const LANGS = ["Indonesian", "English", "Japanese", "Korean", "Arabic", "Chinese", "Sundanese", "Javanese", "Malay", "Spanish", "French", "German"];

export const DEFAULTS: Settings = {
  model: "gemini-flash-latest",
  city: "Bandung",
  lat: -6.9175,
  lon: 107.6191,
  weather: true,
  lyrics: true,
  prayerAlerts: true,
  clocks: ["Asia/Riyadh", "Europe/London"],
  widgets: ["prayer", "weather"],
  translateFrom: "Indonesian",
  translateTo: "English",
  scale: 1,
  panelScale: 1,
  monitor: "primary",
  hideFullscreen: false,
  clipboardHistory: true,
  language: "auto",
  shortcutToggle: "ctrl+alt+k",
  shortcutAsk: "ctrl+alt+a",
  shortcutVoice: "ctrl+alt+v",
  microphone: "",
  petEyes: true,
  lyricsPanel: true,
  appNotifications: true,
  notifPreviews: true,
  theme: "navy",
  notchAlign: "center",
  motion: "smooth",
  idleClock: true,
  autostart: true,
  lineMode: false,
};

/** Mirrors the language choice to localStorage and reloads this window when it changed. */
function applyLanguage(language: Settings["language"]) {
  const want = language === "auto" ? null : language;
  if ((localStorage.getItem(LANG_KEY) ?? null) === want) return;
  if (want) localStorage.setItem(LANG_KEY, want);
  else localStorage.removeItem(LANG_KEY);
  location.reload(); // every string and date format is chosen at load time
}

const KEY = "settings";

function parse(raw: string | null | undefined): Settings {
  try {
    return { ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch {
    return DEFAULTS;
  }
}

/** Settings shared by every window: stored in SQLite, pushed to all windows on change. */
export function useSettings(): [Settings, (patch: Partial<Settings>) => void] {
  const [s, setS] = useState<Settings>(DEFAULTS);

  useEffect(() => {
    if (!inTauri) return;
    const apply = (v: string | null) => {
      const next = parse(v);
      setS(next);
      applyLanguage(next.language);
    };
    invoke<string | null>("kv_get", { key: KEY }).then(apply);
    const un = listen<[string, string | null]>("kv-changed", ({ payload: [k, v] }) => k === KEY && apply(v));
    return () => void un.then((f) => f());
  }, []);

  const update = useCallback((patch: Partial<Settings>) => {
    setS((cur) => {
      const next = { ...cur, ...patch };
      if (inTauri) invoke("kv_set", { key: KEY, value: JSON.stringify(next) });
      return next;
    });
  }, []);

  return [s, update];
}

/** Whether a Gemini key is stored, refreshed when the Settings window changes it. */
export function useHasKey(): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    if (!inTauri) return;
    const check = () => invoke<boolean>("secret_has", { provider: "gemini" }).then(setHas);
    check();
    const un = listen<[string, string | null]>("kv-changed", ({ payload: [k] }) => k === "secret.gemini" && check());
    return () => void un.then((f) => f());
  }, []);
  return has;
}

export const openSettings = () => inTauri && invoke("open_settings");
