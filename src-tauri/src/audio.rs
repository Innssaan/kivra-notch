//! System (default output device) volume via Core Audio.

use serde::Serialize;
use windows::core::Result;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

#[derive(Serialize)]
pub struct Volume {
    /// 0.0 – 1.0
    level: f32,
    muted: bool,
}

fn endpoint() -> Result<IAudioEndpointVolume> {
    unsafe {
        // Already-initialized is fine; each command runs on a pool thread.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        devices.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)
    }
}

fn read() -> Result<Volume> {
    let ep = endpoint()?;
    unsafe {
        Ok(Volume {
            level: ep.GetMasterVolumeLevelScalar()?,
            muted: ep.GetMute()?.as_bool(),
        })
    }
}

// Helpers for voice commands.
pub fn level() -> Option<f32> {
    read().ok().map(|v| v.level)
}
pub fn set_level(l: f32) -> std::result::Result<(), ()> {
    unsafe { endpoint().and_then(|e| e.SetMasterVolumeLevelScalar(l.clamp(0.0, 1.0), std::ptr::null())).map_err(|_| ()) }
}
pub fn nudge(d: f32) -> std::result::Result<(), ()> {
    set_level(level().ok_or(())? + d)
}
pub fn set_mute(m: bool) -> std::result::Result<(), ()> {
    unsafe { endpoint().and_then(|e| e.SetMute(m, std::ptr::null())).map_err(|_| ()) }
}

/// Errors (for example no output device) mean "not supported": the UI hides the volume control.
#[tauri::command]
pub async fn volume_get() -> std::result::Result<Volume, String> {
    read().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn volume_set(level: f32) -> std::result::Result<Volume, String> {
    let run = || -> Result<Volume> {
        unsafe { endpoint()?.SetMasterVolumeLevelScalar(level.clamp(0.0, 1.0), std::ptr::null())? };
        read()
    };
    run().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn volume_mute(muted: bool) -> std::result::Result<Volume, String> {
    let run = || -> Result<Volume> {
        unsafe { endpoint()?.SetMute(muted, std::ptr::null())? };
        read()
    };
    run().map_err(|e| e.to_string())
}
