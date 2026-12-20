//! Embedded user-interface assets served over the private `kiwi://ui` scheme.
//!
//! Assets are compiled into the executable so Kiwi has no runtime file
//! dependencies and cannot be tampered with by editing loose files.

use std::borrow::Cow;
use url::Url;
use wry::http::{Request, Response, StatusCode};

const INDEX_HTML: &str = include_str!("../ui/index.html");
const CHROME_CSS: &str = include_str!("../ui/chrome.css");
const CHROME_JS: &str = include_str!("../ui/chrome.js");
const CHROME_OMNI_JS: &str = include_str!("../ui/chrome-omni.js");
const CHROME_OVERLAYS_JS: &str = include_str!("../ui/chrome-overlays.js");
const CHROME_PANELS_JS: &str = include_str!("../ui/chrome-panels.js");
const CHROME_SETTINGS_JS: &str = include_str!("../ui/chrome-settings.js");
const CHROME_SETTINGS_DATA_JS: &str = include_str!("../ui/chrome-settings-data.js");
const NEWTAB_HTML: &str = include_str!("../ui/newtab.html");
const NEWTAB_CSS: &str = include_str!("../ui/newtab.css");
const NEWTAB_JS: &str = include_str!("../ui/newtab.js");
const ERROR_HTML: &str = include_str!("../ui/error.html");
const ERROR_JS: &str = include_str!("../ui/error.js");

const UI_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

fn asset_for(path: &str) -> Option<(&'static str, &'static [u8])> {
    let path = path.split('?').next().unwrap_or(path);
    match path {
        "/" | "/index.html" => Some(("text/html; charset=utf-8", INDEX_HTML.as_bytes())),
        "/chrome.css" => Some(("text/css; charset=utf-8", CHROME_CSS.as_bytes())),
        "/chrome.js" => Some(("text/javascript; charset=utf-8", CHROME_JS.as_bytes())),
        "/chrome-omni.js" => Some(("text/javascript; charset=utf-8", CHROME_OMNI_JS.as_bytes())),
        "/chrome-overlays.js" => Some(("text/javascript; charset=utf-8", CHROME_OVERLAYS_JS.as_bytes())),
        "/chrome-panels.js" => Some(("text/javascript; charset=utf-8", CHROME_PANELS_JS.as_bytes())),
        "/chrome-settings.js" => Some(("text/javascript; charset=utf-8", CHROME_SETTINGS_JS.as_bytes())),
        "/chrome-settings-data.js" => Some(("text/javascript; charset=utf-8", CHROME_SETTINGS_DATA_JS.as_bytes())),
        "/newtab.html" => Some(("text/html; charset=utf-8", NEWTAB_HTML.as_bytes())),
        "/newtab.css" => Some(("text/css; charset=utf-8", NEWTAB_CSS.as_bytes())),
        "/newtab.js" => Some(("text/javascript; charset=utf-8", NEWTAB_JS.as_bytes())),
        "/error.html" => Some(("text/html; charset=utf-8", ERROR_HTML.as_bytes())),
        "/error.js" => Some(("text/javascript; charset=utf-8", ERROR_JS.as_bytes())),
        _ => None,
    }
}

/// Custom-protocol handler shared by the chrome webview and content tabs.
/// Only `kiwi://ui/...` requests are served; everything else is rejected.
pub fn handle(_id: &str, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let uri = request.uri().to_string();
    // WebView2 receives the `http://kiwi.ui/...` workaround; normalise it back.
    let normalized = crate::search::normalize_url(&uri);
    let parsed = Url::parse(&normalized).ok();
    let host = parsed.as_ref().and_then(|u| u.host_str()).unwrap_or("");
    let path = parsed.as_ref().map(|u| u.path()).unwrap_or("/");

    if host != "ui" || !crate::search::is_internal_url(&normalized) {
        return not_found();
    }
    let Some((mime, body)) = asset_for(path) else {
        return not_found();
    };

    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Content-Security-Policy", UI_CSP)
        .header("X-Content-Type-Options", "nosniff")
        .header("Referrer-Policy", "no-referrer")
        .header("Cache-Control", "no-store")
        .body(Cow::Borrowed(body))
        .unwrap_or_else(|_| not_found())
}

fn not_found() -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(Cow::Borrowed(&b"Not found"[..]))
        .unwrap()
}
