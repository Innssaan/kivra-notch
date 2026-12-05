import { memo, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./settings";
import { lang, t } from "./strings";

type Stats = {
  cpu: number;
  cores: number;
  memUsed: number;
  memTotal: number;
  disks: { mount: string; used: number; total: number }[];
  netDown: number;
  netUp: number;
  battery: { percent: number; charging: boolean } | null;
  uptimeS: number;
  gpu: { load: number; memUsed: number } | null;
};

const SAMPLE_MS = 1500; // only while this page is open (PRD §5.4 adaptive sampling)

const gb = (b: number) => (b / 1024 ** 3).toFixed(b >= 100 * 1024 ** 3 ? 0 : 1);
function rate(bps: number): string {
  if (bps >= 1024 ** 2) return `${(bps / 1024 ** 2).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}
function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Gauge ring that animates to its value; color warms up as load rises. */
function Gauge({ value, label, sub, size = 64, highIsGood = false }: { value: number | null; label: string; sub: string; size?: number; highIsGood?: boolean }) {
  const r = (size - 8) / 2;
  const c = 2 * Math.PI * r;
  const v = value === null ? 0 : Math.min(1, Math.max(0, value));
  const load = highIsGood ? 1 - v : v; // battery: a full battery is good, an empty one is the warning
  const tone = value === null ? "na" : load > 0.85 ? "hot" : load > 0.6 ? "warm" : "ok";
  return (
    <div className="gauge">
      <div className="gauge-ring" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
          <circle cx={size / 2} cy={size / 2} r={r} className="g-track" />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            className={`g-fill ${tone}`}
            strokeDasharray={c}
            strokeDashoffset={c * (1 - v)}
          />
        </svg>
        <span className="g-val mono">{value === null ? "—" : `${Math.round(v * 100)}%`}</span>
      </div>
      <div className="g-label">{label}</div>
      <div className="g-sub mono">{sub}</div>
    </div>
  );
}

function System() {
  const [s, setS] = useState<Stats | null>(null);

  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    const read = () => invoke<Stats>("sys_stats").then((v) => alive && setS(v)).catch(() => {});
    read();
    const id = setInterval(read, SAMPLE_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!s) return <div className="page empty-page" key="sys"><span className="m-sub">{t.loading}</span></div>;

  const sysDisk = s.disks.find((d) => d.mount.toUpperCase().startsWith("C:")) ?? s.disks[0];
  const fmt = new Intl.NumberFormat(lang, { maximumFractionDigits: 0 });

  return (
    <div className="page sys-page" key="sys">
      <div className="gauges">
        <Gauge value={s.cpu / 100} label="CPU" sub={t.cores(s.cores)} />
        <Gauge value={s.memUsed / s.memTotal} label="RAM" sub={`${gb(s.memUsed)} / ${gb(s.memTotal)} GB`} />
        <Gauge
          value={sysDisk ? sysDisk.used / sysDisk.total : null}
          label={sysDisk ? `${t.disk} ${sysDisk.mount}` : t.disk}
          sub={sysDisk ? `${gb(sysDisk.total - sysDisk.used)} GB ${t.free}` : t.notAvailable}
        />
        <Gauge
          value={s.battery ? s.battery.percent / 100 : null}
          label={t.battery}
          highIsGood
          sub={s.battery ? (s.battery.charging ? t.charging : t.onBattery) : t.notAvailable}
        />
        <Gauge
          value={s.gpu ? s.gpu.load / 100 : null}
          label="GPU"
          sub={s.gpu ? `${gb(s.gpu.memUsed)} GB VRAM` : t.notAvailable}
        />
      </div>
      <div className="sys-foot mono">
        <span>↓ {rate(s.netDown)}</span>
        <span>↑ {rate(s.netUp)}</span>
        <span>{t.uptime} {uptime(s.uptimeS)}</span>
        {s.disks.length > 1 && (
          <span className="sys-disks">
            {s.disks
              .filter((d) => d !== sysDisk)
              .map((d) => `${d.mount} ${fmt.format(Math.round(((d.total - d.used) / d.total) * 100))}% ${t.free}`)
              .join(" · ")}
          </span>
        )}
      </div>
    </div>
  );
}

export default memo(System);
