//! Протокол инструментов в родном формате Qwen: схемы, разбор вызова, проверка аргументов.
use serde_json::{json, Value};
use std::path::Path;

/// имя, описание, обязательные строковые параметры
const TOOLS: &[(&str, &str, &[&str])] = &[
    ("list_dir", "Показать файлы в папке (path может быть \".\")", &["path"]),
    ("read_file", "Прочитать текстовый файл", &["path"]),
    ("write_file", "Создать или перезаписать файл. Передай ТОЛЬКО path: содержимое попросят отдельно", &["path"]),
    ("edit_file", "Заменить один точный фрагмент файла", &["path", "old", "new"]),
    ("search_files", "Найти строку во всех файлах проекта", &["query"]),
    ("run_command", "Выполнить команду Windows (сборка, тесты)", &["command"]),
    ("undo_edit", "Отменить последнее изменение файла", &[]),
    ("remember", "Сохранить заметку о проекте", &["text"]),
    ("web_search", "Поиск в интернете", &["query"]),
    ("web_fetch", "Прочитать веб-страницу", &["url"]),
];

pub fn system_block() -> String {
    let mut s = String::from("\n\n# Tools\n\nYou may call one or more functions to assist with the user query.\n\nYou are provided with function signatures within <tools></tools> XML tags:\n<tools>");
    for (name, desc, params) in TOOLS {
        let props: serde_json::Map<String, Value> = params.iter().map(|p| (p.to_string(), json!({"type": "string"}))).collect();
        let f = json!({"type": "function", "function": {"name": name, "description": desc,
            "parameters": {"type": "object", "properties": props, "required": params}}});
        s.push('\n');
        s.push_str(&f.to_string());
    }
    s.push_str("\n</tools>\n\nFor each function call, return a json object with function name and arguments within <tool_call></tool_call> XML tags:\n<tool_call>\n{\"name\": <function-name>, \"arguments\": <args-json-object>}\n</tool_call>");
    s
}

fn unfence(t: &str) -> &str {
    let t = t.trim();
    match t.strip_prefix("```").and_then(|r| r.strip_suffix("```")) {
        Some(r) => r.strip_prefix("json").unwrap_or(r).trim(),
        None => t,
    }
}

/// Вызов — это блок <tool_call> или ответ, ЦЕЛИКОМ состоящий из JSON известного инструмента.
/// Команды из середины обычного текста не выполняются.
pub fn extract(text: &str) -> Option<String> {
    if let Some((_, rest)) = text.split_once("<tool_call>") {
        let inner = rest.split("</tool_call>").next().unwrap_or(rest);
        return Some(unfence(inner).to_string());
    }
    let body = unfence(text);
    let v: Value = serde_json::from_str(body).ok()?;
    let name = v["name"].as_str()?;
    (TOOLS.iter().any(|t| t.0 == name) && v["arguments"].is_object()).then(|| body.to_string())
}

pub fn validate(name: &str, args: &Value, project: &str) -> Result<(), String> {
    let Some((_, _, params)) = TOOLS.iter().find(|t| t.0 == name) else {
        return Err(format!("Ошибка: нет инструмента «{name}». Доступны: {}", TOOLS.iter().map(|t| t.0).collect::<Vec<_>>().join(", ")));
    };
    for p in *params {
        let Some(v) = args[*p].as_str() else {
            return Err(format!("Ошибка: у {name} нет строкового аргумента «{p}». Повтори вызов полностью."));
        };
        // content и new могут быть пустыми, остальное — нет
        if v.trim().is_empty() && !matches!(*p, "content" | "new") {
            return Err(format!("Ошибка: аргумент «{p}» пуст."));
        }
    }
    let writes = matches!(name, "write_file" | "edit_file");
    if writes && project.trim().is_empty() && !Path::new(args["path"].as_str().unwrap_or("")).is_absolute() {
        return Err("Ошибка: не выбрана папка проекта. Попроси владельца указать её над чатом.".into());
    }
    Ok(())
}

/// Путь из вызова write_file, даже если модель испортила JSON большим содержимым.
pub fn broken_write_path(raw: &str) -> Option<String> {
    if !raw.contains("write_file") {
        return None;
    }
    let rest = raw.split_once("\"path\"")?.1.split_once(':')?.1.trim_start().strip_prefix('"')?;
    let path = rest.split('"').next()?.replace("\\\\", "\\");
    (!path.is_empty() && !path.contains('\n')).then_some(path)
}

/// Содержимое файла из ответа: берём блок ``` если он есть, иначе весь текст.
pub fn file_body(reply: &str) -> String {
    let body = match reply.split_once("```") {
        Some((_, rest)) => {
            let rest = rest.split_once('\n').map(|x| x.1).unwrap_or("");
            rest.rsplit_once("```").map(|x| x.0).unwrap_or(rest)
        }
        None => reply,
    };
    format!("{}\n", body.trim())
}
