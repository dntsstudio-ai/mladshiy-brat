//! Codex CLI (OpenAI): необязательный компонент, скачивается по кнопке.
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{ipc::Channel, AppHandle, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

static PID: AtomicU32 = AtomicU32::new(0);
const PARTS: [(&str, &str); 3] = [
    ("codex", "codex.exe"),
    ("codex-command-runner", "codex-command-runner.exe"),
    ("codex-windows-sandbox-setup", "codex-windows-sandbox-setup.exe"),
];

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("codex");
    std::fs::create_dir_all(d.join("home")).map_err(|e| e.to_string())?;
    Ok(d)
}

#[tauri::command]
pub fn codex_installed(app: AppHandle) -> bool {
    root(&app).map(|d| PARTS.iter().all(|(_, f)| d.join(f).is_file())).unwrap_or(false)
}

#[tauri::command]
pub async fn codex_install(app: AppHandle, on_line: Channel<String>) -> Result<(), String> {
    let dir = root(&app)?;
    let client = reqwest::Client::new();
    for (asset, target) in PARTS {
        let full = format!("{asset}-x86_64-pc-windows-msvc.exe");
        let url = format!("https://github.com/openai/codex/releases/latest/download/{full}.zip");
        let zip = dir.join(format!("{asset}.zip"));
        let mut resp = client.get(&url).send().await.and_then(|r| r.error_for_status()).map_err(|e| format!("Скачивание: {e}"))?;
        let total = resp.content_length().unwrap_or(0);
        let mut file = std::fs::File::create(&zip).map_err(|e| e.to_string())?;
        let (mut done, mut shown) = (0u64, 0u64);
        while let Some(c) = resp.chunk().await.map_err(|e| format!("Обрыв связи: {e}"))? {
            file.write_all(&c).map_err(|e| e.to_string())?;
            done += c.len() as u64;
            if done - shown > 5_000_000 {
                shown = done;
                let _ = on_line.send(format!("{asset}: {} из {} МБ", done / 1_000_000, total / 1_000_000));
            }
        }
        drop(file);
        let ok = Command::new("tar").arg("-xf").arg(&zip).arg("-C").arg(&dir).status().map_err(|e| e.to_string())?.success();
        if !ok {
            return Err("Не удалось распаковать архив".into());
        }
        let _ = std::fs::remove_file(dir.join(target));
        std::fs::rename(dir.join(&full), dir.join(target)).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(zip);
    }
    Ok(())
}

/// Общая настройка: своя папка CODEX_HOME и, если задан, свой сервер из настроек API.
fn base_command(app: &AppHandle, project: &str) -> Result<Command, String> {
    if !PathBuf::from(project).is_dir() {
        return Err("Укажи существующую папку проекта".into());
    }
    let dir = root(app)?;
    let s = crate::load_settings(app);
    let mut c = Command::new(dir.join("codex.exe"));
    c.current_dir(project).env("CODEX_HOME", dir.join("home"));
    let cfg = |c: &mut Command, k: &str, v: &str| {
        // Значение в формате TOML: строка в кавычках.
        c.arg("-c").arg(format!("{k}={}", serde_json::Value::from(v)));
    };
    cfg(&mut c, "windows.sandbox", "unelevated");
    let url = s.api_url.trim().trim_end_matches('/');
    let key = s.api_key.trim();
    // Без галочки «через API» Codex работает со своим входом в OpenAI.
    if s.use_api && !url.is_empty() {
        crate::api_endpoint(url)?;
        if !s.api_model.trim().is_empty() {
            cfg(&mut c, "model", s.api_model.trim());
        }
        if url != "https://api.openai.com/v1" {
            cfg(&mut c, "model_provider", "brat");
            cfg(&mut c, "model_providers.brat.name", "brat");
            cfg(&mut c, "model_providers.brat.base_url", url);
            cfg(&mut c, "model_providers.brat.wire_api", "responses");
            if !key.is_empty() {
                cfg(&mut c, "model_providers.brat.env_key", "BRAT_API_KEY");
                c.env("BRAT_API_KEY", key);
            }
        } else if !key.is_empty() {
            c.env("CODEX_API_KEY", key);
        }
    }
    Ok(c)
}

/// Полный интерактивный Codex в отдельном окне: он сам спрашивает разрешения.
#[tauri::command]
pub fn codex_open(app: AppHandle, project: String, mode: String) -> Result<(), String> {
    let mut c = base_command(&app, &project)?;
    c.args(["--sandbox", sandbox(&mode), "--ask-for-approval", "on-request"]);
    #[cfg(windows)]
    c.creation_flags(0x0000_0010); // CREATE_NEW_CONSOLE
    c.spawn().map_err(|e| format!("Не удалось запустить Codex: {e}"))?;
    Ok(())
}

fn sandbox(mode: &str) -> &'static str {
    match mode {
        "write" => "workspace-write",
        "full" => "danger-full-access",
        _ => "read-only",
    }
}

/// Один снимок всех мониторов (только по галочке пользователя).
fn screenshot(app: &AppHandle) -> Result<PathBuf, String> {
    let path = root(app)?.join("screen.png");
    let script = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; \
        Add-Type -Namespace W -Name U -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();'; \
        [W.U]::SetProcessDPIAware() | Out-Null; \
        $r=[System.Windows.Forms.SystemInformation]::VirtualScreen; \
        $b=New-Object System.Drawing.Bitmap $r.Width,$r.Height; \
        [System.Drawing.Graphics]::FromImage($b).CopyFromScreen($r.Location,[System.Drawing.Point]::Empty,$r.Size); \
        $b.Save($env:BRAT_SHOT)";
    let mut c = Command::new("powershell");
    c.args(["-NoProfile", "-NonInteractive", "-Command", script]).env("BRAT_SHOT", &path);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    let _ = std::fs::remove_file(&path);
    if c.status().map_err(|e| e.to_string())?.success() && path.is_file() {
        Ok(path)
    } else {
        Err("Не удалось сделать снимок экрана".into())
    }
}

#[tauri::command]
pub async fn codex_run(app: AppHandle, project: String, task: String, mode: String, screen: bool, resume: bool, web: bool, image: String, on_line: Channel<String>) -> Result<(), String> {
    let mut c = base_command(&app, &project)?;
    c.args(["exec", "--skip-git-repo-check", "--sandbox", sandbox(&mode)]);
    if web {
        c.args(["-c", "web_search=\"live\""]);
    }
    if !image.is_empty() && !PathBuf::from(&image).is_file() {
        return Err("Файл картинки не найден".into());
    }
    let shot = if screen { Some(screenshot(&app)?) } else { None };
    // Продолжение последней сессии этой папки.
    if resume {
        c.args(["resume", "--last"]);
    }
    if !image.is_empty() {
        c.arg(format!("--image={image}"));
    }
    if let Some(p) = &shot {
        c.arg(format!("--image={}", p.display()));
    }
    c.arg("-");
    c.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // без окна консоли
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut child = c.spawn().map_err(|e| format!("Не удалось запустить Codex: {e}"))?;
        PID.store(child.id(), Ordering::SeqCst);
        if let Some(mut input) = child.stdin.take() {
            input.write_all(task.as_bytes()).map_err(|e| e.to_string())?;
        }
        let err = child.stderr.take();
        let log = on_line.clone();
        let t = std::thread::spawn(move || {
            if let Some(e) = err {
                for l in BufReader::new(e).lines().map_while(Result::ok) {
                    let _ = log.send(l);
                }
            }
        });
        if let Some(out) = child.stdout.take() {
            for l in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = on_line.send(l);
            }
        }
        let _ = t.join();
        let status = child.wait().map_err(|e| e.to_string())?;
        PID.store(0, Ordering::SeqCst);
        if let Some(p) = shot {
            let _ = std::fs::remove_file(p);
        }
        if status.success() { Ok(()) } else { Err(format!("Codex завершился с ошибкой ({status})")) }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// config.toml этого приложения: MCP-серверы, модель, профили и всё остальное.
#[tauri::command]
pub fn codex_config(app: AppHandle) -> Result<(), String> {
    let path = root(&app)?.join("home").join("config.toml");
    if !path.is_file() {
        std::fs::write(&path, "# Настройки Codex\n").map_err(|e| e.to_string())?;
    }
    Command::new("notepad").arg(path).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn codex_stop() {
    let pid = PID.swap(0, Ordering::SeqCst);
    if pid != 0 {
        let mut c = Command::new("taskkill");
        c.args(["/T", "/F", "/PID", &pid.to_string()]);
        #[cfg(windows)]
        c.creation_flags(0x0800_0000);
        let _ = c.status();
    }
}
