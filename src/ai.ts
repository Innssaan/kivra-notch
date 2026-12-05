import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { t } from "./strings";

export type Msg = { role: "user" | "model"; text: string };

/** Streams a Gemini answer. `onText` gets each new piece; the promise settles when the answer is complete. */
export function aiStream(model: string, system: string, messages: Msg[], onText: (piece: string) => void) {
  const id = crypto.randomUUID();
  const done = (async () => {
    const un = await listen<{ id: string; text: string }>("ai-chunk", (e) => e.payload.id === id && onText(e.payload.text));
    try {
      await invoke("ai_stream", { id, model, system, messages });
    } finally {
      un();
    }
  })();
  return { done, cancel: () => invoke("ai_cancel", { id }) };
}

/** User-facing message for an ai_stream error. */
export function aiErrorText(e: unknown): string {
  const m = String(e);
  if (m === "no_key") return t.noKey;
  if (m === "offline") return t.offline;
  if (/^(429|500|503)\b/.test(m)) return t.aiBusy;
  return t.aiError(m);
}
