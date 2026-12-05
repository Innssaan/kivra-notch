export type Mode = "idle" | "expanded" | "notify";
export const PAGES = ["media", "inbox", "todo", "ask", "translate", "widgets", "system", "tools", "apps", "focus", "quick"] as const;
export type Page = (typeof PAGES)[number];

const COMPACT: Record<Exclude<Mode, "expanded">, [number, number]> = {
  idle: [236, 34],
  notify: [380, 40],
};
const EXPANDED: Record<Page, [number, number]> = {
  media: [540, 214],
  inbox: [560, 252],
  todo: [700, 244],
  ask: [580, 268],
  translate: [620, 270],
  widgets: [600, 230],
  system: [600, 220],
  tools: [640, 244],
  apps: [620, 244],
  focus: [640, 208],
  quick: [600, 220],
};

/** Height of one more row of quick tiles (the Monitor tile only exists with several monitors). */
const QUICK_ROW = 56;

/**
 * Logical size (px) of the visible notch; the single source for CSS size and the click-through area.
 * `lyrics` widens the media page for the lyrics column; `wide` widens the compact pill for a lyric line.
 */
export function sizeOf(mode: Mode, page: Page, opts: { lyrics?: boolean; wide?: boolean; rich?: boolean; tilesRow3?: boolean } = {}): [number, number] {
  if (mode === "notify" && opts.rich) return [440, 64]; // app notification: app · title · message
  if (mode === "expanded" && page === "quick" && opts.tilesRow3) return [600, 220 + QUICK_ROW];
  if (mode === "expanded") return page === "media" && opts.lyrics ? [720, 214] : EXPANDED[page];
  if (mode === "idle" && opts.wide) return [360, 34];
  return COMPACT[mode];
}

/** Fixed window size: the largest notch plus its shoulders and the spring overshoot. */
export const WINDOW: [number, number] = [780, 290];

const pad = (n: number) => String(n).padStart(2, "0");

/** Local calendar date as YYYY-MM-DD (not UTC, so late-evening tasks stay on the right day). */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Days shown for a month view, weeks starting Sunday, only as many rows as the month needs. */
export function monthGrid(year: number, month: number): Date[] {
  const offset = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const cells = Math.ceil((offset + days) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => new Date(year, month, 1 - offset + i));
}

export const TOP_OFFSET = 0; // flush with the top edge, like a hardware notch

/** mm:ss, or h:mm:ss for an hour or more. Never negative. */
export function fmt(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Current playback position: the app's last report, advanced by elapsed time while playing. */
export function livePosition(posMs: number, durMs: number, updatedAtMs: number, playing: boolean, nowMs: number): number {
  const p = playing ? posMs + (nowMs - updatedAtMs) : posMs;
  return Math.min(Math.max(p, 0), durMs);
}

type Monitor = { position: { x: number; y: number }; size: { width: number; height: number }; scaleFactor: number };

/** Window position on the monitor: centered, or flush with the left/right edge (the stage pads the notch in). */
export function topCenter(mon: Monitor, w: number, align: "left" | "center" | "right" = "center"): { x: number; y: number } {
  const free = mon.size.width - w * mon.scaleFactor;
  return {
    x: Math.round(mon.position.x + (align === "left" ? 0 : align === "right" ? free : free / 2)),
    y: Math.round(mon.position.y + TOP_OFFSET * mon.scaleFactor),
  };
}
