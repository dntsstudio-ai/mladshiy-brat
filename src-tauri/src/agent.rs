//! Инструменты собственного агента: поиск по проекту, точечная правка, отмена.
use crate::Msg;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Прежнее содержимое изменённых файлов (None — файла не было). Живёт до закрытия программы.
static UNDO: Mutex<Vec<(PathBuf, Option<Vec<u8>>)>> = Mutex::new(Vec::new());

pub fn remember(path: &Path) -> Result<(), String> {
    let old = match std::fs::read(path) {
        Ok(b) => Some(b),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("Не удалось сохранить копию перед изменением: {e}")),
    };
    if let Ok(mut u) = UNDO.lock() {
        u.push((path.to_path_buf(), old));
        if u.len() > 100 {
            u.remove(0);
        }
    }
    Ok(())
}

pub fn undo() -> Result<String, String> {
    let mut u = UNDO.lock().map_err(|e| e.to_string())?;
    let (path, old) = u.last().ok_or("Отменять нечего")?;
    match old {
        Some(b) => std::fs::write(path, b),
        None => std::fs::remove_file(path),
    }
    .map_err(|e| e.to_string())?;
    let msg = format!("Отменено изменение: {}", path.display());
    u.pop();
    Ok(msg)
}

pub fn edit(path: &Path, old: &str, new: &str) -> Result<String, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("Не удалось прочитать: {e}"))?;
    let n = if old.is_empty() { 0 } else { text.matches(old).count() };
    if n != 1 {
        return Err(format!("Фрагмент old должен встречаться ровно один раз, найдено: {n}"));
    }
    remember(path)?;
    std::fs::write(path, text.replacen(old, new, 1)).map_err(|e| e.to_string())?;
    Ok(format!("Изменён файл {}", path.display()))
}

pub fn search(dir: &str, query: &str) -> Result<String, String> {
    if dir.trim().is_empty() || query.is_empty() {
        return Err("Нужны папка проекта и строка поиска".into());
    }
    let root = PathBuf::from(dir);
    let mut stack = vec![root.clone()];
    let mut hits = Vec::new();
    let mut seen = 0;
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(d).into_iter().flatten().flatten() {
            let Ok(kind) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if kind.is_dir() {
                if !matches!(name.as_str(), ".git" | "node_modules" | "target" | "dist") {
                    stack.push(e.path());
                }
                continue;
            }
            seen += 1;
            if !kind.is_file() || seen > 5000 || e.metadata().map(|m| m.len() > 1_000_000).unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
            for (i, line) in text.lines().enumerate().filter(|(_, l)| l.contains(query)) {
                let p = e.path();
                let rel = p.strip_prefix(&root).unwrap_or(&p);
                hits.push(format!("{}:{}: {}", rel.display(), i + 1, crate::truncate_chars(line.trim(), 160)));
                if hits.len() >= 60 {
                    return Ok(hits.join("\n"));
                }
            }
        }
    }
    Ok(if hits.is_empty() { "Ничего не найдено".into() } else { hits.join("\n") })
}

/// Без вопроса разрешается только чтение строго внутри папки проекта.
pub fn is_safe_read(tool: &str, path: &str, project: &str) -> bool {
    if project.trim().is_empty() {
        return false;
    }
    if tool == "search_files" {
        return true;
    }
    if !matches!(tool, "read_file" | "list_dir") {
        return false;
    }
    let target = if path.is_empty() { PathBuf::from(project) } else { crate::resolve_path(path, project) };
    match (target.canonicalize(), Path::new(project).canonicalize()) {
        (Ok(t), Ok(root)) => t.starts_with(root),
        _ => false,
    }
}

/// Сокращает старые результаты инструментов, чтобы длинная задача не вытеснила саму задачу.
pub fn shrink(msgs: &mut [Msg]) {
    let old: Vec<usize> = (0..msgs.len()).filter(|&i| msgs[i].content.starts_with("<tool_response>")).collect();
    for &i in old.iter().rev().skip(3) {
        if msgs[i].content.chars().count() > 500 {
            msgs[i].content = format!("{}…\n(сокращено)\n</tool_response>", crate::truncate_chars(&msgs[i].content, 400));
        }
    }
}

/// Памятка для слабых моделей: короткие правила и пример вызова.
pub const RULES: &str = "\n\nПРАВИЛА РАБОТЫ (соблюдай всегда):\n\
1. За один ответ — только один вызов инструмента, затем остановись и жди результат.\n\
2. Не знаешь, где что лежит, — сначала list_dir или search_files. Не угадывай пути.\n\
3. Перед edit_file прочитай файл и скопируй old в точности.\n\
4. После правки прочитай изменённое место и проверь результат.\n\
5. Одна и та же ошибка дважды — смени способ. Трижды — остановись и спроси владельца.\n\
6. Не говори «сделано», если инструмент этого не подтвердил.\n\
7. Просят сделать — делай сразу инструментами. Не пиши план вместо работы и не вставляй код файла в ответ: создавай файл через write_file.\n\
8. Обычные решения (дизайн, названия, структура) принимай сам и коротко сообщай выбор. Спрашивай только если без ответа нельзя или действие опасно. «Выбери сам» — больше не переспрашивай.\n\
9. Создавать папки отдельно не нужно: write_file создаёт их сам.\n\
9a. Файлы пиши законченными, без заглушек; в HTML подключай свои css и js. Перед ответом «готово» проверь, что выполнены все части задачи.\n\
10. Важный факт о проекте (как собрать, где что находится) сохраняй через remember.\n\
Пример:\n<tool_call>\n{\"name\": \"search_files\", \"arguments\": {\"query\": \"main\"}}\n</tool_call>";

/// Заметки по проекту лежат в папке хранения, а не в самом проекте: чужой репозиторий не может их подменить.
fn memory_file(data_dir: &str, project: &str) -> PathBuf {
    let mut key: Vec<char> = project.trim().to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).collect();
    let cut = key.len().saturating_sub(80);
    key.drain(..cut);
    let name: String = key.into_iter().collect();
    Path::new(data_dir).join("agent-memory").join(format!("{name}.md"))
}

pub fn memory(data_dir: &str, project: &str) -> String {
    let text = std::fs::read_to_string(memory_file(data_dir, project)).unwrap_or_default();
    let skip = text.chars().count().saturating_sub(2000);
    text.chars().skip(skip).collect()
}

pub fn add_memory(data_dir: &str, project: &str, note: &str) -> Result<String, String> {
    if note.trim().is_empty() {
        return Err("Пустая заметка".into());
    }
    let path = memory_file(data_dir, project);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut text = std::fs::read_to_string(&path).unwrap_or_default();
    text.push_str(&format!("- {}\n", note.trim()));
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok("Запомнил".into())
}

/// «Разрешить всё» действует только на файлы проекта и только до конца текущей задачи.
pub static ALLOW_FILES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn allow_files() {
    ALLOW_FILES.store(true, std::sync::atomic::Ordering::SeqCst);
}

pub fn is_project_file_op(tool: &str, path: &str, project: &str) -> bool {
    if !matches!(tool, "read_file" | "list_dir" | "search_files" | "write_file" | "edit_file") || project.trim().is_empty() {
        return false;
    }
    if tool == "search_files" {
        return true;
    }
    let target = crate::resolve_path(path, project);
    if target.components().any(|c| c == std::path::Component::ParentDir) {
        return false;
    }
    let Ok(root) = Path::new(project).canonicalize() else { return false };
    // Для нового файла проверяем ближайшую существующую папку (ссылки наружу раскрываются).
    target.ancestors().find(|a| a.symlink_metadata().is_ok())
        .and_then(|a| a.canonicalize().ok())
        .is_some_and(|a| a.starts_with(root))
}

/// Большое содержимое файла не держим в истории: оно уже на диске и съедает контекст.
pub fn compact_call(name: &str, args: &serde_json::Value, text: String) -> String {
    if name == "write_file" && args["content"].as_str().is_some_and(|c| c.len() > 1500) {
        let call = serde_json::json!({"name": name, "arguments": {"path": args["path"]}});
        return format!("<tool_call>\n{call}\n</tool_call>");
    }
    text
}

/// Простая проверка сайта перед «готово»: заглушки и неподключённые css/js.
pub fn web_check(written: &[PathBuf]) -> Option<String> {
    let mut problems = Vec::new();
    for html in written.iter().filter(|p| p.extension().is_some_and(|e| e == "html")) {
        let Ok(text) = std::fs::read_to_string(html) else { continue };
        let name = html.file_name()?.to_string_lossy().to_string();
        if text.contains("Здесь будет") {
            problems.push(format!("{name}: остались заглушки «Здесь будет…»"));
        }
        for f in written.iter().filter(|f| f.parent() == html.parent()) {
            let linked = f.extension().is_some_and(|e| e == "css" || e == "js");
            let file = f.file_name()?.to_string_lossy().to_string();
            if linked && !text.contains(&file) {
                problems.push(format!("{name}: не подключён {file}"));
            }
        }
    }
    (!problems.is_empty()).then(|| format!("Проверка перед завершением нашла проблемы: {}. Исправь инструментами (перепиши файл целиком).", problems.join("; ")))
}

static INBOX: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Сообщение, отправленное пока агент работает: он прочтёт его после текущего шага.
#[tauri::command]
pub fn interject(text: String) {
    if let Ok(mut v) = INBOX.lock() {
        v.push(text);
    }
}

pub fn take_inbox() -> Vec<String> {
    INBOX.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default()
}

pub const SITE_FILES: [(&str, &str); 3] = [
    ("index.html", "Полная HTML-страница: шапка, о компании, услуги, контакты. Подключи style.css и script.js. До 80 строк."),
    ("style.css", "Современный адаптивный стиль для этой разметки. До 100 строк."),
    ("script.js", "Короткий скрипт: плавная прокрутка по меню. До 30 строк."),
];

/// Новый сайт: просят сделать, о сайте шла речь, а index.html в папке ещё нет.
pub fn wants_new_site(last: &str, history: &str, project: &str) -> bool {
    let last = last.to_lowercase();
    let verb = ["сдела", "созда", "придума", "oluştur", "yap", "create", "make"].iter().any(|k| last.contains(k));
    let site = ["сайт", "site", "лендинг"].iter().any(|k| history.to_lowercase().contains(k));
    verb && site && !Path::new(project).join("index.html").exists()
}

/// Подключает css и js, если модель забыла это сделать.
pub fn link_assets(html: String) -> String {
    let mut h = html;
    for (name, tag, before) in [("style.css", "<link rel=\"stylesheet\" href=\"style.css\">", "</head>"),
                                ("script.js", "<script src=\"script.js\"></script>", "</body>")] {
        let attr = if name.ends_with("css") { format!("href=\"{name}\"") } else { format!("src=\"{name}\"") };
        if !h.contains(&attr) {
            match h.find(before) {
                Some(i) => h.insert_str(i, &format!("{tag}\n")),
                None => h.push_str(tag),
            }
        }
    }
    h
}

/// Правка готового сайта: какие файлы переписать. Пусто — это не просьба о правке.
pub fn site_edit_files(last: &str, project: &str) -> Vec<(&'static str, &'static str)> {
    let last = last.to_lowercase();
    let has = |keys: &[&str]| keys.iter().any(|k| last.contains(k));
    let change = ["измен", "обнов", "добав", "сдела", "исправ", "передела", "убер", "удали", "фон", "цвет", "стил", "дизайн", "красив", "светл", "темн", "тёмн", "не связан", "возьми", "кнопк", "текст", "güncelle", "değiştir", "ekle"];
    if project.trim().is_empty() || !Path::new(project).join("index.html").is_file() || !has(&change) {
        return vec![];
    }
    let mut files = Vec::new();
    if has(&["добав", "убер", "удали", "текст", "раздел", "секци", "кнопк", "заголов", "ekle"]) {
        files.push(SITE_FILES[0]);
    }
    files.push(SITE_FILES[1]);
    if has(&["скрипт", "анимац", "кнопк", "меню"]) {
        files.push(SITE_FILES[2]);
    }
    files
}
