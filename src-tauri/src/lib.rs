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
use llama_cpp_2::{
    context::params::LlamaContextParams,
    llama_backend::LlamaBackend,
    llama_batch::LlamaBatch,
    model::{params::LlamaModelParams, LlamaModel},
    sampling::LlamaSampler,
    send_logs_to_tracing, LogOptions,
};
use std::num::NonZeroU32;
use std::sync::{Mutex, OnceLock};
use tracing::{debug, error, info, warn};
use tracing_appender::non_blocking::WorkerGuard;

static LOG_GUARD: OnceLock<Mutex<WorkerGuard>> = OnceLock::new();

fn init_engine_logging(app: &AppHandle) {
    let Ok(log_dir) = app.path().app_log_dir() else { return; };
    if fs::create_dir_all(&log_dir).is_err() { return; }
    let file_appender = tracing_appender::rolling::never(log_dir, "engine.log");
    let (writer, guard) = tracing_appender::non_blocking(file_appender);
    let _ = LOG_GUARD.set(Mutex::new(guard));
    let _ = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_target(true)
        .with_writer(writer)
        .with_max_level(tracing::Level::DEBUG)
        .try_init();
    send_logs_to_tracing(LogOptions::default().with_logs_enabled(true));
}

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
        model: String::new(),
        system_prompt: "Ты — «Младший брат», дружелюбный и толковый ИИ-помощник. Отвечай по-русски, если не попросили иначе. Будь честным: если не знаешь — так и скажи.".into(),
    }
}

#[tauri::command]
fn get_settings(app: AppHandle) -> Settings {
    load_settings(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, mut settings: Settings) -> Result<(), String> {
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

// ───────────── Встроенный движок llama.cpp и локальные GGUF-модели ─────────────

struct EngineState {
    // Порядок важен: модель уничтожается раньше backend, который должен жить дольше неё.
    model: LlamaModel,
    backend: LlamaBackend,
}

static LOADED_MODEL: OnceLock<Mutex<Option<(String, EngineState)>>> = OnceLock::new();
fn model_cache() -> &'static Mutex<Option<(String, EngineState)>> {
    LOADED_MODEL.get_or_init(|| Mutex::new(None))
}

fn ensure_model_loaded(model_path: &str) -> Result<(), String> {
    let path = PathBuf::from(model_path);
    info!(path = %path.display(), "Запрошена загрузка локальной GGUF-модели");
    let metadata = fs::metadata(&path).map_err(|e| format!("Не удаётся прочитать файл модели: {e}"))?;
    if !metadata.is_file() { return Err("Путь модели не является файлом".into()); }
    if metadata.len() < 1024 * 1024 { return Err("Файл модели подозрительно мал (меньше 1 МиБ)".into()); }
    let mut header = [0u8; 4];
    use std::io::Read;
    let mut file = fs::File::open(&path).map_err(|e| format!("Не удаётся открыть GGUF: {e}"))?;
    file.read_exact(&mut header).map_err(|e| format!("Не удаётся прочитать заголовок GGUF: {e}"))?;
    if &header != b"GGUF" {
        let found = String::from_utf8_lossy(&header).to_string();
        error!(path = %path.display(), header = %found, "Неверная сигнатура GGUF");
        return Err(format!("Файл не похож на GGUF: неверная сигнатура заголовка ({found:?})"));
    }
    debug!(bytes = metadata.len(), "Заголовок GGUF корректен; передаю файл в обновлённый llama.cpp");
    let mut cache = model_cache().lock().map_err(|_| "Не удалось получить доступ к движку")?;
    if cache.as_ref().map(|(p, _)| p != model_path).unwrap_or(true) {
        info!("Инициализирую backend llama.cpp");
        let backend = LlamaBackend::init()
            .map_err(|e| format!("Не удалось инициализировать llama.cpp backend: {e}"))?;
        info!("Загружаю модель через llama-cpp-2 0.1.161");
        let model = LlamaModel::load_from_file(&backend, &path, &LlamaModelParams::default())
            .map_err(|e| { error!(error = %e, "Обновлённый llama.cpp не смог загрузить GGUF"); format!("Не удалось загрузить GGUF-модель: {e}") })?;
        let params_count = model.n_params();
        let context_train = model.n_ctx_train();
        *cache = Some((model_path.to_string(), EngineState { model, backend }));
        info!(parameters = params_count, trained_context = context_train, "Модель успешно загружена в память");
    } else {
        debug!("Модель уже присутствует в кеше движка");
    }
    Ok(())
}

#[tauri::command]
async fn load_model(app: AppHandle) -> Result<String, String> {
    let settings = load_settings(&app);
    if settings.model.trim().is_empty() { return Err("Сначала выбери GGUF-модель в настройках".into()); }
    let path = settings.model;
    tokio::task::spawn_blocking(move || ensure_model_loaded(&path))
        .await.map_err(|e| format!("Задача загрузки завершилась с ошибкой: {e}"))??;
    Ok("Модель успешно загружена в оперативную память".into())
}

fn models_dir(s: &Settings) -> Result<PathBuf, String> {
    let dir = PathBuf::from(&s.data_dir).join("models");
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать папку моделей: {e}"))?;
    Ok(dir)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LocalModelInfo { name: String, path: String, bytes: u64 }

#[tauri::command]
fn local_models(app: AppHandle) -> Result<Vec<LocalModelInfo>, String> {
    let s = load_settings(&app);
    let dir = models_dir(&s)?;
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|x| x.to_str()) != Some("gguf") { continue; }
        if let Ok(meta) = fs::metadata(&path) {
            out.push(LocalModelInfo {
                name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
                path: path.to_string_lossy().to_string(), bytes: meta.len()
            });
        }
    }
    out.sort_by(|a,b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(out)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DownloadEvent { status: String, percent: Option<f64> }

#[tauri::command]
async fn download_model(app: AppHandle, url: String, filename: String, on_event: Channel<DownloadEvent>) -> Result<(), String> {
    if !url.starts_with("https://") { return Err("Разрешены только HTTPS-ссылки на файл модели".into()); }
    if !filename.to_lowercase().ends_with(".gguf") || filename.chars().any(|c| c == '/' || c == '\\' || c == ':') || filename.contains("..") {
        return Err("Имя файла должно быть безопасным и оканчиваться на .gguf".into());
    }
    let s = load_settings(&app);
    let dir = models_dir(&s)?;
    let target = dir.join(&filename);
    let temp = dir.join(format!("{filename}.download"));
    let response = reqwest::Client::new().get(&url).send().await.map_err(|e| format!("Ошибка загрузки: {e}"))?;
    if !response.status().is_success() { return Err(format!("Сервер вернул HTTP {}", response.status())); }
    let total = response.content_length();
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(&temp).await.map_err(|e| e.to_string())?;
    let mut received: u64 = 0;
    use tokio::io::AsyncWriteExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Ошибка передачи: {e}"))?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        let percent = total.map(|n| if n > 0 { received as f64 / n as f64 * 100.0 } else { 0.0 });
        let _ = on_event.send(DownloadEvent { status: format!("Загружено {:.1} МБ", received as f64 / 1_048_576.0), percent });
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    if received < 1024 * 1024 { let _ = fs::remove_file(&temp); return Err("Файл слишком мал: загрузка модели выглядит неполной".into()); }
    fs::rename(&temp, &target).map_err(|e| format!("Не удалось сохранить модель: {e}"))?;
    let _ = on_event.send(DownloadEvent { status: "Модель сохранена локально".into(), percent: Some(100.0) });
    Ok(())
}

#[tauri::command]
fn select_model(app: AppHandle, path: String) -> Result<(), String> {
    let s = load_settings(&app);
    let candidate = PathBuf::from(&path);
    let root = models_dir(&s)?;
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let canonical_file = candidate.canonicalize().map_err(|e| format!("Файл модели не найден: {e}"))?;
    if !canonical_file.starts_with(&canonical_root) || canonical_file.extension().and_then(|x| x.to_str()) != Some("gguf") {
        return Err("Модель должна находиться в локальной папке models приложения".into());
    }
    let mut updated = s;
    updated.model = canonical_file.to_string_lossy().to_string();
    let json = serde_json::to_string_pretty(&updated).map_err(|e| e.to_string())?;
    fs::write(settings_path(&app)?, json).map_err(|e| e.to_string())
}

#[tauri::command]
fn engine_status(app: AppHandle) -> Result<String, String> {
    let s = load_settings(&app);
    let p = PathBuf::from(&s.model);
    if !p.is_file() { return Ok("Модель не выбрана. Скачай GGUF-файл в настройках.".into()); }
    let cache = model_cache().lock().map_err(|_| "Ошибка блокировки движка")?;
    if cache.as_ref().map(|(loaded, _)| loaded == &s.model).unwrap_or(false) {
        Ok(format!("Модель загружена в память: {}", p.file_name().unwrap_or_default().to_string_lossy()))
    } else { Ok("Модель скачана, но ещё не загружена в память".into()) }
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

    let model_path = s.model.clone();
    let prompt = msgs.iter().map(|m| {
        let role = match m.role.as_str() { "system" => "system", "assistant" => "assistant", _ => "user" };
        format!("<|im_start|>{role}\n{}<|im_end|>\n", m.content)
    }).collect::<String>() + "<|im_start|>assistant\n";
    let event_channel = on_event.clone();
    let result = tokio::task::spawn_blocking(move || -> Result<(), String> {
        if !PathBuf::from(&model_path).is_file() { return Err("Сначала скачай GGUF-модель и выбери её в настройках".into()); }
        ensure_model_loaded(&model_path)?;

        let cache = model_cache().lock().map_err(|_| "Не удалось получить доступ к движку")?;
        let (_, engine) = cache.as_ref().ok_or("Модель не появилась в кеше после загрузки")?;
        let model = &engine.model;
        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(4096))
            .with_n_threads(4)
            .with_n_threads_batch(4);
        let mut ctx = model.new_context(&engine.backend, ctx_params)
            .map_err(|e| format!("Не удалось создать контекст модели: {e}"))?;
        let tokens = model.vocab().tokenize(prompt.as_bytes(), true, true);
        if tokens.is_empty() { return Err("Текст запроса не удалось преобразовать в токены".into()); }
        if tokens.len() + 768 > ctx.n_ctx() as usize {
            return Err(format!("Слишком длинная история диалога: {} токенов при контексте {}. Начни новый чат или сократи историю.", tokens.len(), ctx.n_ctx()));
        }
        let mut batch = LlamaBatch::new(tokens.len().max(512), 1);
        let last_index = tokens.len() as i32 - 1;
        for (i, token) in tokens.into_iter().enumerate() {
            batch.add(token, i as i32, &[0], i as i32 == last_index)
                .map_err(|e| format!("Не удалось подготовить запрос модели: {e}"))?;
        }
        ctx.decode(&mut batch).map_err(|e| format!("Ошибка обработки запроса: {e}"))?;

        let mut sampler = LlamaSampler::chain_simple([
            LlamaSampler::top_k(40),
            LlamaSampler::top_p(0.9, 1),
            LlamaSampler::temp(0.7),
            LlamaSampler::dist(42),
        ]);
        let mut n_cur = batch.n_tokens();
        let mut generated = 0usize;
        while generated < 768 && (n_cur as u32) < ctx.n_ctx() {
            let token = sampler.sample(&ctx, batch.n_tokens() - 1);
            sampler.accept(token);
            if model.vocab().is_eog(token) { break; }
            let piece = model.vocab().token_to_piece(token, true, None);
            if !piece.is_empty() {
                let text = String::from_utf8_lossy(&piece).into_owned();
                let _ = event_channel.send(ChatEvent::Token(text));
            }
            batch.clear();
            batch.add(token, n_cur, &[0], true)
                .map_err(|e| format!("Не удалось подготовить следующий токен: {e}"))?;
            n_cur += 1;
            generated += 1;
            ctx.decode(&mut batch).map_err(|e| format!("Ошибка генерации ответа: {e}"))?;
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?;
    if let Err(e) = result { let _ = on_event.send(ChatEvent::Error(e)); }
    let _ = on_event.send(ChatEvent::Done);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| { init_engine_logging(app.handle()); Ok(()) })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            add_doc,
            list_docs,
            delete_doc,
            local_models,
            download_model,
            select_model,
            engine_status,
            load_model,
            chat
        ])
        .run(tauri::generate_context!())
        .expect("ошибка запуска приложения");
}
