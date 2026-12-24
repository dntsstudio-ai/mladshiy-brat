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
<<<<<<< HEAD
7. Просят сделать — делай сразу инструментами. Не пиши план вместо работы и не вставляй код файла в ответ: создавай файл через write_file.\n\
8. Обычные решения (дизайн, названия, структура) принимай сам и коротко сообщай выбор. Спрашивай только если без ответа нельзя или действие опасно. «Выбери сам» — больше не переспрашивай.\n\
9. Важный факт о проекте (как собрать, где что находится) сохраняй через remember.\n\
=======
7. Важный факт о проекте (как собрать, где что находится) сохраняй через remember.\n\
>>>>>>> a799be2796a63bad1809bf5841a6294914183a54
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
