//! URL, search and navigation-target resolution.
//!
//! All omnibox input and new-tab-page searches go through this module so that
//! search queries are always handled separately from direct URL navigation.

use serde::Serialize;
use url::{Host, Url};

pub const DEFAULT_PROVIDER: &str = "google";

#[derive(Debug, Clone, Serialize)]
pub struct Provider {
    pub id: &'static str,
    pub name: &'static str,
    /// Query template. `{query}` is replaced with a percent-encoded query.
    pub search_template: &'static str,
    pub site: &'static str,
    pub description: &'static str,
    pub privacy: &'static str,
}

pub static PROVIDERS: &[Provider] = &[
    Provider {
        id: "google",
        name: "Google",
        search_template: "https://www.google.com/search?q={query}&ie=UTF-8",
        site: "google.com",
        description: "The world's most widely used search engine. Kiwi's default.",
        privacy: "Google receives your searches and may personalise results.",
    },
    Provider {
        id: "duckduckgo",
        name: "DuckDuckGo",
        search_template: "https://duckduckgo.com/?q={query}",
        site: "duckduckgo.com",
        description: "Privacy-focused search with no search personalisation.",
        privacy: "DuckDuckGo states it does not profile search history.",
    },
    Provider {
        id: "bing",
        name: "Bing",
        search_template: "https://www.bing.com/search?q={query}",
        site: "bing.com",
        description: "Microsoft's search engine with web, images and news.",
        privacy: "Microsoft receives your searches and may personalise results.",
    },
    Provider {
        id: "brave",
        name: "Brave Search",
        search_template: "https://search.brave.com/search?q={query}",
        site: "search.brave.com",
        description: "Independent index with an emphasis on privacy.",
        privacy: "Brave receives queries; accounts are optional.",
    },
    Provider {
        id: "startpage",
        name: "Startpage",
        search_template: "https://www.startpage.com/sp/search?query={query}",
        site: "startpage.com",
        description: "Google-powered results delivered through a privacy proxy.",
        privacy: "Startpage acts as an intermediary before querying Google.",
    },
    Provider {
        id: "ecosia",
        name: "Ecosia",
        search_template: "https://www.ecosia.org/search?q={query}",
        site: "ecosia.org",
        description: "Search engine that funds tree-planting projects.",
        privacy: "Ecosia receives your searches; results are Bing-powered.",
    },
];

pub fn provider(id: &str) -> &'static Provider {
    PROVIDERS
        .iter()
        .find(|p| p.id == id)
        .unwrap_or(&PROVIDERS[0])
}

/// Percent-encode a query component (spaces become `%20`, never `+`).
pub fn encode_query(query: &str) -> String {
    let mut out = String::with_capacity(query.len() * 3);
    for b in query.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

pub fn search_url(provider_id: &str, query: &str) -> String {
    provider(provider_id)
        .search_template
        .replace("{query}", &encode_query(query.trim()))
}

/// The logical result of resolving omnibox text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolved {
    /// Direct navigation to a trusted URL (http, https, or the new tab page).
    Url(String),
    /// A search query, kept distinct from URL navigation.
    Search { query: String, url: String },
}

impl Resolved {
    pub fn target(&self) -> &str {
        match self {
            Resolved::Url(url) => url,
            Resolved::Search { url, .. } => url,
        }
    }
}

pub const NEWTAB_URL: &str = "kiwi://ui/newtab.html";

fn is_local_host(host: &str) -> bool {
    let h = host.trim_matches(|c| c == '[' || c == ']').to_ascii_lowercase();
    h == "localhost"
        || h.ends_with(".localhost")
        || h == "::1"
        || h == "0.0.0.0"
        || h.starts_with("127.")
}

fn valid_domain_labels(host: &str) -> bool {
    let labels: Vec<&str> = host.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    for label in &labels {
        if label.is_empty() || label.len() > 63 {
            return false;
        }
        if label.starts_with('-') || label.ends_with('-') {
            return false;
        }
        if !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return false;
        }
    }
    let tld = labels[labels.len() - 1];
    if tld.starts_with("xn--") {
        return tld.len() > 4;
    }
    tld.len() >= 2 && tld.bytes().all(|b| b.is_ascii_alphabetic())
}

/// Does `input` (with no scheme) look like a host to visit rather than a query?
pub fn looks_like_bare_host(input: &str) -> bool {
    let s = input.trim();
    if s.is_empty()
        || s.chars().any(|c| c.is_whitespace() || c.is_control())
        || s.contains('@')
        || s.contains('\\')
        || s.contains('"')
        || s.contains('\'')
        || s.contains('<')
        || s.contains('>')
    {
        return false;
    }
    // Only the authority part matters for validation.
    let authority = s.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return false;
    }
    // A bare word like "kiwi" is a search, not an intranet host.
    let has_explicit_port = if authority.starts_with('[') {
        false
    } else {
        match authority.rsplit_once(':') {
            Some((_, port)) => {
                if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                    return false;
                }
                true
            }
            None => false,
        }
    };
    let parsed = match Url::parse(&format!("http://{s}")) {
        Ok(u) => u,
        Err(_) => return false,
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let host = match parsed.host() {
        Some(h) => h,
        None => return false,
    };
    match host {
        Host::Ipv4(ip) => !has_explicit_port || parsed.port().is_some() || ip == std::net::Ipv4Addr::LOCALHOST,
        Host::Ipv6(_) => true,
        Host::Domain(domain) => {
            let d = domain.trim_end_matches('.').to_ascii_lowercase();
            if d == "localhost" || d.ends_with(".localhost") {
                return true;
            }
            valid_domain_labels(&d)
        }
    }
}

/// Normalize WebView2's internal protocol workaround back to `kiwi://ui/...`.
pub fn normalize_url(raw: &str) -> String {
    let trimmed = raw.trim();
    for prefix in ["http://kiwi.ui", "https://kiwi.ui", "kiwi://ui"] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            if rest.is_empty() {
                return "kiwi://ui/".to_string();
            }
            if rest.starts_with('/') || rest.starts_with('?') || rest.starts_with('#') {
                let tail = rest.strip_prefix('/').unwrap_or(rest);
                // Keep query/hash directly attached after the path separator.
                if rest.starts_with('/') {
                    return format!("kiwi://ui/{}", tail);
                }
                return format!("kiwi://ui/{}", rest);
            }
            // Something like `http://kiwi.ui.evil.com` must not be rewritten.
        }
    }
    trimmed.to_string()
}

pub fn is_internal_url(url: &str) -> bool {
    let n = normalize_url(url);
    n == "kiwi://ui/" || n.starts_with("kiwi://ui/")
}

fn host_from_url(url: &str) -> String {
    let n = normalize_url(url);
    Url::parse(&n)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .unwrap_or_default()
}

fn host_matches(host: &str, domain: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    let d = domain.trim_end_matches('.').to_ascii_lowercase();
    h == d || h.ends_with(&format!(".{d}"))
}

fn is_family_blocked_host(host: &str) -> bool {
    const DOMAINS: &[&str] = &[
        "pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com", "youporn.com",
        "tube8.com", "spankbang.com", "chaturbate.com", "onlyfans.com", "livejasmin.com",
        "brazzers.com", "xnxx.tv", "ixxx.com", "eporner.com", "rule34.xxx", "sex.com",
    ];
    DOMAINS.iter().any(|d| host_matches(host, d))
}

fn tracker_domains_for_level(level: u8) -> &'static [&'static str] {
    // Small curated lists. Best-effort blocking (not a full ad blocker).
    const BASIC: &[&str] = &[
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com",
        "taboola.com", "outbrain.com", "criteo.com", "criteo.net", "adnxs.com",
    ];
    const BALANCED: &[&str] = &[
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com",
        "taboola.com", "outbrain.com", "criteo.com", "criteo.net", "adnxs.com",
        "google-analytics.com", "analytics.google.com", "googletagmanager.com", "connect.facebook.net",
        "pixel.facebook.com", "bat.bing.com", "clarity.ms", "hotjar.com", "scorecardresearch.com", "quantserve.com",
    ];
    const STRICT: &[&str] = &[
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com",
        "taboola.com", "outbrain.com", "criteo.com", "criteo.net", "adnxs.com",
        "google-analytics.com", "analytics.google.com", "googletagmanager.com", "connect.facebook.net",
        "pixel.facebook.com", "graph.facebook.com", "bat.bing.com", "clarity.ms", "hotjar.com", "scorecardresearch.com", "quantserve.com",
        "segment.io", "segment.com", "mixpanel.com", "fullstory.com", "sentry.io", "newrelic.com", "nr-data.net",
        "amazon-adsystem.com", "adsrvr.org", "rubiconproject.com", "pubmatic.com", "openx.net", "casalemedia.com",
    ];
    match level {
        1 => BASIC,
        2 => BALANCED,
        3 => STRICT,
        _ => &[],
    }
}

pub fn is_blocked_tracker_url(url: &str, tracking_level: &str) -> bool {
    let level = match tracking_level {
        "basic" => 1u8,
        "balanced" => 2u8,
        "strict" => 3u8,
        _ => 0u8,
    };
    if level == 0 { return false; }
    let host = host_from_url(url);
    if host.is_empty() { return false; }
    tracker_domains_for_level(level).iter().any(|d| host_matches(&host, d))
}

pub fn is_blocked_family_url(url: &str) -> bool {
    let host = host_from_url(url);
    if host.is_empty() { return false; }
    is_family_blocked_host(&host)
}

pub fn is_newtab_url(url: &str) -> bool {
    let n = normalize_url(url);
    n == NEWTAB_URL || n.starts_with("kiwi://ui/newtab.html?") || n.starts_with("kiwi://ui/newtab.html#")
}

pub fn is_web_url(url: &str) -> bool {
    matches!(Url::parse(url).ok().map(|u| u.scheme().to_string()).as_deref(), Some("http" | "https"))
}

pub fn is_https_url(url: &str) -> bool {
    Url::parse(url).map(|u| u.scheme() == "https").unwrap_or(false)
}

/// Human-friendly address shown in the omnibox and state payloads.
pub fn display_url(url: &str) -> String {
    let n = normalize_url(url);
    if is_newtab_url(&n) {
        return "kiwi://start".to_string();
    }
    if is_internal_url(&n) {
        return n;
    }
    if let Ok(u) = Url::parse(&n) {
        if matches!(u.scheme(), "http" | "https") {
            let mut s = u.to_string();
            if u.path() == "/" && u.query().is_none() && u.fragment().is_none() {
                if let Some(stripped) = s.strip_suffix('/') {
                    s = stripped.to_string();
                }
            }
            return s;
        }
    }
    n
}

/// Normalise a URL to its origin (`scheme://host[:port]`) for permission prompts.
pub fn origin_of(raw: &str) -> String {
    let n = normalize_url(raw);
    match Url::parse(&n) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => match u.host_str() {
            Some(h) => match u.port() {
                Some(p) => format!("{}://{}:{}", u.scheme(), h, p),
                None => format!("{}://{}", u.scheme(), h),
            },
            None => n,
        },
        _ => n,
    }
}

pub fn host_of(url: &str) -> String {
    let n = normalize_url(url);
    if is_internal_url(&n) {
        return "Kiwi".to_string();
    }
    Url::parse(&n)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_string()))
        .map(|h| h.trim_start_matches("www.").to_string())
        .unwrap_or_else(|| "page".to_string())
}

/// Resolve omnibox text into either a URL or a search query.
pub fn resolve_input(raw: &str, provider_id: &str, https_first: bool) -> Resolved {
    let text = raw.trim();
    if text.is_empty() {
        return Resolved::Url(NEWTAB_URL.to_string());
    }

    let lower = text.to_ascii_lowercase();
    // Internal Kiwi pages, limited to the Start page for typed navigation.
    if lower == "kiwi://newtab"
        || lower == "kiwi://newtab/"
        || lower == "kiwi://start"
        || lower == "kiwi://start/"
        || lower == "kiwi://home"
        || lower == "kiwi://home/"
    {
        return Resolved::Url(NEWTAB_URL.to_string());
    }

    // Explicit scheme with `://`.
    if let Some(sep) = text.find("://") {
        let scheme = lower[..sep].to_string();
        if scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.')
            && scheme.bytes().next().map(|b| b.is_ascii_alphabetic()).unwrap_or(false)
        {
            if scheme == "http" || scheme == "https" {
                if let Ok(mut u) = Url::parse(text) {
                    if let Some(host) = u.host_str().map(|h| h.to_string()) {
                        let host_only = host.trim_matches(|c| c == '[' || c == ']').to_string();
                        if scheme == "http" && https_first && !is_local_host(&host_only) {
                            let _ = u.set_scheme("https");
                            if u.port() == Some(80) {
                                let _ = u.set_port(None);
                            }
                        }
                        if scheme == "http" && u.port() == Some(80) && https_first && u.scheme() == "https" {
                            // Port already normalised above; keep explicit custom ports.
                        }
                        return Resolved::Url(u.to_string());
                    }
                }
            }
            return make_search(text, provider_id);
        }
    }

    if looks_like_bare_host(text) {
        if let Ok(parsed) = Url::parse(&format!("http://{}", text)) {
            if let Some(host) = parsed.host_str().map(|h| h.to_string()) {
                let host_only = host.trim_matches(|c| c == '[' || c == ']').to_string();
                let scheme = if is_local_host(&host_only) || !https_first {
                    if is_local_host(&host_only) { "http" } else { "https" }
                } else {
                    "https"
                };
                if let Ok(u) = Url::parse(&format!("{}://{}", scheme, text)) {
                    if scheme == "http" && host_only == "localhost" {
                        // keep explicit port; Url handles it
                    }
                    return Resolved::Url(u.to_string());
                }
            }
        }
    }

    make_search(text, provider_id)
}

fn make_search(text: &str, provider_id: &str) -> Resolved {
    Resolved::Search {
        query: text.to_string(),
        url: search_url(provider_id, text),
    }
}

/// Navigation policy for page webviews. Returns the canonical URL to allow.
pub fn navigation_allowed(raw: &str) -> Option<String> {
    let n = normalize_url(raw);
    if is_internal_url(&n) {
        if is_newtab_url(&n) {
            return Some(NEWTAB_URL.to_string());
        }
        return None;
    }
    if n == "about:blank" {
        return Some(n);
    }
    match Url::parse(&n) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some() => Some(u.to_string()),
        _ => None,
    }
}

/// Returns an external protocol URL that Kiwi is willing to hand to Windows.
pub fn external_protocol(raw: &str) -> Option<String> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.starts_with("mailto:") || lower.starts_with("tel:") {
        Some(raw.trim().to_string())
    } else {
        None
    }
}

/// Homepage target from the stored setting (empty = new tab page).
pub fn homepage_target(homepage: &str, provider_id: &str, https_first: bool) -> String {
    let h = homepage.trim();
    if h.is_empty() || h == "newtab" || h == "kiwi://newtab" || h == "kiwi://start" {
        return NEWTAB_URL.to_string();
    }
    match resolve_input(h, provider_id, https_first) {
        Resolved::Url(u) if is_web_url(&u) || is_newtab_url(&u) => u,
        _ => NEWTAB_URL.to_string(),
    }
}

/// Validate text entered as a custom homepage. Returns a clean URL or None.
pub fn validate_homepage(raw: &str, provider_id: &str, https_first: bool) -> Option<String> {
    let h = raw.trim();
    if h.is_empty() {
        return Some(String::new());
    }
    if h == "kiwi://newtab" || h == "kiwi://start" || h == "newtab" {
        return Some(String::new());
    }
    match resolve_input(h, provider_id, https_first) {
        Resolved::Url(u) if is_web_url(&u) => Some(u),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_plain_words() {
        let r = resolve_input("kiwi browser", "google", true);
        assert!(matches!(r, Resolved::Search { .. }));
        assert_eq!(r.target(), "https://www.google.com/search?q=kiwi%20browser&ie=UTF-8");
    }

    #[test]
    fn search_provider_switching() {
        let r = resolve_input("privacy tips", "duckduckgo", true);
        assert_eq!(r.target(), "https://duckduckgo.com/?q=privacy%20tips");
        let b = search_url("bing", "a&b=c");
        assert_eq!(b, "https://www.bing.com/search?q=a%26b%3Dc");
    }

    #[test]
    fn direct_domain_uses_https() {
        assert_eq!(
            resolve_input("example.com", "google", true),
            Resolved::Url("https://example.com/".into())
        );
        assert_eq!(
            resolve_input("example.com/path?x=1", "google", true),
            Resolved::Url("https://example.com/path?x=1".into())
        );
    }

    #[test]
    fn explicit_https_is_kept() {
        assert_eq!(
            resolve_input("https://example.org/a", "google", true),
            Resolved::Url("https://example.org/a".into())
        );
    }

    #[test]
    fn http_is_upgraded_when_https_first_enabled() {
        assert_eq!(
            resolve_input("http://example.org/a", "google", true),
            Resolved::Url("https://example.org/a".into())
        );
        assert_eq!(
            resolve_input("http://example.org/a", "google", false),
            Resolved::Url("http://example.org/a".into())
        );
    }

    #[test]
    fn localhost_is_not_upgraded() {
        assert_eq!(
            resolve_input("localhost:8080/x", "google", true),
            Resolved::Url("http://localhost:8080/x".into())
        );
        assert_eq!(
            resolve_input("http://127.0.0.1:5000", "google", true),
            Resolved::Url("http://127.0.0.1:5000/".into())
        );
    }

    #[test]
    fn ip_addresses_are_urls() {
        assert_eq!(
            resolve_input("192.168.1.20/admin", "google", true),
            Resolved::Url("https://192.168.1.20/admin".into())
        );
    }

    #[test]
    fn dangerous_schemes_become_searches() {
        assert!(matches!(resolve_input("javascript:alert(1)", "google", true), Resolved::Search { .. }));
        assert!(matches!(resolve_input("data:text/html,<h1>x</h1>", "google", true), Resolved::Search { .. }));
        assert!(matches!(resolve_input("file:///C:/Windows/win.ini", "google", true), Resolved::Search { .. }));
        assert!(matches!(resolve_input("mailto:a@b.com", "google", true), Resolved::Search { .. }));
    }

    #[test]
    fn bare_words_are_searches() {
        for s in ["kiwi", "weather", "foo:bar", "user@example.com", "a b.com", "localhost"] {
            // localhost is a special case that is a valid host; skip it.
            if s == "localhost" {
                assert!(matches!(resolve_input(s, "google", true), Resolved::Url(_)));
                continue;
            }
            assert!(matches!(resolve_input(s, "google", true), Resolved::Search { .. }), "{s}");
        }
    }

    #[test]
    fn internal_start_inputs() {
        for s in ["kiwi://newtab", "kiwi://start", "kiwi://home"] {
            assert_eq!(resolve_input(s, "google", true), Resolved::Url(NEWTAB_URL.into()));
        }
        assert_eq!(resolve_input("kiwi://ui/index.html", "google", true).target(), "https://www.google.com/search?q=kiwi%3A%2F%2Fui%2Findex.html&ie=UTF-8");
    }

    #[test]
    fn url_normalisation() {
        assert_eq!(normalize_url("http://kiwi.ui/newtab.html"), "kiwi://ui/newtab.html");
        assert_eq!(normalize_url("https://kiwi.ui/newtab.html?x=1"), "kiwi://ui/newtab.html?x=1");
        assert_eq!(normalize_url("http://kiwi.ui.evil.com/"), "http://kiwi.ui.evil.com/");
        assert!(is_internal_url("http://kiwi.ui/newtab.html"));
        assert!(!is_internal_url("http://kiwi.ui.evil.com/newtab.html"));
        assert_eq!(display_url("kiwi://ui/newtab.html"), "kiwi://start");
        assert_eq!(display_url("https://example.com/"), "https://example.com");
    }

    #[test]
    fn navigation_policy() {
        assert_eq!(navigation_allowed("https://example.com/x").as_deref(), Some("https://example.com/x"));
        assert_eq!(navigation_allowed("http://kiwi.ui/newtab.html").as_deref(), Some(NEWTAB_URL));
        assert_eq!(navigation_allowed("kiwi://ui/newtab.html").as_deref(), Some(NEWTAB_URL));
        assert!(navigation_allowed("file:///C:/secret.txt").is_none());
        assert!(navigation_allowed("javascript:alert(1)").is_none());
        assert!(navigation_allowed("kiwi://ui/index.html").is_none());
        assert!(navigation_allowed("http://kiwi.ui/index.html").is_none());
        assert_eq!(external_protocol("mailto:a@b.com").as_deref(), Some("mailto:a@b.com"));
        assert!(external_protocol("ms-settings:privacy").is_none());
    }

    #[test]
    fn homepage_validation() {
        assert_eq!(homepage_target("", "google", true), NEWTAB_URL);
        assert_eq!(homepage_target("example.com", "google", true), "https://example.com/");
        assert_eq!(homepage_target("not a url at all", "google", true), NEWTAB_URL);
        assert_eq!(validate_homepage("example.com", "google", true).as_deref(), Some("https://example.com/"));
        assert!(validate_homepage("just words", "google", true).is_none());
        assert_eq!(validate_homepage("", "google", true).as_deref(), Some(""));
    }
}
