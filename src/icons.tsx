// App-style icons: a rounded tile with a two-tone gradient, a top sheen, a hairline rim and a white
// glyph. One component for every page, notice and setting so the look is consistent everywhere.
import { useEffect, useId, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

type Def = { from: string; to: string; glyph: React.ReactNode; fill?: boolean };

const S = { fill: "none", stroke: "#fff", strokeWidth: 2.1, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const F = { fill: "#fff" } as const;

const DEFS = {
  media: { from: "#ff6b81", to: "#ff2d55", glyph: <><path {...S} d="M9 18V5.5l11-2V16" /><circle {...F} cx="6.5" cy="18" r="2.8" /><circle {...F} cx="17.5" cy="16" r="2.8" /></> },
  todo: { from: "#4cd964", to: "#1f9d4a", glyph: <><rect {...S} x="4" y="4" width="16" height="16" rx="4" /><path {...S} d="m8.5 12 2.5 2.5 4.5-5" /></> },
  ai: { from: "#6e8bff", to: "#3a4ff5", glyph: <><path {...F} d="M11 3.5l1.9 5.1 5.1 1.9-5.1 1.9L11 17.5l-1.9-5.1L4 10.5l5.1-1.9z" /><path {...F} d="M18 14l.9 2.1 2.1.9-2.1.9L18 20l-.9-2.1-2.1-.9 2.1-.9z" /></> },
  translate: { from: "#2fd6c9", to: "#0a8f93", glyph: <><path {...S} d="M4 6h8M8 4v2M6 6c.4 3 2.4 5.6 5 7M10.2 6c-.6 3.4-3 6.3-6.2 7.6" /><path {...S} d="m13.5 20 3.5-8 3.5 8M14.8 17.2h4.4" /></> },
  widgets: { from: "#ffb340", to: "#ff8500", glyph: <><rect {...F} x="4" y="4" width="7" height="7" rx="2" /><rect {...F} x="13" y="4" width="7" height="7" rx="2" opacity=".75" /><rect {...F} x="4" y="13" width="7" height="7" rx="2" opacity=".75" /><rect {...F} x="13" y="13" width="7" height="7" rx="2" /></> },
  system: { from: "#40c8ff", to: "#0a6fd6", glyph: <><path {...S} d="M4 16a8 8 0 1 1 16 0" /><path {...S} d="m12 16 4-5" /><circle {...F} cx="12" cy="16" r="1.8" /></> },
  tools: { from: "#9a9aa3", to: "#55555c", glyph: <path {...S} d="M14.5 6.2a4 4 0 0 0-5.3 5.3L4 16.7 7.3 20l5.2-5.2a4 4 0 0 0 5.3-5.3l-2.5 2.5-2.4-.7-.7-2.4z" /> },
  focus: { from: "#ff8a4c", to: "#ff3b30", glyph: <><circle {...S} cx="12" cy="13.5" r="7" /><path {...S} d="M12 10v3.5l2.3 1.6M9.5 3.5h5" /></> },
  quick: { from: "#7c8799", to: "#3e4756", glyph: <><path {...S} d="M5 7h8M17 7h2M5 17h2M11 17h8" /><circle {...S} cx="15" cy="7" r="2" /><circle {...S} cx="9" cy="17" r="2" /></> },
  prayer: { from: "#22c59b", to: "#0a7a5c", glyph: <><path {...F} d="M14.5 4.2a8 8 0 1 0 5.3 12.3A6.4 6.4 0 1 1 14.5 4.2z" /><path {...F} d="m18 6 .7 1.6 1.6.7-1.6.7L18 10.6l-.7-1.6-1.6-.7 1.6-.7z" /></> },
  clock: { from: "#6d6aff", to: "#3634b8", glyph: <><circle {...S} cx="12" cy="12" r="8" /><path {...S} d="M4 12h16M12 4c2.4 2.4 2.4 13.6 0 16M12 4c-2.4 2.4-2.4 13.6 0 16" /></> },
  hijri: { from: "#2bb673", to: "#117a49", glyph: <><rect {...S} x="4" y="5.5" width="16" height="14" rx="3" /><path {...S} d="M8 3.5v4M16 3.5v4M4 10h16" /><path {...F} d="M13.4 12.2a3.1 3.1 0 1 0 2.2 5.2 2.5 2.5 0 1 1-2.2-5.2z" /></> },
  sun: { from: "#ffd23f", to: "#ff9500", glyph: <><path {...S} d="M4 18h16M7.5 18a4.5 4.5 0 0 1 9 0M12 6v3M5.6 10.6l1.8 1.4M18.4 10.6l-1.8 1.4" /></> },
  devices: { from: "#bf6cf0", to: "#7d2ab8", glyph: <><path {...S} d="M7.5 8h9a4 4 0 0 1 3.9 4.9l-.8 3.4a2 2 0 0 1-3.3 1L14.5 15.5h-5L7.7 17.3a2 2 0 0 1-3.3-1l-.8-3.4A4 4 0 0 1 7.5 8Z" /><path {...S} d="M8 11v3M6.5 12.5h3" /><circle {...F} cx="15.5" cy="11.5" r="1" /><circle {...F} cx="17" cy="13.5" r="1" /></> },
  clipboard: { from: "#ffc53d", to: "#e08a00", glyph: <><rect {...S} x="6" y="5" width="12" height="16" rx="2.5" /><rect {...F} x="9" y="3" width="6" height="4" rx="1.3" /><path {...S} d="M9 12h6M9 16h4" /></> },
  monitor: { from: "#3d9bff", to: "#0058d6", glyph: <><rect {...S} x="3.5" y="4.5" width="17" height="11.5" rx="2.5" /><path {...S} d="M9 20h6M12 16v4" /></> },
  lyrics: { from: "#ff5cae", to: "#d4146f", glyph: <><rect {...S} x="9" y="3.5" width="6" height="10.5" rx="3" /><path {...S} d="M6 11a6 6 0 0 0 12 0M12 17v3.5" /></> },
  gaming: { from: "#bf6cf0", to: "#7d2ab8", glyph: <><path {...S} d="M7.5 8h9a4 4 0 0 1 3.9 4.9l-.8 3.4a2 2 0 0 1-3.3 1L14.5 15.5h-5L7.7 17.3a2 2 0 0 1-3.3-1l-.8-3.4A4 4 0 0 1 7.5 8Z" /><path {...S} d="M8 11v3M6.5 12.5h3" /><circle {...F} cx="15.5" cy="11.5" r="1" /><circle {...F} cx="17" cy="13.5" r="1" /></> },
  bell: { from: "#ff6b5e", to: "#d70015", glyph: <><path {...S} d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" /><path {...S} d="M10 20.5a2.2 2.2 0 0 0 4 0" /></> },
  batteryLow: { from: "#ff6b5e", to: "#d70015", glyph: <><rect {...S} x="3" y="8" width="16" height="9" rx="2.5" /><path {...S} d="M21 11v3" /><rect {...F} x="5.2" y="10.2" width="3.4" height="4.6" rx="1" /></> },
  calculator: { from: "#ffa53d", to: "#e06b00", glyph: <><rect {...S} x="5" y="3.5" width="14" height="17" rx="3" /><rect {...F} x="7.6" y="6" width="8.8" height="3.6" rx="1" /><circle {...F} cx="9" cy="13" r="1.1" /><circle {...F} cx="12" cy="13" r="1.1" /><circle {...F} cx="15" cy="13" r="1.1" /><circle {...F} cx="9" cy="16.7" r="1.1" /><circle {...F} cx="12" cy="16.7" r="1.1" /><circle {...F} cx="15" cy="16.7" r="1.1" /></> },
  screenshot: { from: "#36d1c4", to: "#0b8a86", glyph: <path {...S} d="M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5" /> },
  key: { from: "#ffd23f", to: "#f0a000", glyph: <><circle {...S} cx="8" cy="15" r="4" /><path {...S} d="m11 12 8-8M16 7l2.5 2.5M14 9l2 2" /></> },
  location: { from: "#ff6b5e", to: "#e0262a", glyph: <><path {...S} d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle {...F} cx="12" cy="10" r="2.4" /></> },
  globe: { from: "#3d9bff", to: "#0058d6", glyph: <><circle {...S} cx="12" cy="12" r="8" /><path {...S} d="M4 12h16M12 4c2.4 2.4 2.4 13.6 0 16M12 4c-2.4 2.4-2.4 13.6 0 16" /></> },
  keyboard: { from: "#8e8e96", to: "#4d4d55", glyph: <><rect {...S} x="3" y="6.5" width="18" height="11" rx="2.5" /><path {...S} d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8" /></> },
  appearance: { from: "#ff7ab6", to: "#7b5cff", glyph: <><circle {...S} cx="12" cy="12" r="8" /><path {...F} d="M12 4a8 8 0 0 1 0 16z" /></> },
  cloud: { from: "#5ac8fa", to: "#1e7fe0", glyph: <path {...F} d="M7.5 18.5h9.8a4 4 0 0 0 .6-8 5.5 5.5 0 0 0-10.6 1.4 3.3 3.3 0 0 0 .2 6.6Z" /> },
  pet: { from: "#5ad1ff", to: "#2a6df0", glyph: <><rect {...F} x="6" y="7" width="4.2" height="10" rx="2.1" /><rect {...F} x="13.8" y="7" width="4.2" height="10" rx="2.1" /></> },
  voice: { from: "#ff6b81", to: "#e0103a", glyph: <><rect {...F} x="9" y="3" width="6" height="11" rx="3" /><path {...S} d="M6 11a6 6 0 0 0 12 0M12 17v3.5" /></> },
  launch: { from: "#3d9bff", to: "#0058d6", glyph: <><rect {...S} x="4" y="7" width="13" height="13" rx="3" /><path {...S} d="M12 4h8v8M20 4l-9 9" /></> },
  closeApp: { from: "#ff6b5e", to: "#d70015", glyph: <><rect {...S} x="4" y="4" width="16" height="16" rx="4" /><path {...S} d="m9 9 6 6M15 9l-6 6" /></> },
  volume: { from: "#40c8ff", to: "#0a6fd6", glyph: <><path {...F} d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path {...S} d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></> },
  search: { from: "#5ac8fa", to: "#1e7fe0", glyph: <><circle {...S} cx="10.5" cy="10.5" r="5.5" /><path {...S} d="m15 15 5 5" /></> },
  shield: { from: "#4cd964", to: "#1f9d4a", glyph: <><path {...S} d="M12 3.5 5 6v5.5c0 4.3 3 7.8 7 9 4-1.2 7-4.7 7-9V6z" /><path {...S} d="m9 12 2.2 2.2L15.5 10" /></> },
} satisfies Record<string, Def>;

export type IconKind = keyof typeof DEFS;

/** Tile icon. `size` in px; the glyph scales with it. */
export function AppIcon({ kind, size = 24, title }: { kind: IconKind; size?: number; title?: string }) {
  const d: Def = DEFS[kind];
  const id = useId().replace(/:/g, "");
  return (
    <svg className="app-icon" width={size} height={size} viewBox="0 0 32 32" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={d.from} />
          <stop offset="1" stopColor={d.to} />
        </linearGradient>
        <linearGradient id={`h${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".34" />
          <stop offset=".55" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.6" fill={`url(#g${id})`} />
      <rect width="32" height="32" rx="8.6" fill={`url(#h${id})`} />
      <rect x=".5" y=".5" width="31" height="31" rx="8.1" fill="none" stroke="#fff" strokeOpacity=".2" />
      <g transform="translate(5.5 5.5) scale(.875)" style={{ filter: "drop-shadow(0 .6px .8px rgba(0,0,0,.28))" }}>{d.glyph}</g>
    </svg>
  );
}

/** Just the white glyph of an icon kind, for compact places like the page tab bar. */
export function Glyph({ kind, size = 14 }: { kind: IconKind; size?: number }) {
  return (
    <svg className="glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {(DEFS[kind] as Def).glyph}
    </svg>
  );
}

/* ---------- real app icons from Windows (Rust: app_icon) ---------- */

const iconCache = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

function loadIcon(appId: string): Promise<string | null> {
  if (iconCache.has(appId)) return Promise.resolve(iconCache.get(appId)!);
  if (!("__TAURI_INTERNALS__" in window)) return Promise.resolve(null);
  if (!pending.has(appId)) {
    pending.set(
      appId,
      invoke<ArrayBuffer>("app_icon", { id: appId })
        .then((buf) => {
          if (buf.byteLength < 9) return null;
          const v = new DataView(buf);
          const w = v.getUint32(0, true);
          const h = v.getUint32(4, true);
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(buf, 8, w * h * 4), w, h), 0, 0);
          return c.toDataURL("image/png");
        })
        .catch(() => null)
        .then((url) => {
          iconCache.set(appId, url);
          return url;
        }),
    );
  }
  return pending.get(appId)!;
}

/** The app's own icon as Windows shows it; initials on a color tile while loading or if it has none. */
export function RealIcon({ appId, name, size = 28 }: { appId: string; name: string; size?: number }) {
  const [url, setUrl] = useState<string | null | undefined>(iconCache.get(appId));
  useEffect(() => {
    let alive = true;
    loadIcon(appId).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [appId]);
  return url ? <img className="real-icon" src={url} width={size} height={size} alt="" /> : <LetterIcon name={name} size={size} />;
}

/* ---------- letter tile for apps without a bundled icon ---------- */

function hueOf(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** Rounded tile with the app's initials on a stable per-name gradient. */
export function LetterIcon({ name, size = 28 }: { name: string; size?: number }) {
  const h = hueOf(name);
  const initials = name.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return (
    <span
      className="letter-icon"
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.27,
        fontSize: size * 0.37,
        background: `linear-gradient(180deg, hsl(${h} 75% 60%), hsl(${(h + 25) % 360} 70% 42%))`,
      }}
    >
      {initials}
    </span>
  );
}

/* ---------- weather ---------- */

export type Sky = "clear" | "night" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

/** WMO weather code -> sky kind. */
export function skyOf(code: number, day: boolean): Sky {
  if (code === 0) return day ? "clear" : "night";
  if (code <= 2) return "partly";
  if (code === 3) return "cloudy";
  if (code <= 48) return "fog";
  if (code <= 57) return "drizzle";
  if (code <= 67 || (code >= 80 && code <= 82)) return "rain";
  if (code <= 86) return "snow";
  return "storm";
}

const SKY: Record<Sky, { from: string; to: string }> = {
  clear: { from: "#ffcf3f", to: "#ff8a00" },
  night: { from: "#3b4a8c", to: "#141a3a" },
  partly: { from: "#5ac8fa", to: "#1e7fe0" },
  cloudy: { from: "#93a3b8", to: "#5a6b82" },
  fog: { from: "#a9b4c2", to: "#6c7a8c" },
  drizzle: { from: "#5aa9fa", to: "#2a66c9" },
  rain: { from: "#4a8cf0", to: "#1d4fb8" },
  snow: { from: "#9fd8ff", to: "#4a9fe0" },
  storm: { from: "#6b5cc8", to: "#2b2470" },
};

const cloud = (o = 1) => <path {...F} opacity={o} d="M8 19h9.5a3.7 3.7 0 0 0 .5-7.4A5 5 0 0 0 8.4 12.9 3.1 3.1 0 0 0 8 19Z" />;

export function WeatherIcon({ sky, size = 36 }: { sky: Sky; size?: number }) {
  const id = useId().replace(/:/g, "");
  const c = SKY[sky];
  const glyph = {
    clear: <><circle {...F} cx="12" cy="12" r="4.2" /><path {...S} d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6" /></>,
    night: <><path {...F} d="M15 4.5a7.5 7.5 0 1 0 4.5 13.3A6 6 0 1 1 15 4.5Z" /><circle {...F} cx="18.5" cy="6.5" r=".9" /></>,
    partly: <><circle {...F} cx="9" cy="9" r="3.3" /><path {...S} strokeWidth={1.8} d="M9 3.2v1.3M3.2 9h1.3M4.9 4.9l.9.9M13.1 4.9l-.9.9" />{cloud()}</>,
    cloudy: <>{cloud(0.65)}<g transform="translate(-2.5 -3) scale(.85)">{cloud()}</g></>,
    fog: <>{cloud()}<path {...S} d="M5 21h14" /></>,
    drizzle: <>{cloud()}<path {...S} d="M10 21.5v.5M14 21.5v.5" /></>,
    rain: <><g transform="translate(0 -2)">{cloud()}</g><path {...S} d="m9 19.5-1 2.5M13 19.5l-1 2.5M17 19.5l-1 2.5" /></>,
    snow: <><g transform="translate(0 -2)">{cloud()}</g><path {...S} d="M9 20.5h.01M13 21.5h.01M17 20.5h.01" /></>,
    storm: <><g transform="translate(0 -2)">{cloud()}</g><path {...F} d="m13 16.5-3 4.5h2.5l-1 3.5 3.5-5h-2.6l1-3z" /></>,
  }[sky];
  return (
    <svg className="app-icon" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id={`w${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={c.from} /><stop offset="1" stopColor={c.to} /></linearGradient>
        <linearGradient id={`x${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".32" /><stop offset=".55" stopColor="#fff" stopOpacity="0" /></linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.6" fill={`url(#w${id})`} />
      <rect width="32" height="32" rx="8.6" fill={`url(#x${id})`} />
      <rect x=".5" y=".5" width="31" height="31" rx="8.1" fill="none" stroke="#fff" strokeOpacity=".2" />
      <g transform="translate(4 4)" style={{ filter: "drop-shadow(0 .6px .8px rgba(0,0,0,.25))" }}>{glyph}</g>
    </svg>
  );
}

/* ---------- moon ---------- */

/** The moon as it actually looks tonight: lit fraction and side drawn from the phase, not an emoji. */
export function MoonIcon({ illumination, waxing, size = 36 }: { illumination: number; waxing: boolean; size?: number }) {
  const id = useId().replace(/:/g, "");
  const r = 8.5;
  const [cx, cy] = [16, 16];
  const k = Math.min(1, Math.max(0, illumination));
  const rx = r * Math.abs(1 - 2 * k);
  // Outer edge on the lit side, then the terminator back to the top.
  const outer = waxing ? 1 : 0;
  const inner = waxing ? (k < 0.5 ? 0 : 1) : k < 0.5 ? 1 : 0;
  const lit = `M${cx} ${cy - r}A${r} ${r} 0 0 ${outer} ${cx} ${cy + r}A${rx} ${r} 0 0 ${inner} ${cx} ${cy - r}Z`;
  return (
    <svg className="app-icon" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id={`m${id}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2e3a6e" /><stop offset="1" stopColor="#0d1230" /></linearGradient>
        <radialGradient id={`l${id}`} cx=".4" cy=".35" r=".8"><stop offset="0" stopColor="#fffbea" /><stop offset="1" stopColor="#e6dcb8" /></radialGradient>
      </defs>
      <rect width="32" height="32" rx="8.6" fill={`url(#m${id})`} />
      <rect x=".5" y=".5" width="31" height="31" rx="8.1" fill="none" stroke="#fff" strokeOpacity=".16" />
      <circle cx={cx} cy={cy} r={r} fill="#fff" opacity=".1" />
      {k > 0.01 && <path d={lit} fill={`url(#l${id})`} style={{ filter: "drop-shadow(0 0 2px rgba(255,240,200,.55))" }} />}
      <circle cx="6.5" cy="7" r=".7" fill="#fff" opacity=".7" />
      <circle cx="25" cy="24.5" r=".55" fill="#fff" opacity=".5" />
    </svg>
  );
}
