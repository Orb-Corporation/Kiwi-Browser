#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod assets;
mod engine;
mod log;
mod search;
mod store;
mod win;

fn main() {
    let started = std::time::Instant::now();
    let data_dir = store::resolve_data_dir();
    let _ = std::fs::create_dir_all(&data_dir);
    log::init(&data_dir);
    log::info(&format!("Kiwi {} starting", env!("CARGO_PKG_VERSION")));
    std::panic::set_hook(Box::new(|info| {
        log::error(&format!("Panic: {}", info));
    }));

    if std::env::var("KIWI_HIDE_CONSOLE").is_ok() {
        win::hide_console_window();
    }

    let guard = match win::acquire_single_instance(&data_dir) {
        Some(g) => g,
        None => {
            log::warn("Another Kiwi instance is already using this data directory");
            return;
        }
    };

    app::run(data_dir, guard, started);
}
