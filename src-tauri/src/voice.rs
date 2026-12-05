//! Push-to-talk voice commands (PRD §6, cloud STT variant chosen by the user):
//! record from the default microphone until the user stops talking, send that one clip to Gemini,
//! which returns the transcript and a structured command, then run it through `actions`.
//! Nothing is recorded or sent until the user presses the shortcut or the mic button.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

/// True while listening or processing; the Island stays visible even in gaming mode (mic indicator).
pub static ACTIVE: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);

const RATE: u32 = 16_000;
const MAX_SECS: f32 = 8.0;
const WAIT_FOR_SPEECH_SECS: f32 = 5.0;
const END_SILENCE_MS: u128 = 1000;

#[derive(Serialize, Clone)]
struct State<'a> {
    state: &'a str,
    detail: String,
}

fn emit(app: &AppHandle, state: &str, detail: impl Into<String>) {
    let _ = app.emit("voice-state", State { state, detail: detail.into() });
}

/// Starts listening, or stops early if already listening.
pub fn toggle(app: &AppHandle) {
    if ACTIVE.load(Ordering::SeqCst) {
        STOP.store(true, Ordering::SeqCst);
        return;
    }
    ACTIVE.store(true, Ordering::SeqCst);
    STOP.store(false, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = run(&app) {
            emit(&app, "error", e);
        }
        ACTIVE.store(false, Ordering::SeqCst);
    });
}

#[tauri::command]
pub fn voice_toggle(app: AppHandle) {
    toggle(&app);
}

#[derive(Serialize)]
pub struct Mics {
    names: Vec<String>,
    default: Option<String>,
}

/// Recording devices for the Settings picker.
#[tauri::command]
pub fn mic_list() -> Mics {
    let host = cpal::default_host();
    Mics {
        names: host.input_devices().map(|it| it.filter_map(|d| d.name().ok()).collect()).unwrap_or_default(),
        default: host.default_input_device().and_then(|d| d.name().ok()),
    }
}

fn run(app: &AppHandle) -> Result<(), String> {
    emit(app, "listening", "");
    let Some(samples) = record(app)? else {
        emit(app, "nothing", "");
        return Ok(());
    };
    emit(app, "processing", "");
    let wav = wav_bytes(&samples, RATE);
    // Commands need speed, not depth: the lite model answers in ~0.5 s versus ~5 s for flash,
    // and post_gemini still falls back to another model if it is busy.
    let model = String::from("gemini-flash-lite-latest");
    let cmd = tauri::async_runtime::block_on(crate::net::voice_command(&wav, &model))?;
    let result = crate::actions::execute(app, &cmd);
    let _ = app.emit("voice-result", result);
    emit(app, "done", "");
    Ok(())
}

/// Records mono audio until ~0.9 s of silence after speech, the user stops it, or 8 s pass.
/// Returns None when nothing was said.
fn record(app: &AppHandle) -> Result<Option<Vec<f32>>, String> {
    let host = cpal::default_host();
    // The mic chosen in Settings, else Windows' default recording device.
    let wanted = crate::islands::setting_str(app, "microphone").unwrap_or_default();
    let chosen = if wanted.is_empty() {
        None
    } else {
        host.input_devices().ok().and_then(|mut it| it.find(|d| d.name().is_ok_and(|n| n == wanted)))
    };
    let dev = chosen.or_else(|| host.default_input_device()).ok_or("no_mic")?;
    let cfg = dev.default_input_config().map_err(|_| "no_mic")?;
    let rate = cfg.sample_rate().0;
    let channels = cfg.channels() as usize;
    let buf: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(rate as usize * 8)));

    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => build::<f32>(&dev, &cfg.into(), channels, buf.clone()),
        cpal::SampleFormat::I16 => build::<i16>(&dev, &cfg.into(), channels, buf.clone()),
        cpal::SampleFormat::U16 => build::<u16>(&dev, &cfg.into(), channels, buf.clone()),
        _ => return Err("no_mic".into()),
    }?;
    stream.play().map_err(|_| "no_mic")?;

    let start = Instant::now();
    let window = (rate / 20) as usize; // 50 ms
    let mut noise = f32::MAX;
    let mut spoke = false;
    let mut last_voice = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(50));
        let level = {
            let b = buf.lock().unwrap();
            let tail = &b[b.len().saturating_sub(window)..];
            if tail.is_empty() { 0.0 } else { (tail.iter().map(|s| s * s).sum::<f32>() / tail.len() as f32).sqrt() }
        };
        let _ = app.emit("voice-level", level);
        let t = start.elapsed().as_secs_f32();
        if t < 0.35 {
            noise = noise.min(level.max(0.002)); // the first moments tell us how loud the room is
            continue;
        }
        // Quiet desk mics peak around 0.02 for normal speech, so the floor stays low.
        let threshold = (noise * 2.5).max(0.006);
        if level > threshold {
            spoke = true;
            last_voice = Instant::now();
        }
        if STOP.load(Ordering::SeqCst) || t > MAX_SECS {
            break;
        }
        if spoke && last_voice.elapsed().as_millis() > END_SILENCE_MS {
            break;
        }
        if !spoke && t > WAIT_FOR_SPEECH_SECS {
            drop(stream);
            return Ok(None);
        }
    }
    drop(stream);
    if !spoke {
        return Ok(None);
    }
    let samples = std::mem::take(&mut *buf.lock().unwrap());
    Ok(Some(normalize(&resample(&samples, rate, RATE))))
}

fn build<T>(dev: &cpal::Device, cfg: &cpal::StreamConfig, channels: usize, buf: Arc<Mutex<Vec<f32>>>) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample,
    f32: cpal::FromSample<T>,
{
    dev.build_input_stream(
        cfg,
        move |data: &[T], _: &cpal::InputCallbackInfo| {
            let mut b = buf.lock().unwrap();
            for frame in data.chunks(channels) {
                let sum: f32 = frame.iter().map(|s| <f32 as cpal::FromSample<T>>::from_sample_(*s)).sum();
                b.push(sum / channels as f32);
            }
        },
        |_| {},
        None,
    )
    .map_err(|_| "no_mic".to_string())
}

/// Linear-interpolation resample to `to` Hz (speech only needs 16 kHz).
pub fn resample(input: &[f32], from: u32, to: u32) -> Vec<f32> {
    if from == to || input.is_empty() {
        return input.to_vec();
    }
    let ratio = from as f64 / to as f64;
    let n = (input.len() as f64 / ratio) as usize;
    (0..n)
        .map(|i| {
            let pos = i as f64 * ratio;
            let j = pos as usize;
            let frac = (pos - j as f64) as f32;
            let a = input[j];
            let b = *input.get(j + 1).unwrap_or(&a);
            a + (b - a) * frac
        })
        .collect()
}

/// Brings a quiet recording up to a healthy level (peak 0.9, at most 20x gain) so Gemini hears
/// the words clearly; a loud recording is left as it is.
pub fn normalize(s: &[f32]) -> Vec<f32> {
    let peak = s.iter().fold(0f32, |m, x| m.max(x.abs()));
    if peak <= 0.0 {
        return s.to_vec();
    }
    let gain = (0.9 / peak).clamp(1.0, 20.0);
    s.iter().map(|x| (x * gain).clamp(-1.0, 1.0)).collect()
}

/// 16-bit PCM mono WAV.
pub fn wav_bytes(samples: &[f32], rate: u32) -> Vec<u8> {
    let data_len = (samples.len() * 2) as u32;
    let mut w = Vec::with_capacity(44 + data_len as usize);
    w.extend_from_slice(b"RIFF");
    w.extend_from_slice(&(36 + data_len).to_le_bytes());
    w.extend_from_slice(b"WAVEfmt ");
    w.extend_from_slice(&16u32.to_le_bytes());
    w.extend_from_slice(&1u16.to_le_bytes()); // PCM
    w.extend_from_slice(&1u16.to_le_bytes()); // mono
    w.extend_from_slice(&rate.to_le_bytes());
    w.extend_from_slice(&(rate * 2).to_le_bytes());
    w.extend_from_slice(&2u16.to_le_bytes());
    w.extend_from_slice(&16u16.to_le_bytes());
    w.extend_from_slice(b"data");
    w.extend_from_slice(&data_len.to_le_bytes());
    for s in samples {
        w.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    w
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_and_resample() {
        let w = wav_bytes(&[0.0, 1.0, -1.0], 16_000);
        assert_eq!(&w[0..4], b"RIFF");
        assert_eq!(w.len(), 44 + 6);
        assert_eq!(i16::from_le_bytes([w[46], w[47]]), 32767);
        let r = resample(&vec![0.5; 48_000], 48_000, 16_000);
        assert_eq!(r.len(), 16_000);
        assert!((r[100] - 0.5).abs() < 1e-6);
        let quiet = normalize(&[0.01, -0.02, 0.015]);
        assert!((quiet[1] + 0.4).abs() < 1e-6); // 20x cap: -0.02 -> -0.4
        let loud = normalize(&[0.5, -0.9]);
        assert!((loud[1] + 0.9).abs() < 1e-6); // already at peak: unchanged
    }
}
