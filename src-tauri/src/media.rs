//! Media Center backend: Windows Global System Media Transport Controls (GSMTC).

use serde::Serialize;
use windows::core::Result;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Media::MediaPlaybackAutoRepeatMode as Repeat;
use windows::Storage::Streams::DataReader;

/// 100 ns ticks between 1601-01-01 (Windows epoch) and 1970-01-01 (Unix epoch).
const EPOCH_DIFF: i64 = 116_444_736_000_000_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    title: String,
    artist: String,
    album: String,
    app: String,
    playing: bool,
    can_play_pause: bool,
    can_next: bool,
    can_prev: bool,
    can_shuffle: bool,
    can_repeat: bool,
    can_seek: bool,
    /// None when the app does not report it.
    shuffle: Option<bool>,
    /// "none" | "track" | "list", or None when the app does not report it.
    repeat: Option<&'static str>,
    /// Timeline as last reported by the app; 0 duration means the app does not report one.
    position_ms: i64,
    duration_ms: i64,
    /// Unix ms when position_ms was valid, so the UI can advance it while playing.
    updated_at_ms: i64,
}

fn current() -> Result<Option<Session>> {
    let mgr = Manager::RequestAsync()?.get()?;
    // GetCurrentSession errors when there is no session; that is "nothing playing", not a failure.
    Ok(mgr.GetCurrentSession().ok())
}

fn read() -> Result<Option<MediaState>> {
    let Some(s) = current()? else { return Ok(None) };
    let props = s.TryGetMediaPropertiesAsync()?.get()?;
    let info = s.GetPlaybackInfo()?;
    let c = info.Controls()?;
    let tl = s.GetTimelineProperties()?;
    let start = tl.StartTime()?.Duration;
    Ok(Some(MediaState {
        title: props.Title()?.to_string(),
        artist: props.Artist()?.to_string(),
        album: props.AlbumTitle()?.to_string(),
        app: s.SourceAppUserModelId()?.to_string(),
        playing: info.PlaybackStatus()? == Status::Playing,
        can_play_pause: c.IsPlayPauseToggleEnabled()?,
        can_next: c.IsNextEnabled()?,
        can_prev: c.IsPreviousEnabled()?,
        can_shuffle: c.IsShuffleEnabled()?,
        can_repeat: c.IsRepeatEnabled()?,
        can_seek: c.IsPlaybackPositionEnabled()?,
        shuffle: info.IsShuffleActive().and_then(|r| r.Value()).ok(),
        repeat: info.AutoRepeatMode().and_then(|r| r.Value()).ok().map(repeat_name),
        position_ms: (tl.Position()?.Duration - start) / 10_000,
        duration_ms: (tl.EndTime()?.Duration - start) / 10_000,
        updated_at_ms: (tl.LastUpdatedTime()?.UniversalTime - EPOCH_DIFF) / 10_000,
    }))
}

/// Raw image bytes of the current artwork, or empty when the app provides none.
fn art() -> Result<Vec<u8>> {
    let Some(s) = current()? else { return Ok(vec![]) };
    let Ok(thumb) = s.TryGetMediaPropertiesAsync()?.get()?.Thumbnail() else { return Ok(vec![]) };
    let stream = thumb.OpenReadAsync()?.get()?;
    let size = stream.Size()? as u32;
    let reader = DataReader::CreateDataReader(&stream)?;
    reader.LoadAsync(size)?.get()?;
    let mut buf = vec![0u8; size as usize];
    reader.ReadBytes(&mut buf)?;
    Ok(buf)
}

fn repeat_name(m: Repeat) -> &'static str {
    match m {
        Repeat::Track => "track",
        Repeat::List => "list",
        _ => "none",
    }
}

pub fn act(action: &str) -> Result<bool> {
    let Some(s) = current()? else { return Ok(false) };
    match action {
        "toggle" => s.TryTogglePlayPauseAsync()?.get(),
        "next" => s.TrySkipNextAsync()?.get(),
        "prev" => s.TrySkipPreviousAsync()?.get(),
        "shuffle" => {
            let on = s.GetPlaybackInfo()?.IsShuffleActive().and_then(|r| r.Value()).unwrap_or(false);
            s.TryChangeShuffleActiveAsync(!on)?.get()
        }
        "repeat" => {
            // Cycle off -> all -> one -> off, like most players.
            let cur = s.GetPlaybackInfo()?.AutoRepeatMode().and_then(|r| r.Value()).unwrap_or(Repeat::None);
            let next = match cur {
                Repeat::None => Repeat::List,
                Repeat::List => Repeat::Track,
                _ => Repeat::None,
            };
            s.TryChangeAutoRepeatModeAsync(next)?.get()
        }
        _ => Ok(false),
    }
}

fn seek(ms: i64) -> Result<bool> {
    let Some(s) = current()? else { return Ok(false) };
    let start = s.GetTimelineProperties()?.StartTime()?.Duration;
    s.TryChangePlaybackPositionAsync(start + ms.max(0) * 10_000)?.get()
}

// async so the blocking WinRT calls run off the UI thread
#[tauri::command]
pub async fn media_state() -> std::result::Result<Option<MediaState>, String> {
    read().map_err(|e| e.to_string())
}

/// Called by the UI only when the track changes, not on every poll.
#[tauri::command]
pub async fn media_art() -> std::result::Result<tauri::ipc::Response, String> {
    art().map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// Jump to `ms` from the start of the track. Returns what Windows reported.
#[tauri::command]
pub async fn media_seek(ms: i64) -> std::result::Result<bool, String> {
    seek(ms).map_err(|e| e.to_string())
}

/// Returns what Windows reported: false means the app refused or no session exists.
#[tauri::command]
pub async fn media_action(action: String) -> std::result::Result<bool, String> {
    act(&action).map_err(|e| e.to_string())
}
