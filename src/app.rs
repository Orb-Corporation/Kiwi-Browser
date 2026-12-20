//! Application state, window management, tabs and IPC command handling.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Fullscreen, Window, WindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use wry::{WebView, WebViewExtWindows};

use crate::engine::{self, Engine, FindSession, PermissionRequest, UserEvent};
use crate::log;
use crate::search::{self, Resolved};
use crate::store::{self, Store};
use crate::win;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const INITIAL_CHROME_HEIGHT: f64 = 90.0;

fn theme_bg(theme: &str) -> (u8, u8, u8, u8) {
    if theme == "dark" {
        (0x0F, 0x14, 0x0E, 255) // --bg dark
    } else {
        (0xEE, 0xF0, 0xE7, 255) // --bg light (warm paper)
    }
}

#[derive(Clone, Default)]
struct FindState {
    open: bool,
    query: String,
    case_sensitive: bool,
    matches: i32,
    active: i32,
    unsupported: bool,
}

#[derive(Clone)]
struct PageError {
    url: String,
    title: String,
    message: String,
    code: i32,
}

/// Timer thread handle. `UserEvent` carries COM interface pointers in some
/// variants, so `EventLoopProxy<UserEvent>` is not auto-Send. Timer threads
/// only post plain variants (Strings, numbers) through this wrapper.
struct SendProxy(EventLoopProxy<UserEvent>);
unsafe impl Send for SendProxy {}
impl SendProxy {
    fn send(self, ev: UserEvent) {
        let _ = self.0.send_event(ev);
    }
}

#[derive(Clone)]
struct NavSnapshot {
    url: String,
    title: String,
    favicon: Option<String>,
    can_go_back: bool,
    can_go_forward: bool,
}

#[derive(Clone)]
struct DeferredFailure {
    token: u64,
    failed_url: String,
    status: i32,
}

/// Restores the tab fields for the page the user was on before a navigation
/// that turned out to be a download. Returns true when a snapshot was restored.
fn restore_nav_snapshot(t: &mut Tab) -> bool {
    if let Some(snap) = t.nav_snapshot.take() {
        t.url = snap.url;
        t.title = snap.title;
        t.favicon = snap.favicon;
        t.can_go_back = snap.can_go_back;
        t.can_go_forward = snap.can_go_forward;
        t.loading = false;
        t.error = None;
        t.showing_error = false;
        t.crashed = false;
        t.asleep = false;
        true
    } else {
        t.loading = false;
        false
    }
}

#[derive(Clone)]
struct PendingNav {
    url: String,
    since: i64,
    /// NavigationId assigned by WebView2 once the requested navigation starts.
    nav_id: Option<u64>,
    /// How many rogue navigations from the previous page we have overridden.
    attempts: u32,
}

/// True when WebView2's reported URL corresponds to the navigation target we
/// asked for. Redirects are handled after the matching NavigationStarting
/// event has released the pending marker.
fn nav_target_matches(target: &str, event_url: &str) -> bool {
    let p = search::normalize_url(target);
    let e = search::normalize_url(event_url);
    if p == e {
        return true;
    }
    if search::is_newtab_url(&p) && search::is_newtab_url(&e) {
        return true;
    }
    if let (Ok(pu), Ok(eu)) = (url::Url::parse(&p), url::Url::parse(&e)) {
        return pu.scheme() == eu.scheme()
            && pu.host_str() == eu.host_str()
            && pu.port_or_known_default() == eu.port_or_known_default()
            && pu.path().trim_end_matches('/') == eu.path().trim_end_matches('/')
            && pu.query() == eu.query();
    }
    false
}

#[derive(Clone)]
struct Tab {
    id: String,
    url: String,
    title: String,
    favicon: Option<String>,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    zoom: f64,
    is_private: bool,
    asleep: bool,
    audible: bool,
    muted: bool,
    crashed: bool,
    error: Option<PageError>,
    showing_error: bool,
    /// Set when the core itself asks the webview to navigate somewhere. While
    /// a fresh request is pending, late events from the previous page (e.g. a
    /// slow redirect that fails after the user pressed Home) are ignored.
    pending_nav: Option<PendingNav>,
    /// WebView2 navigation id of the most recently accepted NavigationStarting
    /// event; completions for older ids are stale.
    nav_id: u64,
    /// Page state before the navigation currently in flight, used when the
    /// navigation turns out to be a file download (WebView2 keeps showing the
    /// old page but reports an aborted navigation).
    nav_snapshot: Option<NavSnapshot>,
    deferred_failure: Option<DeferredFailure>,
    /// Recently started download (navigation id, URL, timestamp) used to
    /// swallow the matching aborted navigation completion.
    download_echo: Option<(u64, String, i64)>,
    last_active: i64,
    created_at: i64,
    find: FindState,
}

impl Tab {
    fn pending_expired(&self) -> bool {
        self.pending_nav
            .as_ref()
            .map(|p| store::now_ms().saturating_sub(p.since) > 12_000)
            .unwrap_or(false)
    }

    /// Returns true when an event for `event_url` belongs to a superseded
    /// navigation and should be dropped while a requested navigation is in
    /// flight. The marker is released by the matching start/source/completion.
    fn pending_blocks(&mut self, event_url: &str) -> bool {
        let Some(p) = &self.pending_nav else {
            return false;
        };
        if store::now_ms().saturating_sub(p.since) > 12_000 {
            self.pending_nav = None;
            return false;
        }
        !nav_target_matches(&p.url, event_url)
    }
}

struct TabView {
    webview: WebView,
    find: Option<FindSession>,
}

fn tab_json(t: &Tab, active_id: &str) -> Value {
    json!({
        "id": t.id,
        "title": t.title,
        "url": t.url,
        "displayUrl": search::display_url(&t.url),
        "host": search::host_of(&t.url),
        "favicon": t.favicon,
        "active": t.id == active_id,
        "loading": t.loading,
        "canGoBack": t.can_go_back,
        "canGoForward": t.can_go_forward,
        "isPrivate": t.is_private,
        "asleep": t.asleep,
        "audible": t.audible,
        "muted": t.muted,
        "crashed": t.crashed,
        "zoom": t.zoom,
        "internal": search::is_internal_url(&t.url),
        "hasError": t.error.is_some(),
        "find": {
            "open": t.find.open,
            "query": t.find.query,
            "caseSensitive": t.find.case_sensitive,
            "matches": t.find.matches,
            "active": t.find.active,
            "unsupported": t.find.unsupported,
        }
    })
}

fn error_text_for_status(status: i32) -> &'static str {
    match status {
        1 => "The site's security certificate isn't valid for this address.",
        2 => "The site's security certificate has expired.",
        3 => "The site presented a client certificate with errors.",
        4 => "The site's security certificate has been revoked.",
        5 => "The site's security certificate isn't trusted.",
        6 => "The server couldn't be reached.",
        7 => "The connection timed out.",
        8 => "The server returned an invalid or empty response.",
        9 => "The connection was aborted.",
        10 => "The connection was reset.",
        11 => "The network connection was lost.",
        12 => "Couldn't connect to this site. The server may be down or refusing connections.",
        13 => "Server address not found. Check the address for typos.",
        15 => "The site redirected too many times.",
        17 => "This site requires sign-in credentials.",
        18 => "A proxy server requires sign-in.",
        _ => "This page couldn't load.",
    }
}

pub fn run(data_dir: PathBuf, _guard: win::SingleInstanceGuard, started: Instant) {
    let store = Store::load(data_dir.clone());
    log::info(&format!("Startup: store loaded ({} ms)", started.elapsed().as_millis()));

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let initial_theme = match store.settings.theme.as_str() {
        "dark" => "dark",
        "light" => "light",
        _ => "light", // refined after window creation
    };
    let (bg_r, bg_g, bg_b, bg_a) = theme_bg(initial_theme);

    let window = match WindowBuilder::new()
        .with_title("Kiwi")
        .with_decorations(false)
        .with_inner_size(LogicalSize::new(1200.0, 760.0))
        .with_min_inner_size(LogicalSize::new(720.0, 480.0))
        .with_background_color((bg_r, bg_g, bg_b, bg_a))
        .with_visible(false)
        .build(&event_loop)
    {
        Ok(w) => w,
        Err(e) => {
            log::error(&format!("Could not create window: {e}"));
            win::fatal_error("Kiwi could not start", &format!("The window could not be created:\n{e}"));
            return;
        }
    };
    log::info(&format!("Startup: window created ({} ms)", started.elapsed().as_millis()));
    #[cfg(windows)]
    {
        use tao::platform::windows::WindowExtWindows;
        window.set_undecorated_shadow(true);
    }
    if let Some(mon) = window.primary_monitor() {
        let msize = mon.size();
        let mpos = mon.position();
        let wsize = window.outer_size();
        let x = mpos.x + ((msize.width as i32 - wsize.width as i32) / 2).max(0);
        let y = mpos.y + ((msize.height as i32 - wsize.height as i32) / 2).max(0);
        window.set_outer_position(PhysicalPosition::new(x, y));
    }

    let inner = window.inner_size();
    let scale = window.scale_factor();
    let chrome_px = (INITIAL_CHROME_HEIGHT * scale).round() as u32;
    let chrome_bounds = engine::rect(0, 0, inner.width, chrome_px.min(inner.height));

    let mut engine = Engine::new(&data_dir, store.settings.downloads_path());
    log::info(&format!("Startup: engine initialised ({} ms)", started.elapsed().as_millis()));

    let resolved_theme = match store.settings.theme.as_str() {
        "dark" => "dark",
        "light" => "light",
        _ => {
            if matches!(window.theme(), tao::window::Theme::Dark) {
                "dark"
            } else {
                "light"
            }
        }
    }
    .to_string();
    let dark = resolved_theme == "dark";
    window.set_background_color(Some(theme_bg(&resolved_theme)));

    // Apply content filter settings (tracker/ad blocking + family filter).
    engine.content_filter.set_tracking_level(&store.settings.tracking_protection);
    engine.content_filter.set_family_filter(store.settings.family_filter);

    let chrome = match engine.create_chrome(&window, chrome_bounds, proxy.clone(), dark) {
        Ok(c) => c,
        Err(e) => {
            log::error(&format!("Could not start the WebView2 engine: {e}"));
            win::fatal_error(
                "Kiwi could not start",
                &format!(
                    "Kiwi needs the Microsoft Edge WebView2 Runtime to display pages.\n\nDetails: {e}"
                ),
            );
            return;
        }
    };
    let runtime_version = engine::runtime_version(&chrome);
    log::info(&format!("Startup: chrome webview built ({} ms)", started.elapsed().as_millis()));

    let initially_maximized = window.is_maximized();
    let app = App {
        window,
        engine,
        chrome: Some(chrome),
        chrome_ready: false,
        store,
        tabs: Vec::new(),
        active: String::new(),
        views: HashMap::new(),
        overlay_open: false,
        chrome_height: INITIAL_CHROME_HEIGHT,
        win_w: inner.width,
        win_h: inner.height,
        scale,
        proxy,
        pending_permissions: Vec::new(),
        download_ops: HashMap::new(),
        download_tabs: HashMap::new(),
        last_download_push: 0,
        last_download_save: 0,
        nav_failure_seq: 0,
        download_full_since: HashMap::new(),
        closed_tabs: Vec::new(),
        html_fullscreen: None,
        fullscreen: false,
        maximized: initially_maximized,
        focused: true,
        runtime_version,
        resolved_theme,
        data_dir,
        exit: false,
        shut_down: false,
        started,
        first_page_ready_logged: false,
    };

    let mut app = app;
    app.start();

    let mut next_tick = std::time::Instant::now() + Duration::from_secs(30);
    event_loop.run(move |event, _target, control_flow| {
        if app.exit {
            *control_flow = ControlFlow::Exit;
            return;
        }
        match event {
            Event::NewEvents(_) => {
                let now = std::time::Instant::now();
                if now >= next_tick {
                    app.on_tick();
                    next_tick = now + Duration::from_secs(30);
                }
                *control_flow = ControlFlow::WaitUntil(next_tick);
            }
            Event::WindowEvent { event, .. } => match event {
                WindowEvent::CloseRequested => app.request_exit(),
                WindowEvent::Resized(_) => app.on_resized(),
                WindowEvent::Focused(focused) => app.on_focus(focused),
                WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                    if scale_factor > 0.1 {
                        app.scale = scale_factor;
                    }
                    app.on_resized();
                }
                WindowEvent::ThemeChanged(_) => app.on_system_theme_changed(),
                _ => {}
            },
            Event::UserEvent(ev) => app.on_user_event(ev),
            _ => {}
        }
        if app.exit {
            *control_flow = ControlFlow::Exit;
        }
    });
}

struct App {
    window: Window,
    engine: Engine,
    chrome: Option<WebView>,
    chrome_ready: bool,
    store: Store,
    tabs: Vec<Tab>,
    active: String,
    views: HashMap<String, TabView>,
    overlay_open: bool,
    /// Height of the chrome strip in logical (CSS) pixels as reported by the UI.
    chrome_height: f64,
    /// Window client area size in physical pixels.
    win_w: u32,
    win_h: u32,
    scale: f64,
    proxy: EventLoopProxy<UserEvent>,
    pending_permissions: Vec<PermissionRequest>,
    download_ops: HashMap<u64, ICoreWebView2DownloadOperation>,
    download_tabs: HashMap<u64, String>,
    last_download_push: i64,
    last_download_save: i64,
    nav_failure_seq: u64,
    /// First time (ms) each download was observed with all bytes on disk while
    /// WebView2 still reported it as in progress; used to finalize stuck ones.
    download_full_since: HashMap<u64, i64>,
    closed_tabs: Vec<(String, bool)>,
    html_fullscreen: Option<String>,
    fullscreen: bool,
    maximized: bool,
    focused: bool,
    runtime_version: String,
    resolved_theme: String,
    data_dir: PathBuf,
    exit: bool,
    shut_down: bool,
    started: Instant,
    first_page_ready_logged: bool,
}

impl App {
    fn chrome(&self) -> &WebView {
        self.chrome.as_ref().expect("chrome webview is available until shutdown")
    }

    fn start(&mut self) {
        let _ = self.chrome().set_theme(self.theme_for_webview());
        log::info(&format!("Chrome UI starting (WebView2 {})", self.runtime_version));
        for warning in self.store.load_warnings.clone() {
            log::warn(&warning);
        }
        let downloads = self.store.settings.downloads_path();
        self.engine.set_downloads_dir(downloads);
        // First tab: Kiwi Start.
        let _ = self.create_tab(search::NEWTAB_URL, false, true, None, false);
        log::info(&format!("Startup: first tab created ({} ms)", self.started.elapsed().as_millis()));
        // Reveal after initial webviews exist. Background colors are already set,
        // so this avoids the white startup flash without delaying the UI.
        self.window.set_visible(true);
    }

    // ----------------------------------------------------------------------
    // Theme helpers
    // ----------------------------------------------------------------------

    fn theme_for_webview(&self) -> wry::Theme {
        if self.resolved_theme == "dark" {
            wry::Theme::Dark
        } else {
            wry::Theme::Light
        }
    }

    fn compute_theme(&self) -> String {
        match self.store.settings.theme.as_str() {
            "dark" => "dark".to_string(),
            "light" => "light".to_string(),
            _ => {
                if matches!(self.window.theme(), tao::window::Theme::Dark) {
                    "dark".to_string()
                } else {
                    "light".to_string()
                }
            }
        }
    }

    fn refresh_theme(&mut self) {
        let new_theme = self.compute_theme();
        let changed = new_theme != self.resolved_theme;
        self.resolved_theme = new_theme;
        let dark = self.resolved_theme == "dark";
        let theme = self.theme_for_webview();
        self.window.set_background_color(Some(theme_bg(&self.resolved_theme)));
        if let Some(chrome) = &self.chrome {
            let _ = chrome.set_theme(theme);
            let _ = chrome.set_background_color(engine::theme_bg_rgba(dark));
        }
        self.apply_internal_theme();
        if changed && self.chrome_ready {
            self.push_state();
        }
    }

    fn apply_internal_theme(&self) {
        let theme = self.theme_for_webview();
        let dark = self.resolved_theme == "dark";
        for (id, view) in self.views.iter() {
            let tab = self.tabs.iter().find(|t| &t.id == id);
            let internal = tab
                .map(|t| search::is_internal_url(&t.url) || t.showing_error)
                .unwrap_or(false);
            if internal {
                let _ = view.webview.set_theme(theme);
                let _ = view.webview.set_background_color(engine::theme_bg_rgba(dark));
            } else if let Some(t) = tab {
                // Keep web pages on a neutral background so theme changes don't tint them.
                let _ = view.webview.set_background_color(engine::webview_bg_for_url(&t.url, dark));
            }
        }
    }

    fn on_system_theme_changed(&mut self) {
        if self.store.settings.theme == "system" {
            self.refresh_theme();
            self.broadcast_newtab_config();
        }
    }

    // ----------------------------------------------------------------------
    // Layout
    // ----------------------------------------------------------------------

    fn sync_size(&mut self) {
        let s = self.window.inner_size();
        if s.width > 0 && s.height > 0 {
            self.win_w = s.width;
            self.win_h = s.height;
        }
        let sf = self.window.scale_factor();
        if sf > 0.1 {
            self.scale = sf;
        }
    }

    fn on_resized(&mut self) {
        self.sync_size();
        let max = self.window.is_maximized();
        let changed = max != self.maximized;
        self.maximized = max;
        self.apply_layout();
        if changed {
            self.push_state();
        }
    }

    fn apply_layout(&mut self) {
        let (w, h) = (self.win_w, self.win_h);
        if w == 0 || h == 0 {
            return;
        }
        let sf = if self.scale > 0.1 { self.scale } else { 1.0 };
        let chrome_px = ((self.chrome_height * sf).round() as u32).clamp(1, h);
        let content_h = h.saturating_sub(chrome_px);
        let top = engine::rect(0, 0, w, chrome_px);
        let full = engine::rect(0, 0, w, h);
        let content = engine::rect(0, chrome_px as i32, w, content_h);
        let fullscreen_like = self.fullscreen || self.html_fullscreen.is_some();

        if let Some(chrome) = &self.chrome {
            if fullscreen_like {
                let _ = chrome.set_visible(false);
            } else if self.overlay_open {
                let _ = chrome.set_bounds(full);
                let _ = chrome.set_visible(true);
                win::raise_webview(chrome);
            } else {
                let _ = chrome.set_bounds(top);
                let _ = chrome.set_visible(true);
            }
        }
        let active = self.active.clone();
        if let Some(view) = self.views.get(&active) {
            let bounds = if fullscreen_like { engine::rect(0, 0, w, h) } else { content };
            let _ = view.webview.set_bounds(bounds);
        }
    }

    fn content_bounds(&self) -> wry::Rect {
        let h = self.win_h.max(1);
        let sf = if self.scale > 0.1 { self.scale } else { 1.0 };
        let chrome_px = ((self.chrome_height * sf).round() as u32).clamp(1, h);
        engine::rect(0, chrome_px as i32, self.win_w.max(1), h - chrome_px)
    }

    fn focus_active(&self) {
        if self.overlay_open {
            return;
        }
        if let Some(view) = self.views.get(&self.active) {
            engine::webview_focus(&view.webview);
        }
    }

    fn focus_chrome(&self) {
        if let Some(chrome) = &self.chrome {
            engine::webview_focus(chrome);
        }
    }

    fn focus_omnibox(&mut self) {
        self.close_overlay();
        self.focus_chrome();
        self.send_chrome_event("focus-omnibox", json!({}));
    }

    fn open_find_event(&mut self) {
        self.close_overlay();
        self.focus_chrome();
        self.send_chrome_event("open-find", json!({}));
    }

    fn close_find_active(&mut self, focus_page: bool) {
        let id = self.active.clone();
        if let Some(view) = self.views.get(&id) {
            if let Some(session) = &view.find {
                engine::find_stop(session);
            }
        }
        if let Some(tab) = self.active_tab_mut() {
            tab.find.open = false;
            // Keep the last search term so reopening find restores it.
            tab.find.matches = 0;
            tab.find.active = 0;
            tab.find.case_sensitive = false;
            tab.find.unsupported = false;
        }
        self.push_state();
        if focus_page && !self.overlay_open {
            self.focus_active();
        }
    }

    /// Open or close the full-window overlay mode of the chrome webview.
    /// `notify` is true for closes initiated by the core (so the UI clears its
    /// stacked overlays); UI-initiated closes already updated the DOM.
    fn set_overlay(&mut self, open: bool, notify: bool) {
        if self.overlay_open == open {
            return;
        }
        self.overlay_open = open;
        if self.fullscreen || self.html_fullscreen.is_some() {
            if !open && notify {
                self.send_chrome_event("overlay-closed", json!({}));
            }
            return;
        }
        self.apply_layout();
        if open {
            if let Some(view) = self.views.get(&self.active) {
                let _ = view.webview.set_visible(true);
            }
            self.focus_chrome();
        } else {
            if notify {
                self.send_chrome_event("overlay-closed", json!({}));
            }
            self.focus_active();
        }
    }

    fn close_overlay(&mut self) {
        if self.overlay_open {
            self.set_overlay(false, true);
        }
    }

    fn drag_resize(&self, dir: &str) {
        let d = match dir {
            "North" => tao::window::ResizeDirection::North,
            "South" => tao::window::ResizeDirection::South,
            "East" => tao::window::ResizeDirection::East,
            "West" => tao::window::ResizeDirection::West,
            "NorthEast" => tao::window::ResizeDirection::NorthEast,
            "NorthWest" => tao::window::ResizeDirection::NorthWest,
            "SouthEast" => tao::window::ResizeDirection::SouthEast,
            "SouthWest" => tao::window::ResizeDirection::SouthWest,
            _ => return,
        };
        let _ = self.window.drag_resize_window(d);
    }

    fn toggle_maximize(&mut self) {
        let max = !self.window.is_maximized();
        self.window.set_maximized(max);
        self.maximized = self.window.is_maximized();
        self.sync_size();
        self.apply_layout();
        self.push_state();
    }

    fn toggle_fullscreen(&mut self) {
        self.fullscreen = !self.fullscreen;
        if self.fullscreen {
            self.window.set_fullscreen(Some(Fullscreen::Borderless(None)));
        } else {
            self.window.set_fullscreen(None);
        }
        self.sync_size();
        self.apply_layout();
        self.push_state();
        if !self.fullscreen && self.html_fullscreen.is_none() {
            self.focused = true;
            self.focus_active();
        }
    }

    fn enter_html_fullscreen(&mut self, tab_id: &str) {
        if self.html_fullscreen.as_deref() == Some(tab_id) {
            return;
        }
        self.html_fullscreen = Some(tab_id.to_string());
        self.window.set_fullscreen(Some(Fullscreen::Borderless(None)));
        self.apply_layout();
        self.push_state();
    }

    fn exit_html_fullscreen(&mut self, restore_window: bool) {
        let Some(tab_id) = self.html_fullscreen.take() else {
            return;
        };
        if let Some(view) = self.views.get(&tab_id) {
            let _ = view
                .webview
                .evaluate_script("try{document.exitFullscreen&&document.exitFullscreen()}catch(e){}");
        }
        if restore_window && !self.fullscreen {
            self.window.set_fullscreen(None);
        }
        self.sync_size();
        self.apply_layout();
        self.push_state();
    }

    // ----------------------------------------------------------------------
    // Messaging
    // ----------------------------------------------------------------------

    fn send_chrome(&mut self, payload: Value) {
        if !self.chrome_ready {
            return;
        }
        if let Some(chrome) = &self.chrome {
            let js = format!("window.__kiwi && window.__kiwi.recv({});", payload);
            let _ = chrome.evaluate_script(&js);
        }
    }

    fn send_chrome_event(&mut self, name: &str, data: Value) {
        self.send_chrome(json!({"type": "event", "name": name, "data": data}));
    }

    fn reply_ok(&mut self, rid: Option<u64>, data: Value) {
        if let Some(rid) = rid {
            self.send_chrome(json!({"type": "reply", "rid": rid, "ok": true, "data": data}));
        }
    }

    fn reply_err(&mut self, rid: Option<u64>, error: &str) {
        if let Some(rid) = rid {
            self.send_chrome(json!({"type": "reply", "rid": rid, "ok": false, "error": error}));
        } else {
            self.toast(error, "warn");
        }
    }

    fn toast(&mut self, message: &str, kind: &str) {
        self.send_chrome_event("toast", json!({"message": message, "kind": kind}));
    }

    fn eval_tab(&self, tab_id: &str, js: &str) {
        if let Some(view) = self.views.get(tab_id) {
            let _ = view.webview.evaluate_script(js);
        }
    }

    // ----------------------------------------------------------------------
    // State snapshot
    // ----------------------------------------------------------------------

    fn push_state(&mut self) {
        if !self.chrome_ready {
            return;
        }
        let snapshot = self.snapshot();
        self.send_chrome(json!({"type": "state", "state": snapshot}));
    }

    fn snapshot(&self) -> Value {
        let tabs: Vec<Value> = self.tabs.iter().map(|t| tab_json(t, &self.active)).collect();
        let downloads: Vec<Value> = self
            .store
            .downloads
            .iter()
            .rev()
            .map(|d| {
                json!({
                    "id": d.id,
                    "url": d.url,
                    "filename": d.filename,
                    "path": d.path,
                    "state": d.state,
                    "received": d.received,
                    "total": d.total,
                    "startedAt": d.started_at,
                    "finishedAt": d.finished_at,
                    "mime": d.mime,
                    "danger": d.danger,
                    "isPrivate": d.is_private,
                    "canResume": d.can_resume,
                    "interruptReason": d.interrupt_reason,
                    "active": d.is_active(),
                })
            })
            .collect();
        let pending = self.pending_permissions.first().map(|r| {
            json!({
                "id": r.id,
                "origin": r.origin,
                "kind": r.kind,
                "kindKey": r.kind_key,
                "canRemember": r.can_remember,
                "tabId": r.tab,
                "userInitiated": r.user_initiated,
            })
        });
        let pending_count = self.pending_permissions.len();
        json!({
            "tabs": tabs,
            "activeId": self.active,
            "bookmarks": self.store.bookmarks,
            "settings": self.store.settings,
            "providers": search::PROVIDERS,
            "downloads": downloads,
            "pendingPermission": pending,
            "pendingPermissionCount": pending_count,
            "overlayOpen": self.overlay_open,
            "window": {
                "maximized": self.maximized,
                "fullscreen": self.fullscreen || self.html_fullscreen.is_some(),
            },
            "theme": self.resolved_theme,
            "version": VERSION,
            "runtimeVersion": self.runtime_version,
            "downloadsDir": self.store.settings.downloads_path().to_string_lossy(),
            "dataDir": self.data_dir.to_string_lossy(),
        })
    }

    fn newtab_config(&self, tab: &Tab) -> Value {
        let provider = search::provider(&self.store.settings.search_provider);
        let bookmarks: Vec<Value> = self
            .store
            .bookmarks
            .iter()
            .take(10)
            .map(|b| {
                json!({
                    "title": b.title,
                    "url": b.url,
                    "host": search::host_of(&b.url),
                    "letter": b.title.chars().find(|c| c.is_alphanumeric()).unwrap_or('K').to_uppercase().to_string(),
                })
            })
            .collect();
        let mut seen: HashSet<String> = self
            .store
            .bookmarks
            .iter()
            .map(|b| b.url.clone())
            .collect();
        let mut top_sites: Vec<Value> = Vec::new();
        let mut hosts: HashSet<String> = HashSet::new();
        for entry in self.store.history.iter().rev() {
            let host = search::host_of(&entry.url);
            if seen.contains(&entry.url) || hosts.contains(&host) {
                continue;
            }
            hosts.insert(host.clone());
            seen.insert(entry.url.clone());
            top_sites.push(json!({
                "title": entry.title,
                "url": entry.url,
                "host": host,
                "letter": entry.title.chars().find(|c| c.is_alphanumeric()).unwrap_or('K').to_uppercase().to_string(),
            }));
            if top_sites.len() >= 6 {
                break;
            }
        }
        let recent: Vec<Value> = self
            .store
            .history
            .iter()
            .rev()
            .take(6)
            .map(|e| {
                json!({
                    "title": e.title,
                    "url": e.url,
                    "host": search::host_of(&e.url),
                    "visitedAt": e.visited_at,
                })
            })
            .collect();
        json!({
            "provider": {"id": provider.id, "name": provider.name},
            "theme": self.resolved_theme,
            "accent": self.store.settings.accent,
            "style": self.store.settings.newtab_style,
            "bookmarks": bookmarks,
            "topSites": top_sites,
            "recent": recent,
            "private": tab.is_private,
            "version": VERSION,
            "canCustomize": !tab.is_private,
        })
    }

    fn broadcast_newtab_config(&mut self) {
        let tabs: Vec<(String, Value)> = self
            .tabs
            .iter()
            .filter(|t| search::is_newtab_url(&t.url) && t.error.is_none())
            .map(|t| (t.id.clone(), self.newtab_config(t)))
            .collect();
        let theme = self.theme_for_webview();
        for (id, cfg) in tabs {
            if let Some(view) = self.views.get(&id) {
                let _ = view.webview.set_theme(theme);
                let js = format!("window.__kiwiStart && window.__kiwiStart.init({});", cfg);
                let _ = view.webview.evaluate_script(&js);
            }
        }
    }

    // ----------------------------------------------------------------------
    // Tabs
    // ----------------------------------------------------------------------

    fn create_tab(
        &mut self,
        url: &str,
        is_private: bool,
        activate: bool,
        insert_at: Option<usize>,
        background_reload_hint: bool,
    ) -> Option<String> {
        let _ = background_reload_hint;
        let id = store::unique_id("t");
        let now = store::now_ms();
        let initial = if url.trim().is_empty() {
            search::NEWTAB_URL.to_string()
        } else {
            search::normalize_url(url)
        };
        let is_newtab = search::is_newtab_url(&initial);
        let tab = Tab {
            id: id.clone(),
            url: initial.clone(),
            title: if is_newtab { "New tab".into() } else { search::host_of(&initial) },
            favicon: None,
            loading: !is_newtab,
            can_go_back: false,
            can_go_forward: false,
            zoom: 1.0,
            is_private,
            asleep: false,
            audible: false,
            muted: false,
            crashed: false,
            error: None,
            showing_error: false,
            pending_nav: None,
            nav_id: 0,
            nav_snapshot: None,
            deferred_failure: None,
            download_echo: None,
            last_active: now,
            created_at: now,
            find: FindState::default(),
        };
        let bounds = self.content_bounds();
        let webview = match self.engine.create_tab(
            &self.window,
            bounds,
            &id,
            is_private,
            &initial,
            activate,
            self.proxy.clone(),
            self.resolved_theme == "dark",
        ) {
            Ok(w) => w,
            Err(e) => {
                log::error(&format!("Failed to create tab webview: {e}"));
                self.toast("Kiwi couldn't open a new tab.", "error");
                return None;
            }
        };
        engine::apply_profile_settings(&webview, &self.store.settings.tracking_protection, self.store.settings.allow_password_autosave);
        if search::is_internal_url(&initial) {
            let _ = webview.set_theme(self.theme_for_webview());
        }
        engine::apply_webview_bg(&webview, &initial, self.resolved_theme == "dark");
        if let Some(audible) = None::<bool> {
            let _ = audible;
        }
        self.views.insert(id.clone(), TabView { webview, find: None });
        match insert_at {
            Some(idx) if idx <= self.tabs.len() => self.tabs.insert(idx, tab),
            _ => self.tabs.push(tab),
        }
        if activate {
            if self.active == id {
                self.apply_layout();
            } else if self.active.is_empty() {
                self.active = id.clone();
                self.apply_layout();
            } else {
                self.activate_tab(&id, false);
            }
        }
        self.push_state();
        Some(id)
    }

    fn activate_tab(&mut self, id: &str, focus_page: bool) {
        if !self.views.contains_key(id) {
            return;
        }
        if self.active == id {
            if focus_page && !self.overlay_open {
                self.focus_active();
            }
            return;
        }
        let old_id = std::mem::replace(&mut self.active, id.to_string());
        let now = store::now_ms();
        if let Some(old_tab) = self.tabs.iter_mut().find(|t| t.id == old_id) {
            old_tab.last_active = now;
            if old_tab.find.open {
                if let Some(view) = self.views.get(&old_id) {
                    if let Some(session) = &view.find {
                        engine::find_stop(session);
                    }
                }
                old_tab.find.open = false;
                old_tab.find.query.clear();
                old_tab.find.matches = 0;
                old_tab.find.active = 0;
            }
        }
        if self.html_fullscreen.as_deref() == Some(old_id.as_str()) {
            self.exit_html_fullscreen(true);
        }
        if let Some(view) = self.views.get(&old_id) {
            let _ = view.webview.set_visible(false);
        }
        let was_asleep = if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
            tab.last_active = now;
            if tab.asleep {
                tab.asleep = false;
                true
            } else {
                false
            }
        } else {
            false
        };
        if was_asleep {
            if let Some(view) = self.views.get(id) {
                engine::webview_resume(&view.webview);
                engine::webview_set_memory_low(&view.webview, false);
            }
        }
        if let Some(view) = self.views.get(id) {
            let _ = view.webview.set_visible(true);
        }
        self.apply_layout();
        engine::webview_set_zoom(
            self.views.get(id).map(|v| &v.webview).unwrap_or_else(|| self.chrome()),
            1.0,
        );
        // Restore the tab's own zoom level.
        if let (Some(view), Some(tab)) = (self.views.get(id), self.tabs.iter().find(|t| t.id == id)) {
            engine::webview_set_zoom(&view.webview, tab.zoom);
        }
        self.push_state();
        if focus_page && !self.overlay_open {
            self.focus_active();
        }
    }

    fn cycle_tab(&mut self, delta: i32) {
        if self.tabs.len() < 2 {
            return;
        }
        let idx = self.tabs.iter().position(|t| t.id == self.active).unwrap_or(0) as i32;
        let len = self.tabs.len() as i32;
        let next = ((idx + delta) % len + len) % len;
        let id = self.tabs[next as usize].id.clone();
        self.close_overlay();
        self.activate_tab(&id, true);
    }

    fn activate_index(&mut self, idx: usize) {
        if let Some(tab) = self.tabs.get(idx) {
            let id = tab.id.clone();
            self.close_overlay();
            self.activate_tab(&id, true);
        }
    }

    fn close_tab(&mut self, id: &str) {
        let Some(idx) = self.tabs.iter().position(|t| t.id == id) else {
            return;
        };
        if self.tabs.len() == 1 {
            self.request_exit();
            return;
        }
        let tab = self.tabs[idx].clone();
        if search::is_web_url(&tab.url) {
            self.closed_tabs.push((tab.url.clone(), tab.is_private));
            if self.closed_tabs.len() > 20 {
                self.closed_tabs.remove(0);
            }
        }
        // Resolve any pending permission prompts belonging to this tab.
        let mut remaining = Vec::new();
        for req in self.pending_permissions.drain(..) {
            if req.tab == id {
                engine::resolve_permission(&req, false, false);
            } else {
                remaining.push(req);
            }
        }
        self.pending_permissions = remaining;

        // Interrupt active downloads that belong to this tab.
        let ids: Vec<u64> = self
            .download_tabs
            .iter()
            .filter(|(_, t)| t.as_str() == id)
            .map(|(k, _)| *k)
            .collect();
        for dl in &ids {
            let dl = *dl;
            self.download_tabs.remove(&dl);
            self.download_ops.remove(&dl);
            if let Some(rec) = self.store.downloads.iter_mut().find(|d| d.id == dl) {
                if rec.state == "in_progress" || rec.state == "paused" {
                    rec.state = "interrupted".into();
                    rec.finished_at = Some(store::now_ms());
                    rec.interrupt_reason = Some("Tab was closed".into());
                }
            }
        }
        if !ids.is_empty() {
            self.store.save_downloads();
        }

        if self.html_fullscreen.as_deref() == Some(id) {
            self.exit_html_fullscreen(true);
        }
        let was_active = self.active == id;
        if let Some(view) = self.views.remove(id) {
            if let Some(session) = &view.find {
                engine::find_stop(session);
            }
            let _ = view.webview.set_visible(false);
            drop(view);
        }
        self.tabs.remove(idx);
        if was_active {
            let new_idx = idx.min(self.tabs.len().saturating_sub(1));
            if let Some(tab) = self.tabs.get(new_idx) {
                let new_id = tab.id.clone();
                self.active = String::new();
                let was_overlay = self.overlay_open;
                if was_overlay {
                    self.overlay_open = false;
                    self.send_chrome_event("overlay-closed", json!({}));
                }
                self.activate_tab(&new_id, true);
            }
        } else {
            self.push_state();
        }
    }

    fn close_other_tabs(&mut self, keep: &str) {
        let ids: Vec<String> = self.tabs.iter().filter(|t| t.id != keep).map(|t| t.id.clone()).collect();
        for id in ids {
            if self.tabs.len() <= 1 {
                break;
            }
            self.close_tab(&id);
        }
    }

    fn close_tabs_to_right(&mut self, id: &str) {
        let Some(idx) = self.tabs.iter().position(|t| t.id == id) else {
            return;
        };
        let ids: Vec<String> = self.tabs[idx + 1..].iter().map(|t| t.id.clone()).collect();
        for tid in ids {
            self.close_tab(&tid);
        }
    }

    fn reopen_closed(&mut self) {
        if let Some((url, is_private)) = self.closed_tabs.pop() {
            self.close_overlay();
            let private = is_private && self.engine.private_env.is_some();
            let _ = self.create_tab(&url, private, true, None, false);
            self.focus_active();
        }
    }

    fn open_in_new_tab(&mut self, url: &str, private: bool, background: bool) -> Option<String> {
        let n = search::normalize_url(url);
        let target = if search::is_newtab_url(&n) {
            search::NEWTAB_URL.to_string()
        } else if search::is_web_url(&n) {
            n
        } else {
            self.toast("Kiwi blocked an unsupported address.", "warn");
            return None;
        };
        let private = private && (self.engine.private_env.is_some() || true);
        let activate = !background;
        let id = self.create_tab(&target, private, activate, None, false)?;
        if activate {
            self.focus_active();
        }
        Some(id)
    }

    fn navigate_tab_to(&mut self, tab_id: &str, url: &str, focus: bool) {
        let url = search::normalize_url(url);
        let is_newtab = search::is_newtab_url(&url);
        if !is_newtab && !search::is_web_url(&url) {
            return;
        }
        let theme = self.theme_for_webview();
        let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let was_asleep = tab.asleep;
        if was_asleep {
            tab.asleep = false;
        }
        tab.error = None;
        tab.showing_error = false;
        tab.crashed = false;
        tab.loading = true;
        tab.last_active = store::now_ms();
        if is_newtab {
            tab.url = search::NEWTAB_URL.to_string();
            tab.title = "New tab".into();
            tab.favicon = None;
            tab.can_go_back = false;
            tab.can_go_forward = false;
            tab.find.open = false;
            tab.find.query.clear();
            tab.find.matches = 0;
            tab.find.active = 0;
        } else {
            let target = if is_newtab { search::NEWTAB_URL.to_string() } else { url.clone() };
            if search::host_of(&target) != search::host_of(&tab.url) {
                tab.favicon = None;
            }
            tab.url = target.clone();
            if tab.title.is_empty() {
                tab.title = search::host_of(&target);
            }
        }
        let target = if is_newtab { search::NEWTAB_URL.to_string() } else { url };
        let internal = search::is_internal_url(&target);
        if was_asleep {
            if let Some(view) = self.views.get(tab_id) {
                engine::webview_resume(&view.webview);
                engine::webview_set_memory_low(&view.webview, false);
            }
        }
        if let Some(view) = self.views.get(tab_id) {
            tab.pending_nav = Some(PendingNav {
                url: target.clone(),
                since: store::now_ms(),
                nav_id: None,
                attempts: 0,
            });
            engine::webview_navigate(&view.webview, &target);
            engine::apply_webview_bg(&view.webview, &target, self.resolved_theme == "dark");
            if internal {
                let _ = view.webview.set_theme(theme);
            }
        }
        if focus && tab_id == self.active && !self.overlay_open {
            self.focus_active();
        }
        self.push_state();
    }

    fn navigate_active(&mut self, input: &str, new_tab: bool) {
        let text = input.trim();
        if text.is_empty() {
            return;
        }
        if let Some(ext) = search::external_protocol(text) {
            self.launch_external(&ext);
            return;
        }
        let provider = self.store.settings.search_provider.clone();
        let https_first = self.store.settings.https_first;
        let target = match search::resolve_input(text, &provider, https_first) {
            Resolved::Url(u) => u,
            Resolved::Search { url, .. } => url,
        };
        if new_tab {
            let private = self.active_tab().map(|t| t.is_private).unwrap_or(false);
            self.open_in_new_tab(&target, private, false);
        } else {
            let id = self.active.clone();
            self.navigate_tab_to(&id, &target, true);
        }
    }

    fn launch_external(&mut self, url: &str) {
        if win::open_external(url) {
            self.toast("Opened link in your default app.", "info");
        } else {
            self.toast("No app is registered to open that link.", "warn");
        }
    }

    fn active_tab(&self) -> Option<&Tab> {
        self.tabs.iter().find(|t| t.id == self.active)
    }

    fn active_tab_mut(&mut self) -> Option<&mut Tab> {
        let id = self.active.clone();
        self.tabs.iter_mut().find(|t| t.id == id)
    }

    fn go_home(&mut self) {
        let target = search::homepage_target(
            &self.store.settings.homepage,
            &self.store.settings.search_provider,
            self.store.settings.https_first,
        );
        let id = self.active.clone();
        self.navigate_tab_to(&id, &target, true);
    }

    fn reload_active(&mut self, hard: bool) {
        let id = self.active.clone();
        let Some(tab) = self.tabs.iter().find(|t| t.id == id) else {
            return;
        };
        let url = tab.url.clone();
        let needs_navigate = tab.crashed || tab.error.is_some();
        let wv_url = self.views.get(&id).map(|v| engine::webview_source(&v.webview)).unwrap_or_default();
        let on_error_page = wv_url == engine::ERROR_URL;
        if needs_navigate || on_error_page {
            let target = if search::is_web_url(&url) || search::is_newtab_url(&url) {
                url
            } else {
                search::NEWTAB_URL.to_string()
            };
            self.navigate_tab_to(&id, &target, true);
            return;
        }
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
            tab.loading = true;
            tab.asleep = false;
            tab.pending_nav = None;
            tab.last_active = store::now_ms();
        }
        if let Some(view) = self.views.get(&id) {
            if hard {
                engine::webview_hard_reload(&view.webview);
            } else {
                engine::webview_reload(&view.webview);
            }
            engine::webview_resume(&view.webview);
        }
        self.push_state();
    }

    fn zoom_active(&mut self, delta: i32) {
        let Some(tab) = self.active_tab_mut() else {
            return;
        };
        let new_zoom = if delta == 0 {
            1.0
        } else {
            ((tab.zoom + 0.1 * delta as f64) * 100.0).round() / 100.0
        };
        let new_zoom = (new_zoom.clamp(0.3, 3.0) * 100.0).round() / 100.0;
        if (new_zoom - tab.zoom).abs() < 0.001 {
            return;
        }
        tab.zoom = new_zoom;
        let id = self.active.clone();
        if let Some(view) = self.views.get(&id) {
            engine::webview_set_zoom(&view.webview, new_zoom);
        }
        let pct = (new_zoom * 100.0).round() as i32;
        self.toast(&format!("Zoom: {pct}%"), "info");
        self.push_state();
    }

    fn toggle_bookmarks_bar(&mut self) {
        self.store.settings.show_bookmarks_bar = !self.store.settings.show_bookmarks_bar;
        self.store.save_settings();
        self.push_state();
    }

    fn toggle_bookmark_active(&mut self) {
        let Some(tab) = self.active_tab().cloned() else {
            return;
        };
        if !search::is_web_url(&tab.url) {
            self.toast("Only web pages can be bookmarked.", "info");
            return;
        }
        if let Some(existing) = self.store.bookmark_for_url(&tab.url) {
            let id = existing.id.clone();
            self.store.remove_bookmark(&id);
            self.toast("Bookmark removed", "info");
        } else {
            let title = if tab.title.trim().is_empty() { search::host_of(&tab.url) } else { tab.title.clone() };
            self.store.add_bookmark(title, tab.url.clone());
            self.toast("Bookmark added", "success");
        }
        self.push_state();
    }

    // ----------------------------------------------------------------------
    // Window-level events
    // ----------------------------------------------------------------------

    fn on_focus(&mut self, focused: bool) {
        if self.focused == focused {
            return;
        }
        self.focused = focused;
        if !focused {
            self.send_chrome_event("window-blur", json!({}));
        } else {
            self.send_chrome_event("window-focus", json!({}));
        }
    }

    fn request_exit(&mut self) {
        self.shutdown();
        self.exit = true;
    }

    fn shutdown(&mut self) {
        if self.shut_down {
            return;
        }
        self.shut_down = true;
        if self.store.settings.clear_cookies_on_exit {
            let manager = self.chrome.as_ref().and_then(engine::cookie_manager);
            if let Some(cm) = manager {
                unsafe {
                    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CookieManager;
                    let _ = ICoreWebView2CookieManager::DeleteAllCookies(&cm);
                }
                // Give the browser process a brief moment to flush the deletion.
                std::thread::sleep(Duration::from_millis(400));
            }
        }
        for req in self.pending_permissions.drain(..) {
            engine::resolve_permission(&req, false, false);
        }
        for tab in self.tabs.iter_mut() {
            if tab.find.open {
                if let Some(view) = self.views.get(&tab.id) {
                    if let Some(session) = &view.find {
                        engine::find_stop(session);
                    }
                }
            }
        }
        // Close all page webviews before the private profile folder is removed.
        self.views.clear();
        if self.fullscreen || self.html_fullscreen.is_some() {
            self.window.set_fullscreen(None);
        }
        // WebView2 may keep profile files locked briefly after webviews close.
        // Retry so private-session data does not linger on disk after exit.
        let private_dir = self.engine.private_dir.clone();
        let mut removed = false;
        for _ in 0..30 {
            match std::fs::remove_dir_all(&private_dir) {
                Ok(()) => {
                    removed = true;
                    break;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    removed = true;
                    break;
                }
                Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
        }
        if !removed {
            if let Err(e) = std::fs::remove_dir_all(&private_dir) {
                log::warn(&format!("Could not fully remove private session data: {}", e));
            }
        }
        log::info("Kiwi session ended");
    }

    // ----------------------------------------------------------------------
    // User events
    // ----------------------------------------------------------------------

    fn on_user_event(&mut self, ev: UserEvent) {
        match ev {
            UserEvent::Ipc { source, msg } => {
                if source == "chrome" {
                    self.handle_chrome_ipc(msg);
                } else {
                    self.handle_page_ipc(&source, msg);
                }
            }
            UserEvent::NavStarting { tab, url, user_initiated, navigation_id } => {
                self.on_nav_starting(&tab, &url, user_initiated, navigation_id)
            }
            UserEvent::NavCompleted { tab, url, success, status, http_status, navigation_id } => {
                self.on_nav_completed(&tab, &url, success, status, http_status, navigation_id)
            }
            UserEvent::SourceChanged { tab, url, can_back, can_forward } => {
                self.on_source_changed(&tab, &url, can_back, can_forward)
            }
            UserEvent::HistoryChanged { tab, url, can_back, can_forward } => {
                self.on_history_changed(&tab, &url, can_back, can_forward)
            }
            UserEvent::HistoryRefresh { tab } => self.refresh_history_flags(&tab),
            UserEvent::TitleChanged { tab, title, url } => self.on_title_changed(&tab, &title, &url),
            UserEvent::NewWindow { tab, url } => self.on_new_window(&tab, &url),
            UserEvent::OpenExternal { url, .. } => self.launch_external(&url),
            UserEvent::BlockedNav { url, .. } => {
                log::warn(&format!("Blocked navigation to unsupported scheme: {}", url.chars().take(40).collect::<String>()));
                self.toast("Kiwi blocked an unsafe address.", "warn");
            }
            UserEvent::FaviconReady { tab, data_url } => {
                if let (Some(data_url), Some(t)) = (data_url, self.tabs.iter_mut().find(|t| t.id == tab)) {
                    if !t.showing_error {
                        t.favicon = Some(data_url);
                        self.push_state();
                    }
                }
            }
            UserEvent::AudioChanged { tab, playing } => {
                if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab) {
                    if t.audible != playing {
                        t.audible = playing;
                        self.push_state();
                    }
                }
            }
            UserEvent::FullscreenChanged { tab, fullscreen } => {
                if tab != self.active {
                    return;
                }
                if fullscreen {
                    self.enter_html_fullscreen(&tab);
                } else if self.html_fullscreen.as_deref() == Some(tab.as_str()) {
                    self.exit_html_fullscreen(true);
                }
            }
            UserEvent::Crashed { tab } => {
                if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab) {
                    t.crashed = true;
                    t.loading = false;
                    t.asleep = false;
                    self.push_state();
                }
            }
            UserEvent::PermissionRequest { req } => {
                if !self.tabs.iter().any(|t| t.id == req.tab) {
                    engine::resolve_permission(&req, false, false);
                    return;
                }
                self.pending_permissions.push(req);
                self.push_state();
            }
            UserEvent::DeferredNavFailed { tab, token } => self.on_deferred_nav_failed(&tab, token),
            UserEvent::DownloadPoll { id, attempt } => {
                let Some(op) = self.download_ops.get(&id).cloned() else {
                    return;
                };
                let (received, total, state, can_resume, reason) = engine::download_snapshot(&op);
                self.on_download_progress(id, received, total, state, can_resume, reason);
                let paused = self
                    .store
                    .downloads
                    .iter()
                    .find(|d| d.id == id)
                    .map(|d| d.state == "paused")
                    .unwrap_or(false);
                if self.download_ops.contains_key(&id) && !paused && attempt < 200 {
                    self.schedule_download_poll(id, attempt.saturating_add(1));
                }
            }
            UserEvent::DownloadStart { mut rec, tab, op } => {
                let now = store::now_ms();
                if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab) {
                    let was_deferred = t.deferred_failure.take().is_some();
                    let nav_match = t.nav_snapshot.is_some()
                        && (nav_target_matches(&t.url, &rec.url) || nav_target_matches(&rec.url, &t.url));
                    t.download_echo = Some((t.nav_id, rec.url.clone(), now));
                    // A download click must leave the current page in place.
                    if was_deferred || nav_match {
                        restore_nav_snapshot(t);
                    }
                }
                let is_private = self.tabs.iter().find(|t| t.id == tab).map(|t| t.is_private).unwrap_or(false);
                rec.is_private = is_private;
                let dl_id = rec.id;
                self.download_ops.insert(rec.id, op);
                self.download_tabs.insert(rec.id, tab);
                self.store.upsert_download(rec);
                self.last_download_push = store::now_ms();
                self.push_state();
                self.schedule_download_poll(dl_id, 0);
            }
            UserEvent::DownloadProgress { id, received, total, state, can_resume, interrupt_reason } => {
                self.on_download_progress(id, received, total, state, can_resume, interrupt_reason);
            }
            UserEvent::FindUpdate { tab, matches, active } => {
                if tab == self.active {
                    if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab) {
                        if t.find.open {
                            t.find.matches = matches.max(0);
                            t.find.active = active.max(0);
                            self.push_state();
                        }
                    }
                }
            }
            UserEvent::SuspendCompleted { tab, success } => {
                if let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab) {
                    if success {
                        t.asleep = true;
                        log::info("A background tab was put to sleep");
                    }
                    self.push_state();
                }
            }
            UserEvent::CookiesListed { rid, cookies, error } => {
                if let Some(err) = error {
                    self.reply_err(Some(rid), &err);
                } else {
                    self.reply_ok(Some(rid), json!({"cookies": cookies}));
                }
            }
            UserEvent::PermissionsListed { rid, list, error } => {
                if let Some(err) = error {
                    self.reply_err(Some(rid), &err);
                } else {
                    self.reply_ok(Some(rid), json!({"permissions": list}));
                }
            }
            UserEvent::PermissionReset { rid, ok, error } => {
                if ok {
                    self.reply_ok(Some(rid), json!({}));
                } else {
                    self.reply_err(Some(rid), error.as_deref().unwrap_or("Could not update the permission"));
                }
            }
            UserEvent::ClearDone { rid, ok, error } => {
                if ok {
                    self.reply_ok(Some(rid), json!({}));
                } else {
                    self.reply_err(Some(rid), error.as_deref().unwrap_or("Could not clear browsing data"));
                }
            }
            UserEvent::ExtensionsListed { rid, extensions, error } => {
                if let Some(err) = error {
                    self.reply_err(Some(rid), &err);
                } else {
                    self.reply_ok(Some(rid), json!({"extensions": extensions}));
                }
            }
            UserEvent::ExtensionActionDone { rid, error } => {
                if let Some(err) = error {
                    self.reply_err(Some(rid), &err);
                } else {
                    self.reply_ok(Some(rid), json!({}));
                }
            }
            UserEvent::Toast { message, kind } => self.toast(&message, &kind),
            UserEvent::Tick => self.on_tick(),
        }
    }

    // ----------------------------------------------------------------------
    // Navigation events
    // ----------------------------------------------------------------------

    fn on_nav_starting(&mut self, tab_id: &str, url: &str, user_initiated: bool, navigation_id: u64) {
        let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let _ = user_initiated;
        let mut reassert: Option<String> = None;
        if let Some(p) = tab.pending_nav.clone() {
            if tab.pending_expired() {
                tab.pending_nav = None;
            } else if navigation_id != 0 && p.nav_id == Some(navigation_id) {
                // Redirect / continuation of the navigation we requested.
            } else if p.nav_id.is_none() && nav_target_matches(&p.url, url) {
                if let Some(cur) = tab.pending_nav.as_mut() {
                    if navigation_id != 0 {
                        cur.nav_id = Some(navigation_id);
                    }
                }
            } else if p.attempts >= 6 {
                // Give up overriding after repeated rogue attempts.
                tab.pending_nav = None;
            } else {
                // A late redirect/script navigation from the page we are
                // leaving. Ignore it and re-issue the requested navigation so
                // the rogue one cannot replace it.
                if let Some(cur) = tab.pending_nav.as_mut() {
                    cur.nav_id = None;
                    cur.attempts += 1;
                }
                reassert = Some(p.url.clone());
            }
        }
        if let Some(target) = reassert {
            if let Some(view) = self.views.get(tab_id) {
                engine::webview_navigate(&view.webview, &target);
            }
            return;
        }
        let continuation = navigation_id != 0 && tab.nav_id == navigation_id;
        if navigation_id != 0 {
            tab.nav_id = navigation_id;
        }
        if url == engine::ERROR_URL {
            tab.showing_error = true;
            tab.loading = true;
            return;
        }
        if !continuation && (search::is_newtab_url(url) || search::is_web_url(url)) {
            tab.deferred_failure = None;
            tab.download_echo = None;
            if !tab.loading || tab.nav_snapshot.is_none() {
                tab.nav_snapshot = Some(NavSnapshot {
                    url: tab.url.clone(),
                    title: tab.title.clone(),
                    favicon: tab.favicon.clone(),
                    can_go_back: tab.can_go_back,
                    can_go_forward: tab.can_go_forward,
                });
            }
        }
        if tab.showing_error || tab.error.is_some() {
            tab.showing_error = false;
            tab.error = None;
        }
        if search::is_newtab_url(url) {
            tab.url = search::NEWTAB_URL.to_string();
            tab.title = "New tab".into();
            tab.favicon = None;
            tab.loading = true;
            tab.crashed = false;
        } else if search::is_web_url(url) {
            let old_host = search::host_of(&tab.url);
            let new_host = search::host_of(url);
            if old_host != new_host {
                tab.favicon = None;
            }
            tab.url = url.to_string();
            tab.loading = true;
            tab.crashed = false;
            tab.asleep = false;
        } else {
            return;
        }
        self.push_state();
    }

    fn on_nav_completed(&mut self, tab_id: &str, url: &str, success: bool, status: i32, http_status: i32, navigation_id: u64) {
        let _ = http_status;
        let Some(idx) = self.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        // A requested navigation owns the tab until it starts and commits.
        if let Some(p) = self.tabs[idx].pending_nav.clone() {
            if self.tabs[idx].pending_expired() {
                self.tabs[idx].pending_nav = None;
            } else if navigation_id != 0 && p.nav_id == Some(navigation_id) {
                self.tabs[idx].pending_nav = None;
            } else if p.nav_id.is_none() && nav_target_matches(&p.url, url) {
                self.tabs[idx].pending_nav = None;
            } else {
                return;
            }
        }
        // Ignore completions belonging to an older navigation (e.g. a failed
        // redirect from the previous page arriving after Home was pressed).
        if self.tabs[idx].nav_id != 0 && navigation_id != 0 && self.tabs[idx].nav_id != navigation_id {
            return;
        }
        if navigation_id != 0 {
            self.tabs[idx].nav_id = navigation_id;
        }
        // Completion of our embedded error page.
        if url == engine::ERROR_URL {
            if self.tabs[idx].showing_error {
                self.tabs[idx].loading = false;
            }
            self.push_state();
            return;
        }
        if self.tabs[idx].showing_error {
            return;
        }
        if !success {
            let current_url = self.tabs[idx].url.clone();
            if status == 14 {
                // Cancelled: user pressed stop, a new navigation started, or it became a download.
                {
                    let t = &mut self.tabs[idx];
                    t.deferred_failure = None;
                    t.download_echo = None;
                    t.nav_snapshot = None;
                }
                if current_url == url && self.tabs[idx].loading {
                    self.tabs[idx].loading = false;
                    self.push_state();
                }
                return;
            }
            if url.is_empty() || url == "about:blank" || search::is_internal_url(url) {
                let t = &mut self.tabs[idx];
                t.loading = false;
                t.nav_snapshot = None;
                self.push_state();
                return;
            }
            // Prefer the tab's logical URL when the failed navigation is the current one.
            let failed_url = if search::is_web_url(&current_url) && !current_url.is_empty() {
                current_url
            } else if search::is_web_url(url) {
                url.to_string()
            } else {
                self.tabs[idx].loading = false;
                self.push_state();
                return;
            };
            // Clicking a download link aborts the navigation just before
            // WebView2 raises DownloadStarting. Give that event a moment; if it
            // arrives the old page is restored, otherwise show the error page.
            if status == 9 {
                let now = store::now_ms();
                let echo_match = self.tabs[idx]
                    .download_echo
                    .as_ref()
                    .map(|(nid, eurl, at)| {
                        now.saturating_sub(*at) < 5000
                            && ((*nid != 0 && *nid == navigation_id)
                                || nav_target_matches(eurl, &failed_url)
                                || nav_target_matches(eurl, &url))
                    })
                    .unwrap_or(false);
                if echo_match {
                    let t = &mut self.tabs[idx];
                    t.download_echo = None;
                    t.deferred_failure = None;
                    if t.nav_snapshot.is_some() {
                        restore_nav_snapshot(t);
                    } else {
                        t.loading = false;
                    }
                    self.push_state();
                    return;
                }
                let token = self.nav_failure_seq;
                self.nav_failure_seq = self.nav_failure_seq.wrapping_add(1);
                {
                    let t = &mut self.tabs[idx];
                    t.deferred_failure = Some(DeferredFailure { token, failed_url, status });
                    t.loading = false;
                }
                self.push_state();
                let proxy = SendProxy(self.proxy.clone());
                let tab = tab_id.to_string();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(800));
                    proxy.send(UserEvent::DeferredNavFailed { tab, token });
                });
                return;
            }
            self.show_nav_error(tab_id, failed_url, status);
            return;
        }

        // Successful navigation.
        let mut record: Option<(String, String)> = None;
        {
            let t = &mut self.tabs[idx];
            t.loading = false;
            t.error = None;
            t.showing_error = false;
            t.crashed = false;
            t.nav_snapshot = None;
            t.deferred_failure = None;
            t.download_echo = None;
            if search::is_newtab_url(url) || search::is_newtab_url(&t.url) {
                t.url = search::NEWTAB_URL.to_string();
                t.title = "New tab".into();
                t.favicon = None;
            } else if search::is_web_url(url) {
                t.url = url.to_string();
                if t.title.trim().is_empty() {
                    t.title = search::host_of(url);
                }
                if !t.is_private && self.store.settings.save_history {
                    record = Some((url.to_string(), t.title.clone()));
                }
            }
        }
        if let Some((url, title)) = record {
            self.store.record_visit(&url, &title);
        }
        // History is committed by now; make sure the back/forward flags reflect it.
        if let Some((can_back, can_forward)) = self
            .views
            .get(tab_id)
            .map(|v| engine::webview_history_flags(&v.webview))
        {
            let t = &mut self.tabs[idx];
            t.can_go_back = can_back;
            t.can_go_forward = can_forward;
        }
        self.push_state();
    }

    fn on_deferred_nav_failed(&mut self, tab_id: &str, token: u64) {
        let Some(idx) = self.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        let Some(df) = self.tabs[idx].deferred_failure.clone() else {
            return;
        };
        if df.token != token {
            return;
        }
        self.tabs[idx].deferred_failure = None;
        self.show_nav_error(tab_id, df.failed_url, df.status);
    }

    fn show_nav_error(&mut self, tab_id: &str, failed_url: String, status: i32) {
        let Some(idx) = self.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        let host = search::host_of(&failed_url);
        let err = PageError {
            url: failed_url.clone(),
            title: if host.is_empty() || host == "page" {
                "Problem loading page".into()
            } else {
                host
            },
            message: error_text_for_status(status).to_string(),
            code: status,
        };
        {
            let t = &mut self.tabs[idx];
            t.url = failed_url;
            t.loading = false;
            t.error = Some(err);
            t.showing_error = true;
            t.title = t.error.as_ref().map(|e| e.title.clone()).unwrap_or_default();
            t.crashed = false;
            t.asleep = false;
            t.nav_snapshot = None;
            t.deferred_failure = None;
            t.download_echo = None;
        }
        let theme = self.theme_for_webview();
        let dark = self.resolved_theme == "dark";
        if let Some(view) = self.views.get(tab_id) {
            let _ = view.webview.set_theme(theme);
            engine::apply_webview_bg(&view.webview, engine::ERROR_URL, dark);
            engine::webview_navigate(&view.webview, engine::ERROR_URL);
        }
        self.push_state();
    }

    fn refresh_history_flags(&mut self, tab_id: &str) {
        let Some((can_back, can_forward)) = self
            .views
            .get(tab_id)
            .map(|v| engine::webview_history_flags(&v.webview))
        else {
            return;
        };
        let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        let changed = t.can_go_back != can_back || t.can_go_forward != can_forward;
        if changed {
            t.can_go_back = can_back;
            t.can_go_forward = can_forward;
        }
        if changed {
            self.push_state();
        }
    }

    fn on_source_changed(&mut self, tab_id: &str, url: &str, can_back: bool, can_forward: bool) {
        let Some(t) = self.tabs.iter_mut().find(|t| t.id == tab_id) else {
            return;
        };
        if t.pending_blocks(url) {
            return;
        }
        if t.pending_nav.is_some() {
            // Our requested navigation committed; stop guarding redirects.
            t.pending_nav = None;
        }
        let mut changed = false;
        if t.can_go_back != can_back || t.can_go_forward != can_forward {
            t.can_go_back = can_back;
            t.can_go_forward = can_forward;
            changed = true;
        }
        if !t.showing_error && url != engine::ERROR_URL {
            if search::is_newtab_url(url) {
                if t.url != search::NEWTAB_URL {
                    t.url = search::NEWTAB_URL.to_string();
                    changed = true;
                }
            } else if search::is_web_url(url) && t.url != url {
                if search::host_of(&t.url) != search::host_of(url) {
                    t.favicon = None;
                }
                t.url = url.to_string();
                changed = true;
            }
        }
        if changed {
            self.push_state();
        }
    }

    fn on_history_changed(&mut self, tab_id: &str, url: &str, can_back: bool, can_forward: bool) {
        self.on_source_changed(tab_id, url, can_back, can_forward);
    }

    fn on_title_changed(&mut self, tab_id: &str, title: &str, url: &str) {
        let Some(idx) = self.tabs.iter().position(|t| t.id == tab_id) else {
            return;
        };
        if self.tabs[idx].pending_blocks(url) {
            return;
        }
        if self.tabs[idx].showing_error || url == engine::ERROR_URL {
            return;
        }
        let clean: String = title.trim().chars().take(200).collect();
        if clean.is_empty() {
            return;
        }
        let is_private = self.tabs[idx].is_private;
        let tab_url = self.tabs[idx].url.clone();
        let changed = self.tabs[idx].title != clean;
        self.tabs[idx].title = clean.clone();
        if !is_private && self.store.settings.save_history {
            let update_url = if search::is_web_url(url) { url } else { tab_url.as_str() };
            self.store.update_recent_title(update_url, &clean);
        }
        if changed {
            self.push_state();
        }
    }

    fn on_new_window(&mut self, source_tab: &str, url: &str) {
        let n = search::normalize_url(url);
        if let Some(ext) = search::external_protocol(&n) {
            self.launch_external(&ext);
            return;
        }
        if !search::is_web_url(&n) && !search::is_newtab_url(&n) && n != "about:blank" {
            return;
        }
        let private = self
            .tabs
            .iter()
            .find(|t| t.id == source_tab)
            .map(|t| t.is_private)
            .unwrap_or(false);
        self.close_overlay();
        let target = if n == "about:blank" { search::NEWTAB_URL.to_string() } else { n };
        let _ = self.create_tab(&target, private, true, None, false);
        self.focus_active();
    }

    // ----------------------------------------------------------------------
    // Download updates
    // ----------------------------------------------------------------------

    fn schedule_download_poll(&self, id: u64, attempt: u8) {
        let proxy = SendProxy(self.proxy.clone());
        let delay = if attempt == 0 { 250 } else if attempt <= 8 { 350 } else { 1000 };
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(delay));
            proxy.send(UserEvent::DownloadPoll { id, attempt });
        });
    }

    fn on_download_progress(&mut self, id: u64, received: u64, total: u64, state: i32, can_resume: bool, interrupt_reason: i32) {
        let now = store::now_ms();
        let mut became_final = false;
        let mut cancelled = false;
        let mut completed_danger = false;
        {
            let Some(rec) = self.store.downloads.iter_mut().find(|d| d.id == id) else {
                return;
            };
            match state {
                2 => {
                    // Completed
                    rec.received = if received > 0 { received } else { rec.total.max(total) };
                    if total > 0 {
                        rec.total = total;
                    }
                    if rec.state != "completed" {
                        rec.state = "completed".into();
                        rec.finished_at = Some(now);
                        rec.can_resume = false;
                        rec.interrupt_reason = None;
                        became_final = true;
                        completed_danger = rec.danger;
                    }
                }
                1 => {
                    // Interrupted
                    rec.received = received;
                    if total > 0 {
                        rec.total = total;
                    }
                    if rec.state == "paused" && interrupt_reason != 40 {
                        // WebView2 reports a user-paused download as interrupted;
                        // keep it paused until the user resumes or cancels it.
                        rec.can_resume = true;
                        rec.interrupt_reason = None;
                        rec.finished_at = None;
                    } else if rec.state != "completed" {
                        if interrupt_reason == 40 {
                            rec.state = "cancelled".into();
                            cancelled = true;
                        } else {
                            rec.state = "interrupted".into();
                            rec.interrupt_reason = Some(engine::interrupt_reason_text(interrupt_reason).to_string());
                        }
                        rec.finished_at = Some(now);
                        rec.can_resume = can_resume && !cancelled;
                        if rec.interrupt_reason.is_none() && !cancelled {
                            rec.interrupt_reason = Some(engine::interrupt_reason_text(interrupt_reason).to_string());
                        }
                        became_final = true;
                    }
                }
                _ => {
                    // In progress
                    rec.received = received;
                    if total > 0 {
                        rec.total = total;
                    }
                    rec.can_resume = can_resume;
                    if rec.state != "paused" && rec.state != "in_progress" {
                        rec.state = "in_progress".into();
                    }
                }
            }
        }
        // WebView2 can leave a fully received download in the "in progress"
        // state forever (observed with executable downloads started from a
        // link click). Once every byte is on disk and has stayed complete for
        // a short grace period, finalize the download ourselves.
        if !became_final && state == 0 {
            let info = self
                .store
                .downloads
                .iter()
                .find(|d| d.id == id)
                .map(|d| (d.state.clone(), d.path.clone(), d.received));
            let mut complete = false;
            if let Some((ref d_state, ref d_path, d_received)) = info {
                if d_state == "in_progress" && total > 0 && received.max(d_received) >= total {
                    let on_disk = std::fs::metadata(d_path).map(|m| m.len() >= total).unwrap_or(false);
                    if on_disk {
                        let since = *self.download_full_since.entry(id).or_insert(now);
                        if now.saturating_sub(since) >= 600 {
                            complete = true;
                        }
                    } else {
                        self.download_full_since.remove(&id);
                    }
                } else {
                    self.download_full_since.remove(&id);
                }
            }
            if complete {
                self.download_full_since.remove(&id);
                if let Some(rec) = self.store.downloads.iter_mut().find(|d| d.id == id) {
                    if rec.state == "in_progress" {
                        rec.received = rec.received.max(received);
                        rec.total = total;
                        rec.state = "completed".into();
                        rec.finished_at = Some(now);
                        rec.can_resume = false;
                        rec.interrupt_reason = None;
                        completed_danger = rec.danger;
                        became_final = true;
                    }
                }
            }
        }
        if became_final {
            self.download_full_since.remove(&id);
            let path = self.store.downloads.iter().find(|d| d.id == id).map(|d| d.path.clone()).unwrap_or_default();
            self.download_ops.remove(&id);
            self.download_tabs.remove(&id);
            if cancelled && !path.is_empty() {
                let _ = std::fs::remove_file(&path);
            }
            self.store.save_downloads();
            self.last_download_push = now;
            self.last_download_save = now;
            self.push_state();
            if completed_danger {
                self.toast("Download finished — this type of file can run code. Open it only if you trust the source.", "warn");
            }
            return;
        }
        if now - self.last_download_save > 2000 {
            self.last_download_save = now;
            self.store.save_downloads();
        }
        if now - self.last_download_push > 250 {
            self.last_download_push = now;
            self.push_state();
        }
    }

    // ----------------------------------------------------------------------
    // Sleeping tabs
    // ----------------------------------------------------------------------

    fn on_tick(&mut self) {
        let minutes = self.store.settings.sleep_minutes;
        if minutes == 0 {
            return;
        }
        let now = store::now_ms();
        let threshold = minutes as i64 * 60_000;
        let active = self.active.clone();
        let mut to_suspend: Vec<String> = Vec::new();
        for tab in self.tabs.iter() {
            if tab.id == active || tab.asleep || tab.is_private || tab.audible || tab.loading || tab.crashed {
                continue;
            }
            if tab.find.open {
                continue;
            }
            if now - tab.last_active >= threshold {
                to_suspend.push(tab.id.clone());
            }
        }
        for id in to_suspend {
            let proxy = self.proxy.clone();
            if let Some(view) = self.views.get(&id) {
                let _ = view.webview.set_visible(false);
                engine::webview_suspend(&view.webview, proxy, &id);
                log::info("Suspending idle background tab");
            }
        }
        // Also keep private sessions tidy on tick.
        if let Some(chrome) = &self.chrome {
            let _ = chrome;
        }
    }

    // ----------------------------------------------------------------------
    // Page IPC (bridge + internal pages)
    // ----------------------------------------------------------------------

    fn handle_page_ipc(&mut self, tab_id: &str, msg: Value) {
        let Some(cmd) = msg.get("cmd").and_then(|c| c.as_str()) else {
            return;
        };
        match cmd {
            "page-shortcut" => {
                let key = msg.get("key").and_then(|k| k.as_str()).unwrap_or("");
                let ctrl = msg.get("ctrl").and_then(|v| v.as_bool()).unwrap_or(false);
                let alt = msg.get("alt").and_then(|v| v.as_bool()).unwrap_or(false);
                let shift = msg.get("shift").and_then(|v| v.as_bool()).unwrap_or(false);
                self.handle_shortcut(key, ctrl, alt, shift);
            }
            "page-context" => {
                let Some(_tab) = self.tabs.iter().find(|t| t.id == tab_id) else {
                    return;
                };
                let screen_based = msg.get("screenBased").and_then(|v| v.as_bool()).unwrap_or(false);
                let (x, y) = if screen_based {
                    (
                        msg.get("sx").and_then(|v| v.as_f64()).unwrap_or(100.0),
                        msg.get("sy").and_then(|v| v.as_f64()).unwrap_or(100.0),
                    )
                } else {
                    (
                        msg.get("x").and_then(|v| v.as_f64()).unwrap_or(100.0),
                        msg.get("y").and_then(|v| v.as_f64()).unwrap_or(100.0) + self.chrome_height,
                    )
                };
                let payload = json!({
                    "x": x, "y": y,
                    "tabId": tab_id,
                    "linkUrl": msg.get("linkUrl").and_then(|v| v.as_str()).unwrap_or(""),
                    "linkText": msg.get("linkText").and_then(|v| v.as_str()).unwrap_or(""),
                    "imageUrl": msg.get("imageUrl").and_then(|v| v.as_str()).unwrap_or(""),
                    "selectionText": msg.get("selectionText").and_then(|v| v.as_str()).unwrap_or(""),
                    "editable": msg.get("editable").and_then(|v| v.as_bool()).unwrap_or(false),
                    "pageUrl": msg.get("pageUrl").and_then(|v| v.as_str()).unwrap_or(""),
                });
                self.send_chrome_event("contextmenu", payload);
            }
            "page-resize" => {
                let dir = msg.get("dir").and_then(|d| d.as_str()).unwrap_or("");
                self.drag_resize(dir);
            }
            "internal:ready" => {
                self.handle_internal_ready(tab_id);
            }
            "internal:navigate" => {
                let input = msg.get("input").and_then(|v| v.as_str()).unwrap_or("");
                let target = search::resolve_input(
                    input,
                    &self.store.settings.search_provider,
                    self.store.settings.https_first,
                );
                let url = match target {
                    Resolved::Url(u) => u,
                    Resolved::Search { url, .. } => url,
                };
                let id = tab_id.to_string();
                self.navigate_tab_to(&id, &url, true);
            }
            "internal:open_settings" => {
                self.set_overlay(true, true);
                self.send_chrome_event("open-settings", json!({"section": "appearance"}));
            }
            "internal:retry" => {
                let Some(tab) = self.tabs.iter().find(|t| t.id == tab_id) else {
                    return;
                };
                let target = tab.error.as_ref().map(|e| e.url.clone()).unwrap_or_else(|| tab.url.clone());
                let target = if search::is_web_url(&target) || search::is_newtab_url(&target) {
                    target
                } else {
                    search::NEWTAB_URL.to_string()
                };
                let id = tab_id.to_string();
                self.navigate_tab_to(&id, &target, true);
            }
            "internal:home" => {
                let id = tab_id.to_string();
                self.navigate_tab_to(&id, search::NEWTAB_URL, true);
            }
            "internal:open_url" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let target = search::navigation_allowed(url);
                if let Some(target) = target {
                    let id = tab_id.to_string();
                    self.navigate_tab_to(&id, &target, true);
                }
            }
            _ => {
                // Privileged commands from web content are rejected.
                log::warn(&format!("Rejected page IPC command '{}'", cmd.chars().take(40).collect::<String>()));
            }
        }
    }

    fn handle_internal_ready(&mut self, tab_id: &str) {
        let Some(tab) = self.tabs.iter().find(|t| t.id == tab_id).cloned() else {
            return;
        };
        let theme = self.theme_for_webview();
        let Some(view) = self.views.get(tab_id) else {
            return;
        };
        if search::is_newtab_url(&tab.url) && tab.error.is_none() {
            let _ = view.webview.set_theme(theme);
            let cfg = self.newtab_config(&tab);
            let js = format!("window.__kiwiStart && window.__kiwiStart.init({});", cfg);
            let _ = view.webview.evaluate_script(&js);
            if !self.first_page_ready_logged {
                self.first_page_ready_logged = true;
                log::info(&format!("Startup: new tab page ready ({} ms)", self.started.elapsed().as_millis()));
            }
        } else if let Some(err) = &tab.error {
            let _ = view.webview.set_theme(theme);
            let cfg = json!({
                "url": err.url,
                "title": err.title,
                "message": err.message,
                "code": err.code,
                "theme": self.resolved_theme,
                "accent": self.store.settings.accent,
            });
            let js = format!("window.__kiwiError && window.__kiwiError.init({});", cfg);
            let _ = view.webview.evaluate_script(&js);
        }
    }

    // ----------------------------------------------------------------------
    // Chrome IPC
    // ----------------------------------------------------------------------

    fn handle_chrome_ipc(&mut self, msg: Value) {
        let Some(cmd) = msg.get("cmd").and_then(|c| c.as_str()).map(|s| s.to_string()) else {
            return;
        };
        let rid = msg.get("rid").and_then(|v| v.as_u64());
        match cmd.as_str() {
            "chrome:ready" => {
                let first = !self.chrome_ready;
                self.chrome_ready = true;
                if first {
                    log::info(&format!("Startup: chrome UI ready ({} ms)", self.started.elapsed().as_millis()));
                }
                self.refresh_theme();
                self.push_state();
                // Tell the new-tab pages about the current configuration.
                let ids: Vec<String> = self
                    .tabs
                    .iter()
                    .filter(|t| search::is_newtab_url(&t.url) && t.error.is_none())
                    .map(|t| t.id.clone())
                    .collect();
                for id in ids {
                    self.handle_internal_ready(&id);
                }
            }
            "chrome:set_height" => {
                if let Some(h) = msg.get("height").and_then(|v| v.as_f64()) {
                    let h = h.clamp(30.0, 220.0);
                    if (h - self.chrome_height).abs() > 0.25 {
                        self.chrome_height = h;
                        if !self.overlay_open && !self.fullscreen && self.html_fullscreen.is_none() {
                            self.apply_layout();
                        }
                    }
                }
            }
            "overlay:set" => {
                let open = msg.get("open").and_then(|v| v.as_bool()).unwrap_or(false);
                self.set_overlay(open, false);
            }
            "window:focus_chrome" => {
                self.focus_chrome();
            }
            "window:minimize" => self.window.set_minimized(true),
            "window:toggle_maximize" => self.toggle_maximize(),
            "window:close" => self.request_exit(),
            "window:drag" => {
                let _ = self.window.drag_window();
            }
            "window:resize" => {
                let dir = msg.get("dir").and_then(|d| d.as_str()).unwrap_or("");
                self.drag_resize(dir);
            }
            "window:focus_page" => {
                if !self.overlay_open {
                    self.focus_active();
                }
            }
            "shortcut" => {
                let key = msg.get("key").and_then(|k| k.as_str()).unwrap_or("");
                let ctrl = msg.get("ctrl").and_then(|v| v.as_bool()).unwrap_or(false);
                let alt = msg.get("alt").and_then(|v| v.as_bool()).unwrap_or(false);
                let shift = msg.get("shift").and_then(|v| v.as_bool()).unwrap_or(false);
                self.handle_shortcut(key, ctrl, alt, shift);
            }
            "tab:new" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let private = msg.get("private").and_then(|v| v.as_bool()).unwrap_or(false);
                let background = msg.get("background").and_then(|v| v.as_bool()).unwrap_or(false);
                let focus_omnibox = msg.get("focusOmnibox").and_then(|v| v.as_bool()).unwrap_or(false);
                self.close_overlay();
                if !url.is_empty() {
                    let _ = self.open_in_new_tab(url, private, background);
                } else {
                    let _ = self.create_tab(search::NEWTAB_URL, private, !background, None, false);
                    if !background {
                        if focus_omnibox {
                            self.focus_omnibox();
                        } else {
                            self.focus_active();
                        }
                    }
                }
            }
            "tab:close" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    self.close_tab(id);
                }
            }
            "tab:activate" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let id = id.to_string();
                    self.close_overlay();
                    self.activate_tab(&id, true);
                }
            }
            "tab:reorder" => {
                if let (Some(id), Some(to)) = (msg.get("id").and_then(|v| v.as_str()), msg.get("toIndex").and_then(|v| v.as_u64())) {
                    if let Some(from) = self.tabs.iter().position(|t| t.id == id) {
                        let to = (to as usize).min(self.tabs.len().saturating_sub(1));
                        let tab = self.tabs.remove(from);
                        self.tabs.insert(to, tab);
                        self.push_state();
                    }
                }
            }
            "tab:duplicate" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    if let Some(tab) = self.tabs.iter().find(|t| t.id == id).cloned() {
                        let idx = self.tabs.iter().position(|t| t.id == id).map(|i| i + 1);
                        let target = if search::is_web_url(&tab.url) || search::is_newtab_url(&tab.url) {
                            tab.url.clone()
                        } else {
                            search::NEWTAB_URL.to_string()
                        };
                        self.close_overlay();
                        let _ = self.create_tab(&target, tab.is_private, true, idx, false);
                        self.focus_active();
                    }
                }
            }
            "tab:close_others" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let id = id.to_string();
                    self.close_other_tabs(&id);
                }
            }
            "tab:close_right" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let id = id.to_string();
                    self.close_tabs_to_right(&id);
                }
            }
            "tab:reopen" => self.reopen_closed(),
            "tab:reload" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    if id == self.active {
                        self.reload_active(false);
                    } else if let Some(tab) = self.tabs.iter().find(|t| t.id == id) {
                        let url = tab.url.clone();
                        let target = if search::is_web_url(&url) || search::is_newtab_url(&url) { url } else { search::NEWTAB_URL.to_string() };
                        self.navigate_tab_to(&id.to_string(), &target, false);
                    }
                }
            }
            "tab:toggle_mute" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let mut new_muted = false;
                    if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
                        tab.muted = !tab.muted;
                        new_muted = tab.muted;
                    }
                    if let Some(view) = self.views.get(id) {
                        engine::webview_set_muted(&view.webview, new_muted);
                    }
                    self.push_state();
                }
            }
            "nav:go" => {
                let input = msg.get("input").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let new_tab = msg.get("newTab").and_then(|v| v.as_bool()).unwrap_or(false);
                self.close_overlay();
                self.navigate_active(&input, new_tab);
            }
            "nav:open_url" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let new_tab = msg.get("newTab").and_then(|v| v.as_bool()).unwrap_or(false);
                let background = msg.get("background").and_then(|v| v.as_bool()).unwrap_or(false);
                self.close_overlay();
                if new_tab {
                    let private = msg.get("private").and_then(|v| v.as_bool()).unwrap_or_else(|| self.active_tab().map(|t| t.is_private).unwrap_or(false));
                    let _ = self.open_in_new_tab(&url, private, background);
                } else {
                    let id = self.active.clone();
                    self.navigate_tab_to(&id, &url, true);
                }
            }
            "nav:search" => {
                let query = msg.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let new_tab = msg.get("newTab").and_then(|v| v.as_bool()).unwrap_or(false);
                self.close_overlay();
                if !query.trim().is_empty() {
                    let url = search::search_url(&self.store.settings.search_provider, &query);
                    if new_tab {
                        let private = self.active_tab().map(|t| t.is_private).unwrap_or(false);
                        let _ = self.open_in_new_tab(&url, private, false);
                    } else {
                        let id = self.active.clone();
                        self.navigate_tab_to(&id, &url, true);
                    }
                }
            }
            "nav:back" => {
                self.close_overlay();
                let id = self.active.clone();
                if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
                    tab.pending_nav = None;
                }
                if let Some(view) = self.views.get(&id) {
                    engine::webview_go_back(&view.webview);
                }
            }
            "nav:forward" => {
                self.close_overlay();
                let id = self.active.clone();
                if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == id) {
                    tab.pending_nav = None;
                }
                if let Some(view) = self.views.get(&id) {
                    engine::webview_go_forward(&view.webview);
                }
            }
            "nav:reload" => {
                self.close_overlay();
                self.reload_active(false);
            }
            "nav:hard_reload" => {
                self.close_overlay();
                self.reload_active(true);
            }
            "nav:stop" => {
                let id = self.active.clone();
                if let Some(view) = self.views.get(&id) {
                    engine::webview_stop(&view.webview);
                }
                if let Some(tab) = self.active_tab_mut() {
                    tab.loading = false;
                    tab.pending_nav = None;
                }
                self.push_state();
            }
            "nav:home" => {
                self.close_overlay();
                self.go_home();
            }
            "nav:zoom" => {
                let delta = msg.get("delta").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                self.zoom_active(delta);
            }
            "nav:print" => {
                let id = self.active.clone();
                if let Some(view) = self.views.get(&id) {
                    if view.webview.print().is_err() {
                        self.toast("Printing isn't available for this page.", "warn");
                    }
                }
            }
            "nav:devtools" => {
                let id = self.active.clone();
                if let Some(view) = self.views.get(&id) {
                    let _ = engine::webview_open_devtools(&view.webview);
                }
            }
            "bookmarks:toggle" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let title = msg.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if !search::is_web_url(&url) {
                    self.toast("Only web pages can be bookmarked.", "info");
                } else if let Some(existing) = self.store.bookmark_for_url(&url) {
                    let id = existing.id.clone();
                    self.store.remove_bookmark(&id);
                    self.toast("Bookmark removed", "info");
                    self.push_state();
                } else {
                    let title = if title.trim().is_empty() { search::host_of(&url) } else { title };
                    self.store.add_bookmark(title, url);
                    self.toast("Bookmark added", "success");
                    self.push_state();
                }
            }
            "bookmarks:add" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let title = msg.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if search::is_web_url(&url) {
                    self.store.add_bookmark(title, url);
                    self.toast("Bookmark added", "success");
                    self.reply_ok(rid, json!({}));
                    self.push_state();
                } else {
                    self.reply_err(rid, "Enter a full web address such as https://example.com");
                }
            }
            "bookmarks:remove" => {
                let mut ok = false;
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let id = id.to_string();
                    ok = self.store.remove_bookmark(&id);
                    if ok {
                        self.toast("Bookmark removed", "info");
                        self.push_state();
                    }
                }
                if ok {
                    self.reply_ok(rid, json!({}));
                } else {
                    self.reply_err(rid, "Bookmark not found");
                }
            }
            "bookmarks:update" => {
                let mut ok = false;
                if let (Some(id), Some(title)) = (msg.get("id").and_then(|v| v.as_str()), msg.get("title").and_then(|v| v.as_str())) {
                    ok = self.store.update_bookmark(id, title);
                    if ok {
                        self.push_state();
                    }
                }
                if ok {
                    self.reply_ok(rid, json!({}));
                } else {
                    self.reply_err(rid, "The bookmark title cannot be empty");
                }
            }
            "bookmarks:open" => {
                let url = msg.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let new_tab = msg.get("newTab").and_then(|v| v.as_bool()).unwrap_or(false);
                let background = msg.get("background").and_then(|v| v.as_bool()).unwrap_or(false);
                self.close_overlay();
                if new_tab {
                    let private = self.active_tab().map(|t| t.is_private).unwrap_or(false);
                    let _ = self.open_in_new_tab(&url, private, background);
                } else {
                    let id = self.active.clone();
                    self.navigate_tab_to(&id, &url, true);
                }
            }
            "history:list" => {
                let query = msg.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let limit = msg.get("limit").and_then(|v| v.as_u64()).unwrap_or(300).min(1000) as usize;
                let entries = self.store.query_history(&query, limit);
                self.reply_ok(rid, json!({"entries": entries, "total": self.store.history.len()}));
            }
            "history:delete" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_str()) {
                    let id = id.to_string();
                    self.store.delete_history(&id);
                    self.reply_ok(rid, json!({}));
                }
            }
            "history:clear" => {
                self.store.clear_history();
                self.reply_ok(rid, json!({}));
                self.toast("Browsing history cleared", "success");
            }
            "settings:set" => self.handle_settings_set(&msg, rid),
            "cookies:list" => {
                if let Some(cm) = engine::cookie_manager(self.chrome()) {
                    engine::cookies_list(cm, self.proxy.clone(), rid.unwrap_or(0));
                } else {
                    self.reply_err(rid, "Cookies are not available in this WebView2 Runtime");
                }
            }
            "cookies:delete" => {
                let name = msg.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let domain = msg.get("domain").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let path = msg.get("path").and_then(|v| v.as_str()).unwrap_or("/").to_string();
                if let Some(cm) = engine::cookie_manager(self.chrome()) {
                    engine::cookies_delete(cm, self.proxy.clone(), rid.unwrap_or(0), name, domain, path);
                } else {
                    self.reply_err(rid, "Cookies are not available in this WebView2 Runtime");
                }
            }
            "cookies:clear_all" => {
                if let Some(cm) = engine::cookie_manager(self.chrome()) {
                    engine::cookies_clear_all(cm, self.proxy.clone(), rid.unwrap_or(0));
                } else {
                    self.reply_err(rid, "Cookies are not available in this WebView2 Runtime");
                }
            }
            "permissions:list" => {
                if let Some(profile) = engine::profile_of(self.chrome()) {
                    engine::permissions_list(profile, self.proxy.clone(), rid.unwrap_or(0));
                } else {
                    self.reply_err(rid, "Site permissions are not available in this WebView2 Runtime");
                }
            }
            "permissions:reset" => {
                let kind = msg.get("kind").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                let origin = msg.get("origin").and_then(|v| v.as_str()).unwrap_or("").to_string();
                if let Some(profile) = engine::profile_of(self.chrome()) {
                    engine::permission_set(profile, kind, &origin, "default", self.proxy.clone(), Some(rid.unwrap_or(0)));
                } else {
                    self.reply_err(rid, "Site permissions are not available in this WebView2 Runtime");
                }
            }
            "extensions:list" => {
                engine::extensions_list(self.chrome(), self.proxy.clone(), rid.unwrap_or(0));
            }
            "extensions:install" => {
                let path = msg.get("path").and_then(|v| v.as_str()).unwrap_or("").to_string();
                engine::extension_install(self.chrome(), path, self.proxy.clone(), rid.unwrap_or(0));
            }
            "extensions:set_enabled" => {
                let id = msg.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let enabled = msg.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
                engine::extension_set_enabled(self.chrome(), id, enabled, self.proxy.clone(), rid.unwrap_or(0));
            }
            "extensions:remove" => {
                let id = msg.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                engine::extension_remove(self.chrome(), id, self.proxy.clone(), rid.unwrap_or(0));
            }
            "permissions:respond" => {
                let id = msg.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                let decision = msg.get("decision").and_then(|v| v.as_str()).unwrap_or("deny");
                let remember = msg.get("remember").and_then(|v| v.as_bool()).unwrap_or(false);
                if let Some(pos) = self.pending_permissions.iter().position(|r| r.id == id) {
                    let req = self.pending_permissions.remove(pos);
                    engine::resolve_permission(&req, decision == "allow", remember);
                    self.push_state();
                }
            }
            "downloads:pause" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    if let Some(op) = self.download_ops.get(&id).cloned() {
                        if engine::download_pause(&op) {
                            if let Some(rec) = self.store.downloads.iter_mut().find(|d| d.id == id) {
                                if rec.state == "in_progress" {
                                    rec.state = "paused".into();
                                }
                            }
                            self.store.save_downloads();
                            self.push_state();
                        }
                    }
                }
            }
            "downloads:resume" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    if let Some(op) = self.download_ops.get(&id).cloned() {
                        if engine::download_resume(&op) {
                            if let Some(rec) = self.store.downloads.iter_mut().find(|d| d.id == id) {
                                if rec.state == "paused" {
                                    rec.state = "in_progress".into();
                                }
                            }
                            self.store.save_downloads();
                            self.push_state();
                        } else {
                            self.toast("This download can't be resumed right now.", "warn");
                        }
                    }
                }
            }
            "downloads:cancel" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    if let Some(op) = self.download_ops.get(&id).cloned() {
                        engine::download_cancel(&op);
                    }
                }
            }
            "downloads:open" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    let path = self.store.downloads.iter().find(|d| d.id == id).map(|d| d.path.clone());
                    if let Some(path) = path {
                        if !win::open_path(&path) {
                            self.toast("That file is no longer in your downloads folder.", "warn");
                        }
                    }
                }
            }
            "downloads:show" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    let path = self.store.downloads.iter().find(|d| d.id == id).map(|d| d.path.clone());
                    if let Some(path) = path {
                        if !win::show_in_folder(&path) {
                            self.toast("That file is no longer in your downloads folder.", "warn");
                        }
                    }
                }
            }
            "downloads:remove" => {
                if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                    if let Some(op) = self.download_ops.remove(&id) {
                        let _ = engine::download_cancel(&op);
                    }
                    self.download_tabs.remove(&id);
                    self.store.remove_download(id);
                    self.push_state();
                }
            }
            "downloads:clear_finished" => {
                let finished: Vec<u64> = self
                    .store
                    .downloads
                    .iter()
                    .filter(|d| !d.is_active())
                    .map(|d| d.id)
                    .collect();
                for id in finished {
                    self.store.remove_download(id);
                }
                self.store.clear_finished_downloads();
                self.push_state();
            }
            "downloads:open_folder" => {
                let dir = self.store.settings.downloads_path();
                let _ = std::fs::create_dir_all(&dir);
                if !win::open_path(&dir.to_string_lossy()) {
                    self.toast("Could not open the downloads folder.", "warn");
                }
            }
            "app:open_data_dir" => {
                let dir = self.data_dir.clone();
                let _ = std::fs::create_dir_all(&dir);
                if !win::open_path(&dir.to_string_lossy()) {
                    self.toast("Could not open the Kiwi data folder.", "warn");
                }
            }
            "find:start" => {
                let query = msg.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let case_sensitive = msg.get("caseSensitive").and_then(|v| v.as_bool()).unwrap_or(false);
                self.find_start(&query, case_sensitive);
            }
            "find:next" => {
                let id = self.active.clone();
                if let Some(view) = self.views.get(&id) {
                    if let Some(session) = &view.find {
                        engine::find_next(session);
                    }
                }
            }
            "find:previous" => {
                let id = self.active.clone();
                if let Some(view) = self.views.get(&id) {
                    if let Some(session) = &view.find {
                        engine::find_previous(session);
                    }
                }
            }
            "find:close" => {
                self.close_find_active(true);
            }
            "privacy:clear" => {
                let cache = msg.get("cache").and_then(|v| v.as_bool()).unwrap_or(false);
                let site_data = msg.get("siteData").and_then(|v| v.as_bool()).unwrap_or(false);
                let history = msg.get("history").and_then(|v| v.as_bool()).unwrap_or(false);
                let mut kinds = 0i32;
                if cache {
                    kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE.0 | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0;
                }
                if site_data {
                    kinds |= COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_LOCAL_STORAGE.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_INDEXED_DB.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_CACHE_STORAGE.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_WEB_SQL.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_SERVICE_WORKERS.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_FILE_SYSTEMS.0
                        | COREWEBVIEW2_BROWSING_DATA_KINDS_ALL_DOM_STORAGE.0;
                }
                if history {
                    self.store.clear_history();
                }
                if kinds != 0 {
                    if let Some(profile) = engine::profile_of(self.chrome()) {
                        engine::clear_browsing_data(profile, kinds, self.proxy.clone(), rid.unwrap_or(0));
                    } else {
                        self.reply_err(rid, "Clearing browser data is not supported by this WebView2 Runtime");
                    }
                } else {
                    self.reply_ok(rid, json!({}));
                }
            }
            "context:action" => self.handle_context_action(&msg),
            "page:edit" => {
                // Context-menu editing operations performed on a page.
                let op = msg.get("op").and_then(|v| v.as_str()).unwrap_or("");
                let tab_id = msg.get("tabId").and_then(|v| v.as_str()).unwrap_or("");
                if !self.views.contains_key(tab_id) {
                    return;
                }
                match op {
                    "paste" => {
                        if let Some(text) = win::paste_text() {
                            let arg = serde_json::to_string(&text).unwrap_or_else(|_| "\"\"".into());
                            self.eval_tab(tab_id, &format!("window.__kiwiPage && window.__kiwiPage.insertText({});", arg));
                        }
                    }
                    "cut" => {
                        self.eval_tab(tab_id, "window.__kiwiPage && window.__kiwiPage.cutSelection();");
                    }
                    "selectAll" => {
                        self.eval_tab(tab_id, "window.__kiwiPage && window.__kiwiPage.selectAll();");
                    }
                    "copy" => {
                        if let Some(text) = msg.get("text").and_then(|v| v.as_str()) {
                            win::copy_text(text);
                        }
                    }
                    _ => {}
                }
            }
            _ => {
                log::warn(&format!("Unknown chrome command: {}", cmd.chars().take(40).collect::<String>()));
                self.reply_err(rid, "Unknown command");
            }
        }
    }

    fn find_start(&mut self, query: &str, case_sensitive: bool) {
        let active = self.active.clone();
        let proxy = self.proxy.clone();
        let Some(view) = self.views.get_mut(&active) else {
            return;
        };
        if view.find.is_none() {
            view.find = engine::create_find_session(&view.webview, &active, proxy.clone());
        }
        let unsupported = view.find.is_none();
        let trimmed = query.trim().to_string();
        let mut start_failed = false;
        if let Some(session) = &view.find {
            if trimmed.is_empty() {
                engine::find_stop(session);
            } else if !engine::find_start(&view.webview, session, &trimmed, case_sensitive, &active, proxy.clone()) {
                start_failed = true;
            }
        }
        if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == active) {
            tab.find.open = true;
            tab.find.unsupported = unsupported || start_failed;
            let options_changed = tab.find.query != trimmed || tab.find.case_sensitive != case_sensitive;
            tab.find.case_sensitive = case_sensitive;
            if options_changed {
                tab.find.matches = 0;
                tab.find.active = 0;
            }
            tab.find.query = trimmed;
            if tab.find.unsupported {
                tab.find.matches = 0;
                tab.find.active = 0;
            }
        }
        self.push_state();
    }

    fn handle_context_action(&mut self, msg: &Value) {
        let action = msg.get("action").and_then(|v| v.as_str()).unwrap_or("");
        let tab_id = msg.get("tabId").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let link_url = msg.get("linkUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let image_url = msg.get("imageUrl").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let selection = msg.get("selectionText").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let private = self.tabs.iter().find(|t| t.id == tab_id).map(|t| t.is_private).unwrap_or(false);
        match action {
            "back" => {
                self.close_overlay();
                if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                    tab.pending_nav = None;
                }
                if let Some(view) = self.views.get(&tab_id) {
                    engine::webview_go_back(&view.webview);
                }
            }
            "forward" => {
                self.close_overlay();
                if let Some(tab) = self.tabs.iter_mut().find(|t| t.id == tab_id) {
                    tab.pending_nav = None;
                }
                if let Some(view) = self.views.get(&tab_id) {
                    engine::webview_go_forward(&view.webview);
                }
            }
            "reload" => {
                self.close_overlay();
                if tab_id == self.active {
                    self.reload_active(false);
                }
            }
            "print" => {
                self.close_overlay();
                if let Some(view) = self.views.get(&tab_id) {
                    let _ = view.webview.print();
                }
            }
            "open_link_new_tab" => {
                self.close_overlay();
                let _ = self.open_in_new_tab(&link_url, private, false);
            }
            "copy_link" => {
                self.close_overlay();
                if win::copy_text(&link_url) {
                    self.toast("Link copied", "info");
                }
            }
            "open_image_new_tab" => {
                self.close_overlay();
                let _ = self.open_in_new_tab(&image_url, private, false);
            }
            "copy_image" => {
                self.close_overlay();
                if win::copy_text(&image_url) {
                    self.toast("Image address copied", "info");
                }
            }
            "search_selection" => {
                self.close_overlay();
                let text = selection.trim();
                if !text.is_empty() {
                    let url = search::search_url(&self.store.settings.search_provider, text);
                    let target_tab = if tab_id == self.active { tab_id.clone() } else { self.active.clone() };
                    self.navigate_tab_to(&target_tab, &url, true);
                }
            }
            "copy_selection" => {
                self.close_overlay();
                if !selection.is_empty() && win::copy_text(&selection) {
                    self.toast("Copied to clipboard", "info");
                }
            }
            "select_all" => {
                self.close_overlay();
                self.eval_tab(&tab_id, "window.__kiwiPage && window.__kiwiPage.selectAll();");
                if let Some(view) = self.views.get(&tab_id) {
                    engine::webview_focus(&view.webview);
                }
            }
            "inspect" => {
                self.close_overlay();
                if let Some(view) = self.views.get(&tab_id) {
                    let _ = engine::webview_open_devtools(&view.webview);
                }
            }
            _ => {
                self.close_overlay();
            }
        }
    }

    fn handle_settings_set(&mut self, msg: &Value, rid: Option<u64>) {
        let key = msg.get("key").and_then(|v| v.as_str()).unwrap_or("");
        let val = msg.get("value").cloned().unwrap_or(Value::Null);
        let mut s = self.store.settings.clone();
        let mut error: Option<String> = None;
        match key {
            "theme" => {
                if let Some(v) = val.as_str() {
                    if ["system", "light", "dark"].contains(&v) {
                        s.theme = v.to_string();
                    }
                }
            }
            "accent" => {
                if let Some(v) = val.as_str() {
                    if ["kiwi", "citrus", "ocean", "berry", "ember", "slate"].contains(&v) {
                        s.accent = v.to_string();
                    }
                }
            }
            "density" => {
                if let Some(v) = val.as_str() {
                    if ["comfortable", "compact"].contains(&v) {
                        s.density = v.to_string();
                    }
                }
            }
            "show_bookmarks_bar" => {
                if let Some(v) = val.as_bool() {
                    s.show_bookmarks_bar = v;
                }
            }
            "search_provider" => {
                if let Some(v) = val.as_str() {
                    if search::PROVIDERS.iter().any(|p| p.id == v) {
                        s.search_provider = v.to_string();
                    } else {
                        error = Some("Unknown search provider".into());
                    }
                }
            }
            "tracking_protection" => {
                if let Some(v) = val.as_str() {
                    if ["none", "basic", "balanced", "strict"].contains(&v) {
                        s.tracking_protection = v.to_string();
                    }
                }
            }
            "https_first" => {
                if let Some(v) = val.as_bool() {
                    s.https_first = v;
                }
            }
            "save_history" => {
                if let Some(v) = val.as_bool() {
                    s.save_history = v;
                }
            }
            "clear_cookies_on_exit" => {
                if let Some(v) = val.as_bool() {
                    s.clear_cookies_on_exit = v;
                }
            }

            "family_filter" => {
                if let Some(v) = val.as_bool() {
                    s.family_filter = v;
                }
            }
            "allow_password_autosave" => {
                if let Some(v) = val.as_bool() {
                    s.allow_password_autosave = v;
                }
            }
            "sleep_minutes" => {
                if let Some(v) = val.as_u64() {
                    s.sleep_minutes = v.min(240) as u32;
                }
            }
            "newtab_style" => {
                if let Some(v) = val.as_str() {
                    if ["paper", "grove", "sunrise", "midnight"].contains(&v) {
                        s.newtab_style = v.to_string();
                    }
                }
            }
            "homepage" => {
                let raw = val.as_str().unwrap_or("");
                match search::validate_homepage(raw, &s.search_provider, s.https_first) {
                    Some(clean) => s.homepage = clean,
                    None => {
                        error = Some("That doesn't look like a web address. Try something like example.com".into());
                    }
                }
            }
            "downloads_dir" => {
                let raw = val.as_str().unwrap_or("").trim().to_string();
                if raw.is_empty() {
                    s.downloads_dir = String::new();
                } else {
                    let p = PathBuf::from(&raw);
                    if !p.is_absolute() {
                        error = Some("Enter a full folder path, for example C:\\Users\\You\\Downloads".into());
                    } else if p.exists() && !p.is_dir() {
                        error = Some("That path is a file, not a folder".into());
                    } else {
                        s.downloads_dir = raw;
                    }
                }
            }
            _ => error = Some("Unknown setting".into()),
        }
        if let Some(err) = error {
            self.reply_err(rid, &err);
            // Send the authoritative settings so an invalid form value reverts.
            self.push_state();
            return;
        }
        s.sanitize();
        let old = self.store.settings.clone();
        let tracking_changed = old.tracking_protection != s.tracking_protection;
        let family_changed = old.family_filter != s.family_filter;
        let pw_changed = old.allow_password_autosave != s.allow_password_autosave;
        let theme_changed = old.theme != s.theme;
        let start_changed = old.newtab_style != s.newtab_style
            || old.accent != s.accent
            || old.search_provider != s.search_provider
            || theme_changed;
        self.store.settings = s;
        self.store.save_settings();
        self.engine.set_downloads_dir(self.store.settings.downloads_path());
        self.engine.content_filter.set_tracking_level(&self.store.settings.tracking_protection);
        self.engine.content_filter.set_family_filter(self.store.settings.family_filter);
        if tracking_changed || pw_changed {
            let lvl = self.store.settings.tracking_protection.clone();
            let pw = self.store.settings.allow_password_autosave;
            engine::apply_profile_settings(self.chrome(), &lvl, pw);
            for view in self.views.values() {
                engine::apply_profile_settings(&view.webview, &lvl, pw);
            }
        }
        if family_changed && self.store.settings.family_filter {
            self.toast("Family filter is on. Common adult websites will be blocked.", "info");
        }
        if theme_changed {
            self.refresh_theme();
        }
        if start_changed {
            self.broadcast_newtab_config();
        }
        self.reply_ok(rid, json!({}));
        self.push_state();
    }

    // ----------------------------------------------------------------------
    // Keyboard shortcuts
    // ----------------------------------------------------------------------

    fn handle_shortcut(&mut self, key: &str, ctrl: bool, alt: bool, shift: bool) {
        let k = key.to_ascii_lowercase();
        if ctrl && !alt {
            match k.as_str() {
                "t" if shift => self.reopen_closed(),
                "t" => {
                    self.close_overlay();
                    let _ = self.create_tab(search::NEWTAB_URL, false, true, None, false);
                    self.focus_omnibox();
                }
                "n" if shift => {
                    self.close_overlay();
                    let _ = self.create_tab(search::NEWTAB_URL, true, true, None, false);
                    self.focus_omnibox();
                }
                "w" => {
                    let id = self.active.clone();
                    self.close_tab(&id);
                }
                "tab" => self.cycle_tab(if shift { -1 } else { 1 }),
                "l" => self.focus_omnibox(),
                "d" => self.toggle_bookmark_active(),
                "b" => self.toggle_bookmarks_bar(),
                "h" => {
                    self.set_overlay(true, true);
                    self.send_chrome_event("open-panel", json!({"panel": "history"}));
                }
                "j" => {
                    self.set_overlay(true, true);
                    self.send_chrome_event("open-panel", json!({"panel": "downloads"}));
                }
                "o" if shift => {
                    self.set_overlay(true, true);
                    self.send_chrome_event("open-panel", json!({"panel": "bookmarks"}));
                }
                "," => {
                    self.set_overlay(true, true);
                    self.send_chrome_event("open-settings", json!({"section": "general"}));
                }
                "r" if shift => {
                    self.close_overlay();
                    self.reload_active(true);
                }
                "r" => {
                    self.close_overlay();
                    self.reload_active(false);
                }
                "f" => {
                    self.open_find_event();
                }
                "p" => {
                    let id = self.active.clone();
                    if let Some(view) = self.views.get(&id) {
                        let _ = view.webview.print();
                    }
                }
                "delete" if shift => {
                    self.set_overlay(true, true);
                    self.send_chrome_event("open-settings", json!({"section": "privacy"}));
                }
                "=" | "+" => self.zoom_active(1),
                "-" => self.zoom_active(-1),
                "0" => self.zoom_active(0),
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" => {
                    if let Ok(n) = k.parse::<usize>() {
                        self.activate_index(n - 1);
                    }
                }
                "9" => self.activate_index(self.tabs.len().saturating_sub(1)),
                _ => {}
            }
        } else if alt && !ctrl {
            match k.as_str() {
                "arrowleft" => {
                    self.close_overlay();
                    let id = self.active.clone();
                    if let Some(view) = self.views.get(&id) {
                        engine::webview_go_back(&view.webview);
                    }
                }
                "arrowright" => {
                    self.close_overlay();
                    let id = self.active.clone();
                    if let Some(view) = self.views.get(&id) {
                        engine::webview_go_forward(&view.webview);
                    }
                }
                "home" => {
                    self.close_overlay();
                    self.go_home();
                }
                "d" => self.focus_omnibox(),
                _ => {}
            }
        } else if !ctrl && !alt {
            match k.as_str() {
                "escape" => {
                    if self.active_tab().map(|t| t.find.open).unwrap_or(false) {
                        self.close_find_active(true);
                    }
                }
                "f3" => {
                    self.open_find_event();
                }
                "f5" => {
                    self.close_overlay();
                    self.reload_active(false);
                }
                "f11" => self.toggle_fullscreen(),
                "f12" => {
                    let id = self.active.clone();
                    if let Some(view) = self.views.get(&id) {
                        let _ = engine::webview_open_devtools(&view.webview);
                    }
                }
                _ => {}
            }
        }
    }
}
