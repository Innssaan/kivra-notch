import { memo, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ymd } from "./logic";
import { inTauri } from "./settings";
import { lang, t } from "./strings";

const weekday = new Intl.DateTimeFormat(lang, { weekday: "narrow" });

/** Completed focus minutes for the last 7 days as small bars, today highlighted. */
function FocusStats() {
  const [byDay, setByDay] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!inTauri) return;
    const load = () =>
      invoke<{ date: string; minutes: number }[]>("focus_stats", { days: 7 })
        .then((rows) => setByDay(Object.fromEntries(rows.map((r) => [r.date, r.minutes]))))
        .catch(() => {});
    load();
    // A session that just finished changes today's bar.
    const un = listen<[string, string | null]>("kv-changed", ({ payload: [k] }) => k === "focus.active" && load());
    return () => void un.then((f) => f());
  }, []);

  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return { key: ymd(d), label: weekday.format(d), minutes: byDay[ymd(d)] ?? 0 };
  });
  const max = Math.max(25, ...days.map((d) => d.minutes));
  const today = days[6].minutes;
  const week = days.reduce((s, d) => s + d.minutes, 0);

  return (
    <div className="fstats" aria-label={t.focusStats}>
      <div className="fstats-head">
        <span className="w-label">{t.focusStats}</span>
        <span className="m-sub mono">{t.focusToday(today)} · {t.focusWeek(week)}</span>
      </div>
      <div className="fstats-bars">
        {days.map((d, i) => (
          <div className={`fbar ${i === 6 ? "today" : ""}`} key={d.key} title={`${d.key}: ${d.minutes} min`}>
            <i style={{ height: `${Math.max(4, (d.minutes / max) * 100)}%`, opacity: d.minutes ? 1 : 0.25 }} />
            <span>{d.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default memo(FocusStats);
