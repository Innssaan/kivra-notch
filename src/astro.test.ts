import { test } from "node:test";
import assert from "node:assert/strict";
import { moonAge, moonPhase, nextPrayer, prayerTimes, PRAYERS } from "./astro.ts";
import { lineAt, parseLrc } from "./lyrics.ts";

// Minutes after 00:00 in WIB (UTC+7), independent of the machine's time zone.
const wib = (d: Date) => (((d.getUTCHours() + 7) % 24) * 60 + d.getUTCMinutes());
const hm = (h: number, m: number) => h * 60 + m;

test("Bandung prayer times, 2 Dec 2026, match the Kemenag method", () => {
  const p = prayerTimes(new Date(2026, 11, 2), -6.9175, 107.6191);
  const order = PRAYERS.map((k) => p[k].getTime());
  assert.deepEqual([...order].sort((a, b) => a - b), order, "chronological");
  // Reference: api.aladhan.com method 20 (Kementerian Agama RI) for these coordinates, fetched 2026-12-02:
  // Fajr 03:59, Sunrise 05:24, Dhuhr 11:39, Asr 15:05, Maghrib 17:54, Isha 19:09 (without ihtiyat).
  // We add 2 min ihtiyat to prayers, so allow 0–3 min later for prayers and ±2 min for sunrise.
  const near = (got: number, want: number, label: string, lo = 0, hi = 3) =>
    assert.ok(got - want >= lo && got - want <= hi, `${label}: ${got} vs ${want}`);
  near(wib(p.fajr), hm(3, 59), "fajr");
  near(wib(p.sunrise), hm(5, 24), "sunrise", -2, 2);
  near(wib(p.dhuhr), hm(11, 39), "dhuhr");
  near(wib(p.asr), hm(15, 5), "asr");
  near(wib(p.maghrib), hm(17, 54), "maghrib");
  near(wib(p.isha), hm(19, 9), "isha");
});

test("nextPrayer rolls over to tomorrow's fajr after isha", () => {
  const late = new Date(Date.UTC(2026, 11, 2, 16, 0)); // 23:00 WIB
  const n = nextPrayer(late, -6.9175, 107.6191);
  assert.equal(n.name, "fajr");
  assert.ok(n.at > late);
});

test("moon phase", () => {
  assert.ok(moonAge(new Date(Date.UTC(2000, 0, 6, 18, 14))) < 0.5); // known new moon
  assert.equal(moonPhase(new Date(Date.UTC(2000, 0, 21, 4, 40))).phase, "full"); // known full moon
});

test("parseLrc and lineAt", () => {
  const lines = parseLrc("[ar:Someone]\n[00:01.50]First\n[00:03.00][00:10.00]Twice\n[00:05.25] Third ");
  assert.deepEqual(lines.map((l) => [l.t, l.text]), [[1500, "First"], [3000, "Twice"], [5250, "Third"], [10000, "Twice"]]);
  assert.equal(lineAt(lines, 0), -1);
  assert.equal(lineAt(lines, 3000), 1);
  assert.equal(lineAt(lines, 9999), 2);
  assert.equal(lineAt(lines, 60000), 3);
});
