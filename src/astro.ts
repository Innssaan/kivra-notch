// Local astronomy for the widgets: prayer times and moon phase. No network needed.
// Prayer method follows Kemenag RI: Fajr 20°, Isha 18°, Asr Shafi'i (shadow ×1), +2 min ihtiyat.

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const fix = (a: number, b: number) => ((a % b) + b) % b;

function julian(y: number, m: number, d: number): number {
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const a = Math.floor(y / 100);
  const b = 2 - a + Math.floor(a / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + b - 1524.5;
}

function sun(jd: number) {
  const D = jd - 2451545;
  const g = fix(357.529 + 0.98560028 * D, 360);
  const q = fix(280.459 + 0.98564736 * D, 360);
  const L = fix(q + 1.915 * Math.sin(rad(g)) + 0.02 * Math.sin(rad(2 * g)), 360);
  const e = 23.439 - 0.00000036 * D;
  const ra = deg(Math.atan2(Math.cos(rad(e)) * Math.sin(rad(L)), Math.cos(rad(L)))) / 15;
  return { decl: deg(Math.asin(Math.sin(rad(e)) * Math.sin(rad(L)))), eqt: q / 15 - fix(ra, 24) };
}

export const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"] as const;
export type Prayer = (typeof PRAYERS)[number];
const IHTIYAT_MIN = 2;

/** Prayer times for the calendar date of `date` (local), at lat/lon. Returned as absolute instants. */
export function prayerTimes(date: Date, lat: number, lon: number): Record<Prayer, Date> {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const jd = julian(y, m, d) - lon / (15 * 24);

  const noon = (h: number) => fix(12 - sun(jd + h / 24).eqt, 24);
  const angleTime = (angle: number, h: number, before: boolean) => {
    const { decl } = sun(jd + h / 24);
    const cosT = (-Math.sin(rad(angle)) - Math.sin(rad(decl)) * Math.sin(rad(lat))) / (Math.cos(rad(decl)) * Math.cos(rad(lat)));
    const t = deg(Math.acos(Math.min(1, Math.max(-1, cosT)))) / 15; // clamp: polar days/nights
    return noon(h) + (before ? -t : t);
  };
  const asr = () => {
    const { decl } = sun(jd + 13 / 24);
    return angleTime(-deg(Math.atan(1 / (1 + Math.tan(rad(Math.abs(lat - decl)))))), 13, false);
  };

  // Solar hours at the location -> UTC hours -> instants on that calendar day.
  const solar: Record<Prayer, number> = {
    fajr: angleTime(20, 5, true),
    sunrise: angleTime(0.833, 6, true),
    dhuhr: noon(12),
    asr: asr(),
    maghrib: angleTime(0.833, 18, false),
    isha: angleTime(18, 18, false),
  };
  const base = Date.UTC(y, m - 1, d);
  const out = {} as Record<Prayer, Date>;
  for (const p of PRAYERS) {
    const extra = p === "sunrise" ? 0 : IHTIYAT_MIN;
    out[p] = new Date(base + (solar[p] - lon / 15) * 3_600_000 + extra * 60_000);
  }
  return out;
}

/** The next prayer (not sunrise) after `now`, rolling over to tomorrow's Fajr. */
export function nextPrayer(now: Date, lat: number, lon: number): { name: Prayer; at: Date } {
  const today = prayerTimes(now, lat, lon);
  for (const p of PRAYERS) {
    if (p !== "sunrise" && today[p] > now) return { name: p, at: today[p] };
  }
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { name: "fajr", at: prayerTimes(tomorrow, lat, lon).fajr };
}

const SYNODIC = 29.530588853;
/** Days since the last new moon (0 – 29.53). Mean-motion estimate, accurate to about a day. */
export function moonAge(date: Date): number {
  const jd = date.getTime() / 86_400_000 + 2440587.5;
  return fix(jd - 2451550.1, SYNODIC);
}

export const MOON_PHASES = ["new", "waxingCrescent", "firstQuarter", "waxingGibbous", "full", "waningGibbous", "lastQuarter", "waningCrescent"] as const;
export type MoonPhase = (typeof MOON_PHASES)[number];

export function moonPhase(date: Date): { phase: MoonPhase; illumination: number; age: number } {
  const age = moonAge(date);
  const phase = MOON_PHASES[Math.floor(((age / SYNODIC) * 8 + 0.5) % 8)];
  return { phase, illumination: (1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2, age };
}
