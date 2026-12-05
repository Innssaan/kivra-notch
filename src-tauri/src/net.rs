//! Everything that leaves the machine: Gemini (AI), Open-Meteo (weather), LRCLIB (lyrics).
//! Each call is made only for a feature the user has enabled (checked in the UI and in onboarding).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::LazyLock, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, State};

use crate::secrets;

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .user_agent(concat!("KIVRA/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
});

const GEMINI: &str = "https://generativelanguage.googleapis.com/v1beta";

/// Request ids the user cancelled; the stream loop checks it between chunks.
pub struct Cancels(pub Mutex<HashSet<String>>);

#[derive(Deserialize)]
pub struct Msg {
    role: String,
    text: String,
}

#[derive(Serialize, Clone)]
struct Chunk<'a> {
    id: &'a str,
    text: String,
}

fn net_err(e: reqwest::Error) -> String {
    // reqwest errors can include the URL; ours never carry the key (it goes in a header).
    if e.is_timeout() || e.is_connect() {
        "offline".into()
    } else {
        e.to_string()
    }
}

async fn api_error(res: reqwest::Response) -> String {
    let status = res.status().as_u16();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    let msg = body["error"]["message"].as_str().unwrap_or("request failed");
    format!("{status}: {msg}")
}

/// Lighter models tried when the chosen one is overloaded.
const FALLBACK_MODELS: &[&str] = &["gemini-flash-lite-latest", "gemini-2.5-flash"];

/// True for errors worth retrying: overloaded (503), rate-limited (429) or a transient 500.
pub fn is_busy(status: u16) -> bool {
    matches!(status, 429 | 500 | 503)
}

/// POSTs to Gemini, riding out "high demand" errors: two quick retries on the chosen model,
/// then the lighter fallbacks. A model that doesn't exist for this key (404) is skipped.
async fn post_gemini(model: &str, method: &str, key: &str, body: &Value, timeout: Option<Duration>) -> Result<reqwest::Response, String> {
    let mut models = vec![model.to_string()];
    models.extend(FALLBACK_MODELS.iter().filter(|m| **m != model).map(|m| m.to_string()));
    let mut last = String::from("request failed");
    for m in models {
        for attempt in 0..3u64 {
            let mut req = CLIENT.post(format!("{GEMINI}/models/{m}:{method}")).header("x-goog-api-key", key).json(body);
            if let Some(t) = timeout {
                req = req.timeout(t);
            }
            let res = req.send().await.map_err(net_err)?;
            let status = res.status().as_u16();
            if res.status().is_success() {
                return Ok(res);
            }
            last = api_error(res).await;
            if status == 404 {
                break; // try the next model
            }
            if !is_busy(status) {
                return Err(last); // bad key, bad request…: retrying won't help
            }
            if attempt < 2 {
                tokio::time::sleep(Duration::from_millis(600 * (attempt + 1))).await;
            }
        }
    }
    Err(last)
}

fn valid_model(m: &str) -> bool {
    !m.is_empty() && m.len() < 80 && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c))
}

/// Text of one streamed Gemini response object, or an error if the prompt was blocked.
pub fn chunk_text(v: &Value) -> Result<String, String> {
    if let Some(reason) = v["promptFeedback"]["blockReason"].as_str() {
        return Err(format!("blocked: {reason}"));
    }
    let parts = v["candidates"][0]["content"]["parts"].as_array();
    Ok(parts.into_iter().flatten().filter_map(|p| p["text"].as_str()).collect())
}

/// Streams a Gemini answer as `ai-chunk` events; resolves when the answer is complete.
#[tauri::command]
pub async fn ai_stream(
    app: AppHandle,
    cancels: State<'_, Cancels>,
    id: String,
    model: String,
    system: Option<String>,
    messages: Vec<Msg>,
) -> Result<(), String> {
    let key = secrets::get("gemini").ok_or("no_key")?;
    if !valid_model(&model) {
        return Err("invalid model".into());
    }
    let contents: Vec<Value> = messages
        .iter()
        .map(|m| json!({ "role": if m.role == "user" { "user" } else { "model" }, "parts": [{ "text": m.text }] }))
        .collect();
    let mut body = json!({ "contents": contents });
    if let Some(s) = system {
        body["systemInstruction"] = json!({ "parts": [{ "text": s }] });
    }

    let mut res = post_gemini(&model, "streamGenerateContent?alt=sse", &key, &body, None).await?;

    // SSE: lines of `data: {json}`. Split on raw bytes so multi-byte characters across chunks stay intact.
    let mut buf: Vec<u8> = Vec::new();
    let result = loop {
        let chunk = match res.chunk().await {
            Ok(Some(c)) => c,
            Ok(None) => break Ok(()),
            Err(e) => break Err(net_err(e)),
        };
        if cancels.0.lock().unwrap().remove(&id) {
            break Ok(());
        }
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else { continue };
            let Ok(v) = serde_json::from_str::<Value>(data.trim()) else { continue };
            let text = chunk_text(&v)?;
            if !text.is_empty() {
                let _ = app.emit("ai-chunk", Chunk { id: &id, text });
            }
        }
    };
    cancels.0.lock().unwrap().remove(&id);
    result
}

#[tauri::command]
pub fn ai_cancel(cancels: State<'_, Cancels>, id: String) {
    cancels.0.lock().unwrap().insert(id);
}

/// One push-to-talk clip -> transcript + structured command, in a single Gemini call.
pub async fn voice_command(wav: &[u8], model: &str) -> Result<Value, String> {
    use base64::Engine;
    let key = secrets::get("gemini").ok_or("no_key")?;
    if !valid_model(model) {
        return Err("invalid model".into());
    }
    let prompt = "You control a Windows desktop assistant called KIVRA. Transcribe the user's spoken command \
(usually Indonesian, sometimes English or mixed) and map it to exactly one action:\n\
- open_app: open/launch/buka an application. target = the app name only (e.g. \"Discord\").\n\
- close_app: close/quit/tutup an application. target = the app name only.\n\
- media: play, pause, next, previous music. target = play|pause|next|previous.\n\
- volume: change volume. target = set|up|down|mute|unmute, number = 0-100 when a level is said.\n\
- focus: start a focus/pomodoro timer. number = minutes (default 25).\n\
- search: search the web / cari di internet. target = the search text.\n\
- ask: any question or request for information (weather, explanations, prayer times...). target = the question.\n\
- open_page: show a KIVRA page or menu. target = media|todo|ai|translate|widgets|system|tools|focus|controls|settings \
(e.g. \"buka todo\", \"lihat widget\", \"buka pengaturan\", \"tampilkan sistem\").\n\
- setting: turn a KIVRA feature on or off. target = gaming|lyrics|weather|prayer|clipboard|pet, on = true/false \
(\"mode gaming\" = gaming, \"lirik\" = lyrics, \"cuaca\" = weather, \"pengingat sholat\" = prayer, \"riwayat clipboard\" = clipboard, \"mata/pet\" = pet).\n\
- add_task: add a to-do. text = the task, time = \"HH:MM\" 24h if a time was said, day = today|tomorrow.\n\
- calculate: arithmetic (\"hitung 12 kali 7\"). text = the expression with digits and + - * / ^ ( ) only.\n\
- translate: translate something. text = the words to translate, language = target language in English (e.g. \"Japanese\").\n\
- screenshot: take a screenshot / tangkap layar.\n\
- stop_focus: stop or cancel the focus timer.\n\
- unknown: nothing intelligible.\n\
Prefer open_page over open_app when the user names one of KIVRA's own menus. Never invent an app name that was not said.";
    let body = json!({
        "contents": [{ "role": "user", "parts": [
            { "inline_data": { "mime_type": "audio/wav", "data": base64::engine::general_purpose::STANDARD.encode(wav) } },
            { "text": prompt }
        ]}],
        "generationConfig": {
            "temperature": 0,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "transcript": { "type": "STRING" },
                    "action": { "type": "STRING", "enum": ["open_app", "close_app", "media", "volume", "focus", "search", "ask", "open_page", "setting", "add_task", "calculate", "translate", "screenshot", "stop_focus", "unknown"] },
                    "target": { "type": "STRING" },
                    "number": { "type": "NUMBER" },
                    "on": { "type": "BOOLEAN" },
                    "text": { "type": "STRING" },
                    "time": { "type": "STRING" },
                    "day": { "type": "STRING", "enum": ["today", "tomorrow"] },
                    "language": { "type": "STRING" }
                },
                "required": ["transcript", "action"]
            }
        }
    });
    let res = post_gemini(model, "generateContent", &key, &body, Some(Duration::from_secs(30))).await?;
    let v: Value = res.json().await.map_err(net_err)?;
    let text = chunk_text(&v)?;
    serde_json::from_str(&text).map_err(|_| "bad_response".to_string())
}

/// Models this key can use for text generation; doubles as the "Test connection" check.
#[tauri::command]
pub async fn ai_models() -> Result<Vec<String>, String> {
    let key = secrets::get("gemini").ok_or("no_key")?;
    let res = CLIENT
        .get(format!("{GEMINI}/models?pageSize=200"))
        .header("x-goog-api-key", key)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(net_err)?;
    if !res.status().is_success() {
        return Err(api_error(res).await);
    }
    let v: Value = res.json().await.map_err(net_err)?;
    Ok(v["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["supportedGenerationMethods"].as_array().is_some_and(|a| a.iter().any(|x| x == "generateContent")))
        .filter_map(|m| m["name"].as_str().map(|n| n.trim_start_matches("models/").to_string()))
        .collect())
}

/// Current weather and today's range from Open-Meteo (no key needed).
#[tauri::command]
pub async fn weather(lat: f64, lon: f64) -> Result<Value, String> {
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err("invalid location".into());
    }
    let res = CLIENT
        .get("https://api.open-meteo.com/v1/forecast")
        .query(&[
            ("latitude", lat.to_string()),
            ("longitude", lon.to_string()),
            ("current", "temperature_2m,weather_code,is_day".into()),
            ("daily", "temperature_2m_max,temperature_2m_min".into()),
            ("timezone", "auto".into()),
            ("forecast_days", "1".into()),
        ])
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(net_err)?;
    if !res.status().is_success() {
        return Err(format!("{}", res.status().as_u16()));
    }
    res.json().await.map_err(net_err)
}

/// Synced lyrics from LRCLIB, or None when the track is not in its database.
#[tauri::command]
pub async fn lyrics(track: String, artist: String, album: String, duration_s: u32) -> Result<Option<Value>, String> {
    if track.is_empty() {
        return Ok(None);
    }
    let res = CLIENT
        .get("https://lrclib.net/api/get")
        .query(&[("track_name", &track), ("artist_name", &artist), ("album_name", &album), ("duration", &duration_s.to_string())])
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(net_err)?;
    if res.status().is_success() {
        return res.json().await.map(Some).map_err(net_err);
    }
    if res.status().as_u16() != 404 {
        return Err(format!("{}", res.status().as_u16()));
    }
    // Exact match failed (album or duration differ): fall back to the first search hit with timing.
    let hits: Value = CLIENT
        .get("https://lrclib.net/api/search")
        .query(&[("track_name", &track), ("artist_name", &artist)])
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(net_err)?
        .json()
        .await
        .map_err(net_err)?;
    Ok(hits.as_array().and_then(|a| a.iter().find(|h| h["syncedLyrics"].is_string()).cloned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stream_chunks() {
        let v = json!({ "candidates": [{ "content": { "parts": [{ "text": "Hal" }, { "text": "o" }] } }] });
        assert_eq!(chunk_text(&v).unwrap(), "Halo");
        assert_eq!(chunk_text(&json!({ "usageMetadata": {} })).unwrap(), "");
        assert!(chunk_text(&json!({ "promptFeedback": { "blockReason": "SAFETY" } })).is_err());
        assert!(!valid_model("gemini/../x"));
        assert!(valid_model("gemini-flash-latest"));
        assert!(is_busy(503) && is_busy(429) && !is_busy(400) && !is_busy(403));
    }
}
