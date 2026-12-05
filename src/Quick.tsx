import { memo, useEffect, useState } from "react";
import { availableMonitors } from "@tauri-apps/api/window";
import { clampScale, inTauri, openSettings, SCALE_MAX, SCALE_MIN, Settings } from "./settings";
import { t } from "./strings";
import { AppIcon, IconKind } from "./icons";

type Toggle = { key: keyof Settings; icon: IconKind; label: string };

function Tile({ on, icon, label, sub, onClick }: { on: boolean; icon: IconKind; label: string; sub: string; onClick: () => void }) {
  return (
    <button className={`tile ${on ? "on" : ""}`} role="switch" aria-checked={on} onClick={onClick}>
      <span className="tile-icon"><AppIcon kind={icon} size={28} /></span>
      <span className="tile-label">{label}</span>
      <span className="tile-sub">{sub}</span>
    </button>
  );
}

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const v = clampScale(value);
  const step = (d: number) => onChange(Math.round(clampScale(v + d) * 100) / 100);
  return (
    <div className="stepper">
      <span className="stepper-label">{label}</span>
      <button className="cal-nav" aria-label={`${label} −`} disabled={v <= SCALE_MIN} onClick={() => step(-0.05)}>−</button>
      <span className="mono stepper-val">{Math.round(v * 100)}%</span>
      <button className="cal-nav" aria-label={`${label} +`} disabled={v >= SCALE_MAX} onClick={() => step(0.05)}>+</button>
    </div>
  );
}

/** Quick controls on the notch: the settings people flip often, without opening Settings. */
function Quick({ s, update }: { s: Settings; update: (p: Partial<Settings>) => void }) {
  const [monitorCount, setMonitorCount] = useState(1);
  useEffect(() => {
    if (inTauri) availableMonitors().then((m) => setMonitorCount(m.length)).catch(() => {});
  }, []);

  const toggles: Toggle[] = [
    { key: "appNotifications", icon: "bell", label: t.qNotif },
    { key: "hideFullscreen", icon: "gaming", label: t.qGaming },
    { key: "lyrics", icon: "lyrics", label: t.lyrics },
    { key: "weather", icon: "cloud", label: t.weather },
    { key: "prayerAlerts", icon: "prayer", label: t.qPrayer },
    { key: "clipboardHistory", icon: "clipboard", label: t.clipboard },
    { key: "petEyes", icon: "pet", label: t.qPet },
    { key: "lineMode", icon: "monitor", label: t.qLine },
  ];
  const allMonitors = s.monitor === "all";

  return (
    <div className="page quick-page">
      <div className="tiles">
        {toggles.map((x) => (
          <Tile
            key={x.key}
            on={!!s[x.key]}
            icon={x.icon}
            label={x.label}
            sub={s[x.key] ? t.qOn : t.qOff}
            onClick={() => update({ [x.key]: !s[x.key] })}
          />
        ))}
        {monitorCount > 1 && (
          <Tile
            on={allMonitors}
            icon="monitor"
            label={t.sMonitor}
            sub={allMonitors ? t.qAllMonitors : t.qOneMonitor}
            onClick={() => update({ monitor: allMonitors ? "primary" : "all" })}
          />
        )}
      </div>
      <div className="quick-foot">
        <Stepper label={t.qNotch} value={s.scale} onChange={(v) => update({ scale: v })} />
        <Stepper label={t.qPanel} value={s.panelScale} onChange={(v) => update({ panelScale: v })} />
        <button className="chip" onClick={openSettings}>{t.qAllSettings}</button>
      </div>
    </div>
  );
}

export default memo(Quick);
