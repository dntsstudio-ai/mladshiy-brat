//! «Монитор Нейла»: отдельное окно, где видно, какую страницу смотрит агент.
//! У этого окна нет доступа к командам программы (capabilities только для "main").
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn attach(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

pub fn show(url: &str) {
    let Some(app) = APP.get() else { return };
    let Ok(u) = reqwest::Url::parse(url) else { return };
    if !matches!(u.scheme(), "http" | "https") {
        return;
    }
    let title = format!("Монитор Нейла — {url}");
    #[allow(unused_mut)]
    if let Some(mut w) = app.get_webview_window("monitor") {
        let _ = w.set_title(&title);
        let _ = w.navigate(u);
    } else {
        let _ = WebviewWindowBuilder::new(app, "monitor", WebviewUrl::External(u))
            .title(title)
            .inner_size(900.0, 650.0)
            .focused(false)
            .build();
    }
}
