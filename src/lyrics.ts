export type LyricLine = { t: number; text: string };

/** Parses LRC (`[mm:ss.xx] text`). Lines with several timestamps are repeated; tags like [ar:] are skipped. */
export function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const s of stamps) {
      out.push({ t: Math.round((Number(s[1]) * 60 + Number(s[2].replace(":", "."))) * 1000), text });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Index of the line being sung at `ms`, or -1 before the first line. */
export function lineAt(lines: LyricLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= ms) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
