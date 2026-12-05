import { test } from "node:test";
import assert from "node:assert/strict";
import { fmt, livePosition, monthGrid, topCenter, ymd } from "./logic.ts";

test("ymd uses the local date", () => {
  assert.equal(ymd(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("monthGrid", () => {
  const nov = monthGrid(2026, 10); // Nov 2026 starts on a Sunday
  assert.equal(ymd(nov[0]), "2026-11-01");
  assert.equal(nov.length, 35);
  const feb = monthGrid(2026, 1); // Feb 2026 starts Sunday, 28 days: exactly 4 rows
  assert.equal(feb.length, 28);
  const aug = monthGrid(2026, 7); // Aug 2026 starts Saturday: needs 6 rows
  assert.equal(aug.length, 42);
  assert.equal(ymd(aug[0]), "2026-07-26");
});

test("fmt", () => {
  assert.equal(fmt(0), "0:00");
  assert.equal(fmt(-500), "0:00");
  assert.equal(fmt(25 * 60_000), "25:00");
  assert.equal(fmt(59_001), "1:00"); // rounds up so the timer never shows 0:00 early
  assert.equal(fmt(90 * 60_000), "1:30:00");
});

test("livePosition", () => {
  assert.equal(livePosition(10_000, 60_000, 1000, true, 4000), 13_000); // advances while playing
  assert.equal(livePosition(10_000, 60_000, 1000, false, 4000), 10_000); // frozen while paused
  assert.equal(livePosition(59_000, 60_000, 0, true, 5000), 60_000); // never past the end
});

test("topCenter on a 150% monitor right of the primary", () => {
  const mon = { position: { x: 1920, y: 0 }, size: { width: 2560, height: 1440 }, scaleFactor: 1.5 };
  assert.deepEqual(topCenter(mon, 200), { x: 1920 + 1130, y: 0 });
  assert.deepEqual(topCenter(mon, 200, "left"), { x: 1920, y: 0 });
  assert.deepEqual(topCenter(mon, 200, "right"), { x: 1920 + 2260, y: 0 });
});
