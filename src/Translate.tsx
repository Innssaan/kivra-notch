import { memo, useEffect, useRef, useState } from "react";
import { aiErrorText, aiStream } from "./ai";
import { LANGS, openSettings, Settings } from "./settings";
import { t } from "./strings";

const MAX = 800;
const DEBOUNCE_MS = 700; // translate after a pause in typing, not on every key

function LangPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const i = LANGS.indexOf(value);
  const step = (d: number) => onChange(LANGS[(i + d + LANGS.length) % LANGS.length]);
  return (
    <div className="lang">
      <button className="cal-nav" aria-label={t.prevLang} onClick={() => step(-1)}>‹</button>
      <span>{value}</span>
      <button className="cal-nav" aria-label={t.nextLang} onClick={() => step(1)}>›</button>
    </div>
  );
}

function Translate({
  settings,
  update,
  incoming,
}: {
  settings: Settings;
  update: (p: Partial<Settings>) => void;
  /** Text handed over by a voice command; replaces the input when its token changes. */
  incoming?: { text: string; token: number };
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (incoming?.text) setText(incoming.text.slice(0, MAX));
  }, [incoming?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  const [out, setOut] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const cancel = useRef<() => void>(undefined);
  const { translateFrom: from, translateTo: to } = settings;

  useEffect(() => {
    cancel.current?.();
    if (!text.trim()) {
      setOut("");
      setError("");
      return;
    }
    const timer = setTimeout(async () => {
      setOut("");
      setError("");
      const s = aiStream(settings.model, t.translatePrompt(from, to), [{ role: "user", text }], (p) => setOut((o) => o + p));
      cancel.current = s.cancel;
      await s.done.catch((e) => setError(aiErrorText(e)));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, from, to, settings.model]);

  const copy = async () => {
    await navigator.clipboard.writeText(out);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="page tr-page">
      <div className="tr-langs">
        <LangPicker value={from} onChange={(v) => update({ translateFrom: v })} />
        <button
          className="ctl ctl-sm"
          aria-label={t.swap}
          onClick={() => {
            update({ translateFrom: to, translateTo: from });
            if (out) setText(out);
          }}
        >
          ⇄
        </button>
        <LangPicker value={to} onChange={(v) => update({ translateTo: v })} />
      </div>
      <div className="tr-panes">
        <div className="tr-pane">
          <textarea
            className="tr-text"
            placeholder={t.typeToTranslate}
            aria-label={from}
            maxLength={MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <span className="tr-count mono">{text.length} / {MAX}</span>
        </div>
        <div className="tr-pane tr-out" aria-live="polite">
          {error ? (
            <div className="error-row">
              <span className="error">{error}</span>
              {error === t.noKey && <button className="chip" onClick={openSettings}>{t.openSettings}</button>}
            </div>
          ) : (
            <div className="tr-result">{out}</div>
          )}
          {out && <button className="chip tr-copy" onClick={copy}>{copied ? t.copied : t.copy}</button>}
        </div>
      </div>
      <span className="m-sub small">{t.translatedBy}</span>
    </div>
  );
}

export default memo(Translate);
