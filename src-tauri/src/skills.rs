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

fn markdown(dir: &std::path::Path, depth: u8, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(kind) = e.file_type() else { continue };
        if kind.is_dir() && depth < 6 {
            markdown(&e.path(), depth + 1, out);
        } else if kind.is_file() && e.path().extension().is_some_and(|x| x == "md") && out.len() < 400 {
            out.push(e.path());
        }
    }
}

/// Не больше двух подходящих навыков. «ключи:» в первой строке важнее всего;
/// для чужих наборов (SKILL.md) сравниваются слова из имени и начала файла.
pub fn pick(data_dir: &str, task: &str) -> Vec<(String, String)> {
    let task = task.to_lowercase();
    let words: std::collections::HashSet<&str> = task.split(|c: char| !c.is_alphanumeric() && c != '-').filter(|w| w.chars().count() >= 4).collect();
    let Ok(root) = folder(data_dir) else { return vec![] };
    let mut paths = Vec::new();
    markdown(&root, 0, &mut paths);
    let mut found = Vec::new();
    for p in paths {
        let Ok(text) = std::fs::read_to_string(&p) else { continue };
        let text = text.trim_start_matches('\u{feff}');
        let name = p.strip_prefix(&root).unwrap_or(&p).to_string_lossy().to_string();
        let parent = p.parent().and_then(|d| d.file_name()).map(|d| d.to_string_lossy().to_lowercase()).unwrap_or_default();
        let (score, body) = match text.split_once('\n').and_then(|(h, b)| h.strip_prefix("ключи:").map(|k| (k, b))) {
            Some((keys, body)) => (10 * keys.split(',').map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty() && task.contains(k.as_str())).count(), body),
            None => {
                let head = crate::truncate_chars(text, 400).to_lowercase();
                let named = if parent != "skills" && words.contains(parent.as_str()) { 20 } else { 0 };
                (named + words.iter().filter(|w| head.contains(**w)).count(), text)
            }
        };
        if score >= 2 {
            found.push((score, name, crate::truncate_chars(body.trim(), 1200)));
        }
    }
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().take(2).map(|(_, n, b)| (n, b)).collect()
}

/// Скачивает репозиторий GitHub и копирует из него только .md в папку навыков.
#[tauri::command]
pub async fn install_skills(app: tauri::AppHandle, url: String) -> Result<String, String> {
    let rest = url.trim().strip_prefix("https://github.com/").ok_or("Нужна ссылка вида https://github.com/владелец/репозиторий")?;
    let mut parts = rest.split('/');
    let ok = |s: &&str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let owner = parts.next().filter(ok).ok_or("Неверный владелец")?;
    let repo = parts.next().map(|r| r.trim_end_matches(".git")).filter(ok).ok_or("Неверное имя репозитория")?;
    let zip_url = format!("https://codeload.github.com/{owner}/{repo}/zip/HEAD");
    let bytes = reqwest::get(&zip_url).await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?
        .bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > 40_000_000 {
        return Err("Репозиторий слишком большой (больше 40 МБ)".into());
    }
    let tmp = std::env::temp_dir().join(format!("neil-skills-{owner}-{repo}"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let zip = tmp.join("repo.zip");
    std::fs::write(&zip, &bytes).map_err(|e| e.to_string())?;
    let done = std::process::Command::new("tar").arg("-xf").arg(&zip).arg("-C").arg(&tmp).status().map_err(|e| e.to_string())?;
    if !done.success() {
        return Err("Не удалось распаковать".into());
    }
    let mut files = Vec::new();
    markdown(&tmp, 0, &mut files);
    let dest = folder(&crate::load_settings(&app).data_dir)?.join(format!("{owner}-{repo}"));
    for f in &files {
        let target = dest.join(f.strip_prefix(&tmp).map_err(|e| e.to_string())?);
        if let Some(d) = target.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        std::fs::copy(f, target).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_dir_all(&tmp);
    Ok(format!("Установлено файлов: {}. Просмотри их в папке навыков.", files.len()))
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
