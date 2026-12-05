import { memo, useEffect, useRef, useState } from "react";
import { aiErrorText, aiStream, Msg } from "./ai";
import { inTauri, openSettings, Settings } from "./settings";
import { invoke } from "@tauri-apps/api/core";

const CHAT_KEY = "ai.chat";
import { t } from "./strings";

// shortcut: the conversation lives in memory for this session; persist to SQLite `conversations` when history is wanted
function Ask({
  settings,
  hasKey,
  focusToken = 0,
  question,
}: {
  settings: Settings;
  hasKey: boolean;
  focusToken?: number;
  /** A question from a voice command: sent as soon as it arrives (token makes repeats count). */
  question?: { text: string; token: number };
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const loaded = useRef(false);
  // The conversation survives restarts: kept (last 40 messages) in the local database only.
  useEffect(() => {
    if (!inTauri) return;
    invoke<string | null>("kv_get", { key: CHAT_KEY })
      .then((v) => {
        try {
          if (v) setMessages(JSON.parse(v));
        } catch {
          /* unreadable: start fresh */
        }
      })
      .finally(() => (loaded.current = true));
  }, []);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!inTauri || !loaded.current || busy) return;
    const keep = messages.filter((m) => m.text).slice(-40);
    invoke("kv_set", { key: CHAT_KEY, value: keep.length ? JSON.stringify(keep) : null }).catch(() => {});
  }, [messages, busy]);
  const [copied, setCopied] = useState(false);
  const cancel = useRef<() => void>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages]);

  useEffect(() => {
    if (focusToken) inputRef.current?.focus();
  }, [focusToken]);

  useEffect(() => {
    if (question?.text) send(question.text);
  }, [question?.token]); // eslint-disable-line react-hooks/exhaustive-deps -- fire once per voice question

  const send = async (text?: string) => {
    const q = (text ?? input).trim();
    if (!q || busy) return;
    const history: Msg[] = [...messages, { role: "user", text: q }];
    setMessages([...history, { role: "model", text: "" }]);
    setInput("");
    setError("");
    setBusy(true);
    const s = aiStream(settings.model, t.systemPrompt, history, (piece) =>
      setMessages((ms) => {
        const last = ms[ms.length - 1];
        return [...ms.slice(0, -1), { ...last, text: last.text + piece }];
      }),
    );
    cancel.current = s.cancel;
    try {
      await s.done;
    } catch (e) {
      setError(aiErrorText(e));
      setMessages((ms) => (ms[ms.length - 1]?.text ? ms : ms.slice(0, -1))); // drop the empty answer bubble
    } finally {
      setBusy(false);
      cancel.current = undefined;
      inputRef.current?.focus();
    }
  };

  const lastAnswer = [...messages].reverse().find((m) => m.role === "model" && m.text)?.text;
  // The question that failed: retry drops it from the log and asks it again.
  const lastQuestion = error && messages[messages.length - 1]?.role === "user" ? messages[messages.length - 1].text : "";
  const retry = () => {
    if (!lastQuestion) return;
    setMessages((ms) => ms.slice(0, -1));
    setTimeout(() => send(lastQuestion), 0);
  };

  const copy = async () => {
    if (!lastAnswer) return;
    await navigator.clipboard.writeText(lastAnswer);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="page ask-page">
      <div className="ask-bar">
        <span className="ask-eyes" aria-hidden><i /><i /></span>
        <input
          ref={inputRef}
          className="ask-input"
          placeholder={t.ask}
          aria-label={t.ask}
          maxLength={4000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation(); // arrows and Esc edit text here instead of switching pages
            if (e.key === "Enter") send();
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
        />
        {busy ? (
          <button className="chip" onClick={() => cancel.current?.()}>{t.stopAnswer}</button>
        ) : (
          <button className="chip" disabled={!input.trim()} onClick={() => send()}>{t.send}</button>
        )}
      </div>

      <div className="ask-log" ref={scroller} aria-live="polite">
        {!hasKey && !messages.length && (
          <div className="ask-empty">
            <span className="m-sub">{t.noKey}</span>
            <button className="chip" onClick={openSettings}>{t.openSettings}</button>
          </div>
        )}
        {messages.map((m, i) =>
          m.role === "user" ? (
            <div key={i} className="bubble">{m.text}</div>
          ) : (
            <div key={i} className={`answer ${busy && i === messages.length - 1 ? "streaming" : ""}`}>
              {m.text.replace(/\*\*(.+?)\*\*/g, "$1")}
            </div>
          ),
        )}
        {error && (
          <div className="error-row">
            <span className="error">{error}</span>
            {error === t.noKey ? (
              <button className="chip" onClick={openSettings}>{t.openSettings}</button>
            ) : (
              lastQuestion && <button className="chip" onClick={retry}>{t.retry}</button>
            )}
          </div>
        )}
      </div>

      {messages.length > 0 && (
        <footer className="ask-foot">
          <span className="m-sub small">Gemini · {t.followUp}</span>
          <button className="chip" disabled={!lastAnswer} onClick={copy}>{copied ? t.copied : t.copy}</button>
          <button className="chip" disabled={busy} onClick={() => { setMessages([]); setError(""); }}>{t.newChat}</button>
        </footer>
      )}
    </div>
  );
}

export default memo(Ask);
