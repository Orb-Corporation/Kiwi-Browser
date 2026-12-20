fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("ui/kiwi.ico");
        res.set("ProductName", "Kiwi");
        res.set("FileDescription", "Kiwi Browser");
        res.set("CompanyName", "Orb Corporation");
        if let Err(e) = res.compile() {
            eprintln!("winresource failed: {e}");
        }
    }
}
