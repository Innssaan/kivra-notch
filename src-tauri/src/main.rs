#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod actions;
mod appicons;
mod autostart;
mod audio;
mod clip;
mod db;
mod devices;
mod fullscreen;
mod gpu;
mod islands;
mod media;
mod net;
mod notif;
mod secrets;
mod shortcuts;
mod sysmon;
mod voice;

use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};
use tauri::menu::MenuItem as Item;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
};

/// Opens a fixed help page in the default browser. Allow-listed so the UI can't open arbitrary URLs.
#[tauri::command]
fn open_help(page: String) -> Result<(), String> {
    let url = match page.as_str() {
        "gemini-key" => "https://aistudio.google.com/apikey",
        "github" => "https://github.com/Innssaan/kivra-notch",
        "releases" => "https://github.com/Innssaan/kivra-notch/releases/latest",
        "export-folder" => {
            // Opens Documents\KIVRA, where exports are written.
            let dir = dirs_documents().ok_or("no documents folder")?.join("KIVRA");
            return std::process::Command::new("explorer.exe").arg(dir).spawn().map(|_| ()).map_err(|e| e.to_string());
        }
        _ => return Err("unknown page".into()),
    };
    std::process::Command::new("explorer.exe").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn dirs_documents() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE").map(|p| std::path::PathBuf::from(p).join("Documents"))
}

/// Tray menu entries, kept so their labels can follow the language setting.
pub struct TrayItems(pub [Item<tauri::Wry>; 3]);

/// Opens (or focuses) the Settings window. async: creating a window from a sync command deadlocks on Windows.
#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    show_settings(&app).map_err(|e| e.to_string())
}

fn show_settings(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("settings") {
        w.unminimize()?;
        w.show()?;
        return w.set_focus();
    }
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("index.html?view=settings".into()))
        .title("KIVRA Settings")
        .inner_size(560.0, 680.0)
        .min_inner_size(460.0, 480.0)
        .build()?;
    Ok(())
}

/// Panics go to %APPDATA%\app.kivra.desktop\crash.log so a vanished Island leaves a trace (PRD §9.2: local first).
fn log_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Ok(dir) = std::env::var("APPDATA") {
            let dir = std::path::Path::new(&dir).join("app.kivra.desktop");
            let _ = std::fs::create_dir_all(&dir);
            let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let bt = std::backtrace::Backtrace::force_capture();
            let entry = format!("--- unix {secs} ---\n{info}\n{bt}\n");
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("crash.log")) {
                let _ = f.write_all(entry.as_bytes());
            }
        }
        default(info);
    }));
}

fn main() {
    log_panics();
    tauri::Builder::default()
        // Registered first: a second launch (Startup + a click on the shortcut) just exits.
        .plugin(tauri_plugin_single_instance::init(|_app, _args, _cwd| {}))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| shortcuts::on_shortcut(app, shortcut, event.state()))
                .build(),
        )
        .manage(shortcuts::Shortcuts::default())
        .manage(islands::Hits(Mutex::new(HashMap::new())))
        .manage(net::Cancels(Mutex::new(HashSet::new())))
        .manage(sysmon::SysMon(Mutex::new(sysmon::State::default())))
        .manage(devices::Devices(Mutex::new(Vec::new())))
        .manage(notif::Recent(Mutex::new(Default::default())))
        .manage(clip::Clips(Mutex::new(Default::default())))
        .invoke_handler(tauri::generate_handler![
            islands::set_hit,
            open_settings,
            open_help,
            media::media_state,
            media::media_art,
            media::media_action,
            media::media_seek,
            audio::volume_get,
            audio::volume_set,
            audio::volume_mute,
            db::kv_get,
            db::kv_set,
            db::tasks_all,
            db::task_save,
            db::task_delete,
            db::focus_finish,
            db::data_clear,
            db::focus_stats,
            db::export_data,
            actions::apps_list,
            actions::app_launch,
            secrets::secret_set,
            secrets::secret_has,
            secrets::secret_delete,
            net::ai_stream,
            net::ai_cancel,
            net::ai_models,
            net::weather,
            net::lyrics,
            sysmon::sys_stats,
            clip::clip_list,
            clip::clip_clear,
            clip::screenshot,
            shortcuts::shortcut_status,
            devices::devices_list,
            notif::notif_recent,
            appicons::app_icon,
            notif::notif_clear,
            voice::voice_toggle,
            voice::mic_list,
        ])
        .setup(|app| {
            app.manage(db::Db(Mutex::new(db::open(app.handle())?)));

            // Labels are set by islands::sync from the language setting.
            let toggle = MenuItem::with_id(app, "toggle", "Show / Hide Island", true, None::<&str>)?;
            let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit KIVRA", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle, &settings, &quit])?;
            app.manage(TrayItems([toggle.clone(), settings.clone(), quit.clone()]));
            TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("KIVRA")
                .menu(&menu)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "toggle" => {
                        let all = islands::islands(app);
                        let show = !all.iter().any(|w| w.is_visible().unwrap_or(false));
                        for w in all {
                            let _ = if show { w.show() } else { w.hide() };
                        }
                    }
                    "settings" => {
                        let _ = show_settings(app);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;
            islands::sync(app.handle());
            islands::watch(app.handle().clone());
            clip::watch(app.handle().clone());
            devices::watch(app.handle().clone());
            notif::watch(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running KIVRA");
}
