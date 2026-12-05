//! API keys live in Windows Credential Manager (PRD §8), never in SQLite or the UI.
//! The frontend can set, check, or delete a key, but never read it back.

use keyring::Entry;

const PROVIDERS: &[&str] = &["gemini"];

fn entry(provider: &str) -> Result<Entry, String> {
    if !PROVIDERS.contains(&provider) {
        return Err("unknown provider".into());
    }
    Entry::new("kivra", provider).map_err(|e| e.to_string())
}

pub fn get(provider: &str) -> Option<String> {
    entry(provider).ok()?.get_password().ok()
}

#[tauri::command]
pub fn secret_set(provider: String, value: String) -> Result<(), String> {
    let v = value.trim();
    if v.is_empty() || v.len() > 512 {
        return Err("invalid key".into());
    }
    entry(&provider)?.set_password(v).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn secret_has(provider: String) -> bool {
    get(&provider).is_some()
}

#[tauri::command]
pub fn secret_delete(provider: String) -> Result<(), String> {
    match entry(&provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
