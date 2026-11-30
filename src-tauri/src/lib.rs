use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, Manager};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// ───────────── Настройки ─────────────

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Settings {
    data_dir: String,
    ollama_url: String,
    model: String,
    system_prompt: String,
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    if let Ok(p) = settings_path(app) {
        if let Ok(s) = fs::read_to_string(p) {
            if let Ok(v) = serde_json::from_str::<Settings>(&s) {
                return v;
            }
        }
    }
    let data_dir = app
        .path()
        .app_data_dir()
        .map(|p| p.join("data").to_string_lossy().to_string())
        .unwrap_or_else(|_| "data".into());
    Settings {
        data_dir,
        ollama_url: "http://127.0.0.1:11434".into(),
        model: "qwen2.5:3b".into(),
        system_prompt: "Ты — «Младший брат», дружелюбный и толковый ИИ-помощник. Отвечай по-русски, если не попросили иначе. Будь честным: если не знаешь — так и скажи.".into(),
    }
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Settings {
    load_settings(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, mut settings: Settings) -> Result<(), String> {
    settings.ollama_url = settings.ollama_url.trim().trim_end_matches('/').to_string();
    settings.data_dir = settings.data_dir.trim().to_string();
    if settings.data_dir.is_empty() {
        return Err("Укажи папку хранения".into());
    }
    fs::create_dir_all(PathBuf::from(&settings.data_dir).join("knowledge"))
        .map_err(|e| format!("Не удалось создать папку: {e}"))?;
    let json = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(settings_path(&app)?, json).map_err(|e| e.to_string())
}

// ───────────── Память: хранение со сжатием zstd ─────────────

#[derive(Serialize, Deserialize)]
struct StoredDoc {
    id: String,
    name: String,
    added: u64,
    raw_bytes: u64,
    chunks: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DocInfo {
    id: String,
    name: String,
    added: u64,
    raw_bytes: u64,
    stored_bytes: u64,
    chunks: usize,
}

fn kb_dir(s: &Settings) -> Result<PathBuf, String> {
    let dir = PathBuf::from(&s.data_dir).join("knowledge");
    fs::create_dir_all(&dir).map_err(|e| format!("Папка хранения недоступна: {e}"))?;
    Ok(dir)
}

fn chunk_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for para in text.split("\n\n") {
        let para = para.trim();
        if para.is_empty() {
            continue;
        }
        let chars: Vec<char> = para.chars().collect();
        for piece in chars.chunks(1000) {
            let piece: String = piece.iter().collect();
            if cur.len() + piece.len() > 1000 && !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            if !cur.is_empty() {
                cur.push_str("\n\n");
            }
            cur.push_str(&piece);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn load_docs(s: &Settings) -> Result<Vec<(StoredDoc, u64)>, String> {
    let dir = kb_dir(s)?;
    let mut docs = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        let is_doc = path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.ends_with(".json.zst"))
            .unwrap_or(false);
        if !is_doc {
            continue;
        }
        let packed = match fs::read(&path) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let size = packed.len() as u64;
        if let Ok(raw) = zstd::decode_all(&packed[..]) {
            if let Ok(doc) = serde_json::from_slice::<StoredDoc>(&raw) {
                docs.push((doc, size));
            }
        }
    }
    docs.sort_by_key(|(d, _)| std::cmp::Reverse(d.added));
    Ok(docs)
}

fn info(d: &StoredDoc, stored: u64) -> DocInfo {
    DocInfo {
        id: d.id.clone(),
        name: d.name.clone(),
        added: d.added,
        raw_bytes: d.raw_bytes,
        stored_bytes: stored,
        chunks: d.chunks.len(),
    }
}

#[tauri::command]
fn add_doc(app: AppHandle, name: String, text: String) -> Result<DocInfo, String> {
    let s = load_settings(&app);
    let dir = kb_dir(&s)?;
    let chunks = chunk_text(&text);
    if chunks.is_empty() {
        return Err("Пустой документ".into());
    }
    let id = format!("{}{:03}", now_ms(), COUNTER.fetch_add(1, Ordering::Relaxed) % 1000);
    let doc = StoredDoc {
        id: id.clone(),
        name,
        added: now_ms(),
        raw_bytes: text.len() as u64,
        chunks,
    };
    let json = serde_json::to_vec(&doc).map_err(|e| e.to_string())?;
    let packed = zstd::encode_all(&json[..], 12).map_err(|e| e.to_string())?;
    fs::write(dir.join(format!("{id}.json.zst")), &packed).map_err(|e| e.to_string())?;
    Ok(info(&doc, packed.len() as u64))
}

#[tauri::command]
fn list_docs(app: AppHandle) -> Result<Vec<DocInfo>, String> {
    let s = load_settings(&app);
    Ok(load_docs(&s)?.iter().map(|(d, sz)| info(d, *sz)).collect())
}

#[tauri::command]
fn delete_doc(app: AppHandle, id: String) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Некорректный id".into());
    }
    let s = load_settings(&app);
    let path = kb_dir(&s)?.join(format!("{id}.json.zst"));
    fs::remove_file(path).map_err(|e| e.to_string())
}

// ───────────── Поиск по памяти (BM25) ─────────────

fn tokenize(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 2)
        .map(String::from)
        .collect()
}

fn search(docs: &[(StoredDoc, u64)], query: &str, k: usize) -> Vec<(String, String)> {
    let q = tokenize(query);
    if q.is_empty() {
        return vec![];
    }
    let mut items: Vec<(&str, &str, Vec<String>)> = Vec::new();
    for (d, _) in docs {
        for c in &d.chunks {
            items.push((d.name.as_str(), c.as_str(), tokenize(c)));
        }
    }
    if items.is_empty() {
        return vec![];
    }
    let n = items.len() as f64;
    let avgdl = items.iter().map(|i| i.2.len()).sum::<usize>() as f64 / n;
    let mut df: HashMap<&str, f64> = HashMap::new();
    for t in &q {
        let cnt = items.iter().filter(|i| i.2.contains(t)).count() as f64;
        df.insert(t.as_str(), cnt);
    }
    let (k1, b) = (1.5, 0.75);
    let mut scored: Vec<(f64, usize)> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let dl = item.2.len() as f64;
        let mut score = 0.0;
        for t in &q {
            let tf = item.2.iter().filter(|w| *w == t).count() as f64;
            if tf == 0.0 {
                continue;
            }
            let d = df[t.as_str()];
            let idf = (1.0 + (n - d + 0.5) / (d + 0.5)).ln();
            score += idf * tf * (k1 + 1.0) / (tf + k1 * (1.0 - b + b * dl / avgdl.max(1.0)));
        }
        if score > 0.0 {
            scored.push((score, idx));
        }
    }
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored
        .into_iter()
        .take(k)
        .map(|(_, i)| (items[i].0.to_string(), items[i].1.to_string()))
        .collect()
}

// ───────────── Ollama ─────────────

async fn stream_lines(resp: reqwest::Response, mut f: impl FnMut(serde_json::Value)) -> Result<(), String> {
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&line) {
                f(v);
            }
        }
    }
    Ok(())
}

const NO_OLLAMA: &str = "Не удалось подключиться к Ollama. Установи и запусти Ollama (ollama.com), затем проверь адрес в настройках.";

#[tauri::command]
async fn ollama_models(app: AppHandle) -> Result<Vec<String>, String> {
    let s = load_settings(&app);
    let r = reqwest::get(format!("{}/api/tags", s.ollama_url))
        .await
        .map_err(|_| NO_OLLAMA.to_string())?;
    let v: serde_json::Value = r.json().await.map_err(|e| e.to_string())?;
    Ok(v["models"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["name"].as_str().map(String::from)).collect())
        .unwrap_or_default())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PullEvent {
    status: String,
    percent: Option<f64>,
}

#[tauri::command]
async fn pull_model(app: AppHandle, name: String, on_event: Channel<PullEvent>) -> Result<(), String> {
    let s = load_settings(&app);
    let resp = reqwest::Client::new()
        .post(format!("{}/api/pull", s.ollama_url))
        .json(&serde_json::json!({ "name": name, "stream": true }))
        .send()
        .await
        .map_err(|_| NO_OLLAMA.to_string())?;
    stream_lines(resp, |v| {
        if let Some(e) = v["error"].as_str() {
            let _ = on_event.send(PullEvent { status: format!("Ошибка: {e}"), percent: None });
            return;
        }
        let status = v["status"].as_str().unwrap_or("").to_string();
        let percent = match (v["completed"].as_f64(), v["total"].as_f64()) {
            (Some(c), Some(t)) if t > 0.0 => Some(c / t * 100.0),
            _ => None,
        };
        let _ = on_event.send(PullEvent { status, percent });
    })
    .await?;
    let _ = on_event.send(PullEvent { status: "Готово".into(), percent: None });
    Ok(())
}

#[derive(Serialize, Deserialize, Clone)]
struct Msg {
    role: String,
    content: String,
}

#[derive(Serialize, Clone)]
#[serde(tag = "event", content = "data", rename_all = "camelCase")]
enum ChatEvent {
    Token(String),
    Sources(Vec<String>),
    Done,
    Error(String),
}

#[tauri::command]
async fn chat(
    app: AppHandle,
    messages: Vec<Msg>,
    use_memory: bool,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    let s = load_settings(&app);
    let mut msgs = vec![Msg { role: "system".into(), content: s.system_prompt.clone() }];

    if use_memory {
        if let Some(q) = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()) {
            let docs = load_docs(&s).unwrap_or_default();
            let hits = search(&docs, &q, 4);
            if !hits.is_empty() {
                let ctx = hits
                    .iter()
                    .map(|(n, c)| format!("[{n}]\n{c}"))
                    .collect::<Vec<_>>()
                    .join("\n\n---\n\n");
                msgs.push(Msg {
                    role: "system".into(),
                    content: format!(
                        "Фрагменты из базы знаний пользователя. Используй их, если они относятся к вопросу, иначе игнорируй.\n\n{ctx}"
                    ),
                });
                let mut names: Vec<String> = hits.into_iter().map(|(n, _)| n).collect();
                names.dedup();
                let _ = on_event.send(ChatEvent::Sources(names));
            }
        }
    }
    msgs.extend(messages);

    let resp = match reqwest::Client::new()
        .post(format!("{}/api/chat", s.ollama_url))
        .json(&serde_json::json!({ "model": s.model, "messages": msgs, "stream": true }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            let _ = on_event.send(ChatEvent::Error(NO_OLLAMA.into()));
            return Ok(());
        }
    };
    if !resp.status().is_success() {
        let t = resp.text().await.unwrap_or_default();
        let _ = on_event.send(ChatEvent::Error(format!(
            "Ollama ответила ошибкой: {t}\nВозможно, модель «{}» ещё не скачана — сделай это в «Настройках».",
            s.model
        )));
        return Ok(());
    }

    stream_lines(resp, |v| {
        if let Some(e) = v["error"].as_str() {
            let _ = on_event.send(ChatEvent::Error(e.to_string()));
        } else if let Some(t) = v["message"]["content"].as_str() {
            if !t.is_empty() {
                let _ = on_event.send(ChatEvent::Token(t.to_string()));
            }
        }
    })
    .await?;
    let _ = on_event.send(ChatEvent::Done);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            add_doc,
            list_docs,
            delete_doc,
            ollama_models,
            pull_model,
            chat
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска приложения");
}
