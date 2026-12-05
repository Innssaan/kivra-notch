import { memo, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { calc, formatNumber } from "./calc";
import { inTauri, openSettings, Settings } from "./settings";
import { lang, t } from "./strings";
import { AppIcon } from "./icons";

function Tools({ settings }: { settings: Settings }) {
  const [expr, setExpr] = useState("");
  const [clips, setClips] = useState<string[]>([]);
  const [copied, setCopied] = useState(-1);
  const copiedTimer = useRef<number>(undefined);
  const result = calc(expr);

  useEffect(() => {
    if (!inTauri) return;
    const load = () => invoke<string[]>("clip_list").then(setClips).catch(() => {});
    load();
    const un = listen("clipboard-changed", load);
    return () => void un.then((f) => f());
  }, [settings.clipboardHistory]);

  const copy = async (text: string, i: number) => {
    await navigator.clipboard.writeText(text);
    clearTimeout(copiedTimer.current);
    setCopied(i);
    copiedTimer.current = window.setTimeout(() => setCopied(-1), 1200);
  };

  return (
    <div className="page tools-page">
      <section className="calc">
        <div className="sec-label"><AppIcon kind="calculator" size={18} />{t.calculator}</div>
        <input
          className="calc-input mono"
          placeholder="12 × (3 + 4)"
          aria-label={t.calculator}
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && result !== null) setExpr(String(Number(result.toPrecision(12))));
            if (e.key === "Escape") setExpr("");
          }}
        />
        <div className={`calc-result mono ${result === null ? "dim" : ""}`} key={result ?? "none"}>
          {result === null ? (expr ? "…" : "0") : `= ${formatNumber(result, lang)}`}
        </div>
        <div className="calc-actions">
          {result !== null && (
            <button className="chip" onClick={() => copy(String(Number(result.toPrecision(12))), -2)}>
              {copied === -2 ? t.copied : t.copy}
            </button>
          )}
          <button className="chip chip-icon" onClick={() => invoke("screenshot").catch(() => {})}>
            <AppIcon kind="screenshot" size={16} />
            {t.screenshot}
          </button>
        </div>
      </section>

      <section className="clips" aria-label={t.clipboard}>
        <div className="clips-head">
          <span className="sec-label"><AppIcon kind="clipboard" size={18} />{t.clipboard}</span>
          {clips.length > 0 && <button className="chip chip-sm" onClick={() => invoke("clip_clear")}>{t.clear}</button>}
        </div>
        <div className="clips-list">
          {!settings.clipboardHistory ? (
            <div className="clips-empty">
              <span className="m-sub">{t.clipboardOff}</span>
              <button className="chip chip-sm" onClick={openSettings}>{t.openSettings}</button>
            </div>
          ) : clips.length === 0 ? (
            <div className="clips-empty m-sub">{t.clipboardEmpty}</div>
          ) : (
            clips.map((c, i) => (
              <button
                key={c}
                className="clip"
                style={{ "--i": i } as React.CSSProperties}
                title={`${c.slice(0, 300)}\n\n${t.dragHint}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", c);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => copy(c, i)}
              >
                <span className="clip-text">{c.replace(/\s+/g, " ").trim()}</span>
                <span className="clip-tag">{copied === i ? t.copied : t.copy}</span>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

export default memo(Tools);
