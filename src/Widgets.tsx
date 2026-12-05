import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { moonPhase, nextPrayer, prayerTimes } from "./astro";
import { batteryFraction, useControllers } from "./devices";
import { AppIcon, MoonIcon, Sky, skyOf, WeatherIcon } from "./icons";
import PrayerArc from "./PrayerArc";
import { fmt } from "./logic";
import { inTauri, Settings, WIDGET_KINDS, WidgetKind } from "./settings";
import { lang, t } from "./strings";

type Weather = { temp: number; code: number; day: boolean; max: number; min: number };

const WEATHER_TTL = 30 * 60_000;
let weatherCache: { key: string; at: number; data: Weather } | null = null;

/** Open-Meteo current weather, fetched at most every 30 minutes and only while the feature is on. */
function useWeather(s: Settings): { data: Weather | null; error: boolean } {
  const key = `${s.lat},${s.lon}`;
  const fresh = weatherCache && weatherCache.key === key && Date.now() - weatherCache.at < WEATHER_TTL;
  const [data, setData] = useState<Weather | null>(fresh ? weatherCache!.data : null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!inTauri || !s.weather || fresh) return;
    invoke<any>("weather", { lat: s.lat, lon: s.lon })
      .then((v) => {
        const w: Weather = {
          temp: v.current.temperature_2m,
          code: v.current.weather_code,
          day: !!v.current.is_day,
          max: v.daily.temperature_2m_max[0],
          min: v.daily.temperature_2m_min[0],
        };
        weatherCache = { key, at: Date.now(), data: w };
        setData(w);
        setError(false);
      })
      .catch(() => setError(true));
  }, [key, s.weather, fresh]);
  return { data, error };
}

const SKY_LABEL: Record<Sky, [string, string]> = {
  clear: ["Cerah", "Clear"],
  night: ["Cerah", "Clear"],
  partly: ["Cerah berawan", "Partly cloudy"],
  cloudy: ["Berawan", "Cloudy"],
  fog: ["Berkabut", "Fog"],
  drizzle: ["Gerimis", "Drizzle"],
  rain: ["Hujan", "Rain"],
  snow: ["Salju", "Snow"],
  storm: ["Badai petir", "Thunderstorm"],
};

/** Icon tile on the left, the widget's text on the right. */
function Row({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="w-row">
      {icon}
      <div className="w-text">{children}</div>
    </div>
  );
}

const timeFmt = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false });
const hijriFmt = new Intl.DateTimeFormat(`${lang}-u-ca-islamic-umalqura`, { day: "numeric", month: "long", year: "numeric" });
const gregFmt = new Intl.DateTimeFormat(lang, { weekday: "long", day: "numeric", month: "long" });

/** Hours between a zone and this PC's zone right now. */
function zoneOffsetHours(zone: string, now: Date): number {
  const asIf = (tz?: string) => new Date(now.toLocaleString("en-US", { timeZone: tz }));
  return Math.round((asIf(zone).getTime() - asIf().getTime()) / 360_000) / 10;
}

function Widget({ kind, s, now }: { kind: WidgetKind; s: Settings; now: Date }) {
  const weather = useWeather(s);
  const pads = useControllers();
  switch (kind) {
    case "prayer": {
      const today = prayerTimes(now, s.lat, s.lon);
      const next = nextPrayer(now, s.lat, s.lon);
      return (
        <>
          <Row icon={<AppIcon kind="prayer" size={36} />}>
            <div className="w-label">{t.nextPrayer} · {s.city}</div>
            <div className="w-main">{t.prayer[next.name]} <span className="mono w-accent">{timeFmt.format(next.at)}</span></div>
            <div className="w-sub">{t.inTime(fmt(next.at.getTime() - now.getTime()))}</div>
          </Row>
          <PrayerArc times={today} next={next.name} now={now} />
        </>
      );
    }
    case "weather": {
      if (!s.weather) return <Row icon={<AppIcon kind="cloud" size={36} />}><div className="w-sub">{t.weatherOff}</div></Row>;
      if (!weather.data) return <Row icon={<AppIcon kind="cloud" size={36} />}><div className="w-sub">{weather.error ? t.offline : t.loading}</div></Row>;
      const sky = skyOf(weather.data.code, weather.data.day);
      return (
        <Row icon={<WeatherIcon sky={sky} size={44} />}>
          <div className="w-label">{t.weather} · {s.city}</div>
          <div className="w-main w-big mono">{Math.round(weather.data.temp)}°</div>
          <div className="w-sub">{SKY_LABEL[sky][lang === "id" ? 0 : 1]}</div>
          <div className="w-sub mono">↑{Math.round(weather.data.max)}°  ↓{Math.round(weather.data.min)}°</div>
        </Row>
      );
    }
    case "clock":
      return (
        <Row icon={<AppIcon kind="clock" size={36} />}>
          <div className="w-label">{t.worldClock}</div>
          {s.clocks.map((z) => (
            <div className="w-clock" key={z}>
              <span>
                {z.split("/")[1].replace("_", " ")}
                <span className="w-sub"> {t.hoursDiff(zoneOffsetHours(z, now))}</span>
              </span>
              <span className="mono w-time">{new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: z }).format(now)}</span>
            </div>
          ))}
        </Row>
      );
    case "moon": {
      const m = moonPhase(now);
      return (
        <Row icon={<MoonIcon illumination={m.illumination} waxing={m.age < 14.765} size={44} />}>
          <div className="w-label">{t.moon}</div>
          <div className="w-main">{t.moonPhase[m.phase]}</div>
          <div className="w-sub">{t.lit(Math.round(m.illumination * 100))}</div>
        </Row>
      );
    }
    case "hijri":
      return (
        <Row icon={<AppIcon kind="hijri" size={36} />}>
          <div className="w-label">{t.hijri}</div>
          <div className="w-main w-hijri">{hijriFmt.format(now)}</div>
          <div className="w-sub">{gregFmt.format(now)}</div>
        </Row>
      );
    case "devices":
      return (
        <Row icon={<AppIcon kind="devices" size={36} />}>
          <div className="w-label">{t.devices}</div>
          {pads.length === 0 ? (
            <div className="w-sub">{t.noController}</div>
          ) : (
            pads.slice(0, 3).map((c) => {
              const f = batteryFraction(c);
              const tone = c.charging ? "chg" : f <= 0.2 ? "low" : f <= 0.5 ? "mid" : "ok";
              return (
                <div className="pad" key={c.id}>
                  <span className="pad-name">{c.name}</span>
                  <span className={`batt ${tone}`} aria-label={t.battery}>
                    <i style={{ width: `${Math.round(f * 100)}%` }} />
                  </span>
                  <span className="pad-pct mono">
                    {c.percent !== null ? `${c.percent}%` : c.level ? t.padLevel[c.level] : "—"}
                  </span>
                </div>
              );
            })
          )}
        </Row>
      );
    case "sun": {
      const p = prayerTimes(now, s.lat, s.lon);
      return (
        <Row icon={<AppIcon kind="sun" size={36} />}>
          <div className="w-label">{t.sun} · {s.city}</div>
          <div className="w-clock"><span>{t.sunrise}</span><span className="mono w-time">{timeFmt.format(p.sunrise)}</span></div>
          <div className="w-clock"><span>{t.sunset}</span><span className="mono w-time">{timeFmt.format(new Date(p.maghrib.getTime() - 2 * 60_000))}</span></div>
        </Row>
      );
    }
  }
}

export default function Widgets({ s, update, now }: { s: Settings; update: (p: Partial<Settings>) => void; now: number }) {
  const date = new Date(now);
  // The two slots always show different widgets: a saved duplicate moves slot 2 to the next kind,
  // and cycling skips whatever the other slot is showing.
  const n = WIDGET_KINDS.length;
  const shownKinds: [WidgetKind, WidgetKind] =
    s.widgets[0] === s.widgets[1]
      ? [s.widgets[0], WIDGET_KINDS[(WIDGET_KINDS.indexOf(s.widgets[1]) + 1) % n]]
      : s.widgets;
  const cycle = (slot: 0 | 1, d: number) => {
    const other = shownKinds[slot === 0 ? 1 : 0];
    let i = WIDGET_KINDS.indexOf(shownKinds[slot]);
    do i = (i + d + n) % n;
    while (WIDGET_KINDS[i] === other);
    const widgets = [...shownKinds] as [WidgetKind, WidgetKind];
    widgets[slot] = WIDGET_KINDS[i];
    update({ widgets });
  };
  return (
    <div className="page widgets-page">
      {([0, 1] as const).map((slot) => (
        <div className="w-card" key={slot}>
          <button className="w-nav left" aria-label={t.prevWidget} onClick={() => cycle(slot, -1)}>‹</button>
          <div className="w-body" key={shownKinds[slot]}>
            <Widget kind={shownKinds[slot]} s={s} now={date} />
          </div>
          <button className="w-nav right" aria-label={t.nextWidget} onClick={() => cycle(slot, 1)}>›</button>
        </div>
      ))}
    </div>
  );
}
