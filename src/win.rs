//! Small Windows-specific helpers (windowing, shell integration, clipboard).

use std::path::Path;
use wry::WebView;
#[cfg(windows)]
use wry::WebViewExtWindows;

#[cfg(windows)]
pub fn raise_webview(webview: &WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOOWNERZORDER};
    let controller: ICoreWebView2Controller = webview.controller();
    let mut hwnd = HWND::default();
    unsafe {
        if controller.ParentWindow(&mut hwnd).is_ok() && !hwnd.0.is_null() {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
        }
    }
}

#[cfg(not(windows))]
pub fn raise_webview(_webview: &WebView) {}

#[cfg(windows)]
fn shell_open(target: &str, params: Option<&str>) {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let verb: HSTRING = "open".into();
    let file: HSTRING = target.into();
    let params_h: Option<HSTRING> = params.map(Into::into);
    unsafe {
        let _ = ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            params_h.as_ref().map(|p| PCWSTR(p.as_ptr())).unwrap_or(PCWSTR::null()),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
    }
}

/// Open a downloaded file or folder with the user's default handler.
pub fn open_path(path: &str) -> bool {
    let p = Path::new(path);
    if !p.exists() {
        return false;
    }
    #[cfg(windows)]
    {
        shell_open(path, None);
        true
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Open Explorer with the given file selected.
pub fn show_in_folder(path: &str) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let p = Path::new(path);
        if !p.exists() {
            return false;
        }
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(format!("/select,\"{}\"", path));
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        cmd.spawn().is_ok()
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

/// Hand `mailto:` / `tel:` links to Windows. Other schemes are never launched.
pub fn open_external(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    if !(lower.starts_with("mailto:") || lower.starts_with("tel:")) {
        return false;
    }
    #[cfg(windows)]
    {
        shell_open(url.trim(), None);
        true
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// Hide the console window that debug builds open alongside the app.
#[cfg(windows)]
pub fn hide_console_window() {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleWindow() -> HWND;
    }
    unsafe {
        let hwnd = GetConsoleWindow();
        if !hwnd.0.is_null() {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
}

#[cfg(not(windows))]
pub fn hide_console_window() {}

/// Show a native error dialog when Kiwi cannot start at all.
pub fn fatal_error(title: &str, message: &str) {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let t: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        let m: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            MessageBoxW(
                None,
                PCWSTR(m.as_ptr()),
                PCWSTR(t.as_ptr()),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(not(windows))]
    {
        eprintln!("{}: {}", title, message);
    }
}

pub fn copy_text(text: &str) -> bool {
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text.to_string()))
        .is_ok()
}

pub fn paste_text() -> Option<String> {
    arboard::Clipboard::new()
        .ok()
        .and_then(|mut c| c.get_text().ok())
}

#[cfg(windows)]
pub struct SingleInstanceGuard {
    handle: windows::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}

/// Named mutex scoped to the data directory so two Kiwi instances never fight
/// over the same WebView2 profile. Returns None when another instance owns it.
#[cfg(windows)]
pub fn acquire_single_instance(data_dir: &Path) -> Option<SingleInstanceGuard> {
    use std::hash::{Hash, Hasher};
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    data_dir.to_string_lossy().to_lowercase().hash(&mut hasher);
    let name = format!("Local\\KiwiBrowserInstance-{:016x}", hasher.finish());
    let hname = HSTRING::from(name);
    match unsafe { CreateMutexW(None, false, &hname) } {
        Ok(handle) => {
            if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
                unsafe {
                    let _ = windows::Win32::Foundation::CloseHandle(handle);
                }
                None
            } else {
                Some(SingleInstanceGuard { handle })
            }
        }
        Err(_) => None,
    }
}

#[cfg(not(windows))]
pub struct SingleInstanceGuard;

#[cfg(not(windows))]
pub fn acquire_single_instance(_data_dir: &Path) -> Option<SingleInstanceGuard> {
    Some(SingleInstanceGuard)
}
