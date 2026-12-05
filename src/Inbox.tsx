import { memo, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { RealIcon } from "./icons";
import { inTauri, openSettings, Settings } from "./settings";
import { lang, t } from "./strings";

export type AppNotification = { id: number; appId: string; app: string; title: string; body: string; at: number };

const rel = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
export function ago(ms: number, now = Date.now()): string {
  const s = Math.round((ms - now) / 1000);
  if (s > -45) return t.justNow;
  if (s > -3600) return rel.format(Math.round(s / 60), "minute");
  if (s > -86400) return rel.format(Math.round(s / 3600), "hour");
  return rel.format(Math.round(s / 86400), "day");
}

/** Recent notifications from other apps (kept in memory by the Rust watcher). */
function Inbox({ settings }: { settings: Settings }) {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [, tick] = useState(0);

  useEffect(() => {
    if (!inTauri) return;
    const load = () => invoke<AppNotification[]>("notif_recent").then(setItems).catch(() => {});
    load();
    const a = listen("app-notification", load);
    const b = listen("app-notification-cleared", load);
    const id = setInterval(() => tick((n) => n + 1), 30_000); // refresh "5 min ago"
    return () => {
      a.then((f) => f());
      b.then((f) => f());
      clearInterval(id);
    };
  }, []);

  return (
    <div className="page inbox-page">
      <div className="inbox-head">
        <span className="w-label">{t.inboxRecent(items.length)}</span>
        {items.length > 0 && <button className="chip chip-sm" onClick={() => invoke("notif_clear")}>{t.clear}</button>}
      </div>
      <div className="inbox-list">
        {!settings.appNotifications ? (
          <div className="clips-empty">
            <span className="m-sub">{t.notifOff}</span>
            <button className="chip chip-sm" onClick={openSettings}>{t.openSettings}</button>
          </div>
        ) : items.length === 0 ? (
          <div className="clips-empty m-sub">{t.inboxEmpty}</div>
        ) : (
          items.map((n) => (
            <div className="note" key={n.id}>
              <RealIcon appId={n.appId} name={n.app} size={30} />
              <div className="note-text">
                <div className="note-top">
                  <span className="note-app">{n.app}</span>
                  <span className="note-time">{ago(n.at)}</span>
                </div>
                <div className="note-title ellipsis">{n.title}</div>
                {settings.notifPreviews && n.body && <div className="note-body ellipsis">{n.body}</div>}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export default memo(Inbox);
