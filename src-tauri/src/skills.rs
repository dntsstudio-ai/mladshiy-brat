//! Навыки: Markdown-файлы в <хранилище>/skills. Первая строка «ключи: …» решает, когда навык включается.
use std::path::PathBuf;

const DEFAULTS: &[(&str, &str)] = &[
    ("sites.md", "ключи: сайт, html, лендинг, site\nДелай index.html, style.css и script.js, подключи их в HTML. Дизайн выбирай сам. Тексты настоящие, без заглушек."),
    ("debug.md", "ключи: ошибк, исправ, не работает, падает, traceback\nСначала воспроизведи ошибку командой, прочитай файл, исправь одну причину и запусти снова."),
    ("build.md", "ключи: собер, сборк, тест, build\nНайди в проекте способ сборки (package.json, Cargo.toml, README), запусти и прочитай вывод."),
];

fn folder(data_dir: &str) -> Result<PathBuf, String> {
    let d = PathBuf::from(data_dir).join("skills");
    if !d.is_dir() {
        std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
        for (name, text) in DEFAULTS {
            std::fs::write(d.join(name), text).map_err(|e| e.to_string())?;
        }
    }
    Ok(d)
}

/// Не больше двух подходящих навыков: (имя файла, текст).
pub fn pick(data_dir: &str, task: &str) -> Vec<(String, String)> {
    let task = task.to_lowercase();
    let Ok(dir) = folder(data_dir) else { return vec![] };
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
        let Some((head, body)) = text.split_once('\n') else { continue };
        let Some(keys) = head.trim_start_matches('\u{feff}').strip_prefix("ключи:") else { continue };
        if keys.split(',').map(|k| k.trim().to_lowercase()).any(|k| !k.is_empty() && task.contains(&k)) {
            out.push((e.file_name().to_string_lossy().to_string(), crate::truncate_chars(body.trim(), 800)));
            if out.len() == 2 {
                break;
            }
        }
    }
    out
}

#[tauri::command]
pub fn open_skills(app: tauri::AppHandle) -> Result<(), String> {
    let dir = folder(&crate::load_settings(&app).data_dir)?;
    std::process::Command::new("explorer").arg(dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

const PROFILE: &[&str] = &["skills", "lessons", "agent-memory", "knowledge", "chats"];

/// Перенос на другой компьютер: один zip в «Документах». Настройки и ключи не входят.
#[tauri::command]
pub fn profile_transfer(app: tauri::AppHandle, import: bool) -> Result<String, String> {
    use tauri::Manager;
    let data = crate::load_settings(&app).data_dir;
    let zip = app.path().document_dir().map_err(|e| e.to_string())?.join("neil-profile.zip");
    let mut c = std::process::Command::new("tar");
    if import {
        if !zip.is_file() {
            return Err(format!("Нет файла {}", zip.display()));
        }
        c.arg("-xf").arg(&zip).arg("-C").arg(&data);
    } else {
        c.arg("-a").arg("-cf").arg(&zip).arg("-C").arg(&data);
        c.args(PROFILE.iter().filter(|d| PathBuf::from(&data).join(d).is_dir()));
    }
    if c.status().map_err(|e| e.to_string())?.success() {
        Ok(format!("Готово: {}", zip.display()))
    } else {
        Err("Не получилось (ошибка tar)".into())
    }
}
