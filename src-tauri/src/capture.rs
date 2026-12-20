//! Primary-display screenshot for the "capture screen region" attachment.
//! The frontend shows the returned JPEG in a crop overlay, so the user picks the region.

use base64::Engine;

/// Encodes top-down BGRA pixels as a JPEG Data URL.
pub fn bgra_to_jpeg_data_url(bgra: &[u8], width: u32, height: u32, quality: u8) -> Result<String, String> {
    if width == 0 || height == 0 || width > 16384 || height > 16384 {
        return Err(format!("unsupported capture size {width}x{height}"));
    }
    if bgra.len() != (width as usize) * (height as usize) * 4 {
        return Err("pixel buffer does not match the capture size".into());
    }
    let mut out: Vec<u8> = Vec::new();
    let enc = jpeg_encoder::Encoder::new(&mut out, quality);
    enc.encode(bgra, width as u16, height as u16, jpeg_encoder::ColorType::Bgra)
        .map_err(|e| format!("JPEG encoding failed: {e}"))?;
    Ok(format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(out)))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Screenshot {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
}

#[cfg(windows)]
pub fn capture_primary() -> Result<Screenshot, String> {
    use std::ffi::c_void;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    unsafe {
        let (w, h) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        if w <= 0 || h <= 0 {
            return Err("cannot read the screen size".into());
        }
        let screen = GetDC(HWND::default());
        if screen.is_invalid() {
            return Err("cannot open the screen device context".into());
        }
        let mem = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bitmap);
        let blit = BitBlt(mem, 0, 0, w, h, screen, 0, 0, SRCCOPY | CAPTUREBLT);

        let mut info = BITMAPINFO::default();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // negative: top-down rows
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut pixels = vec![0u8; (w as usize) * (h as usize) * 4];
        let rows = if blit.is_ok() {
            GetDIBits(mem, bitmap, 0, h as u32, Some(pixels.as_mut_ptr() as *mut c_void), &mut info, DIB_RGB_COLORS)
        } else {
            0
        };

        SelectObject(mem, old);
        let _ = DeleteObject(bitmap);
        let _ = DeleteDC(mem);
        ReleaseDC(HWND::default(), screen);

        if blit.is_err() || rows == 0 {
            return Err("the screen could not be captured".into());
        }
        let data_url = bgra_to_jpeg_data_url(&pixels, w as u32, h as u32, 92)?;
        Ok(Screenshot { data_url, width: w as u32, height: h as u32 })
    }
}

#[cfg(not(windows))]
pub fn capture_primary() -> Result<Screenshot, String> {
    Err("screen capture is only implemented on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_pixels_as_a_jpeg_data_url() {
        let (w, h) = (16u32, 8u32);
        let mut px = Vec::new();
        for _ in 0..(w * h) {
            px.extend([0u8, 0, 255, 255]); // BGRA red
        }
        let url = bgra_to_jpeg_data_url(&px, w, h, 90).unwrap();
        let b64 = url.strip_prefix("data:image/jpeg;base64,").unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
        assert_eq!(&bytes[0..2], &[0xFF, 0xD8], "JPEG SOI marker");
        assert!(bgra_to_jpeg_data_url(&px[..10], w, h, 90).is_err());
        assert!(bgra_to_jpeg_data_url(&px, 0, h, 90).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn captures_this_machines_screen() {
        // Needs an interactive desktop; headless CI sessions have none.
        match capture_primary() {
            Ok(s) => {
                assert!(s.width >= 320 && s.height >= 200, "{}x{}", s.width, s.height);
                assert!(s.data_url.starts_with("data:image/jpeg;base64,"));
            }
            Err(e) => eprintln!("no interactive desktop: {e}"),
        }
    }
}
