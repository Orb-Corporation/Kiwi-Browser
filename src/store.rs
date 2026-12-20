//! Persistent browser data: settings, bookmarks, history and download records.
//!
//! Data files are encrypted at rest with Windows DPAPI (current-user scope).
//! Nothing in this module talks to the network or logs browsing data.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::search;

pub const MAX_HISTORY: usize = 5000;
pub const MAX_DOWNLOAD_RECORDS: usize = 200;

static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn unique_id(prefix: &str) -> String {
    let n = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}{:x}{:x}", prefix, now_ms(), n)
}

// ---------------------------------------------------------------------------
// Data directory helpers
// ---------------------------------------------------------------------------

pub fn resolve_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("KIWI_DATA_DIR") {
        let custom = custom.trim();
        if !custom.is_empty() {
            return PathBuf::from(custom);
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("Kiwi");
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        return PathBuf::from(profile).join("AppData").join("Local").join("Kiwi");
    }
    std::env::temp_dir().join("Kiwi")
}

pub fn system_downloads_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(profile).join("Downloads");
        if p.is_dir() {
            return p;
        }
    }
    resolve_data_dir().join("Downloads")
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// system | light | dark
    pub theme: String,
    /// kiwi | citrus | ocean | berry | ember | slate
    pub accent: String,
    /// comfortable | compact
    pub density: String,
    pub show_bookmarks_bar: bool,
    /// Empty means Kiwi Start. Otherwise an http(s) URL.
    pub homepage: String,
    pub search_provider: String,
    /// none | basic | balanced | strict
    pub tracking_protection: String,
    pub https_first: bool,
    pub save_history: bool,
    pub clear_cookies_on_exit: bool,
    /// Minutes of inactivity before sleeping a background tab. 0 disables.
    pub sleep_minutes: u32,
    /// Empty means the system Downloads folder.
    pub downloads_dir: String,
    /// paper | grove | sunrise | midnight
    pub newtab_style: String,
    /// Block common adult websites (basic local filter). Not a full parental-control system.
    pub family_filter: bool,
    /// Allow WebView2's built-in password autosave/autofill prompts (off by default).
    pub allow_password_autosave: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "system".into(),
            accent: "kiwi".into(),
            density: "comfortable".into(),
            show_bookmarks_bar: false,
            homepage: String::new(),
            search_provider: search::DEFAULT_PROVIDER.into(),
            tracking_protection: "balanced".into(),
            https_first: true,
            save_history: true,
            clear_cookies_on_exit: false,
            sleep_minutes: 15,
            downloads_dir: String::new(),
            newtab_style: "paper".into(),
            family_filter: false,
            allow_password_autosave: false,
        }
    }
}

impl Settings {
    pub fn sanitize(&mut self) {
        const THEMES: &[&str] = &["system", "light", "dark"];
        const ACCENTS: &[&str] = &["kiwi", "citrus", "ocean", "berry", "ember", "slate"];
        const DENSITIES: &[&str] = &["comfortable", "compact"];
        const TRACKING: &[&str] = &["none", "basic", "balanced", "strict"];
        const STYLES: &[&str] = &["paper", "grove", "sunrise", "midnight"];
        if !THEMES.contains(&self.theme.as_str()) {
            self.theme = "system".into();
        }
        if !ACCENTS.contains(&self.accent.as_str()) {
            self.accent = "kiwi".into();
        }
        if !DENSITIES.contains(&self.density.as_str()) {
            self.density = "comfortable".into();
        }
        if !TRACKING.contains(&self.tracking_protection.as_str()) {
            self.tracking_protection = "balanced".into();
        }
        if !STYLES.contains(&self.newtab_style.as_str()) {
            self.newtab_style = "paper".into();
        }
        if search::PROVIDERS.iter().all(|p| p.id != self.search_provider) {
            self.search_provider = search::DEFAULT_PROVIDER.into();
        }
        self.sleep_minutes = match self.sleep_minutes {
            0 => 0,
            n if n < 1 => 1,
            n if n > 240 => 240,
            n => n,
        };
        self.homepage = self.homepage.trim().to_string();
        self.downloads_dir = self.downloads_dir.trim().to_string();
        if self.downloads_dir.len() > 1024 {
            self.downloads_dir.clear();
        }
    }

    pub fn downloads_path(&self) -> PathBuf {
        if !self.downloads_dir.is_empty() {
            let p = PathBuf::from(&self.downloads_dir);
            if p.is_absolute() {
                return p;
            }
        }
        system_downloads_dir()
    }
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bookmark {
    pub id: String,
    pub title: String,
    pub url: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    pub url: String,
    pub title: String,
    pub visited_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DownloadRecord {
    pub id: u64,
    pub url: String,
    pub filename: String,
    pub path: String,
    /// in_progress | paused | completed | interrupted | cancelled
    pub state: String,
    pub received: u64,
    /// 0 when the server did not report a length.
    pub total: u64,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub mime: String,
    pub danger: bool,
    pub is_private: bool,
    pub can_resume: bool,
    pub interrupt_reason: Option<String>,
}

impl Default for DownloadRecord {
    fn default() -> Self {
        Self {
            id: 0,
            url: String::new(),
            filename: String::new(),
            path: String::new(),
            state: "in_progress".into(),
            received: 0,
            total: 0,
            started_at: now_ms(),
            finished_at: None,
            mime: String::new(),
            danger: false,
            is_private: false,
            can_resume: false,
            interrupt_reason: None,
        }
    }
}

impl DownloadRecord {
    pub fn is_active(&self) -> bool {
        self.state == "in_progress" || self.state == "paused"
    }
}

/// Extension-based warning for files that run code. Kiwi never opens downloads
/// automatically; this flag only drives an explicit warning in the UI.
pub fn is_dangerous_download(filename: &str) -> bool {
    let lower = filename.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    matches!(
        ext,
        "exe" | "msi" | "msp" | "bat" | "cmd" | "com" | "scr" | "ps1" | "vbs" | "vbe" | "js" | "jse"
            | "wsf" | "wsh" | "hta" | "cpl" | "jar" | "reg" | "lnk" | "iso" | "img" | "msc"
    )
}

/// Make a download filename safe on NTFS and free of path components.
pub fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let base = raw
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('.');
    let mut out = String::with_capacity(base.len());
    for ch in base.chars() {
        if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '|' | '?' | '*') {
            out.push('_');
        } else {
            out.push(ch);
        }
    }
    let out = out.trim().trim_matches('.').to_string();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
        "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    let stem_upper = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if out.is_empty() || reserved.contains(&stem_upper.as_str()) {
        return fallback.to_string();
    }
    // Keep well below MAX_PATH.
    if out.len() > 160 {
        let cut = out.len().min(160);
        let mut end = cut;
        while !out.is_char_boundary(end) && end > 0 {
            end -= 1;
        }
        return out[..end].to_string();
    }
    out
}

// ---------------------------------------------------------------------------
// DPAPI protection
// ---------------------------------------------------------------------------

const FILE_MAGIC: &[u8; 6] = b"KIWI1\0";

#[cfg(windows)]
fn dpapi_protect(plain: &[u8]) -> Option<Vec<u8>> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let desc: Vec<u16> = "Kiwi browser data\0".encode_utf16().collect();
    let res = unsafe {
        CryptProtectData(
            &input,
            PCWSTR(desc.as_ptr()),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if res.is_err() || output.pbData.is_null() {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pbData as *mut _)));
    }
    Some(bytes)
}

#[cfg(windows)]
fn dpapi_unprotect(cipher: &[u8]) -> Option<Vec<u8>> {
    use windows::Win32::Foundation::LocalFree;
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: cipher.len() as u32,
        pbData: cipher.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let res = unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if res.is_err() || output.pbData.is_null() {
        return None;
    }
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe {
        let _ = LocalFree(Some(windows::Win32::Foundation::HLOCAL(output.pbData as *mut _)));
    }
    Some(bytes)
}

/// Encrypt and wrap with our magic header. Returns None if DPAPI is unavailable.
fn seal(plain: &[u8]) -> Option<Vec<u8>> {
    let cipher = dpapi_protect(plain)?;
    let mut out = Vec::with_capacity(FILE_MAGIC.len() + cipher.len());
    out.extend_from_slice(FILE_MAGIC);
    out.extend_from_slice(&cipher);
    Some(out)
}

fn open_sealed(data: &[u8]) -> Option<Vec<u8>> {
    let cipher = data.strip_prefix(FILE_MAGIC.as_slice())?;
    dpapi_unprotect(cipher)
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

pub struct Store {
    pub dir: PathBuf,
    pub settings: Settings,
    pub bookmarks: Vec<Bookmark>,
    pub history: Vec<HistoryEntry>,
    pub downloads: Vec<DownloadRecord>,
    pub load_warnings: Vec<String>,
}

impl Store {
    pub fn load(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        let mut store = Store {
            dir,
            settings: Settings::default(),
            bookmarks: Vec::new(),
            history: Vec::new(),
            downloads: Vec::new(),
            load_warnings: Vec::new(),
        };

        if let Some(mut s) = store.read_json::<Settings>("settings") {
            s.sanitize();
            store.settings = s;
        }
        if let Some(b) = store.read_json::<Vec<Bookmark>>("bookmarks") {
            store.bookmarks = b
                .into_iter()
                .filter(|b| search::is_web_url(&b.url) && !b.id.is_empty())
                .collect();
        }
        if let Some(h) = store.read_json::<Vec<HistoryEntry>>("history") {
            let mut h: Vec<HistoryEntry> = h
                .into_iter()
                .filter(|e| search::is_web_url(&e.url) && !e.id.is_empty())
                .collect();
            if h.len() > MAX_HISTORY {
                let excess = h.len() - MAX_HISTORY;
                h.drain(0..excess);
            }
            store.history = h;
        }
        if let Some(d) = store.read_json::<Vec<DownloadRecord>>("downloads") {
            let mut records: Vec<DownloadRecord> = d.into_iter().filter(|r| !r.is_private).collect();
            for rec in &mut records {
                if rec.is_active() {
                    rec.state = "interrupted".into();
                    rec.can_resume = false;
                    rec.interrupt_reason = Some("Kiwi was closed before this download finished".into());
                    rec.finished_at.get_or_insert_with(now_ms);
                }
            }
            if records.len() > MAX_DOWNLOAD_RECORDS {
                let excess = records.len() - MAX_DOWNLOAD_RECORDS;
                records.drain(0..excess);
            }
            store.downloads = records;
        }
        store
    }

    fn path_for(&self, name: &str) -> PathBuf {
        self.dir.join(format!("{}.dat", name))
    }

    fn read_json<T: for<'de> Deserialize<'de>>(&mut self, name: &str) -> Option<T> {
        let path = self.path_for(name);
        let data = match fs::read(&path) {
            Ok(d) => d,
            Err(_) => return None,
        };
        if let Some(plain) = open_sealed(&data) {
            return match serde_json::from_slice::<T>(&plain) {
                Ok(v) => Some(v),
                Err(e) => {
                    self.load_warnings.push(format!("Could not parse {}: {}", name, e));
                    None
                }
            };
        }
        // Migration path: older/plaintext JSON written by development builds.
        if data.first() == Some(&b'{') || data.first() == Some(&b'[') {
            if let Ok(v) = serde_json::from_slice::<T>(&data) {
                return Some(v);
            }
        }
        self.load_warnings.push(format!("Could not decrypt {}", name));
        None
    }

    fn write_json<T: Serialize>(&self, name: &str, value: &T) {
        let plain = match serde_json::to_vec(value) {
            Ok(p) => p,
            Err(_) => return,
        };
        let sealed = match seal(&plain) {
            Some(s) => s,
            None => {
                crate::log::warn(&format!("DPAPI unavailable; could not persist {}", name));
                return;
            }
        };
        if let Err(e) = atomic_write(&self.path_for(name), &sealed) {
            crate::log::warn(&format!("Failed to save {}: {}", name, e));
        }
    }

    pub fn save_settings(&self) {
        self.write_json("settings", &self.settings);
    }

    pub fn save_bookmarks(&self) {
        self.write_json("bookmarks", &self.bookmarks);
    }

    pub fn save_history(&self) {
        self.write_json("history", &self.history);
    }

    pub fn save_downloads(&self) {
        // Private-tab downloads are shown for the session but never persisted.
        let persisted: Vec<&DownloadRecord> =
            self.downloads.iter().filter(|d| !d.is_private).collect();
        self.write_json("downloads", &persisted);
    }

    // ---- bookmarks ----

    pub fn bookmark_for_url(&self, url: &str) -> Option<&Bookmark> {
        let neg = search::normalize_url(url);
        self.bookmarks.iter().find(|b| search::normalize_url(&b.url) == neg)
    }

    pub fn add_bookmark(&mut self, title: String, url: String) -> Bookmark {
        if let Some(existing) = self.bookmarks.iter_mut().find(|b| b.url == url) {
            if !title.trim().is_empty() {
                existing.title = title.trim().to_string();
            }
            let updated = existing.clone();
            self.save_bookmarks();
            return updated;
        }
        let b = Bookmark {
            id: unique_id("b"),
            title: if title.trim().is_empty() {
                search::host_of(&url)
            } else {
                title.trim().chars().take(200).collect()
            },
            url,
            added_at: now_ms(),
        };
        // Newest bookmarks first (matches the manager and new-tab ordering).
        self.bookmarks.insert(0, b.clone());
        self.save_bookmarks();
        b
    }

    pub fn update_bookmark(&mut self, id: &str, title: &str) -> bool {
        if let Some(b) = self.bookmarks.iter_mut().find(|b| b.id == id) {
            let t = title.trim();
            if !t.is_empty() {
                b.title = t.chars().take(200).collect();
                self.save_bookmarks();
                return true;
            }
        }
        false
    }

    pub fn remove_bookmark(&mut self, id: &str) -> bool {
        let before = self.bookmarks.len();
        self.bookmarks.retain(|b| b.id != id);
        let changed = self.bookmarks.len() != before;
        if changed {
            self.save_bookmarks();
        }
        changed
    }

    // ---- history ----

    /// Record a visit. Returns true when the stored history changed.
    pub fn record_visit(&mut self, url: &str, title: &str) -> bool {
        if !search::is_web_url(url) {
            return false;
        }
        let now = now_ms();
        let clean_title = clean_title(title, url);
        if let Some(last) = self.history.last_mut() {
            if last.url == url && now - last.visited_at < 120_000 {
                let changed = last.title != clean_title;
                last.title = clean_title;
                last.visited_at = now;
                if changed {
                    self.save_history();
                } else {
                    // Refresh timestamp without rewriting the whole file every time.
                    // Cheap enough for <= 5000 records; keeps ordering accurate.
                    self.save_history();
                }
                return true;
            }
        }
        self.history.push(HistoryEntry {
            id: unique_id("h"),
            url: url.to_string(),
            title: clean_title,
            visited_at: now,
        });
        if self.history.len() > MAX_HISTORY {
            let excess = self.history.len() - MAX_HISTORY;
            self.history.drain(0..excess);
        }
        self.save_history();
        true
    }

    /// Update the title of the most recent visit for a URL after <title> settles.
    pub fn update_recent_title(&mut self, url: &str, title: &str) -> bool {
        let clean = clean_title(title, url);
        if clean.is_empty() {
            return false;
        }
        let now = now_ms();
        if let Some(entry) = self.history.iter_mut().rev().find(|e| e.url == url) {
            if now - entry.visited_at < 15_000 && entry.title != clean {
                entry.title = clean;
                self.save_history();
                return true;
            }
        }
        false
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
        self.save_history();
    }

    pub fn delete_history(&mut self, id: &str) -> bool {
        let before = self.history.len();
        self.history.retain(|e| e.id != id);
        let changed = self.history.len() != before;
        if changed {
            self.save_history();
        }
        changed
    }

    /// Delete all history entries whose URL host matches `domain`.
    pub fn delete_history_domain(&mut self, domain: &str) -> usize {
        let before = self.history.len();
        let d = domain.trim_start_matches("www.").to_ascii_lowercase();
        self.history.retain(|e| {
            let host = search::host_of(&e.url).to_ascii_lowercase();
            !(host == d || host.ends_with(&format!(".{}", d)))
        });
        let removed = before - self.history.len();
        if removed > 0 {
            self.save_history();
        }
        removed
    }

    pub fn query_history(&self, query: &str, limit: usize) -> Vec<HistoryEntry> {
        let q = query.trim().to_ascii_lowercase();
        self.history
            .iter()
            .rev()
            .filter(|e| {
                q.is_empty()
                    || e.title.to_ascii_lowercase().contains(&q)
                    || e.url.to_ascii_lowercase().contains(&q)
            })
            .take(limit)
            .cloned()
            .collect()
    }

    // ---- downloads ----

    pub fn upsert_download(&mut self, rec: DownloadRecord) {
        if let Some(existing) = self.downloads.iter_mut().find(|d| d.id == rec.id) {
            *existing = rec;
        } else {
            self.downloads.push(rec);
            if self.downloads.len() > MAX_DOWNLOAD_RECORDS {
                let excess = self.downloads.len() - MAX_DOWNLOAD_RECORDS;
                self.downloads.drain(0..excess);
            }
        }
        self.save_downloads();
    }

    pub fn remove_download(&mut self, id: u64) -> Option<DownloadRecord> {
        let idx = self.downloads.iter().position(|d| d.id == id)?;
        let rec = self.downloads.remove(idx);
        self.save_downloads();
        Some(rec)
    }

    pub fn clear_finished_downloads(&mut self) {
        self.downloads.retain(|d| d.is_active());
        self.save_downloads();
    }
}

fn clean_title(title: &str, url: &str) -> String {
    let t = title.trim();
    if t.is_empty() {
        format!("{} — {}", search::host_of(url), search::display_url(url))
    } else {
        t.chars().take(300).collect()
    }
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("dat.tmp");
    fs::write(&tmp, bytes)?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filename_sanitising() {
        assert_eq!(sanitize_filename("../../evil.exe", "download.bin"), "evil.exe");
        assert_eq!(sanitize_filename("C:\\Users\\a\\report.pdf", "download.bin"), "report.pdf");
        assert_eq!(sanitize_filename("a<b>:c?.txt", "download.bin"), "a_b__c_.txt");
        assert_eq!(sanitize_filename("CON", "download.bin"), "download.bin");
        assert_eq!(sanitize_filename("", "download.bin"), "download.bin");
        assert_eq!(sanitize_filename("..", "download.bin"), "download.bin");
        assert!(is_dangerous_download("setup.EXE"));
        assert!(is_dangerous_download("script.ps1"));
        assert!(!is_dangerous_download("photo.jpg"));
        assert!(!is_dangerous_download("archive.zip"));
    }

    #[test]
    fn file_is_dpapi_sealed() {
        let plain = br#"{"hello":"world"}"#;
        let sealed = seal(plain).expect("DPAPI should be available for the current user");
        assert!(sealed.starts_with(FILE_MAGIC));
        assert_ne!(&sealed[FILE_MAGIC.len()..], plain.as_slice());
        let opened = open_sealed(&sealed).expect("sealed file should open");
        assert_eq!(opened, plain);
        assert!(open_sealed(plain).is_none());
    }

    #[test]
    fn settings_sanitize() {
        let mut s = Settings::default();
        s.theme = "neon".into();
        s.accent = "bogus".into();
        s.search_provider = "unknown".into();
        s.tracking_protection = "ultra".into();
        s.sleep_minutes = 9999;
        s.sanitize();
        assert_eq!(s.theme, "system");
        assert_eq!(s.accent, "kiwi");
        assert_eq!(s.search_provider, "google");
        assert_eq!(s.tracking_protection, "balanced");
        assert_eq!(s.sleep_minutes, 240);
    }

    #[test]
    fn store_round_trip() {
        let dir = std::env::temp_dir().join(format!("kiwi-test-{}", unique_id("t")));
        let _ = fs::remove_dir_all(&dir);
        {
            let mut store = Store::load(dir.clone());
            assert_eq!(store.settings.search_provider, "google");
            store.add_bookmark("Example".into(), "https://example.com/".into());
            assert!(store.record_visit("https://example.com/", "Example Domain"));
            assert!(store.record_visit("https://example.com/", "Example Domain"));
            assert_eq!(store.history.len(), 1);
            assert!(store.record_visit("https://rust-lang.org/", "Rust"));
            assert_eq!(store.history.len(), 2);
            assert_eq!(store.query_history("rust", 10).len(), 1);
            store.settings.accent = "ocean".into();
            store.save_settings();
        }
        let store = Store::load(dir.clone());
        assert_eq!(store.settings.accent, "ocean");
        assert_eq!(store.bookmarks.len(), 1);
        assert_eq!(store.bookmarks[0].title, "Example");
        assert_eq!(store.history.len(), 2);
        assert_eq!(store.history[1].title, "Rust");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn interrupted_downloads_are_finalised_on_load() {
        let dir = std::env::temp_dir().join(format!("kiwi-test-{}", unique_id("t")));
        let _ = fs::remove_dir_all(&dir);
        {
            let mut store = Store::load(dir.clone());
            store.upsert_download(DownloadRecord {
                id: 7,
                url: "https://example.com/big.bin".into(),
                filename: "big.bin".into(),
                path: "C:\\Users\\test\\Downloads\\big.bin".into(),
                state: "in_progress".into(),
                ..Default::default()
            });
        }
        let store = Store::load(dir.clone());
        assert_eq!(store.downloads.len(), 1);
        assert_eq!(store.downloads[0].state, "interrupted");
        assert!(!store.downloads[0].is_active());
        let _ = fs::remove_dir_all(&dir);
    }
}
