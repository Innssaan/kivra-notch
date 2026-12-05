import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getVersion } from "@tauri-apps/api/app";
import { availableMonitors, Monitor, primaryMonitor } from "@tauri-apps/api/window";
import {
  CITIES,
  clampScale,
  inTauri,
  prettyShortcut,
  SCALE_MAX,
  SCALE_MIN,
  SHORTCUT_ASK_CHOICES,
  SHORTCUT_TOGGLE_CHOICES,
  SHORTCUT_VOICE_CHOICES,
  THEMES,
  useHasKey,
  useSettings,
  ZONES,
  type Settings,
} from "./settings";
import { t } from "./strings";
import "./settings.css";
import { AppIcon, IconKind } from "./icons";
import logo from "../icon.svg";

const H2 = ({ icon, children }: { icon: IconKind; children: React.ReactNode }) => (
  <h2><AppIcon kind={icon} size={22} />{children}</h2>
);

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button className={`toggle ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

export default function SettingsView() {
  const [s, update] = useSettings();
  const hasKey = useHasKey();
  const [keyDraft, setKeyDraft] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [version, setVersion] = useState("");
  useEffect(() => {
    if (inTauri) getVersion().then(setVersion).catch(() => {});
  }, []);
  const [mics, setMics] = useState<{ names: string[]; default: string | null }>({ names: [], default: null });
  useEffect(() => {
    if (inTauri) invoke<{ names: string[]; default: string | null }>("mic_list").then(setMics).catch(() => {});
  }, []);
  const [shortcutErrors, setShortcutErrors] = useState<Record<string, boolean>>({});
  useEffect(() => {
    // Registration happens in Rust right after settings are saved; read the outcome a moment later.
    if (!inTauri) return;
    const id = setTimeout(
      () =>
        invoke<{ action: string; ok: boolean }[]>("shortcut_status")
          .then((list) => setShortcutErrors(Object.fromEntries(list.map((x) => [x.action, !x.ok]))))
          .catch(() => {}),
      400,
    );
    return () => clearTimeout(id);
  }, [s.shortcutToggle, s.shortcutAsk, s.shortcutVoice]);
  const [monitors, setMonitors] = useState<{ list: Monitor[]; primary: string | null }>({ list: [], primary: null });

  useEffect(() => {
    if (!inTauri) return;
    const load = async () => setMonitors({ list: await availableMonitors(), primary: (await primaryMonitor())?.name ?? null });
    load();
    window.addEventListener("focus", load); // pick up monitors plugged in while Settings was open
    return () => window.removeEventListener("focus", load);
  }, []);

  useEffect(() => {
    document.body.classList.add("settings-body");
    document.title = `KIVRA ${t.settings}`;
  }, []);

  const keyChanged = () => emit("kv-changed", ["secret.gemini", null]); // tells the Island to re-check

  const saveKey = async () => {
    try {
      await invoke("secret_set", { provider: "gemini", value: keyDraft });
      setKeyDraft("");
      keyChanged();
      test();
    } catch (e) {
      setStatus({ ok: false, text: String(e) });
    }
  };

  const removeKey = async () => {
    await invoke("secret_delete", { provider: "gemini" }).catch(() => {});
    setModels([]);
    setStatus(null);
    keyChanged();
  };

  const test = async () => {
    setTesting(true);
    try {
      const list = await invoke<string[]>("ai_models");
      setModels(list);
      setStatus({ ok: true, text: t.sTestOk(list.length) });
    } catch (e) {
      const msg = String(e);
      setStatus({ ok: false, text: msg === "offline" ? t.offline : msg === "no_key" ? t.sKeyMissing : t.aiError(msg) });
    } finally {
      setTesting(false);
    }
  };

  const exportData = async () => {
    try {
      const dir = await invoke<string>("export_data");
      setStatus({ ok: true, text: t.sExported(dir) });
      invoke("open_help", { page: "export-folder" }).catch(() => {});
    } catch (e) {
      setStatus({ ok: false, text: String(e) });
    }
  };

  const deleteAll = async () => {
    if (!window.confirm(t.sDeleteConfirm)) return;
    await invoke("data_clear");
    await removeKey();
    setStatus({ ok: true, text: t.sDeleted });
  };

  const custom = !CITIES.some((c) => c.name === s.city);
  const modelOptions = models.includes(s.model) || !models.length ? models : [s.model, ...models];

  return (
    <main className="settings">
      <h1><img src={logo} alt="" width={36} height={36} />KIVRA <span className="h1-sub">{t.settings}</span></h1>

      <section>
        <H2 icon="globe">{t.sGeneral}</H2>
        <div className="row">
          <label htmlFor="language">{t.sLanguage}</label>
          <select id="language" value={s.language} onChange={(e) => update({ language: e.target.value as typeof s.language })}>
            <option value="auto">{t.sLangAuto}</option>
            <option value="id">Bahasa Indonesia</option>
            <option value="en">English</option>
          </select>
        </div>
        <div className="row">
          <span className="grow">{t.sAutostart}<span className="hint block">{t.sAutostartHint}</span></span>
          <Toggle on={s.autostart} label={t.sAutostart} onChange={(v) => update({ autostart: v })} />
        </div>
      </section>

      <section>
        <H2 icon="keyboard">{t.sShortcuts}</H2>
        {([
          ["shortcutToggle", "toggle", t.sShortcutToggle, SHORTCUT_TOGGLE_CHOICES],
          ["shortcutAsk", "ask", t.sShortcutAsk, SHORTCUT_ASK_CHOICES],
          ["shortcutVoice", "voice", t.sShortcutVoice, SHORTCUT_VOICE_CHOICES],
        ] as const).map(([key, action, label, choices]) => (
          <div key={key}>
            <div className="row">
              <label htmlFor={key} className="wide-label">{label}</label>
              <select id={key} value={s[key]} onChange={(e) => update({ [key]: e.target.value })}>
                {choices.map((c) => (
                  <option key={c} value={c}>{c === "off" ? t.sShortcutOff : prettyShortcut(c)}</option>
                ))}
              </select>
            </div>
            {shortcutErrors[action] && <p className="status bad" role="status">{t.sShortcutTaken(prettyShortcut(s[key]))}</p>}
          </div>
        ))}
        <p className="hint">{t.sShortcutHint}</p>
        <div className="row">
          <label htmlFor="mic" className="wide-label">{t.sMic}</label>
          <select id="mic" value={s.microphone} onChange={(e) => update({ microphone: e.target.value })}>
            <option value="">{t.sMicDefault(mics.default ?? "")}</option>
            {mics.names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <p className="hint">{t.sVoiceHint}</p>
      </section>

      <section>
        <H2 icon="appearance">{t.sAppearance}</H2>
        <div className="row">
          <span>{t.sTheme}</span>
          <div className="swatches" role="radiogroup" aria-label={t.sTheme}>
            {THEMES.map((th) => (
              <button
                key={th}
                role="radio"
                aria-checked={s.theme === th}
                title={t.sThemeNames[th]}
                aria-label={t.sThemeNames[th]}
                className={`swatch sw-${th} ${s.theme === th ? "on" : ""}`}
                onClick={() => update({ theme: th })}
              />
            ))}
          </div>
          <span className="hint">{t.sThemeNames[s.theme]}</span>
        </div>
        <div className="row">
          <label htmlFor="align">{t.sAlign}</label>
          <select id="align" value={s.notchAlign} onChange={(e) => update({ notchAlign: e.target.value as Settings["notchAlign"] })}>
            {(["left", "center", "right"] as const).map((a) => <option key={a} value={a}>{t.sAlignNames[a]}</option>)}
          </select>
        </div>
        <div className="row">
          <label htmlFor="motion">{t.sMotion}</label>
          <select id="motion" value={s.motion} onChange={(e) => update({ motion: e.target.value as Settings["motion"] })}>
            {(["smooth", "gentle", "snappy"] as const).map((m) => <option key={m} value={m}>{t.sMotionNames[m]}</option>)}
          </select>
        </div>
        <div className="row">
          <label htmlFor="scale">{t.sScale}</label>
          <input
            id="scale"
            className="range"
            type="range"
            min={SCALE_MIN * 100}
            max={SCALE_MAX * 100}
            step={5}
            value={Math.round(clampScale(s.scale) * 100)}
            onChange={(e) => update({ scale: Number(e.target.value) / 100 })}
          />
          <span className="pct mono">{Math.round(clampScale(s.scale) * 100)}%</span>
          <button className="btn" disabled={clampScale(s.scale) === 1} onClick={() => update({ scale: 1 })}>{t.sReset}</button>
        </div>
        <div className="row">
          <label htmlFor="panelScale">{t.sPanelScale}</label>
          <input
            id="panelScale"
            className="range"
            type="range"
            min={SCALE_MIN * 100}
            max={SCALE_MAX * 100}
            step={5}
            value={Math.round(clampScale(s.panelScale) * 100)}
            onChange={(e) => update({ panelScale: Number(e.target.value) / 100 })}
          />
          <span className="pct mono">{Math.round(clampScale(s.panelScale) * 100)}%</span>
          <button className="btn" disabled={clampScale(s.panelScale) === 1} onClick={() => update({ panelScale: 1 })}>{t.sReset}</button>
        </div>
        <p className="hint">{t.sScaleHint}</p>
        <div className="row">
          <label htmlFor="monitor">{t.sMonitor}</label>
          <select id="monitor" value={s.monitor} onChange={(e) => update({ monitor: e.target.value })}>
            <option value="primary">{t.sMonitorPrimary}</option>
            {monitors.list.length > 1 && <option value="all">{t.sMonitorAll(monitors.list.length)}</option>}
            {monitors.list.map((m, i) => (
              <option key={m.name ?? i} value={m.name ?? ""}>
                {t.sMonitorN(i + 1, `${m.size.width}×${m.size.height}`, m.name === monitors.primary)}
              </option>
            ))}
            {/* Keep a chosen monitor visible in the list even while it is unplugged. */}
            {!["primary", "all"].includes(s.monitor) && !monitors.list.some((m) => m.name === s.monitor) && (
              <option value={s.monitor}>{t.sMonitorMissing}</option>
            )}
          </select>
        </div>
        <p className="hint">{t.sMonitorHint}</p>
        <div className="row">
          <span className="grow">{t.sHideFullscreen}<span className="hint block">{t.sHideFullscreenHint}</span></span>
          <Toggle on={s.hideFullscreen} label={t.sHideFullscreen} onChange={(v) => update({ hideFullscreen: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sPet}<span className="hint block">{t.sPetHint}</span></span>
          <Toggle on={s.petEyes} label={t.sPet} onChange={(v) => update({ petEyes: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sLine}<span className="hint block">{t.sLineHint}</span></span>
          <Toggle on={s.lineMode} label={t.sLine} onChange={(v) => update({ lineMode: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sIdleClock}<span className="hint block">{t.sIdleClockHint}</span></span>
          <Toggle on={s.idleClock} label={t.sIdleClock} onChange={(v) => update({ idleClock: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sClipboard}<span className="hint block">{t.sClipboardHint}</span></span>
          <Toggle on={s.clipboardHistory} label={t.sClipboard} onChange={(v) => update({ clipboardHistory: v })} />
        </div>
      </section>

      <section>
        <H2 icon="ai">{t.sAi}</H2>
        <div className="row">
          <label htmlFor="key">{t.sKey}</label>
          <span className={`pill ${hasKey ? "ok" : ""}`}>{hasKey ? t.sKeySaved : t.sKeyMissing}</span>
        </div>
        <div className="row">
          <input
            id="key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={t.sKeyPlaceholder}
            value={keyDraft}
            onChange={(e) => setKeyDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && keyDraft.trim() && saveKey()}
          />
          <button className="btn primary" disabled={!keyDraft.trim()} onClick={saveKey}>{t.save}</button>
          {hasKey && <button className="btn" onClick={removeKey}>{t.sRemove}</button>}
        </div>
        <p className="hint">{t.sKeyHint}</p>
        {!hasKey && (
          <button className="btn primary" style={{ alignSelf: "flex-start" }} onClick={() => invoke("open_help", { page: "gemini-key" })}>
            {t.sGetKey} ↗
          </button>
        )}
        <div className="row">
          <label htmlFor="model">{t.sModel}</label>
          {modelOptions.length ? (
            <select id="model" value={s.model} onChange={(e) => update({ model: e.target.value })}>
              {modelOptions.map((m) => <option key={m}>{m}</option>)}
            </select>
          ) : (
            <input id="model" value={s.model} onChange={(e) => update({ model: e.target.value.trim() })} />
          )}
          <button className="btn" disabled={!hasKey || testing} onClick={test}>{testing ? t.loading : t.sTest}</button>
        </div>
        {status && <p className={`status ${status.ok ? "ok" : "bad"}`} role="status">{status.text}</p>}
        <p className="hint">{t.sAiHint}</p>
      </section>

      <section>
        <H2 icon="location">{t.sLocation}</H2>
        <div className="row">
          <label htmlFor="city">{t.sCity}</label>
          <select
            id="city"
            value={custom ? "__custom" : s.city}
            onChange={(e) => {
              const c = CITIES.find((x) => x.name === e.target.value);
              update(c ? { city: c.name, lat: c.lat, lon: c.lon } : { city: t.sCustom });
            }}
          >
            {CITIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            <option value="__custom">{t.sCustom}</option>
          </select>
        </div>
        {custom && (
          <div className="row">
            <label>{t.sLat}</label>
            <input type="number" step="0.0001" min={-90} max={90} value={s.lat} onChange={(e) => update({ lat: Number(e.target.value) })} />
            <label>{t.sLon}</label>
            <input type="number" step="0.0001" min={-180} max={180} value={s.lon} onChange={(e) => update({ lon: Number(e.target.value) })} />
          </div>
        )}
        <p className="hint">{t.sLocationHint}</p>
      </section>

      <section>
        <H2 icon="cloud">{t.sOnline}</H2>
        <div className="row">
          <span className="grow">{t.sWeather}<span className="hint block">{t.sWeatherHint}</span></span>
          <Toggle on={s.weather} label={t.sWeather} onChange={(v) => update({ weather: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sLyrics}<span className="hint block">{t.sLyricsHint}</span></span>
          <Toggle on={s.lyrics} label={t.sLyrics} onChange={(v) => update({ lyrics: v })} />
        </div>
      </section>

      <section>
        <H2 icon="bell">{t.sNotifications}</H2>
        <div className="row">
          <span className="grow">{t.sAppNotif}<span className="hint block">{t.sAppNotifHint}</span></span>
          <Toggle on={s.appNotifications} label={t.sAppNotif} onChange={(v) => update({ appNotifications: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sNotifPreviews}<span className="hint block">{t.sNotifPreviewsHint}</span></span>
          <Toggle on={s.notifPreviews} label={t.sNotifPreviews} onChange={(v) => update({ notifPreviews: v })} />
        </div>
        <div className="row">
          <span className="grow">{t.sPrayerAlerts}</span>
          <Toggle on={s.prayerAlerts} label={t.sPrayerAlerts} onChange={(v) => update({ prayerAlerts: v })} />
        </div>
      </section>

      <section>
        <H2 icon="clock">{t.sClocks}</H2>
        {[0, 1].map((i) => (
          <div className="row" key={i}>
            <label htmlFor={`clock${i}`}>{t.sClock(i + 1)}</label>
            <select
              id={`clock${i}`}
              value={s.clocks[i]}
              onChange={(e) => {
                const clocks = [...s.clocks] as [string, string];
                clocks[i] = e.target.value;
                update({ clocks });
              }}
            >
              {ZONES.map((z) => <option key={z} value={z}>{z.split("/")[1].replace("_", " ")}</option>)}
            </select>
          </div>
        ))}
      </section>

      <section>
        <H2 icon="shield">{t.sData}</H2>
        <p className="hint">{t.sDataHint}</p>
        <div className="row">
          <button className="btn" onClick={exportData}>{t.sExport}</button>
          <span className="hint grow">{t.sExportHint}</span>
        </div>
        <button className="btn danger" onClick={deleteAll}>{t.sDeleteAll}</button>
      </section>

      <section>
        <H2 icon="launch">{t.sAbout}</H2>
        <div className="row">
          <img src={logo} alt="" width={36} height={36} />
          <span className="grow">KIVRA <span className="mono">{version ? `v${version}` : ""}</span><span className="hint block">{t.sAboutHint}</span></span>
        </div>
        <div className="row">
          <button className="btn" onClick={() => invoke("open_help", { page: "releases" })}>{t.sUpdates}</button>
          <button className="btn" onClick={() => invoke("open_help", { page: "github" })}>GitHub</button>
        </div>
      </section>
    </main>
  );
}
