import type { Prayer } from "./astro";
import { lang, t } from "./strings";

const timeFmt = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false });
const SHOWN: Prayer[] = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
const [L, R, BASE, TOP] = [8, 232, 52, 6];

/** The sun's path from Subuh to Isya, with each prayer marked and a glowing sun at the current time. */
export default function PrayerArc({ times, next, now }: { times: Record<Prayer, Date>; next: Prayer; now: Date }) {
  const t0 = times.fajr.getTime();
  const t1 = times.isha.getTime();
  // Position along the day (0..1) and the parabola height at that point.
  const at = (ms: number) => {
    const f = Math.min(1, Math.max(0, (ms - t0) / (t1 - t0)));
    const x = L + (R - L) * f;
    const u = (x - (L + R) / 2) / ((R - L) / 2);
    return { x, y: BASE - (BASE - TOP) * (1 - u * u) };
  };
  const curve = `M${L} ${BASE} Q${(L + R) / 2} ${2 * TOP - BASE} ${R} ${BASE}`;
  const nowMs = now.getTime();
  const daytime = nowMs >= t0 && nowMs <= t1;
  const sun = at(nowMs);
  return (
    <div className="parc">
      <svg viewBox="0 0 240 58" preserveAspectRatio="none" aria-hidden>
        <defs>
          <linearGradient id="parc-line" x1="0" x2="1">
            <stop offset="0" stopColor="#2f7dff" />
            <stop offset="0.6" stopColor="#5e6bff" />
            <stop offset="1" stopColor="#a06bff" />
          </linearGradient>
          <linearGradient id="parc-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2f7dff" stopOpacity="0.35" />
            <stop offset="1" stopColor="#2f7dff" stopOpacity="0" />
          </linearGradient>
          <radialGradient id="parc-sun">
            <stop offset="0" stopColor="#fff" />
            <stop offset="0.45" stopColor="#ffe8a3" />
            <stop offset="1" stopColor="#ffb340" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path d={`${curve} Z`} fill="url(#parc-fill)" />
        <line x1={L} y1={BASE} x2={R} y2={BASE} stroke="#fff" strokeOpacity="0.12" />
        <path d={curve} fill="none" stroke="url(#parc-line)" strokeWidth="2.4" strokeLinecap="round" />
        {SHOWN.map((p) => {
          const pt = at(times[p].getTime());
          return <circle key={p} cx={pt.x} cy={pt.y} r={p === next ? 3.2 : 2.2} fill={p === next ? "#fff" : "#8e9bb8"} />;
        })}
        {daytime && (
          <>
            <circle cx={sun.x} cy={sun.y} r="9" fill="url(#parc-sun)" />
            <circle cx={sun.x} cy={sun.y} r="3.4" fill="#fff" />
          </>
        )}
      </svg>
      <div className="parc-labels mono">
        {SHOWN.map((p) => (
          <span key={p} className={p === next ? "on" : ""}>
            <b>{t.prayer[p]}</b>
            {timeFmt.format(times[p])}
          </span>
        ))}
      </div>
    </div>
  );
}
