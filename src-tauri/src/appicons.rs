//! Real app icons for the launcher and notifications, taken from Windows itself: the Shell renders
//! the icon of "shell:AppsFolder\<AppUserModelID>" (works for desktop and Store apps alike).
//! Returned as [width u32 LE][height u32 LE][RGBA bytes]; cached per app for the session.

use std::{collections::HashMap, sync::Mutex};

static CACHE: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);
const SIZE: i32 = 64;

/// Straight (non-premultiplied) RGBA from Windows' premultiplied BGRA.
pub fn bgra_premul_to_rgba(px: &mut [u8]) {
    for p in px.chunks_exact_mut(4) {
        let (b, g, r, a) = (p[0] as u32, p[1] as u32, p[2] as u32, p[3] as u32);
        let un = |c: u32| if a == 0 { 0 } else { ((c * 255 + a / 2) / a).min(255) as u8 };
        p[0] = un(r);
        p[1] = un(g);
        p[2] = un(b);
        p[3] = a as u8;
    }
}

#[cfg(windows)]
fn render(app_id: &str) -> Option<Vec<u8>> {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::Foundation::SIZE as WSIZE;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
    use windows::Win32::UI::Shell::{IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY};

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let path = HSTRING::from(format!("shell:AppsFolder\\{app_id}"));
        let item: IShellItem = SHCreateItemFromParsingName(&path, None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let hbmp = factory.GetImage(WSIZE { cx: SIZE, cy: SIZE }, SIIGBF_ICONONLY).ok()?;

        let mut bm = BITMAP::default();
        GetObjectW(hbmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        if w <= 0 || h <= 0 {
            let _ = DeleteObject(hbmp.into());
            return None;
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down rows
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut px = vec![0u8; (w * h * 4) as usize];
        let dc = CreateCompatibleDC(None);
        let lines = GetDIBits(dc, hbmp, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(hbmp.into());
        if lines == 0 {
            return None;
        }
        bgra_premul_to_rgba(&mut px);
        let mut out = Vec::with_capacity(8 + px.len());
        out.extend_from_slice(&(w as u32).to_le_bytes());
        out.extend_from_slice(&(h as u32).to_le_bytes());
        out.extend_from_slice(&px);
        Some(out)
    }
}

#[cfg(not(windows))]
fn render(_: &str) -> Option<Vec<u8>> {
    None
}

/// The icon for an app id, or an empty response when Windows has none (the UI shows initials).
#[tauri::command]
pub async fn app_icon(id: String) -> tauri::ipc::Response {
    if id.is_empty() || id.len() > 400 || id.contains("..") {
        return tauri::ipc::Response::new(Vec::new());
    }
    if let Some(hit) = CACHE.lock().unwrap().get_or_insert_with(HashMap::new).get(&id) {
        return tauri::ipc::Response::new(hit.clone());
    }
    let bytes = render(&id).unwrap_or_default();
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(id, bytes.clone());
    tauri::ipc::Response::new(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn unpremultiplies() {
        // half-transparent pure red, premultiplied BGRA = (0, 0, 128, 128)
        let mut px = [0u8, 0, 128, 128, 10, 20, 30, 0];
        super::bgra_premul_to_rgba(&mut px);
        assert_eq!(&px[..4], &[255, 0, 0, 128]);
        assert_eq!(&px[4..], &[0, 0, 0, 0]);
    }
}
