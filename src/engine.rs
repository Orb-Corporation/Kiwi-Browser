//! Web engine layer: WebView2 creation and integration through `wry`.
//!
//! Everything WebView2-specific lives here: page lifecycle events, downloads,
//! permission prompts, find-in-page, favicons, cookies and profile privacy
//! settings. Higher layers only see `UserEvent` values and a few helpers.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde::Serialize;
use tao::event_loop::EventLoopProxy;
use tao::window::Window;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::*;
use webview2_com::take_pwstr;
use windows::core::{Interface, BOOL, HSTRING, PCWSTR, PWSTR};
use windows::Win32::UI::Shell::SHCreateMemStream;
use wry::dpi::{PhysicalPosition, PhysicalSize};
use wry::{NewWindowResponse, Rect, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows, WebViewExtWindows};

use crate::search;
use crate::store::{self, DownloadRecord};

pub const ERROR_URL: &str = "kiwi://ui/error.html";

const BROWSER_ARGS_BASE: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection";
const BRIDGE_JS: &str = include_str!("../ui/bridge.js");

pub fn theme_bg_rgba(dark: bool) -> (u8, u8, u8, u8) {
    if dark {
        (0x0F, 0x14, 0x0E, 255)
    } else {
        (0xEE, 0xF0, 0xE7, 255)
    }
}

pub fn webview_bg_for_url(url: &str, dark: bool) -> (u8, u8, u8, u8) {
    if search::is_internal_url(url) || url == "about:blank" {
        theme_bg_rgba(dark)
    } else {
        (255, 255, 255, 255)
    }
}

pub fn apply_webview_bg(webview: &WebView, url: &str, dark: bool) {
    let _ = webview.set_background_color(webview_bg_for_url(url, dark));
}

static REQUEST_IDS: AtomicU64 = AtomicU64::new(1);
static DOWNLOAD_IDS: AtomicU64 = AtomicU64::new(1);

fn next_request_id() -> u64 {
    REQUEST_IDS.fetch_add(1, Ordering::Relaxed)
}

/// Physical-pixel rectangle helper for `wry`.
pub fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
    Rect {
        position: PhysicalPosition::new(x, y).into(),
        size: PhysicalSize::new(w.max(0) as u32, h.max(0) as u32).into(),
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct CookieInfo {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub session: bool,
    pub expires: f64,
    pub same_site: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct PermissionInfo {
    pub kind: i32,
    pub kind_key: String,
    pub origin: String,
    pub state: String,
}

pub struct PermissionRequest {
    pub id: u64,
    pub tab: String,
    pub origin: String,
    pub kind: i32,
    pub kind_key: String,
    pub user_initiated: bool,
    pub args: ICoreWebView2PermissionRequestedEventArgs,
    pub deferral: ICoreWebView2Deferral,
    pub profile: Option<ICoreWebView2Profile>,
    pub can_remember: bool,
}

pub enum UserEvent {
    Ipc {
        source: String,
        msg: serde_json::Value,
    },
    NavStarting {
        tab: String,
        url: String,
        user_initiated: bool,
        navigation_id: u64,
    },
    NavCompleted {
        tab: String,
        url: String,
        success: bool,
        status: i32,
        http_status: i32,
        navigation_id: u64,
    },
    SourceChanged {
        tab: String,
        url: String,
        can_back: bool,
        can_forward: bool,
    },
    HistoryChanged {
        tab: String,
        url: String,
        can_back: bool,
        can_forward: bool,
    },
    /// Re-read back/forward availability once WebView2 has committed the
    /// history entry (flags read inside the change callbacks can be stale).
    HistoryRefresh {
        tab: String,
    },
    TitleChanged {
        tab: String,
        title: String,
        url: String,
    },
    NewWindow {
        tab: String,
        url: String,
    },
    OpenExternal {
        tab: String,
        url: String,
    },
    BlockedNav {
        tab: String,
        url: String,
    },
    FaviconReady {
        tab: String,
        data_url: Option<String>,
    },
    AudioChanged {
        tab: String,
        playing: bool,
    },
    FullscreenChanged {
        tab: String,
        fullscreen: bool,
    },
    Crashed {
        tab: String,
    },
    PermissionRequest {
        req: PermissionRequest,
    },
    DownloadStart {
        rec: DownloadRecord,
        tab: String,
        op: ICoreWebView2DownloadOperation,
    },
    DownloadProgress {
        id: u64,
        received: u64,
        total: u64,
        state: i32,
        can_resume: bool,
        interrupt_reason: i32,
    },
    FindUpdate {
        tab: String,
        matches: i32,
        active: i32,
    },
    SuspendCompleted {
        tab: String,
        success: bool,
    },
    CookiesListed {
        rid: u64,
        cookies: Vec<CookieInfo>,
        error: Option<String>,
    },
    ExtensionsListed {
        rid: u64,
        extensions: Vec<ExtensionInfo>,
        error: Option<String>,
    },
    ExtensionActionDone {
        rid: u64,
        error: Option<String>,
    },
    PermissionsListed {
        rid: u64,
        list: Vec<PermissionInfo>,
        error: Option<String>,
    },
    PermissionReset {
        rid: u64,
        ok: bool,
        error: Option<String>,
    },
    ClearDone {
        rid: u64,
        ok: bool,
        error: Option<String>,
    },
    Toast {
        message: String,
        kind: String,
    },
    /// Grace period after an "aborted" navigation failure: if no download
    /// starts, the failure is real and gets its error page.
    DeferredNavFailed {
        tab: String,
        token: u64,
    },
    /// Periodic snapshot of a download operation, used as a safety net for
    /// completions that fire before WebView2 event handlers are attached.
    DownloadPoll {
        id: u64,
        attempt: u8,
    },
    Tick,
}

/// Map WebView2 permission kind numbers to stable keys used by the UI.
pub fn permission_kind_key(kind: i32) -> &'static str {
    match kind {
        1 => "microphone",
        2 => "camera",
        3 => "geolocation",
        4 => "notifications",
        5 => "sensors",
        6 => "clipboard",
        7 => "automatic_downloads",
        8 => "file_edit",
        9 => "autoplay",
        10 => "fonts",
        11 => "midi",
        12 => "window_management",
        _ => "unknown",
    }
}

pub fn permission_state_key(state: COREWEBVIEW2_PERMISSION_STATE) -> &'static str {
    if state == COREWEBVIEW2_PERMISSION_STATE_ALLOW {
        "allow"
    } else if state == COREWEBVIEW2_PERMISSION_STATE_DENY {
        "deny"
    } else {
        "default"
    }
}

fn permission_state_from_key(key: &str) -> COREWEBVIEW2_PERMISSION_STATE {
    match key {
        "allow" => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        "deny" => COREWEBVIEW2_PERMISSION_STATE_DENY,
        _ => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    }
}

pub fn interrupt_reason_text(code: i32) -> &'static str {
    match code {
        0 => "",
        1 => "File could not be written",
        2 => "Access to the file was denied",
        3 => "There is not enough disk space",
        4 => "The file name is too long",
        5 => "The file is too large",
        6 => "The file was blocked as malicious",
        7 => "A temporary file error occurred",
        8 => "The download was blocked by policy",
        9 => "The download failed a security check",
        10 => "The file was too short",
        11 => "The file failed a hash check",
        20 => "A network error occurred",
        21 => "The network timed out",
        22 => "The network connection was lost",
        23 => "The server could not be reached",
        24 => "The network request was invalid",
        30 => "The server returned an error",
        31 => "The server does not support resuming",
        32 => "The server returned a bad response",
        33 => "The server requires authentication",
        34 => "The server certificate is not trusted",
        35 => "The server refused the request",
        36 => "The server is unreachable",
        40 => "Cancelled",
        41 => "Kiwi was shut down",
        50 => "The browser process crashed",
        _ => "The download was interrupted",
    }
}

#[derive(Clone)]
pub struct ContentFilter {
    pub tracking_level: Arc<AtomicU8>, // 0 none,1 basic,2 balanced,3 strict
    pub family_filter: Arc<std::sync::atomic::AtomicBool>,
}

impl ContentFilter {
    pub fn new(tracking_level: &str, family_filter: bool) -> Self {
        Self {
            tracking_level: Arc::new(AtomicU8::new(tracking_level_code(tracking_level))),
            family_filter: Arc::new(std::sync::atomic::AtomicBool::new(family_filter)),
        }
    }
    pub fn set_tracking_level(&self, level: &str) {
        self.tracking_level.store(tracking_level_code(level), Ordering::Relaxed);
    }
    pub fn set_family_filter(&self, enabled: bool) {
        self.family_filter.store(enabled, Ordering::Relaxed);
    }
    pub fn tracking_level_str(&self) -> &'static str {
        match self.tracking_level.load(Ordering::Relaxed) {
            1 => "basic",
            2 => "balanced",
            3 => "strict",
            _ => "none",
        }
    }
    pub fn family_enabled(&self) -> bool {
        self.family_filter.load(Ordering::Relaxed)
    }
}

fn tracking_level_code(level: &str) -> u8 {
    match level {
        "basic" => 1,
        "balanced" => 2,
        "strict" => 3,
        _ => 0,
    }
}

pub struct Engine {
    pub ctx: WebContext,
    pub private_ctx: Option<WebContext>,
    pub normal_env: Option<ICoreWebView2Environment>,
    pub private_env: Option<ICoreWebView2Environment>,
    pub downloads_dir: Arc<Mutex<PathBuf>>,
    pub browser_args: String,
    pub private_args: String,
    pub private_dir: PathBuf,
    pub debug_port: Option<u16>,
    pub content_filter: ContentFilter,
}

impl Engine {
    pub fn new(data_dir: &Path, downloads_dir: PathBuf) -> Self {
        let debug_port = std::env::var("KIWI_REMOTE_DEBUG_PORT")
            .ok()
            .and_then(|v| v.trim().parse::<u16>().ok());
        let browser_args = match debug_port {
            Some(port) => format!(
                "{} --remote-debugging-port={} --remote-allow-origins=*",
                BROWSER_ARGS_BASE, port
            ),
            None => BROWSER_ARGS_BASE.to_string(),
        };
        let sessions = data_dir.join("private-sessions");
        let _ = std::fs::remove_dir_all(&sessions);
        let private_dir = sessions.join(format!("session-{}", store::now_ms()));

        let private_args = format!("{browser_args} --incognito");
        Self {
            ctx: WebContext::new(Some(data_dir.join("webview"))),
            private_ctx: None,
            normal_env: None,
            private_env: None,
            downloads_dir: Arc::new(Mutex::new(downloads_dir)),
            browser_args,
            private_args,
            private_dir,
            debug_port,
            content_filter: ContentFilter::new("balanced", false),
        }
    }

    pub fn set_downloads_dir(&self, dir: PathBuf) {
        if let Ok(mut guard) = self.downloads_dir.lock() {
            *guard = dir;
        }
    }

    pub fn create_chrome(
        &mut self,
        window: &Window,
        bounds: Rect,
        proxy: EventLoopProxy<UserEvent>,
        dark: bool,
    ) -> wry::Result<WebView> {
        let ipc_proxy = proxy.clone();
        let nav_proxy = proxy.clone();
        let new_win_proxy = proxy.clone();
        let args = self.browser_args.clone();
        let builder = WebViewBuilder::new_with_web_context(&mut self.ctx)
            .with_id("chrome")
            .with_url("kiwi://ui/index.html")
            .with_custom_protocol("kiwi".into(), crate::assets::handle)
            .with_bounds(bounds)
            .with_background_color(theme_bg_rgba(dark))
            .with_additional_browser_args(args)
            .with_browser_accelerator_keys(false)
            .with_default_context_menus(false)
            .with_back_forward_navigation_gestures(false)
            .with_hotkeys_zoom(false)
            .with_general_autofill_enabled(false)
            .with_focused(false)
            .with_ipc_handler(move |req| {
                if let Ok(msg) = serde_json::from_str::<serde_json::Value>(req.body()) {
                    let _ = ipc_proxy.send_event(UserEvent::Ipc {
                        source: "chrome".into(),
                        msg,
                    });
                }
            })
            .with_navigation_handler(move |url| {
                let n = search::normalize_url(&url);
                if n == "kiwi://ui/index.html" || n == "kiwi://ui/" {
                    true
                } else {
                    if search::is_web_url(&n) {
                        let _ = nav_proxy.send_event(UserEvent::NewWindow {
                            tab: "chrome".into(),
                            url: n,
                        });
                    }
                    false
                }
            })
            .with_new_window_req_handler(move |url, _features| {
                let _ = new_win_proxy.send_event(UserEvent::NewWindow {
                    tab: "chrome".into(),
                    url,
                });
                NewWindowResponse::Deny
            });

        let webview = builder.build_as_child(window)?;
        self.normal_env = Some(webview.environment());
        Ok(webview)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_tab(
        &mut self,
        window: &Window,
        bounds: Rect,
        tab_id: &str,
        is_private: bool,
        initial_url: &str,
        visible: bool,
        proxy: EventLoopProxy<UserEvent>,
        dark: bool,
    ) -> wry::Result<WebView> {
        let env = if is_private {
            self.private_env.clone()
        } else {
            self.normal_env.clone()
        };
        let args = if is_private {
            self.private_args.clone()
        } else {
            self.browser_args.clone()
        };

        let ipc_proxy = proxy.clone();
        let ipc_source = tab_id.to_string();
        let nav_proxy = proxy.clone();
        let nav_tab = tab_id.to_string();
        let nw_proxy = proxy.clone();
        let nw_tab = tab_id.to_string();

        let mut builder = {
            let ctx = if is_private {
                if self.private_ctx.is_none() {
                    let _ = std::fs::create_dir_all(&self.private_dir);
                    self.private_ctx = Some(WebContext::new(Some(self.private_dir.clone())));
                }
                self.private_ctx.as_mut().unwrap()
            } else {
                &mut self.ctx
            };
            WebViewBuilder::new_with_web_context(ctx)
        }
        .with_id(tab_id)
        .with_url(initial_url)
        .with_custom_protocol("kiwi".into(), crate::assets::handle)
        .with_bounds(bounds)
        .with_background_color(webview_bg_for_url(initial_url, dark))
        .with_visible(visible)
        .with_incognito(is_private)
        .with_additional_browser_args(args)
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_back_forward_navigation_gestures(false)
        .with_hotkeys_zoom(false)
        .with_general_autofill_enabled(false)
        .with_focused(false)
        .with_initialization_script_for_main_only(BRIDGE_JS, false)
        .with_ipc_handler(move |req| {
            if let Ok(msg) = serde_json::from_str::<serde_json::Value>(req.body()) {
                let _ = ipc_proxy.send_event(UserEvent::Ipc {
                    source: ipc_source.clone(),
                    msg,
                });
            }
        })
        .with_navigation_handler(move |url| {
            let n = search::normalize_url(&url);
            if search::is_web_url(&n)
                || n == "about:blank"
                || search::is_newtab_url(&n)
                || n == ERROR_URL
            {
                return true;
            }
            if let Some(ext) = search::external_protocol(&n) {
                let _ = nav_proxy.send_event(UserEvent::OpenExternal {
                    tab: nav_tab.clone(),
                    url: ext,
                });
                return false;
            }
            let _ = nav_proxy.send_event(UserEvent::BlockedNav {
                tab: nav_tab.clone(),
                url: n,
            });
            false
        })
        .with_new_window_req_handler(move |url, _features| {
            let _ = nw_proxy.send_event(UserEvent::NewWindow {
                tab: nw_tab.clone(),
                url,
            });
            NewWindowResponse::Deny
        });

        if let Some(env) = env {
            builder = builder.with_environment(env);
        }

        let webview = builder.build_as_child(window)?;
        if is_private && self.private_env.is_none() {
            self.private_env = Some(webview.environment());
        }

        let dir = self.downloads_dir.clone();
        let handlers_proxy = proxy.clone();
        let id = tab_id.to_string();
        // Safety: all COM calls happen on the UI thread inside WebView2 callbacks.
        let content_filter = self.content_filter.clone();
        unsafe {
            attach_page_handlers(&webview, &id, is_private, &dir, handlers_proxy, content_filter);
        }
        Ok(webview)
    }
}

/// Read the browser runtime version from a webview's environment.
pub fn runtime_version(webview: &WebView) -> String {
    let env = webview.environment();
    let mut p = PWSTR::null();
    unsafe {
        if env.BrowserVersionString(&mut p).is_ok() {
            let v = take_pwstr(p);
            if !v.is_empty() {
                return v;
            }
        }
    }
    "WebView2".to_string()
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn read_source(wv: &ICoreWebView2) -> String {
    let mut p = PWSTR::null();
    unsafe {
        if wv.Source(&mut p).is_ok() {
            return search::normalize_url(&take_pwstr(p));
        }
    }
    String::new()
}

fn history_flags(wv: &ICoreWebView2) -> (bool, bool) {
    let mut back = BOOL(0);
    let mut fwd = BOOL(0);
    unsafe {
        let _ = wv.CanGoBack(&mut back);
        let _ = wv.CanGoForward(&mut fwd);
    }
    (back.as_bool(), fwd.as_bool())
}

/// Current back/forward availability for a live tab webview.
pub fn webview_history_flags(webview: &WebView) -> (bool, bool) {
    history_flags(&webview.webview())
}

/// WebView2 proposes ResultFilePath inside the default Downloads folder and
/// appends a collision suffix like "small (2).txt" when that folder already
/// has the name. Kiwi saves into its configured folder instead, so drop that
/// suffix when the unsuffixed name exists in the default folder (proof the
/// suffix came from a collision there). Legitimately suffixed names from the
/// server are kept when no unsuffixed file exists.
fn clean_conflict_suffix(default_path: &str, filename: &str) -> String {
    let Some(parent) = Path::new(default_path).parent() else {
        return filename.to_string();
    };
    if parent.as_os_str().is_empty() {
        return filename.to_string();
    }
    let (stem, ext) = match filename.rfind('.') {
        Some(idx) if idx > 0 => (&filename[..idx], &filename[idx..]),
        _ => (filename, ""),
    };
    if !stem.ends_with(')') {
        return filename.to_string();
    }
    let Some(open) = stem.rfind(" (") else {
        return filename.to_string();
    };
    let inner = &stem[open + 2..stem.len() - 1];
    if inner.is_empty() || !inner.chars().all(|c| c.is_ascii_digit()) {
        return filename.to_string();
    }
    let base_stem = &stem[..open];
    if base_stem.is_empty() {
        return filename.to_string();
    }
    let base_name = format!("{}{}", base_stem, ext);
    if parent.join(&base_name).exists() {
        base_name
    } else {
        filename.to_string()
    }
}

fn make_download_path(dir: &Path, filename: &str) -> PathBuf {
    let _ = std::fs::create_dir_all(dir);
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match filename.rfind('.') {
        Some(idx) if idx > 0 => (&filename[..idx], &filename[idx..]),
        _ => (filename, ""),
    };
    for i in 1..10_000u32 {
        let name = format!("{} ({}){}", stem, i, ext);
        let p = dir.join(&name);
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{}-{}{}", stem, store::now_ms(), ext))
}

unsafe fn read_download_operation(op: &ICoreWebView2DownloadOperation) -> (i64, i64, i32, bool, i32) {
    let mut received = 0i64;
    let mut total = 0i64;
    let mut state = COREWEBVIEW2_DOWNLOAD_STATE(0);
    let mut can_resume = BOOL(0);
    let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON(0);
    let _ = op.BytesReceived(&mut received);
    let _ = op.TotalBytesToReceive(&mut total);
    let _ = op.State(&mut state);
    let _ = op.CanResume(&mut can_resume);
    let _ = op.InterruptReason(&mut reason);
    (received, total, state.0, can_resume.as_bool(), reason.0)
}

unsafe fn attach_page_handlers(
    webview: &WebView,
    tab_id: &str,
    is_private: bool,
    downloads_dir: &Arc<Mutex<PathBuf>>,
    proxy: EventLoopProxy<UserEvent>,
    content_filter: ContentFilter,
) {
    let wv = webview.webview();

    // Settings that are not exposed through wry's builder.
    if let Ok(settings) = wv.Settings() {
        let _ = settings.SetIsBuiltInErrorPageEnabled(false);
        let _ = settings.SetIsStatusBarEnabled(false);
        let _ = settings.SetIsZoomControlEnabled(false);
    }

    // --- Navigation starting ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = NavigationStartingEventHandler::create(Box::new(move |_sender, args| {
            if let Some(args) = args {
                let mut uri = PWSTR::null();
                if args.Uri(&mut uri).is_ok() {
                    let url = search::normalize_url(&take_pwstr(uri));
                    let mut ui = BOOL(0);
                    let _ = args.IsUserInitiated(&mut ui);
                    let mut navigation_id = 0u64;
                    let _ = args.NavigationId(&mut navigation_id);
                    let _ = p.send_event(UserEvent::NavStarting {
                        tab: tab.clone(),
                        url,
                        user_initiated: ui.as_bool(),
                        navigation_id,
                    });
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_NavigationStarting(&handler, &mut token);
    }

    // --- Navigation completed ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
            if let Some(args) = args {
                let mut success = BOOL(0);
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS(0);
                let _ = args.IsSuccess(&mut success);
                let _ = args.WebErrorStatus(&mut status);
                let mut http_status = 0i32;
                if let Ok(a2) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    let _ = a2.HttpStatusCode(&mut http_status);
                }
                let mut nav_id = 0u64;
                let _ = args.NavigationId(&mut nav_id);
                let url = sender.as_ref().map(read_source).unwrap_or_default();
                let _ = p.send_event(UserEvent::NavCompleted {
                    tab: tab.clone(),
                    url,
                    success: success.as_bool(),
                    status: status.0,
                    http_status,
                    navigation_id: nav_id,
                });
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_NavigationCompleted(&handler, &mut token);
    }

    // --- Source changed ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = SourceChangedEventHandler::create(Box::new(move |sender, _args| {
            if let Some(sender) = sender {
                let url = read_source(&sender);
                let (can_back, can_forward) = history_flags(&sender);
                let _ = p.send_event(UserEvent::SourceChanged {
                    tab: tab.clone(),
                    url,
                    can_back,
                    can_forward,
                });
                let _ = p.send_event(UserEvent::HistoryRefresh { tab: tab.clone() });
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_SourceChanged(&handler, &mut token);
    }

    // --- History changed (back/forward availability) ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = HistoryChangedEventHandler::create(Box::new(move |sender, _args| {
            if let Some(sender) = sender {
                let url = read_source(&sender);
                let (can_back, can_forward) = history_flags(&sender);
                let _ = p.send_event(UserEvent::HistoryChanged {
                    tab: tab.clone(),
                    url,
                    can_back,
                    can_forward,
                });
                let _ = p.send_event(UserEvent::HistoryRefresh { tab: tab.clone() });
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_HistoryChanged(&handler, &mut token);
    }

    // --- Document title changed ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = DocumentTitleChangedEventHandler::create(Box::new(move |sender, _args| {
            if let Some(sender) = sender {
                let mut title = PWSTR::null();
                if sender.DocumentTitle(&mut title).is_ok() {
                    let title = take_pwstr(title);
                    let url = read_source(&sender);
                    let _ = p.send_event(UserEvent::TitleChanged {
                        tab: tab.clone(),
                        title,
                        url,
                    });
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_DocumentTitleChanged(&handler, &mut token);
    }

    // --- Audio indicator ---
    if let Ok(wv8) = wv.cast::<ICoreWebView2_8>() {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
            move |sender, _args| {
                if let Some(sender) = sender {
                    if let Ok(s) = sender.cast::<ICoreWebView2_8>() {
                        let mut playing = BOOL(0);
                        let _ = s.IsDocumentPlayingAudio(&mut playing);
                        let _ = p.send_event(UserEvent::AudioChanged {
                            tab: tab.clone(),
                            playing: playing.as_bool(),
                        });
                    }
                }
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = wv8.add_IsDocumentPlayingAudioChanged(&handler, &mut token);
    }

    // --- Fullscreen element changes ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(
            move |sender, _args| {
                if let Some(sender) = sender {
                    let mut fs = BOOL(0);
                    let _ = sender.ContainsFullScreenElement(&mut fs);
                    let _ = p.send_event(UserEvent::FullscreenChanged {
                        tab: tab.clone(),
                        fullscreen: fs.as_bool(),
                    });
                }
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = wv.add_ContainsFullScreenElementChanged(&handler, &mut token);
    }

    // --- Crashes / process failures ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(0);
                if args.ProcessFailedKind(&mut kind).is_ok()
                    && (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE
                        || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED)
                {
                    let _ = p.send_event(UserEvent::Crashed { tab: tab.clone() });
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_ProcessFailed(&handler, &mut token);
    }

    // --- Favicons ---
    if let Ok(wv15) = wv.cast::<ICoreWebView2_15>() {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = FaviconChangedEventHandler::create(Box::new(move |sender, _args| {
            if let Some(sender) = sender {
                if let Ok(s) = sender.cast::<ICoreWebView2_15>() {
                    let p2 = p.clone();
                    let tab2 = tab.clone();
                    let completed = GetFaviconCompletedHandler::create(Box::new(
                        move |result, stream| {
                            let data_url = if result.is_ok() {
                                stream.and_then(|s| read_favicon_stream(&s))
                            } else {
                                None
                            };
                            let _ = p2.send_event(UserEvent::FaviconReady {
                                tab: tab2.clone(),
                                data_url,
                            });
                            Ok(())
                        },
                    ));
                    let _ = s.GetFavicon(COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG, &completed);
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv15.add_FaviconChanged(&handler, &mut token);
    }

    // --- Permission prompts ---
    {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = PermissionRequestedEventHandler::create(Box::new(move |sender, args| {
            let (Some(sender), Some(args)) = (sender, args) else {
                return Ok(());
            };
            let mut uri = PWSTR::null();
            let _ = args.Uri(&mut uri);
            let uri = take_pwstr(uri);
            let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
            let _ = args.PermissionKind(&mut kind);
            let mut user_init = BOOL(0);
            let _ = args.IsUserInitiated(&mut user_init);

            // Non-sensitive / unknown kinds are resolved immediately.
            if kind == COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION {
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                return Ok(());
            }
            if kind == COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY {
                let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                return Ok(());
            }

            let profile = sender
                .cast::<ICoreWebView2_13>()
                .ok()
                .and_then(|w| w.Profile().ok());
            let mut is_private = false;
            if let Some(prof) = profile.as_ref() {
                if let Ok(p0) = prof.cast::<ICoreWebView2Profile>() {
                    let mut b = BOOL(0);
                    if p0.IsInPrivateModeEnabled(&mut b).is_ok() {
                        is_private = b.as_bool();
                    }
                }
            }

            let deferral = match args.GetDeferral() {
                Ok(d) => d,
                Err(_) => {
                    let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                    return Ok(());
                }
            };
            let origin = search::origin_of(&uri);
            let req = PermissionRequest {
                id: next_request_id(),
                tab: tab.clone(),
                origin,
                kind: kind.0,
                kind_key: permission_kind_key(kind.0).to_string(),
                user_initiated: user_init.as_bool(),
                args: args.clone(),
                deferral,
                profile,
                can_remember: !is_private,
            };
            let _ = p.send_event(UserEvent::PermissionRequest { req });
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv.add_PermissionRequested(&handler, &mut token);
    }

    // --- Web resource filtering (best-effort) ---
    // Blocks a small curated set of known tracker/ad domains based on the
    // selected tracking protection level. Optionally blocks common adult domains
    // when the family filter is enabled. This is not a full ad blocker.
    {
        let filter = content_filter.clone();
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_sender, args| {
            if let Some(args) = args {
                unsafe {
                    let req = match args.Request() { Ok(r) => r, Err(_) => return Ok(()) };
                    let mut uri = PWSTR::null();
                    if req.Uri(&mut uri).is_err() { return Ok(()); }
                    let url = take_pwstr(uri);
                    if url.is_empty() { return Ok(()); }
                    let lower = url.to_ascii_lowercase();
                    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                        return Ok(());
                    }

                    let tracking = filter.tracking_level_str();
                    let family = filter.family_enabled();
                    if !family && tracking == "none" {
                        return Ok(());
                    }
                    let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT(0);
                    let _ = args.ResourceContext(&mut context);
                    let is_document = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT;

                    let family_block = family && search::is_blocked_family_url(&url);
                    // Tracker blocking: skip top-level documents (trackers are usually subresources).
                    let tracker_block = !family_block && !is_document && tracking != "none" && search::is_blocked_tracker_url(&url, tracking);
                    if !(family_block || tracker_block) {
                        return Ok(());
                    }

                    if let Some(env) = _sender
                        .as_ref()
                        .and_then(|s| s.cast::<ICoreWebView2_2>().ok())
                        .and_then(|s2| s2.Environment().ok())
                    {
                        // For blocked top-level documents (family filter), return a simple page.
                        // For subresources/trackers, return an empty 204.
                        let (status, reason, headers, body): (i32, &str, &str, Vec<u8>) = if family_block && is_document {
                            let host = search::host_of(&url);
                            let host = if host.is_empty() { "this site".to_string() } else { host };
                            let html = format!(
                                "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Blocked by Kiwi</title>\
<style>body{{margin:0;font-family:Segoe UI,system-ui,sans-serif;background:#f5f6f2;color:#1a211d;display:grid;place-items:center;min-height:100vh;padding:24px}}\
.card{{max-width:560px;background:#fff;border:1px solid rgba(23,33,27,.14);border-radius:10px;padding:24px}}\
h1{{margin:0 0 8px;font-size:20px}}p{{margin:0 0 10px;line-height:1.5;color:#4a5650}}code{{word-break:break-all}}</style></head>\
<body><div class=\"card\"><h1>Site blocked by Family filter</h1><p>Kiwi blocked <code>{}</code> because Family filter is on.</p>\
<p>This is a basic local block list, not a complete parental-control system. You can turn Family filter off in Settings &gt; Privacy.</p></div></body></html>",
                                html_escape(&host)
                            );
                            (403, "Forbidden", "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store", html.into_bytes())
                        } else {
                            (204, "No Content", "Content-Type: text/plain\r\nCache-Control: no-store", Vec::new())
                        };

                        let headers_h = HSTRING::from(headers);
                        let reason_h = HSTRING::from(reason);
                        if let Some(stream) = SHCreateMemStream(Some(&body)) {
                            if let Ok(resp) = env.CreateWebResourceResponse(&stream, status, &reason_h, &headers_h) {
                                let _ = args.SetResponse(&resp);
                            }
                        }
                    }
                }
            }
            Ok(())
        }));
        let mut token: i64 = 0;
        let filter_str = HSTRING::from("http*");
        let _ = wv.AddWebResourceRequestedFilter(&filter_str, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        let _ = wv.add_WebResourceRequested(&handler, &mut token);
    }

    // --- Downloads ---
    if let Ok(wv4) = wv.cast::<ICoreWebView2_4>() {
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let dirs = downloads_dir.clone();
        let handler = DownloadStartingEventHandler::create(Box::new(move |_sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let op = match args.DownloadOperation() {
                Ok(op) => op,
                Err(_) => return Ok(()),
            };

            let default_path = {
                let mut pth = PWSTR::null();
                let _ = args.ResultFilePath(&mut pth);
                take_pwstr(pth)
            };
            let mut uri = PWSTR::null();
            let _ = op.Uri(&mut uri);
            let url = take_pwstr(uri);
            let mut mime = PWSTR::null();
            let _ = op.MimeType(&mut mime);
            let mime = take_pwstr(mime);

            let proposed_name = Path::new(&default_path)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    let from_url = url
                        .split(['?', '#'])
                        .next()
                        .unwrap_or("")
                        .rsplit('/')
                        .next()
                        .unwrap_or("");
                    if from_url.is_empty() {
                        "download.bin".to_string()
                    } else {
                        from_url.to_string()
                    }
                });
            let proposed_name = clean_conflict_suffix(&default_path, &proposed_name);
            let filename = store::sanitize_filename(&proposed_name, "download.bin");

            let base_dir = dirs
                .lock()
                .map(|g| g.clone())
                .unwrap_or_else(|e| e.into_inner().clone());
            let final_path = make_download_path(&base_dir, &filename);
            let final_name = final_path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| filename.clone());

            let path_h = HSTRING::from(final_path.to_string_lossy().to_string());
            if args.SetResultFilePath(&path_h).is_err() {
                let _ = args.SetCancel(true);
                let _ = args.SetHandled(true);
                return Ok(());
            }
            let _ = args.SetHandled(true);

            let id = DOWNLOAD_IDS.fetch_add(1, Ordering::Relaxed);
            let danger = store::is_dangerous_download(&final_name);
            let rec = DownloadRecord {
                id,
                url,
                filename: final_name,
                path: final_path.to_string_lossy().to_string(),
                state: "in_progress".into(),
                received: 0,
                total: 0,
                started_at: store::now_ms(),
                finished_at: None,
                mime,
                danger,
                is_private,
                can_resume: false,
                interrupt_reason: None,
            };
            let _ = p.send_event(UserEvent::DownloadStart {
                rec,
                tab: tab.clone(),
                op: op.clone(),
            });

            // Bytes received updates.
            let pb = p.clone();
            let bh = BytesReceivedChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(sender) = sender {
                    let (received, total, state, can_resume, reason) = read_download_operation(&sender);
                    let _ = pb.send_event(UserEvent::DownloadProgress {
                        id,
                        received: received.max(0) as u64,
                        total: total.max(0) as u64,
                        state: state,
                        can_resume,
                        interrupt_reason: reason,
                    });
                }
                Ok(())
            }));
            let mut btok = 0i64;
            let _ = op.add_BytesReceivedChanged(&bh, &mut btok);

            // State transitions.
            let ps = p.clone();
            let sh = StateChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(sender) = sender {
                    let (received, total, state, can_resume, reason) = read_download_operation(&sender);
                    let _ = ps.send_event(UserEvent::DownloadProgress {
                        id,
                        received: received.max(0) as u64,
                        total: total.max(0) as u64,
                        state,
                        can_resume,
                        interrupt_reason: reason,
                    });
                }
                Ok(())
            }));
            let mut stok = 0i64;
            let _ = op.add_StateChanged(&sh, &mut stok);

            // Very small downloads can finish before the change handlers are
            // attached; sync the current state once so the UI never stays at 0.
            let (received, total, state, can_resume, reason) = read_download_operation(&op);
            if received > 0 || state != 0 {
                let _ = p.send_event(UserEvent::DownloadProgress {
                    id,
                    received: received.max(0) as u64,
                    total: total.max(0) as u64,
                    state,
                    can_resume,
                    interrupt_reason: reason,
                });
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = wv4.add_DownloadStarting(&handler, &mut token);
    }
}

fn read_favicon_stream(stream: &windows::Win32::System::Com::IStream) -> Option<String> {
    const MAX: usize = 96 * 1024;
    let mut data: Vec<u8> = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let mut read = 0u32;
        let hr = unsafe {
            stream.Read(
                buf.as_mut_ptr() as *mut core::ffi::c_void,
                buf.len() as u32,
                Some(&mut read),
            )
        };
        if read == 0 || !hr.is_ok() {
            break;
        }
        data.extend_from_slice(&buf[..read as usize]);
        if data.len() > MAX {
            return None;
        }
    }
    if data.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&data)
    ))
}

// ---------------------------------------------------------------------------
// Find in page
// ---------------------------------------------------------------------------

/// WebView2's Find API reports ActiveMatchIndex as 1-based (0/-1 when there
/// is no active match). The UI works with a 0-based index.
fn find_snapshot(find: &ICoreWebView2Find) -> (i32, i32) {
    let mut matches = 0i32;
    let mut active = 0i32;
    unsafe {
        let _ = find.MatchCount(&mut matches);
        let _ = find.ActiveMatchIndex(&mut active);
    }
    let active = if active > 0 { active - 1 } else { active };
    (matches, active)
}

pub struct FindSession {
    pub find: ICoreWebView2Find,
}

pub fn create_find_session(
    webview: &WebView,
    tab_id: &str,
    proxy: EventLoopProxy<UserEvent>,
) -> Option<FindSession> {
    unsafe {
        let wv28: ICoreWebView2_28 = webview.webview().cast().ok()?;
        let find = wv28.Find().ok()?;
        let mut token = 0i64;
        {
            let p = proxy.clone();
            let tab = tab_id.to_string();
            let h = FindMatchCountChangedEventHandler::create(Box::new(move |sender, _args| {
                if let Some(f) = sender {
                    let (matches, active) = find_snapshot(&f);
                    let _ = p.send_event(UserEvent::FindUpdate {
                        tab: tab.clone(),
                        matches,
                        active,
                    });
                }
                Ok(())
            }));
            let _ = find.add_MatchCountChanged(&h, &mut token);
        }
        {
            let p = proxy.clone();
            let tab = tab_id.to_string();
            let h = FindActiveMatchIndexChangedEventHandler::create(Box::new(
                move |sender, _args| {
                    if let Some(f) = sender {
                        let (matches, active) = find_snapshot(&f);
                        let _ = p.send_event(UserEvent::FindUpdate {
                            tab: tab.clone(),
                            matches,
                            active,
                        });
                    }
                    Ok(())
                },
            ));
            let _ = find.add_ActiveMatchIndexChanged(&h, &mut token);
        }
        Some(FindSession { find })
    }
}

/// Start (or restart) a find session. Runs `find_session_reset` semantics.
pub fn find_start(
    webview: &WebView,
    session: &FindSession,
    term: &str,
    case_sensitive: bool,
    tab_id: &str,
    proxy: EventLoopProxy<UserEvent>,
) -> bool {
    unsafe {
        let env = webview.environment();
        let env15: ICoreWebView2Environment15 = match env.cast() {
            Ok(e) => e,
            Err(_) => return false,
        };
        let options = match env15.CreateFindOptions() {
            Ok(o) => o,
            Err(_) => return false,
        };
        let term_h = HSTRING::from(term);
        let _ = options.SetFindTerm(&term_h);
        let _ = options.SetShouldHighlightAllMatches(true);
        let _ = options.SetSuppressDefaultFindDialog(true);
        let _ = options.SetIsCaseSensitive(case_sensitive);

        let find = session.find.clone();
        let p = proxy.clone();
        let tab = tab_id.to_string();
        let handler = FindStartCompletedHandler::create(Box::new(move |_res| {
            let (matches, active) = find_snapshot(&find);
            let _ = p.send_event(UserEvent::FindUpdate {
                tab: tab.clone(),
                matches,
                active,
            });
            Ok(())
        }));
        session.find.Start(&options, &handler).is_ok()
    }
}

pub fn find_next(session: &FindSession) -> bool {
    unsafe { session.find.FindNext().is_ok() }
}

pub fn find_previous(session: &FindSession) -> bool {
    unsafe { session.find.FindPrevious().is_ok() }
}

pub fn find_stop(session: &FindSession) {
    unsafe {
        let _ = session.find.Stop();
    }
}

// ---------------------------------------------------------------------------
// Extensions (best-effort; WebView2 Profile7+). No store/download/install-from-web.
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionInfo {
    pub id: String,
    pub name: String,
    pub enabled: bool,
}

fn extension_profile(webview: &WebView) -> Option<ICoreWebView2Profile7> {
    unsafe {
        let wv = webview.webview();
        let w13 = wv.cast::<ICoreWebView2_13>().ok()?;
        let profile = w13.Profile().ok()?;
        profile.cast::<ICoreWebView2Profile7>().ok()
    }
}

pub fn extensions_list(webview: &WebView, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    let Some(profile) = extension_profile(webview) else {
        let _ = proxy.send_event(UserEvent::ExtensionsListed { rid, extensions: Vec::new(), error: Some("Extensions are not supported by this WebView2 runtime.".into()) });
        return;
    };
    unsafe {
        let proxy_err = proxy.clone();
        let handler = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |result, list| {
            let (extensions, error) = if result.is_ok() {
                let mut out = Vec::new();
                if let Some(list) = list {
                    let mut count = 0u32;
                    let _ = list.Count(&mut count);
                    for i in 0..count {
                        if let Ok(ext) = list.GetValueAtIndex(i) {
                            let mut id = PWSTR::null();
                            let _ = ext.Id(&mut id);
                            let mut name = PWSTR::null();
                            let _ = ext.Name(&mut name);
                            let mut enabled = BOOL(0);
                            let _ = ext.IsEnabled(&mut enabled);
                            out.push(ExtensionInfo { id: take_pwstr(id), name: take_pwstr(name), enabled: enabled.as_bool() });
                        }
                    }
                    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
                }
                (out, None)
            } else {
                (Vec::new(), Some(result.err().map(|e| e.message().to_string()).unwrap_or_else(|| "Could not list extensions".into())))
            };
            let _ = proxy.send_event(UserEvent::ExtensionsListed { rid, extensions, error });
            Ok(())
        }));
        if let Err(e) = profile.GetBrowserExtensions(&handler) {
            let _ = proxy_err.send_event(UserEvent::ExtensionsListed { rid, extensions: Vec::new(), error: Some(e.message().to_string()) });
        }
    }
}

pub fn extension_install(webview: &WebView, path: String, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    let Some(profile) = extension_profile(webview) else {
        let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("Extensions are not supported by this WebView2 runtime.".into()) });
        return;
    };
    let path = path.trim().trim_matches('"').to_string();
    if path.is_empty() {
        let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("Enter a folder path to an unpacked extension.".into()) });
        return;
    }
    let p = PathBuf::from(&path);
    if !p.exists() || !p.is_dir() {
        let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("That folder was not found.".into()) });
        return;
    }
    unsafe {
        let h = HSTRING::from(path.as_str());
        let proxy_err = proxy.clone();
        let handler = ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |result, _ext| {
            let error = if result.is_ok() { None } else { Some(result.err().map(|e| e.message().to_string()).unwrap_or_else(|| "Could not install extension".into())) };
            let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error });
            Ok(())
        }));
        if let Err(e) = profile.AddBrowserExtension(&h, &handler) {
            let _ = proxy_err.send_event(UserEvent::ExtensionActionDone { rid, error: Some(e.message().to_string()) });
        }
    }
}

fn with_extension<F>(webview: &WebView, id: &str, rid: u64, proxy: EventLoopProxy<UserEvent>, f: F)
where
    F: FnOnce(ICoreWebView2BrowserExtension, EventLoopProxy<UserEvent>, u64) + Send + 'static,
{
    let Some(profile) = extension_profile(webview) else {
        let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("Extensions are not supported by this WebView2 runtime.".into()) });
        return;
    };
    let id = id.to_string();
    unsafe {
        let proxy_err = proxy.clone();
        let handler = ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(move |result, list| {
            if let Err(e) = result {
                let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some(e.message().to_string()) });
                return Ok(());
            }
            let Some(list) = list else {
                let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("No extensions list.".into()) });
                return Ok(());
            };
            let mut count = 0u32;
            let _ = list.Count(&mut count);
            for i in 0..count {
                if let Ok(ext) = list.GetValueAtIndex(i) {
                    let mut ext_id = PWSTR::null();
                    let _ = ext.Id(&mut ext_id);
                    if take_pwstr(ext_id) == id {
                        f(ext, proxy, rid);
                        return Ok(());
                    }
                }
            }
            let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error: Some("Extension not found.".into()) });
            Ok(())
        }));
        if let Err(e) = profile.GetBrowserExtensions(&handler) {
            let _ = proxy_err.send_event(UserEvent::ExtensionActionDone { rid, error: Some(e.message().to_string()) });
        }
    }
}

pub fn extension_set_enabled(webview: &WebView, id: String, enabled: bool, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    with_extension(webview, &id, rid, proxy, move |ext, proxy, rid| unsafe {
        let proxy_err = proxy.clone();
        let handler = BrowserExtensionEnableCompletedHandler::create(Box::new(move |result| {
            let error = if result.is_ok() { None } else { Some(result.err().map(|e| e.message().to_string()).unwrap_or_else(|| "Could not update extension".into())) };
            let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error });
            Ok(())
        }));
        if let Err(e) = ext.Enable(enabled, &handler) {
            let _ = proxy_err.send_event(UserEvent::ExtensionActionDone { rid, error: Some(e.message().to_string()) });
        }
    });
}

pub fn extension_remove(webview: &WebView, id: String, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    with_extension(webview, &id, rid, proxy, move |ext, proxy, rid| unsafe {
        let proxy_err = proxy.clone();
        let handler = BrowserExtensionRemoveCompletedHandler::create(Box::new(move |result| {
            let error = if result.is_ok() { None } else { Some(result.err().map(|e| e.message().to_string()).unwrap_or_else(|| "Could not remove extension".into())) };
            let _ = proxy.send_event(UserEvent::ExtensionActionDone { rid, error });
            Ok(())
        }));
        if let Err(e) = ext.Remove(&handler) {
            let _ = proxy_err.send_event(UserEvent::ExtensionActionDone { rid, error: Some(e.message().to_string()) });
        }
    });
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

pub fn cookie_manager(webview: &WebView) -> Option<ICoreWebView2CookieManager> {
    unsafe {
        let wv = webview.webview();
        if let Ok(w13) = wv.cast::<ICoreWebView2_13>() {
            if let Ok(profile) = w13.Profile() {
                if let Ok(p5) = profile.cast::<ICoreWebView2Profile5>() {
                    if let Ok(cm) = p5.CookieManager() {
                        return Some(cm);
                    }
                }
                if let Ok(cm) = wv.cast::<ICoreWebView2_2>().and_then(|w| w.CookieManager()) {
                    return Some(cm);
                }
            }
        }
        wv.cast::<ICoreWebView2_2>()
            .ok()
            .and_then(|w| w.CookieManager().ok())
    }
}

unsafe fn read_cookie_info(cookie: &ICoreWebView2Cookie) -> CookieInfo {
    let mut name = PWSTR::null();
    let _ = cookie.Name(&mut name);
    let mut value = PWSTR::null();
    let _ = cookie.Value(&mut value);
    let mut domain = PWSTR::null();
    let _ = cookie.Domain(&mut domain);
    let mut path = PWSTR::null();
    let _ = cookie.Path(&mut path);
    let mut secure = BOOL(0);
    let _ = cookie.IsSecure(&mut secure);
    let mut http_only = BOOL(0);
    let _ = cookie.IsHttpOnly(&mut http_only);
    let mut session = BOOL(0);
    let _ = cookie.IsSession(&mut session);
    let mut expires = 0f64;
    let _ = cookie.Expires(&mut expires);
    let mut same_site = COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE;
    let _ = cookie.SameSite(&mut same_site);
    let same_site = if same_site == COREWEBVIEW2_COOKIE_SAME_SITE_KIND_STRICT {
        "Strict"
    } else if same_site == COREWEBVIEW2_COOKIE_SAME_SITE_KIND_LAX {
        "Lax"
    } else {
        "None"
    };
    let mut value = take_pwstr(value);
    if value.chars().count() > 200 {
        value = format!("{}…", value.chars().take(200).collect::<String>());
    }
    CookieInfo {
        name: take_pwstr(name),
        value,
        domain: take_pwstr(domain),
        path: take_pwstr(path),
        secure: secure.as_bool(),
        http_only: http_only.as_bool(),
        session: session.as_bool(),
        expires,
        same_site: same_site.to_string(),
    }
}

unsafe fn collect_cookies(list: Option<ICoreWebView2CookieList>) -> Vec<CookieInfo> {
    let mut out = Vec::new();
    if let Some(list) = list {
        let mut count = 0u32;
        if list.Count(&mut count).is_ok() {
            for i in 0..count {
                if let Ok(cookie) = list.GetValueAtIndex(i) {
                    out.push(read_cookie_info(&cookie));
                }
            }
        }
    }
    out
}

pub fn cookies_list(cm: ICoreWebView2CookieManager, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    unsafe {
        let proxy_cb = proxy.clone();
        let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
            let (cookies, error) = if result.is_ok() {
                (collect_cookies(list), None)
            } else {
                (
                    Vec::new(),
                    Some(
                        result
                            .err()
                            .map(|e| e.message().to_string())
                            .unwrap_or_else(|| "Could not read cookies".into()),
                    ),
                )
            };
            let _ = proxy_cb.send_event(UserEvent::CookiesListed {
                rid,
                cookies,
                error,
            });
            Ok(())
        }));
        if let Err(e) = cm.GetCookies(PCWSTR::null(), &handler) {
            let _ = proxy.send_event(UserEvent::CookiesListed {
                rid,
                cookies: Vec::new(),
                error: Some(e.message().to_string()),
            });
        }
    }
}

pub fn cookies_delete(
    cm: ICoreWebView2CookieManager,
    proxy: EventLoopProxy<UserEvent>,
    rid: u64,
    name: String,
    domain: String,
    path: String,
) {
    unsafe {
        let cm2 = cm.clone();
        let p2 = proxy.clone();
        let handler = GetCookiesCompletedHandler::create(Box::new(move |result, list| {
            let mut error = None;
            if result.is_ok() {
                if let Some(list) = list {
                    let mut count = 0u32;
                    let _ = list.Count(&mut count);
                    for i in 0..count {
                        if let Ok(cookie) = list.GetValueAtIndex(i) {
                            let info = read_cookie_info(&cookie);
                            if info.name == name
                                && info.domain.eq_ignore_ascii_case(&domain)
                                && info.path == path
                            {
                                let _ = cm2.DeleteCookie(&cookie);
                            }
                        }
                    }
                }
            } else {
                error = Some("Could not read cookies".to_string());
            }
            let _ = error;
            cookies_list(cm2.clone(), p2.clone(), rid);
            Ok(())
        }));
        if let Err(e) = cm.GetCookies(PCWSTR::null(), &handler) {
            let _ = proxy.send_event(UserEvent::CookiesListed {
                rid,
                cookies: Vec::new(),
                error: Some(e.message().to_string()),
            });
        }
    }
}

pub fn cookies_clear_all(cm: ICoreWebView2CookieManager, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    unsafe {
        let _ = cm.DeleteAllCookies();
        cookies_list(cm, proxy, rid);
    }
}

// ---------------------------------------------------------------------------
// Profile permissions and browsing data
// ---------------------------------------------------------------------------

pub fn profile_of(webview: &WebView) -> Option<ICoreWebView2Profile> {
    unsafe {
        webview
            .webview()
            .cast::<ICoreWebView2_13>()
            .ok()?
            .Profile()
            .ok()
    }
}

pub fn permissions_list(profile: ICoreWebView2Profile, proxy: EventLoopProxy<UserEvent>, rid: u64) {
    unsafe {
        let p4: ICoreWebView2Profile4 = match profile.cast() {
            Ok(p) => p,
            Err(_) => {
                let _ = proxy.send_event(UserEvent::PermissionsListed {
                    rid,
                    list: Vec::new(),
                    error: Some("Site permissions are not supported by this WebView2 Runtime".into()),
                });
                return;
            }
        };
        let proxy_cb = proxy.clone();
        let handler = GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
            move |result, collection| {
                let mut list = Vec::new();
                let mut error = None;
                if result.is_ok() {
                    if let Some(collection) = collection {
                        let mut count = 0u32;
                        let _ = collection.Count(&mut count);
                        for i in 0..count {
                            if let Ok(setting) = collection.GetValueAtIndex(i) {
                                let mut kind = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
                                let mut origin = PWSTR::null();
                                let mut state = COREWEBVIEW2_PERMISSION_STATE_DEFAULT;
                                let _ = setting.PermissionKind(&mut kind);
                                let _ = setting.PermissionOrigin(&mut origin);
                                let _ = setting.PermissionState(&mut state);
                                list.push(PermissionInfo {
                                    kind: kind.0,
                                    kind_key: permission_kind_key(kind.0).to_string(),
                                    origin: take_pwstr(origin),
                                    state: permission_state_key(state).to_string(),
                                });
                            }
                        }
                    }
                } else {
                    error = Some("Could not read site permissions".into());
                }
                let _ = proxy_cb.send_event(UserEvent::PermissionsListed { rid, list, error });
                Ok(())
            },
        ));
        if let Err(e) = p4.GetNonDefaultPermissionSettings(&handler) {
            let _ = proxy.send_event(UserEvent::PermissionsListed {
                rid,
                list: Vec::new(),
                error: Some(e.message().to_string()),
            });
        }
    }
}

pub fn permission_set(
    profile: ICoreWebView2Profile,
    kind: i32,
    origin: &str,
    state: &str,
    proxy: EventLoopProxy<UserEvent>,
    rid: Option<u64>,
) {
    unsafe {
        let p4: ICoreWebView2Profile4 = match profile.cast() {
            Ok(p) => p,
            Err(_) => {
                if let Some(rid) = rid {
                    let _ = proxy.send_event(UserEvent::PermissionReset {
                        rid,
                        ok: false,
                        error: Some("Site permissions are not supported by this WebView2 Runtime".into()),
                    });
                }
                return;
            }
        };
        let origin_h = HSTRING::from(origin);
        let proxy_cb = proxy.clone();
        let handler = SetPermissionStateCompletedHandler::create(Box::new(move |result| {
            if let Some(rid) = rid {
                let (ok, error) = match result {
                    Ok(()) => (true, None),
                    Err(e) => (false, Some(e.message().to_string())),
                };
                let _ = proxy_cb.send_event(UserEvent::PermissionReset {
                    rid,
                    ok,
                    error,
                });
            }
            Ok(())
        }));
        let st = permission_state_from_key(state);
        if let Err(e) = p4.SetPermissionState(
            COREWEBVIEW2_PERMISSION_KIND(kind),
            &origin_h,
            st,
            &handler,
        ) {
            if let Some(rid) = rid {
                let _ = proxy.send_event(UserEvent::PermissionReset {
                    rid,
                    ok: false,
                    error: Some(e.message().to_string()),
                });
            }
        }
    }
}

pub fn clear_browsing_data(
    profile: ICoreWebView2Profile,
    kinds: i32,
    proxy: EventLoopProxy<UserEvent>,
    rid: u64,
) {
    unsafe {
        let p2: ICoreWebView2Profile2 = match profile.cast() {
            Ok(p) => p,
            Err(_) => {
                let _ = proxy.send_event(UserEvent::ClearDone {
                    rid,
                    ok: false,
                    error: Some("Clearing browser data is not supported by this WebView2 Runtime".into()),
                });
                return;
            }
        };
        let proxy_cb = proxy.clone();
        let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
            let (ok, error) = match result {
                Ok(()) => (true, None),
                Err(e) => (false, Some(e.message().to_string())),
            };
            let _ = proxy_cb.send_event(UserEvent::ClearDone { rid, ok, error });
            Ok(())
        }));
        if let Err(e) = p2.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS(kinds), &handler) {
            let _ = proxy.send_event(UserEvent::ClearDone {
                rid,
                ok: false,
                error: Some(e.message().to_string()),
            });
        }
    }
}

pub fn clear_all_cookies(webview: &WebView) {
    if let Some(cm) = cookie_manager(webview) {
        unsafe {
            let _ = cm.DeleteAllCookies();
        }
    }
}

/// Apply privacy settings (tracking prevention, password/autofill) to a webview.
pub fn apply_profile_settings(webview: &WebView, tracking_level: &str, allow_password_autosave: bool) {
    unsafe {
        let wv = webview.webview();
        let Ok(w13) = wv.cast::<ICoreWebView2_13>() else {
            return;
        };
        let Ok(profile) = w13.Profile() else {
            return;
        };
        if let Ok(p3) = profile.cast::<ICoreWebView2Profile3>() {
            let level = match tracking_level {
                "none" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE,
                "basic" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BASIC,
                "strict" => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
                _ => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED,
            };
            let _ = p3.SetPreferredTrackingPreventionLevel(level);
        }
        if let Ok(p6) = profile.cast::<ICoreWebView2Profile6>() {
            let _ = p6.SetIsPasswordAutosaveEnabled(allow_password_autosave);
            let _ = p6.SetIsGeneralAutofillEnabled(allow_password_autosave);
        }
    }
}

/// Resolve a pending permission prompt.
pub fn resolve_permission(req: &PermissionRequest, allow: bool, remember: bool) {
    unsafe {
        let state = if allow {
            COREWEBVIEW2_PERMISSION_STATE_ALLOW
        } else {
            COREWEBVIEW2_PERMISSION_STATE_DENY
        };
        let _ = req.args.SetState(state);
        if remember && req.can_remember {
            if let Some(profile) = req.profile.as_ref() {
                if let Ok(p4) = profile.cast::<ICoreWebView2Profile4>() {
                    let origin_h = HSTRING::from(req.origin.as_str());
                    let handler = SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(())));
                    let _ = p4.SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND(req.kind),
                        &origin_h,
                        state,
                        &handler,
                    );
                }
            }
        }
        let _ = req.deferral.Complete();
    }
}

/// Snapshot of a download operation for polling callers.
pub fn download_snapshot(op: &ICoreWebView2DownloadOperation) -> (u64, u64, i32, bool, i32) {
    let (received, total, state, can_resume, reason) = unsafe { read_download_operation(op) };
    (
        received.max(0) as u64,
        total.max(0) as u64,
        state,
        can_resume,
        reason,
    )
}

/// Download operation controls.
pub fn download_pause(op: &ICoreWebView2DownloadOperation) -> bool {
    unsafe { op.Pause().is_ok() }
}

pub fn download_resume(op: &ICoreWebView2DownloadOperation) -> bool {
    unsafe { op.Resume().is_ok() }
}

pub fn download_cancel(op: &ICoreWebView2DownloadOperation) -> bool {
    unsafe { op.Cancel().is_ok() }
}

// ---------------------------------------------------------------------------
// Tab operations
// ---------------------------------------------------------------------------

pub fn webview_navigate(webview: &WebView, url: &str) -> bool {
    // WebView2 cannot navigate to non-standard schemes directly, so wry's
    // `http://kiwi.ui/...` workaround is used for the embedded internal pages.
    let target = if let Some(rest) = url.strip_prefix("kiwi://ui/") {
        format!("http://kiwi.ui/{}", rest)
    } else {
        url.to_string()
    };
    unsafe {
        let wv = webview.webview();
        // Cancel any in-flight navigation (e.g. a slow redirect) so it cannot
        // commit after the new navigation has been requested.
        let _ = wv.Stop();
        let h = HSTRING::from(target);
        wv.Navigate(&h).is_ok()
    }
}

pub fn webview_go_back(webview: &WebView) -> bool {
    unsafe { webview.webview().GoBack().is_ok() }
}

pub fn webview_go_forward(webview: &WebView) -> bool {
    unsafe { webview.webview().GoForward().is_ok() }
}

pub fn webview_reload(webview: &WebView) -> bool {
    webview.reload().is_ok()
}

pub fn webview_hard_reload(webview: &WebView) -> bool {
    unsafe {
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        webview
            .webview()
            .CallDevToolsProtocolMethod(
                &HSTRING::from("Page.reload"),
                &HSTRING::from("{\"ignoreCache\":true}"),
                &handler,
            )
            .is_ok()
    }
}

pub fn webview_stop(webview: &WebView) -> bool {
    unsafe { webview.webview().Stop().is_ok() }
}

pub fn webview_source(webview: &WebView) -> String {
    read_source(&webview.webview())
}

pub fn webview_set_zoom(webview: &WebView, factor: f64) -> bool {
    unsafe { webview.controller().SetZoomFactor(factor).is_ok() }
}

pub fn webview_zoom(webview: &WebView) -> f64 {
    unsafe {
        let mut z = 1.0f64;
        let _ = webview.controller().ZoomFactor(&mut z);
        z
    }
}

pub fn webview_set_muted(webview: &WebView, muted: bool) -> bool {
    unsafe {
        match webview.webview().cast::<ICoreWebView2_8>() {
            Ok(w) => w.SetIsMuted(muted).is_ok(),
            Err(_) => false,
        }
    }
}

pub fn webview_focus(webview: &WebView) {
    let _ = webview.focus();
}

pub fn webview_open_devtools(webview: &WebView) -> bool {
    unsafe { webview.webview().OpenDevToolsWindow().is_ok() }
}

pub fn webview_suspend(webview: &WebView, proxy: EventLoopProxy<UserEvent>, tab_id: &str) {
    unsafe {
        if let Ok(w3) = webview.webview().cast::<ICoreWebView2_3>() {
            let tab = tab_id.to_string();
            let handler = TrySuspendCompletedHandler::create(Box::new(move |result, success| {
                let ok = result.is_ok() && success;
                let _ = proxy.send_event(UserEvent::SuspendCompleted {
                    tab: tab.clone(),
                    success: ok,
                });
                Ok(())
            }));
            let _ = w3.TrySuspend(&handler);
        }
    }
}

pub fn webview_resume(webview: &WebView) {
    unsafe {
        if let Ok(w3) = webview.webview().cast::<ICoreWebView2_3>() {
            let _ = w3.Resume();
        }
    }
}

pub fn webview_set_memory_low(webview: &WebView, low: bool) {
    use wry::MemoryUsageLevel;
    let _ = webview.set_memory_usage_level(if low {
        MemoryUsageLevel::Low
    } else {
        MemoryUsageLevel::Normal
    });
}

/// Execute JS and ignore the (empty) result. Used for fire-and-forget pushes.
pub fn eval(webview: &WebView, js: &str) -> bool {
    webview.evaluate_script(js).is_ok()
}
