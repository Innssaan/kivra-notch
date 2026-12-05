import { memo, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./settings";
import { t } from "./strings";
import { RealIcon } from "./icons";

type App = { name: string; id: string };

const RECENT_KEY = "kivra.recentApps";
const SHOWN = 8;
let cache: App[] | null = null; // the Start-menu list barely changes; fetch it once per session

function Tile({ app, onLaunch }: { app: App; onLaunch: (a: App) => void }) {
  return (
    <button className="app-tile" title={app.name} onClick={() => onLaunch(app)}>
      <RealIcon appId={app.id} name={app.name} size={30} />
      <span className="app-name">{app.name}</span>
    </button>
  );
}

/** Launcher: search the Start menu and open anything with one click. */
function Apps({ onLaunched }: { onLaunched: (name: string) => void }) {
  const [apps, setApps] = useState<App[]>(cache ?? []);
  const [q, setQ] = useState("");
  const [recent, setRecent] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    } catch {
      return [];
    }
  });

  useEffect(() => {
    if (!inTauri || cache) return;
    invoke<App[]>("apps_list").then((list) => {
      cache = list;
      setApps(list);
    });
  }, []);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) {
      const rec = recent.map((id) => apps.find((a) => a.id === id)).filter(Boolean) as App[];
      return [...rec, ...apps.filter((a) => !recent.includes(a.id))].slice(0, SHOWN);
    }
    // Starts-with matches first, then anything containing the text.
    const starts = apps.filter((a) => a.name.toLowerCase().startsWith(k));
    const has = apps.filter((a) => !a.name.toLowerCase().startsWith(k) && a.name.toLowerCase().includes(k));
    return [...starts, ...has].slice(0, SHOWN);
  }, [apps, q, recent]);

  const launch = async (a: App) => {
    await invoke("app_launch", { id: a.id }).catch(() => {});
    const next = [a.id, ...recent.filter((x) => x !== a.id)].slice(0, 12);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    setRecent(next);
    setQ("");
    onLaunched(a.name);
  };

  return (
    <div className="page apps-page">
      <input
        className="calc-input apps-search"
        placeholder={t.searchApps(apps.length)}
        aria-label={t.searchApps(apps.length)}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && shown[0]) launch(shown[0]);
          if (e.key === "Escape") setQ("");
        }}
      />
      <div className="apps-grid">
        {shown.length === 0 ? (
          <div className="m-sub apps-empty">{apps.length ? t.noApps : t.loading}</div>
        ) : (
          shown.map((a) => <Tile key={a.id} app={a} onLaunch={launch} />)
        )}
      </div>
    </div>
  );
}

export default memo(Apps);
