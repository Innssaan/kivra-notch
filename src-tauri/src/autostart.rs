//! Settings → "Start with Windows": a value under HKCU\...\CurrentVersion\Run pointing at this exe.
//! Per-user, no admin rights; the installer's uninstall hook removes the value again.

use windows::core::{w, PCWSTR};
use windows::Win32::System::Registry::{RegCloseKey, RegCreateKeyW, RegDeleteValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, REG_SZ};

const RUN: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const NAME: PCWSTR = w!("KIVRA");

/// Registry value for an exe path: quoted so a path with spaces still launches.
fn command_for(exe: &std::path::Path) -> String {
    format!("\"{}\"", exe.display())
}

pub fn apply(enabled: bool) {
    let mut key = HKEY::default();
    unsafe {
        if RegCreateKeyW(HKEY_CURRENT_USER, RUN, &mut key).is_err() {
            return;
        }
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let wide: Vec<u16> = command_for(&exe).encode_utf16().chain([0]).collect();
                let bytes = std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2);
                let _ = RegSetValueExW(key, NAME, None, REG_SZ, Some(bytes));
            }
        } else {
            let _ = RegDeleteValueW(key, NAME);
        }
        let _ = RegCloseKey(key);
    }
    // An older KIVRA build used a Startup-folder shortcut; drop it so Windows never starts two.
    if let Some(dir) = std::env::var_os("APPDATA") {
        let _ = std::fs::remove_file(std::path::Path::new(&dir).join(r"Microsoft\Windows\Start Menu\Programs\Startup\KIVRA.lnk"));
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn quotes_paths_with_spaces() {
        assert_eq!(super::command_for(std::path::Path::new(r"C:\Program Files\KIVRA\KIVRA.exe")), r#""C:\Program Files\KIVRA\KIVRA.exe""#);
    }
}
