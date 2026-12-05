import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { availableMonitors, currentMonitor, getCurrentWindow, LogicalSize, PhysicalPosition } from "@tauri-apps/api/window";
import Ask from "./Ask";
import { prayerTimes } from "./astro";
import { fmt, livePosition, Mode, PAGES, Page, sizeOf, topCenter, WINDOW, ymd } from "./logic";
import { lineAt, LyricLine, parseLrc } from "./lyrics";
import { clampScale, inTauri, useHasKey, useSettings } from "./settings";
import type { Controller } from "./devices";
import Todo from "./Todo";
import Translate from "./Translate";
import Widgets from "./Widgets";
import System from "./System";
import Tools from "./Tools";
import Quick from "./Quick";
import Apps from "./Apps";
import Inbox, { AppNotification } from "./Inbox";
import FocusStats from "./FocusStats";
import type { Task } from "./Todo";
import Pet, { Mood } from "./Pet";
import IdleFace from "./IdleFace";
import { calc, formatNumber } from "./calc";
import { aiErrorText } from "./ai";
import { LANGS, openSettings, Settings } from "./settings";
import { AppIcon, Glyph, IconKind, RealIcon } from "./icons";
import { lang, t } from "./strings";

type Media = {
  title: string;
  artist: string;
  album: string;
  app: string;
  playing: boolean;
  canPlayPause: boolean;
  canNext: boolean;
  canPrev: boolean;
  canShuffle: boolean;
  canRepeat: boolean;
  canSeek: boolean;
  shuffle: boolean | null;
  repeat: "none" | "track" | "list" | null;
  positionMs: number;
  durationMs: number;
  updatedAtMs: number;
};
type Art = { url: string; tint: string } | null;
type Volume = { level: number; muted: boolean };
/** `app` + `sub` make the larger three-line notice used for app notifications. */
type Notice = { icon: React.ReactNode; text: string; app?: string; sub?: string };
type FocusSession = { start: number; end: number; total: number };
/** Line mode: the visible bar, and a taller strip the cursor can hit at the screen's top edge. */
const LINE: [number, number] = [120, 5];
const LINE_HIT_H = 12;
const OPEN_DELAY = 90; // hover intent: ignore a cursor just passing over
const CLOSE_DELAY = 280; // grace period so a small overshoot past the edge does not collapse it
const PRESETS = [15, 25, 50, 90];
const FOCUS_KEY = "focus.active"; // SQLite app_settings key
// Apps that report shuffle/repeat as supported but ignore the command (Spotify does this).
const IGNORED_KEY = "kivra.ignoredMediaControls";
const loadIgnored = (): Record<string, string[]> => {
  try {
    return JSON.parse(localStorage.getItem(IGNORED_KEY) || "{}");
  } catch {
    return {};
  }
};
// Which monitor this Island belongs to (one window per monitor, created by Rust).
const MONITOR = new URLSearchParams(location.search).get("monitor");
const LEGACY_FOCUS_KEY = "kivra.focusEnd"; // localStorage key used before SQLite
const PAGE_ICON: Record<Page, IconKind> = {
  inbox: "bell",
  apps: "launch",
  media: "media",
  todo: "todo",
  ask: "ai",
  translate: "translate",
  widgets: "widgets",
  system: "system",
  tools: "tools",
  focus: "focus",
  quick: "quick",
};
const PAGE_LABEL: Record<Page, string> = {
  inbox: t.inbox,
  apps: t.apps,
  media: t.media,
  todo: t.todo,
  ask: "AI",
  translate: t.translate,
  widgets: t.widgets,
  system: t.system,
  tools: t.tools,
  focus: t.focus,
  quick: t.qTitle,
};

const dateFmt = new Intl.DateTimeFormat(lang, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false });

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

function useMedia() {
  const [media, setMedia] = useState<Media | null>(null);
  const [volume, setVolume] = useState<Volume | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    const read = () => {
      invoke<Media | null>("media_state").then(setMedia).catch(() => setMedia(null));
      // null = no output device / not supported: the volume control is hidden rather than faked.
      invoke<Volume>("volume_get").then(setVolume).catch(() => setVolume(null));
    };
    read();
    // shortcut: polls GSMTC every 2 s; switch to SessionsChanged/MediaPropertiesChanged events if idle CPU misses §10
    const id = setInterval(read, 2000);
    return () => clearInterval(id);
  }, []);
  return { media, setMedia, volume, setVolume };
}

/** Average color of an image, used to tint the expanded panel like the artwork. */
function averageColor(img: HTMLImageElement): string {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return `${r}, ${gr}, ${b}`;
}

/** Artwork for the current track, fetched once per track change. */
function useArt(trackKey: string): Art {
  const [art, setArt] = useState<Art>(null);
  useEffect(() => {
    if (!inTauri || !trackKey) return setArt(null);
    let url = "";
    let cancelled = false;
    invoke<ArrayBuffer>("media_art")
      .then((buf) => {
        if (cancelled || !buf.byteLength) return setArt(null);
        url = URL.createObjectURL(new Blob([buf]));
        const img = new Image();
        img.onload = () => !cancelled && setArt({ url, tint: averageColor(img) });
        img.onerror = () => !cancelled && setArt(null);
        img.src = url;
      })
      .catch(() => setArt(null));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [trackKey]);
  return art;
}

function useFocus(now: number, onDone: () => void) {
  // Wall-clock end time, so the timer survives collapse, sleep, and restart. Stored in SQLite.
  const [focus, setFocus] = useState<FocusSession | null>(null);
  const ref = useRef(focus);
  ref.current = focus;

  useEffect(() => {
    if (!inTauri) return;
    (async () => {
      let raw = await invoke<string | null>("kv_get", { key: FOCUS_KEY }).catch(() => null);
      const legacy = localStorage.getItem(LEGACY_FOCUS_KEY); // one-time move from the localStorage build
      if (!raw && legacy) {
        raw = legacy;
        await invoke("kv_set", { key: FOCUS_KEY, value: legacy }).catch(() => {});
      }
      localStorage.removeItem(LEGACY_FOCUS_KEY);
      try {
        const f = raw ? JSON.parse(raw) : null;
        if (f && typeof f.end === "number" && typeof f.total === "number") setFocus({ start: f.start ?? f.end - f.total, end: f.end, total: f.total });
      } catch {
        /* unreadable old value: no active session */
      }
    })();
    const un = listen("data-cleared", () => setFocus(null));
    // Another Island started or ended a session.
    const unKv = listen<[string, string | null]>("kv-changed", ({ payload: [k, v] }) => {
      if (k !== FOCUS_KEY) return;
      try {
        setFocus(v ? JSON.parse(v) : null);
      } catch {
        setFocus(null);
      }
    });
    return () => {
      un.then((f) => f());
      unKv.then((f) => f());
    };
  }, []);

  const finish = useCallback((completed: boolean) => {
    const cur = ref.current;
    if (!cur) return;
    setFocus(null);
    if (inTauri) invoke("focus_finish", { completed }).catch(() => {});
  }, []);

  useEffect(() => {
    if (focus && now >= focus.end) {
      finish(true);
      onDone();
    }
  }, [focus, now, finish, onDone]);

  const start = (minutes: number) => {
    const at = Date.now();
    const f = { start: at, end: at + minutes * 60_000, total: minutes * 60_000 };
    setFocus(f);
    if (inTauri) invoke("kv_set", { key: FOCUS_KEY, value: JSON.stringify(f) });
  };

  const remaining = focus ? Math.max(0, focus.end - now) : 0;
  return { running: focus !== null, remaining, progress: focus ? 1 - remaining / focus.total : 0, start, stop: () => finish(false) };
}

/** Synced lyrics for the current track from LRCLIB, only while the feature is on. */
function useLyrics(media: Media | null, enabled: boolean): LyricLine[] {
  const [lines, setLines] = useState<LyricLine[]>([]);
  const key = media ? `${media.title}\u0000${media.artist}` : "";
  useEffect(() => {
    setLines([]);
    if (!inTauri || !enabled || !media?.title) return;
    let cancelled = false;
    invoke<{ syncedLyrics?: string } | null>("lyrics", {
      track: media.title,
      artist: media.artist,
      album: media.album,
      durationS: Math.round(media.durationMs / 1000),
    })
      .then((v) => !cancelled && v?.syncedLyrics && setLines(parseLrc(v.syncedLyrics)))
      .catch(() => {}); // offline or not found: no lyrics, nothing else changes
    return () => {
      cancelled = true;
    };
  }, [key, enabled]); // eslint-disable-line react-hooks/exhaustive-deps -- refetch per track, not per poll
  return lines;
}

/** "Spotify.exe" -> "Spotify"; store-app ids keep their readable part. */
const appName = (id: string) => id.replace(/\.exe$/i, "").split("!").pop()!.split("_")[0];

/* ---------- icons (inline so they stay crisp at any DPI) ---------- */

const Svg = ({ children, size = 16 }: { children: React.ReactNode; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    {children}
  </svg>
);
const IconPlay = () => <Svg size={20}><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z" /></Svg>;
const IconPause = () => <Svg size={20}><rect x="6" y="4" width="4" height="16" rx="1.2" /><rect x="14" y="4" width="4" height="16" rx="1.2" /></Svg>;
const IconPrev = () => <Svg size={18}><path d="M12 6.2v11.6a.8.8 0 0 1-1.25.66L3.3 13.3a1.6 1.6 0 0 1 0-2.6l7.45-5.16A.8.8 0 0 1 12 6.2Zm9 0v11.6a.8.8 0 0 1-1.25.66L12.3 13.3a1.6 1.6 0 0 1 0-2.6l7.45-5.16A.8.8 0 0 1 21 6.2Z" /></Svg>;
const IconNext = () => <Svg size={18}><path d="M12 6.2v11.6a.8.8 0 0 0 1.25.66l7.45-5.16a1.6 1.6 0 0 0 0-2.6l-7.45-5.16A.8.8 0 0 0 12 6.2Zm-9 0v11.6a.8.8 0 0 0 1.25.66l7.45-5.16a1.6 1.6 0 0 0 0-2.6L4.25 5.54A.8.8 0 0 0 3 6.2Z" /></Svg>;
const IconShuffle = () => (
  <Svg size={16}>
    <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);
const IconRepeat = ({ one }: { one: boolean }) => (
  <Svg size={16}>
    <path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    {one && <text x="12" y="15" fontSize="8" textAnchor="middle" fontWeight="700">1</text>}
  </Svg>
);
const IconSpeaker = ({ level, muted }: { level: number; muted: boolean }) => (
  <Svg size={16}>
    <path d="M4 9h4l5-4v14l-5-4H4z" />
    {muted ? (
      <path d="M17 9l5 6M22 9l-5 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    ) : (
      <>
        {level > 0 && <path d="M16 9.5a3.5 3.5 0 0 1 0 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
        {level > 0.5 && <path d="M18.5 7a7 7 0 0 1 0 10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />}
      </>
    )}
  </Svg>
);

/** Equalizer bars: resting heights; while playing each bar loops on its own CSS animation (GPU only, no JS). */
const WAVE_REST = [0.45, 0.75, 1, 0.75, 0.45];
const Wave = memo(function Wave({ active }: { active: boolean }) {
  return (
    <span className={`wave ${active ? "wave-on" : ""}`} aria-hidden>
      {WAVE_REST.map((v, i) => <i key={i} style={{ "--rest": v } as React.CSSProperties} />)}
    </span>
  );
});

function Ring({ value, size = 18 }: { value: number; size?: number }) {
  const r = (size - 4) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg className="ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-track" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        className="ring-fill"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.min(1, Math.max(0, value)))}
      />
    </svg>
  );
}

/* ---------- app ---------- */

const PAGE_KEY = "kivra.page";
/** A swipe or wheel turns at most one page per gesture. */
const TURN_COOLDOWN_MS = 380;
const SWIPE_PX = 40;

/** Sliding pill behind the active tab: measured after each switch, moved with one transform. */
function TabIndicator({ nav, page }: { nav: React.RefObject<HTMLElement | null>; page: number }) {
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const b = nav.current?.querySelectorAll<HTMLElement>(".tab-btn")[page];
    if (b) setBox({ x: b.offsetLeft, w: b.offsetWidth });
  }, [nav, page]);
  // No slide on the first paint after the panel opens.
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);
  if (!box) return null;
  return <span className={`tab-ind ${ready ? "ready" : ""}`} style={{ transform: `translateX(${box.x}px)`, width: box.w }} aria-hidden />;
}

export default function App() {
  const [mode, setMode] = useState<Mode>("idle");
  const [page, setPageRaw] = useState(() => Math.max(0, PAGES.indexOf(localStorage.getItem(PAGE_KEY) as Page)));
  const [dir, setDir] = useState(1);
  const pageRef = useRef(page);
  // Pages slide in from the side you are moving towards.
  const setPage = useCallback((next: number | ((p: number) => number)) => {
    const n = typeof next === "function" ? next(pageRef.current) : next;
    if (n === pageRef.current) return;
    const fwd = (n - pageRef.current + PAGES.length) % PAGES.length;
    setDir(fwd <= PAGES.length / 2 ? 1 : -1);
    pageRef.current = n;
    setPageRaw(n);
    localStorage.setItem(PAGE_KEY, PAGES[n]);
  }, []);
  // "Peek": the notch swells slightly the moment the cursor touches it, before it opens.
  const [peek, setPeek] = useState(false);
  const [askFocus, setAskFocus] = useState(0); // bumped by the Ask AI shortcut to focus the input
  // Voice: listening / processing take over the compact notch; the result shows as a notice.
  const [voice, setVoice] = useState<"idle" | "listening" | "processing">("idle");
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [askQuestion, setAskQuestion] = useState<{ text: string; token: number } | undefined>(undefined);
  const [translateIn, setTranslateIn] = useState<{ text: string; token: number } | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [actionError, setActionErrorRaw] = useState("");
  const noteTimer = useRef<number>(undefined);
  // Media notes replace the artist line for a few seconds, so they never change the panel's height.
  const setActionError = useCallback((msg: string) => {
    clearTimeout(noteTimer.current);
    setActionErrorRaw(msg);
    if (msg) noteTimer.current = window.setTimeout(() => setActionErrorRaw(""), 5000);
  }, []);
  const hoverTimer = useRef<number>(undefined);
  const [settings, updateSettings] = useSettings();
  const hasKey = useHasKey();
  const { media, setMedia, volume, setVolume } = useMedia();
  const lyrics = useLyrics(media, settings.lyrics);
  // Tick faster while lyrics are on screen so lines change on the beat, not up to a second late.
  const lyricsOnScreen = lyrics.length > 0 && !!media?.playing && (mode !== "expanded" || PAGES[page] === "media");
  const now = useNow(lyricsOnScreen ? 250 : 1000);
  const art = useArt(media ? `${media.title}\u0000${media.artist}` : "");
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const onHover = useCallback((inside: boolean) => {
    setPeek(inside);
    clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      // Do not collapse under someone typing a task; it closes when the window loses focus instead.
      if (!inside && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName ?? "")) return;
      setMode(inside ? "expanded" : "idle");
    }, inside ? OPEN_DELAY : CLOSE_DELAY);
  }, []);

  // A notice that arrives while the panel is open waits and shows when the panel closes,
  // as long as it is still within its display time (a prayer alert must not just vanish).
  const pending = useRef<{ n: Notice; until: number } | null>(null);
  const show = useCallback((n: Notice, until: number) => {
    setNotice(n);
    setMode("notify");
    // only auto-dismiss if the user has not opened the Island meanwhile
    window.setTimeout(() => modeRef.current === "notify" && setMode("idle"), Math.max(0, until - Date.now()));
  }, []);
  const notify = useCallback((n: Notice, ms = 6000) => {
    const until = Date.now() + ms;
    if (modeRef.current === "expanded") pending.current = { n, until };
    else show(n, until);
  }, [show]);
  useEffect(() => {
    const p = pending.current;
    if (mode !== "idle" || !p) return;
    pending.current = null;
    if (Date.now() < p.until) show(p.n, Math.max(p.until, Date.now() + 4000));
  }, [mode, show]);
  const onAppLaunched = useCallback(
    (name: string) => {
      setMode("idle");
      notify({ icon: <AppIcon kind="launch" size={20} />, text: t.launched(name) }, 2500);
    },
    [notify],
  );
  const onFocusDone = useCallback(() => notify({ icon: <AppIcon kind="focus" size={20} />, text: t.focusDone }), [notify]);
  const focus = useFocus(now, onFocusDone);
  // Task reminders: a notice when a task's start time arrives (once per task per day).
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  useEffect(() => {
    if (!inTauri) return;
    const load = () => invoke<Task[]>("tasks_all").then(setAllTasks).catch(() => {});
    load();
    const a = listen("tasks-changed", load);
    const b = listen("data-cleared", load);
    return () => {
      a.then((f) => f());
      b.then((f) => f());
    };
  }, []);
  const reminded = useRef(new Set<string>());
  useEffect(() => {
    const d = new Date(now);
    const today = ymd(d);
    const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    for (const task of allTasks) {
      const key = `${task.id}@${today}`;
      if (!task.done && task.date === today && task.start === hm && !reminded.current.has(key)) {
        reminded.current.add(key);
        notify({ icon: <AppIcon kind="todo" size={20} />, text: t.reminder(task.title, task.start) }, 60_000);
      }
    }
  }, [now, allTasks, notify]);

  const focusStartRef = useRef(focus.start);
  focusStartRef.current = focus.start;

  // Voice commands for KIVRA's own menus. Kept in a ref so the listener (set up once) always
  // sees the current settings and focus state.
  const voiceMenusRef = useRef<(r: any) => void>(() => {});
  voiceMenusRef.current = (r: {
    action: string;
    target: string;
    on: boolean | null;
    text: string;
    time: string;
    day: string;
    language: string;
    transcript: string;
  }) => {
    const say = (kind: IconKind, text: string, ms = 3500) => notify({ icon: <AppIcon kind={kind} size={20} />, text }, ms);
    const pageOf: Record<string, Page> = {
      media: "media", todo: "todo", ai: "ask", translate: "translate", widgets: "widgets",
      system: "system", tools: "tools", focus: "focus", controls: "quick",
    };
    const featureOf: Record<string, { key: keyof Settings; label: string }> = {
      gaming: { key: "hideFullscreen", label: t.qGaming },
      lyrics: { key: "lyrics", label: t.lyrics },
      weather: { key: "weather", label: t.weather },
      prayer: { key: "prayerAlerts", label: t.qPrayer },
      clipboard: { key: "clipboardHistory", label: t.clipboard },
      pet: { key: "petEyes", label: t.qPet },
    };
    switch (r.action) {
      case "open_page": {
        if (r.target === "settings") return void openSettings();
        const p = pageOf[r.target];
        if (!p) return say("voice", t.vUnknown(r.transcript));
        setPage(PAGES.indexOf(p));
        setMode("expanded");
        return;
      }
      case "setting": {
        const f = featureOf[r.target];
        if (!f) return say("voice", t.vUnknown(r.transcript));
        const on = r.on ?? !settings[f.key];
        updateSettings({ [f.key]: on } as Partial<Settings>);
        return say("quick", on ? t.vSettingOn(f.label) : t.vSettingOff(f.label));
      }
      case "add_task": {
        const title = (r.text || r.target || r.transcript).trim();
        if (!title) return say("voice", t.vUnknown(r.transcript));
        const d = new Date();
        if (r.day === "tomorrow") d.setDate(d.getDate() + 1);
        const start = /^\d{1,2}:\d{2}$/.test(r.time) ? r.time.padStart(5, "0") : "";
        invoke("task_save", { task: { id: crypto.randomUUID(), title, date: ymd(d), start, end: "", done: false } })
          .then(() => say("todo", t.vTaskAdded(start ? `${title} · ${start}` : title), 4000))
          .catch(() => say("voice", t.vFailed));
        return;
      }
      case "calculate": {
        const expr = r.text || r.target;
        const v = calc(expr);
        return v === null ? say("calculator", t.vUnknown(r.transcript)) : say("calculator", t.vCalc(expr, formatNumber(v, lang)), 8000);
      }
      case "translate": {
        const target = LANGS.find((l) => l.toLowerCase() === r.language.toLowerCase());
        if (target) updateSettings({ translateTo: target });
        setPage(PAGES.indexOf("translate"));
        setMode("expanded");
        setTranslateIn({ text: r.text || r.target, token: Date.now() });
        return;
      }
      case "stop_focus":
        focus.stop();
        return say("focus", t.vFocusStopped);
    }
  };

  // Prayer alerts: one notice per prayer, during its first minute.
  const today = ymd(new Date(now));
  const prayers = useMemo(() => prayerTimes(new Date(now), settings.lat, settings.lon), [today, settings.lat, settings.lon]); // eslint-disable-line react-hooks/exhaustive-deps
  const alerted = useRef("");
  useEffect(() => {
    if (!settings.prayerAlerts) return;
    for (const p of ["fajr", "dhuhr", "asr", "maghrib", "isha"] as const) {
      const at = prayers[p].getTime();
      const key = `${today}-${p}`;
      if (now >= at && now - at < 60_000 && alerted.current !== key) {
        alerted.current = key;
        notify({ icon: <AppIcon kind="prayer" size={20} />, text: `${t.prayer[p]} · ${t.timeToPray}` }, 60_000);
      }
    }
  }, [now, prayers, today, settings.prayerAlerts, notify]);

  // One fixed-size window at the top center; the notch animates inside it.
  // The window starts visible (transparent until React paints): a window created hidden leaves
  // WebView2 reporting the page as hidden, which throttles timers and animations until it is focused.
  // Two sizes: the compact notch and the opened panel. The box animates between them; the content
  // inside is laid out at 100% and zoomed, so text, buttons and gauges grow with it.
  const notchScale = clampScale(settings.scale);
  const panelScale = clampScale(settings.panelScale);
  const zoom = Math.max(notchScale, panelScale); // window must fit the larger of the two
  useEffect(() => {
    if (!inTauri) return;
    (async () => {
      const win = getCurrentWindow();
      const [ww, wh] = [Math.ceil(WINDOW[0] * zoom), Math.ceil(WINDOW[1] * zoom)];
      await win.setSize(new LogicalSize(ww, wh));
      const mon = (await availableMonitors()).find((m) => m.name === MONITOR) ?? (await currentMonitor());
      if (mon) {
        const { x, y } = topCenter(mon, ww, settings.notchAlign);
        await win.setPosition(new PhysicalPosition(x, y));
      }
      await win.show();
    })();
  }, [zoom, settings.notchAlign]);

  useEffect(() => {
    if (!inTauri) return;
    const me = getCurrentWindow().label;
    // Controller connected / battery low: short notice on the notch.
    const padText = (c: Controller) => c.percent !== null ? `${c.percent}%` : c.level ? t.padLevel[c.level] : "";
    const unPad = listen<Controller>("device-connected", ({ payload: c }) =>
      notify({ icon: <AppIcon kind="devices" size={20} />, text: [c.name, padText(c)].filter(Boolean).join(" · ") }),
    );
    const unPadLow = listen<Controller>("device-low", ({ payload: c }) =>
      notify({ icon: <AppIcon kind="batteryLow" size={20} />, text: t.padLow(c.name, padText(c)) }, 10_000),
    );
    const unVoiceState = listen<{ state: string; detail: string }>("voice-state", ({ payload: { state, detail } }) => {
      if (state === "listening" || state === "processing") {
        setVoice(state);
        if (modeRef.current === "expanded") setMode("idle");
        return;
      }
      setVoice("idle");
      setVoiceLevel(0);
      if (state === "nothing") notify({ icon: <AppIcon kind="voice" size={20} />, text: t.vNoSpeech }, 3000);
      if (state === "error") {
        const text = detail === "no_mic" ? t.vNoMic : aiErrorText(detail);
        notify({ icon: <AppIcon kind="voice" size={20} />, text }, 6000);
      }
    });
    const unVoiceLevel = listen<number>("voice-level", ({ payload }) => setVoiceLevel(payload));
    type VoiceResult = {
      action: string;
      status: string;
      target: string;
      number: number | null;
      transcript: string;
      on: boolean | null;
      text: string;
      time: string;
      day: string;
      language: string;
    };
    const unVoiceResult = listen<VoiceResult>("voice-result", ({ payload: r }) => {
      const say = (kind: IconKind, text: string, ms = 3500) => notify({ icon: <AppIcon kind={kind} size={20} />, text }, ms);
      if (r.status === "not_found") return say("search", t.vNotFound(r.target), 4500);
      if (r.status === "protected") return say("shield", t.vProtected(r.target), 4500);
      if (r.status === "kept_open") return say("bell", t.vKeptOpen(r.target), 6000);
      if (r.status === "failed") return say("voice", r.action === "unknown" ? t.vUnknown(r.transcript) : t.vFailed, 4500);
      switch (r.action) {
        case "open_app": return say("launch", t.vOpened(r.target));
        case "close_app": return say("closeApp", t.vClosed(r.target));
        case "media": return say("media", t.vMedia[r.target] ?? t.vMedia.toggle);
        case "volume":
          return say("volume", r.target === "mute" ? t.vMuted : r.target === "unmute" ? t.vUnmuted : t.vVolume(Math.round(r.number ?? 0)));
        case "search": return say("search", t.vSearch(r.target || r.transcript));
        case "screenshot": return say("screenshot", t.vScreenshot);
      }
    });
    const unVoiceCmd = listen<VoiceResult>("voice-command", ({ payload: r }) => {
      if (r.action === "focus") {
        const minutes = Math.min(180, Math.max(1, Math.round(r.number || 25)));
        focusStartRef.current(minutes);
        notify({ icon: <AppIcon kind="focus" size={20} />, text: t.vFocus(minutes) }, 3500);
      } else if (r.action === "ask") {
        setPage(PAGES.indexOf("ask"));
        setMode("expanded");
        setAskQuestion({ text: r.target || r.transcript, token: Date.now() });
      } else {
        voiceMenusRef.current(r);
      }
    });
    const unAppNote = listen<AppNotification>("app-notification", ({ payload: n }) => {
      const s = settingsRef.current;
      if (!s.appNotifications) return;
      notify(
        { icon: <RealIcon appId={n.appId} name={n.app} size={30} />, app: n.app, text: n.title, sub: s.notifPreviews ? n.body : "" },
        6000,
      );
    });
    const unShortcut = listen<{ label: string; action: string }>("shortcut", ({ payload }) => {
      if (payload.label !== me) return;
      if (payload.action === "ask") {
        setPage(PAGES.indexOf("ask"));
        setMode("expanded");
        setAskFocus((n) => n + 1);
      } else {
        setMode((m) => (m === "expanded" ? "idle" : "expanded"));
      }
    });
    const unlisten = listen<{ label: string; inside: boolean }>("island-hover", (e) => e.payload.label === me && onHover(e.payload.inside));
    const unfocus = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (!payload) {
        (document.activeElement as HTMLElement | null)?.blur();
        setMode("idle");
      }
    });
    return () => {
      unlisten.then((f) => f());
      unfocus.then((f) => f());
      unShortcut.then((f) => f());
      unAppNote.then((f) => f());
      unPad.then((f) => f());
      unPadLow.then((f) => f());
      unVoiceState.then((f) => f());
      unVoiceLevel.then((f) => f());
      unVoiceResult.then((f) => f());
      unVoiceCmd.then((f) => f());
    };
  }, [onHover]);

  const pos = media ? livePosition(media.positionMs, media.durationMs, media.updatedAtMs, media.playing, now) : 0;
  const lyricIdx = lyrics.length ? lineAt(lyrics, pos) : -1;
  const lyricLine = media?.playing && lyricIdx >= 0 ? lyrics[lyricIdx].text : "";
  // The first time the panel, or any one page, is drawn the GPU compiles its raster pipelines
  // (measured 70–170 ms hitches). A moment after launch, open the panel nearly invisible, without
  // moving the click-through area, and show every page once; then return to the saved page.
  const [warm, setWarm] = useState<0 | 1 | 2>(0); // 0 done, 1 opening, 2 closing
  useEffect(() => {
    if (!inTauri) return;
    const STEP = 110;
    const ids = [setTimeout(() => setWarm(1), 2000)];
    PAGES.forEach((_, i) => ids.push(setTimeout(() => setPageRaw(modeRef.current === "expanded" ? pageRef.current : i), 2300 + i * STEP))); // not setPage: nothing saved; never under the user's eyes
    const end = 2300 + PAGES.length * STEP;
    ids.push(setTimeout(() => setPageRaw(pageRef.current), end), setTimeout(() => setWarm(2), end + 200), setTimeout(() => setWarm(0), end + 800));
    return () => ids.forEach(clearTimeout);
  }, []);
  const warming = warm > 0 && mode === "idle" && voice === "idle";
  // Quick controls gain a Monitor tile (a third row) when more than one monitor is connected.
  const [multiMonitor, setMultiMonitor] = useState(false);
  useEffect(() => {
    if (inTauri) availableMonitors().then((m) => setMultiMonitor(m.length > 1)).catch(() => {});
  }, [zoom]);
  const shown: Mode = voice !== "idle" ? "notify" : warming && warm === 1 ? "expanded" : mode;
  const sc = shown === "expanded" ? panelScale : notchScale;
  const lyricsShown = lyrics.length > 0 && settings.lyricsPanel;
  const rich = shown === "notify" && voice === "idle" && !!notice?.app;
  const line = settings.lineMode && shown === "idle";
  const [w, h] = line ? LINE : sizeOf(shown, PAGES[page], { lyrics: lyricsShown, wide: !!lyricLine && !focus.running, rich, tilesRow3: multiMonitor });
  // Tell Rust the notch's on-screen size so it knows where clicks should pass through.
  useEffect(() => {
    if (!inTauri) return;
    if (warming || line) {
      const [iw, ih] = settings.lineMode ? [LINE[0], LINE_HIT_H] : sizeOf("idle", PAGES[page], { lyrics: false, wide: !!lyricLine && !focus.running, rich: false });
      invoke("set_hit", { w: iw * notchScale, h: ih * notchScale });
    } else invoke("set_hit", { w: w * sc, h: h * sc });
  }, [w, h, sc, warming, line, settings.lineMode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMode("idle");
      const typing = (e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
      if (modeRef.current !== "expanded" || typing || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === "ArrowRight") setPage((p) => (p + 1) % PAGES.length);
      else if (e.key === "ArrowLeft") setPage((p) => (p + PAGES.length - 1) % PAGES.length);
      else if (e.key === "Home") setPage(0);
      else if (e.key === "End") setPage(PAGES.length - 1);
      else if (/^[0-9]$/.test(e.key)) {
        const i = e.key === "0" ? 9 : Number(e.key) - 1;
        if (i < PAGES.length) setPage(i);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const swipe = useRef({ acc: 0, until: 0 });
  const onWheel = (e: React.WheelEvent) => {
    if (mode !== "expanded") return;
    const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const onChrome = !!(e.target as HTMLElement).closest(".head, .tabbar");
    if (!sideways && !onChrome) return;
    const now = performance.now();
    const s = swipe.current;
    if (now < s.until) return; // the rest of this gesture's momentum
    s.acc += sideways ? e.deltaX : e.deltaY;
    if (Math.abs(s.acc) < SWIPE_PX) return;
    setPage((p) => (p + (s.acc > 0 ? 1 : PAGES.length - 1)) % PAGES.length);
    s.acc = 0;
    s.until = now + TURN_COOLDOWN_MS;
  };
  const tabNav = useRef<HTMLElement>(null);

  const refreshMedia = () => invoke<Media | null>("media_state").then((m) => (setMedia(m), m)).catch(() => null);

  const [ignored, setIgnored] = useState(loadIgnored);
  const honors = (what: "shuffle" | "repeat") => !media || !(ignored[media.app] ?? []).includes(what);

  const mediaAction = async (action: "toggle" | "next" | "prev" | "shuffle" | "repeat") => {
    const before = media;
    const ok = await invoke<boolean>("media_action", { action }).catch(() => false);
    setActionError(ok ? "" : t.notSupported);
    if (!ok || !before || (action !== "shuffle" && action !== "repeat")) return void refreshMedia();
    // Windows only says the app received the request. Check that the state really changed;
    // if not, the app ignores this control: hide it for that app instead of leaving a dead button.
    await new Promise((r) => setTimeout(r, 900));
    const after = await refreshMedia();
    if (after && after.app === before.app && after[action] === before[action]) {
      const next = { ...ignored, [before.app]: [...new Set([...(ignored[before.app] ?? []), action])] };
      localStorage.setItem(IGNORED_KEY, JSON.stringify(next));
      setIgnored(next);
      setActionError(t.ignoredControl(action === "shuffle" ? t.shuffle : t.repeat, appName(before.app)));
    }
  };

  const seekTo = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!media?.canSeek || !media.durationMs) return;
    const r = e.currentTarget.getBoundingClientRect();
    const ms = Math.round(((e.clientX - r.left) / r.width) * media.durationMs);
    const ok = await invoke<boolean>("media_seek", { ms }).catch(() => false);
    setActionError(ok ? "" : t.notSupported);
    refreshMedia();
  };

  const setLevel = (level: number) => {
    setVolume((v) => (v ? { ...v, level } : v)); // move the slider immediately; Windows confirms below
    invoke<Volume>("volume_set", { level }).then(setVolume).catch(() => {});
  };
  const toggleMute = () => {
    if (volume) invoke<Volume>("volume_mute", { muted: !volume.muted }).then(setVolume).catch(() => {});
  };

  const dayProgress = (now - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000;
  const clock = timeFmt.format(now);

  const hour = new Date(now).getHours();
  const petMood: Mood = peek ? "excited" : focus.running ? "focus" : media?.playing ? "music" : hour >= 23 || hour < 5 ? "sleepy" : "idle";
  // Compact: pet eyes (or artwork / a progress ring) · clock or focus countdown · live waveform. Focus outranks media (§3.6).
  const quietIdle = settings.petEyes && !focus.running && !lyricLine;
  const compact = quietIdle ? (
    <>
      <span className="c-left" />
      <span className="c-mid"><IdleFace clock={clock} mood={petMood} swap={settings.idleClock} /></span>
      <span className="c-right">{media?.playing && <Wave active />}</span>
    </>
  ) : (
    <>
      <span className="c-left">
        {settings.petEyes ? (
          <Pet mood={petMood} />
        ) : focus.running ? (
          <Ring value={focus.progress} />
        ) : art && media ? (
          <img className="c-art art-in" key={art.url} src={art.url} alt="" />
        ) : (
          <Ring value={dayProgress} />
        )}
      </span>
      {focus.running ? (
        <span className="c-mid c-clock mono">{fmt(focus.remaining)}</span>
      ) : lyricLine ? (
        <span className="c-mid c-lyric" key={lyricIdx}>{lyricLine}</span>
      ) : (
        <span className="c-mid c-clock mono">{clock}</span>
      )}
      <span className="c-right">
        <Wave active={!!media?.playing} />
      </span>
    </>
  );

  const mediaPage = media ? (
    <div className={`page media-page ${lyricsShown ? "with-lyrics" : ""}`} key="media">
      <div className="m-main">
      <div className="m-row">
        {art ? (
          <img className="m-art art-in" key={art.url} src={art.url} alt="" />
        ) : (
          <div className="m-art m-art-empty"><AppIcon kind="media" size={72} /></div>
        )}
        <div className="m-meta">
          <div className="m-title-row">
            <div className="m-title ellipsis">{media.title || t.unknownTitle}</div>
            {lyrics.length > 0 && (
              <button
                className={`lyr-toggle ${settings.lyricsPanel ? "on" : ""}`}
                aria-pressed={settings.lyricsPanel}
                aria-label={settings.lyricsPanel ? t.hideLyrics : t.showLyrics}
                title={settings.lyricsPanel ? t.hideLyrics : t.showLyrics}
                onClick={() => updateSettings({ lyricsPanel: !settings.lyricsPanel })}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                  <path d="M4 6h11M4 11h8M4 16h6" />
                  <path d={settings.lyricsPanel ? "m15 13 4 4-4 4" : "m19 13-4 4 4 4"} />
                </svg>
                {t.lyrics}
              </button>
            )}
          </div>
          {actionError ? (
            <div className="m-sub m-note ellipsis" role="status" title={actionError}>{actionError}</div>
          ) : (
            <div className="m-sub ellipsis">{[media.artist, media.album].filter(Boolean).join(" – ") || media.app}</div>
          )}
        </div>
      </div>
      {media.durationMs > 0 && (
        <div className="m-progress mono">
          <span>{fmt(pos)}</span>
          <div
            className={`bar ${media.canSeek ? "bar-seek" : ""}`}
            role="progressbar"
            aria-label={t.seek}
            aria-valuemin={0}
            aria-valuemax={media.durationMs}
            aria-valuenow={pos}
            onClick={seekTo}
          >
            <div className="bar-fill" style={{ transform: `scaleX(${pos / media.durationMs})` }} />
          </div>
          <span>-{fmt(media.durationMs - pos)}</span>
        </div>
      )}
      <div className="m-controls">
        <div className="m-buttons">
        {media.canShuffle && honors("shuffle") && (
          <button
            className={`ctl ctl-sm ${media.shuffle ? "ctl-on" : ""}`}
            aria-label={t.shuffle}
            aria-pressed={!!media.shuffle}
            onClick={() => mediaAction("shuffle")}
          >
            <IconShuffle />
          </button>
        )}
        <button className="ctl" aria-label={t.prev} disabled={!media.canPrev} onClick={() => mediaAction("prev")}><IconPrev /></button>
        <button className="ctl ctl-main" aria-label={t.playPause} disabled={!media.canPlayPause} onClick={() => mediaAction("toggle")}>
          {media.playing ? <IconPause /> : <IconPlay />}
        </button>
        <button className="ctl" aria-label={t.next} disabled={!media.canNext} onClick={() => mediaAction("next")}><IconNext /></button>
        {media.canRepeat && honors("repeat") && (
          <button
            className={`ctl ctl-sm ${media.repeat && media.repeat !== "none" ? "ctl-on" : ""}`}
            aria-label={t.repeat}
            aria-pressed={!!media.repeat && media.repeat !== "none"}
            onClick={() => mediaAction("repeat")}
          >
            <IconRepeat one={media.repeat === "track"} />
          </button>
        )}
        </div>
        {volume && (
          <div className="vol">
            <button className="ctl ctl-sm" aria-label={volume.muted ? t.unmute : t.mute} onClick={toggleMute}>
              <IconSpeaker level={volume.level} muted={volume.muted} />
            </button>
            <input
              className="vol-range"
              type="range"
              min={0}
              max={100}
              aria-label={t.volume}
              value={Math.round(volume.level * 100)}
              style={{ "--v": `${volume.level * 100}%` } as React.CSSProperties}
              onChange={(e) => setLevel(Number(e.target.value) / 100)}
              onKeyDown={(e) => e.stopPropagation()}
            />
          </div>
        )}
      </div>
      </div>
      {lyricsShown && (
        <div className="m-lyrics" aria-label={t.lyrics}>
          {[-1, 0, 1, 2].map((d) => {
            const line = lyrics[lyricIdx + d];
            return (
              <p key={lyricIdx + d} className={d === 0 ? "now" : d < 0 ? "past" : ""}>
                {line?.text || (d === 0 ? "· · ·" : "")}
              </p>
            );
          })}
        </div>
      )}
    </div>
  ) : (
    <div className="page empty-page" key="media-empty">
      <div className="m-art m-art-empty"><AppIcon kind="media" size={52} /></div>
      <div className="m-sub">{t.nothingPlaying}</div>
    </div>
  );

  const focusPage = (
    <div className="page focus-page" key="focus">
      <FocusStats />
      <Ring value={focus.running ? focus.progress : 0} size={84} />
      <div className="f-side">
        <div className="m-sub">{focus.running ? t.focusLeft : t.pickPreset}</div>
        {focus.running ? (
          <>
            <div className="f-big mono">{fmt(focus.remaining)}</div>
            <button className="chip" onClick={focus.stop}>{t.stop}</button>
          </>
        ) : (
          <div className="chips">
            {PRESETS.map((m) => (
              <button key={m} className="chip" onClick={() => focus.start(m)}>{t.start(m)}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const tint = PAGES[page] === "media" && art ? art.tint : null;

  return (
    <div className={`stage theme-${settings.theme} align-${settings.notchAlign} motion-${settings.motion}`}>
      <div className={`notch notch-${shown} ${peek && shown !== "expanded" ? "peek" : ""} ${warming ? "warming" : ""} ${line ? "notch-line" : ""}`} style={{ "--sc": sc } as React.CSSProperties}>
        <div
          className={`island island-${shown} ${voice !== "idle" ? "island-voice" : ""}`}
          style={{ width: w * sc, height: h * sc, ...(tint ? { "--tint": tint } : {}) } as React.CSSProperties}
          role="group"
          aria-label={t.appName}
          // In Tauri, hover comes from Rust (it also covers the strip above the notch); in a browser, from the DOM.
          onMouseEnter={inTauri ? undefined : () => onHover(true)}
          onMouseLeave={inTauri ? undefined : () => onHover(false)}
          onWheel={onWheel}
        >
          {shown === "expanded" ? (
            <div className="panel content" key="panel" style={{ "--dir": dir, width: w, height: h, zoom: sc } as React.CSSProperties}>
              <header className="head">
                <span className="head-left" key={PAGES[page]}>
                  <AppIcon kind={PAGE_ICON[PAGES[page]]} size={18} />
                  {PAGE_LABEL[PAGES[page]]}
                </span>
                <Ring value={focus.running ? focus.progress : dayProgress} />
                <span className="head-date">{dateFmt.format(now)}</span>
                <span className="head-time mono">{clock}</span>
                <span className="head-right">
                  <Wave active={!!media?.playing} />
                  <button className="gear mic" aria-label={t.voice} onClick={() => invoke("voice_toggle")}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                      <rect x="9" y="3" width="6" height="11" rx="3" />
                      <path d="M6 11a6 6 0 0 0 12 0M12 17v3.5" />
                    </svg>
                  </button>
                  <button
                    className={`gear ${PAGES[page] === "quick" ? "on" : ""}`}
                    aria-label={t.qTitle}
                    aria-pressed={PAGES[page] === "quick"}
                    onClick={() => setPage(PAGES[page] === "quick" ? 0 : PAGES.indexOf("quick"))}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <circle cx="12" cy="12" r="3" />
                      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
                    </svg>
                  </button>
                </span>
              </header>

              {
                {
                  media: mediaPage,
                  todo: <Todo now={now} key="todo" />,
                  ask: <Ask settings={settings} hasKey={hasKey} focusToken={askFocus} question={askQuestion} key="ask" />,
                  translate: <Translate settings={settings} update={updateSettings} incoming={translateIn} key="translate" />,
                  widgets: <Widgets s={settings} update={updateSettings} now={now} key="widgets" />,
                  system: <System key="system" />,
                  tools: <Tools settings={settings} key="tools" />,
                  apps: <Apps key="apps" onLaunched={onAppLaunched} />,
                  inbox: <Inbox settings={settings} key="inbox" />,
                  quick: <Quick s={settings} update={updateSettings} key="quick" />,
                  focus: focusPage,
                }[PAGES[page]]
              }

              <nav className="tabbar" role="tablist" ref={tabNav}>
                <TabIndicator nav={tabNav} page={page} />
                {PAGES.map((p, i) => (
                  <button
                    key={p}
                    role="tab"
                    aria-selected={page === i}
                    aria-label={PAGE_LABEL[p]}
                    title={i < 10 ? `${PAGE_LABEL[p]} (${(i + 1) % 10})` : PAGE_LABEL[p]}
                    className={`tab-btn ${page === i ? "on" : ""}`}
                    onClick={() => setPage(i)}
                  >
                    {page === i ? (
                      <>
                        <AppIcon kind={PAGE_ICON[p]} size={14} />
                        <span className="tab-name">{PAGE_LABEL[p]}</span>
                      </>
                    ) : (
                      <Glyph kind={PAGE_ICON[p]} size={13} />
                    )}
                  </button>
                ))}
              </nav>
            </div>
          ) : (
            // Click/Enter still opens it, for keyboard users and touch.
            <button
              className="compact content"
              key={voice !== "idle" ? `voice-${voice}` : mode}
              style={{ width: w, height: h, zoom: sc }}
              onClick={() => (voice === "listening" ? invoke("voice_toggle") : setMode("expanded"))}
              aria-expanded={false}
              role={shown === "notify" ? "status" : undefined}
            >
              {line ? null : voice !== "idle" ? (
                <>
                  <span className={`c-left mic-dot ${voice}`}><AppIcon kind="voice" size={20} /></span>
                  <span className="c-mid">{voice === "listening" ? t.vListening : t.vProcessing}</span>
                  <span className="c-right">
                    {voice === "listening" ? (
                      <span className="vu" aria-hidden>
                        {[0.6, 1, 0.8, 0.5].map((k, i) => (
                          <i key={i} style={{ transform: `scaleY(${Math.min(1, 0.18 + voiceLevel * 14 * k)})` }} />
                        ))}
                      </span>
                    ) : (
                      <span className="spinner" aria-hidden />
                    )}
                  </span>
                </>
              ) : mode === "notify" && notice?.app ? (
                <>
                  <span className="c-left">{notice.icon}</span>
                  <span className="c-mid note-pill">
                    <span className="note-top"><span className="note-app">{notice.app}</span><span className="note-time">{t.justNow}</span></span>
                    <span className="note-title ellipsis">{notice.text}</span>
                    {notice.sub && <span className="note-body ellipsis">{notice.sub}</span>}
                  </span>
                  <span className="c-right" />
                </>
              ) : mode === "notify" && notice ? (
                <>
                  <span className="c-left">{notice.icon}</span>
                  <span className="c-mid">{notice.text}</span>
                  <span className="c-right" />
                </>
              ) : (
                compact
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
