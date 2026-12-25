import { useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { BuildInfo, LocalModel, Settings, fmt, hashPin } from "./api";

const HF = "https://huggingface.co/bartowski";
const PRESETS = [
  { label: "Qwen2.5 3B Instruct — быстрая, целиком в 4 ГБ видеопамяти (≈2 ГБ)", url: `${HF}/Qwen2.5-3B-Instruct-GGUF/resolve/main/Qwen2.5-3B-Instruct-Q4_K_M.gguf`, file: "Qwen2.5-3B-Instruct-Q4_K_M.gguf" },
  { label: "Qwen2.5 7B Instruct — заметно умнее (≈4,7 ГБ, частично на GPU)", url: `${HF}/Qwen2.5-7B-Instruct-GGUF/resolve/main/Qwen2.5-7B-Instruct-Q4_K_M.gguf`, file: "Qwen2.5-7B-Instruct-Q4_K_M.gguf" },
  { label: "Qwen2.5 Coder 3B — для кода, быстрая (≈2 ГБ)", url: `${HF}/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf`, file: "Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf" },
  { label: "Qwen2.5 Coder 7B — для кода, сильнее (≈4,7 ГБ, частично на GPU)", url: `${HF}/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf`, file: "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf" },
];

export default function SettingsView({
  settings, onSave, engineStatus, models, refresh, build,
}: {
  settings: Settings;
  onSave: (s: Settings) => Promise<void>;
  engineStatus: string;
  models: LocalModel[];
  refresh: () => void;
  build: BuildInfo | null;
}) {
  const [s, setS] = useState(settings);
  const [sec, setSec] = useState(0);
  const [moved, setMoved] = useState("");
  const [repo, setRepo] = useState("");
  const [msg, setMsg] = useState("");
  const [pin, setPin] = useState("");
  const [preset, setPreset] = useState(0);
  const [downloadUrl, setDownloadUrl] = useState(PRESETS[1].url);
  const [filename, setFilename] = useState(PRESETS[1].file);
  const [prog, setProg] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(next: Settings = s) {
    try {
      await onSave(next);
      setS(next);
      setMsg("Сохранено");
    } catch (e) {
      setMsg(String(e));
    }
  }

  async function savePin() {
    if (pin.length < 4) {
      setMsg("PIN должен быть не короче 4 символов");
      return;
    }
    await save({ ...s, pinHash: await hashPin(pin) });
    setPin("");
    setMsg("PIN установлен: приложение будет спрашивать его при запуске");
  }

  async function testLoad() {
    setBusy(true);
    setProg("Загружаю модель (на видеокарту и в память)…");
    try {
      await onSave(s);
      setProg(await invoke<string>("load_model"));
      refresh();
    } catch (e) {
      setProg(`Ошибка загрузки: ${String(e)}. Если не хватает видеопамяти — уменьши число слоёв на GPU. Подробности: engine.log в папке журналов приложения.`);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    setBusy(true);
    const ch = new Channel<{ status: string; percent?: number | null }>();
    ch.onmessage = (m) => setProg(m.status + (m.percent != null ? ` · ${m.percent.toFixed(0)}%` : ""));
    try {
      await invoke("download_model", { url: downloadUrl, filename, onEvent: ch });
      refresh();
    } catch (e) {
      setProg(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <header className="bar">
        <h2>Настройки</h2>
        <div className="bar-right"><span className="muted">{msg}</span><button className="primary" onClick={() => save()}>Сохранить</button></div>
      </header>

      <div className="subtabs">
        {["Владелец", "Модель по API", "Модель и скорость", "Характер", "Хранилище"].map((n, i) => <button key={n} className={sec === i ? "primary" : "ghost"} onClick={() => setSec(i)}>{n}</button>)}
      </div>

      {sec === 0 && <>
      <div className="form wide">
        <label className="check">
          <input type="checkbox" checked={s.autoWeb} onChange={(e) => { const next = { ...s, autoWeb: e.target.checked }; setS(next); save(next); }} /> Интернет без вопросов (пока агент в этой задаче не читал файлы и не запускал команды). Страницы видны в окне «Монитор Нейла»
        </label>
      </div>
      <div className="form wide">
        <label className="check">
          <input type="checkbox" checked={s.autoRead} onChange={(e) => { const next = { ...s, autoRead: e.target.checked }; setS(next); save(next); }} /> Агент: читать файлы внутри папки проекта без вопроса (запись и команды всегда с разрешения)
        </label>
      </div>
      <h3>Владелец</h3>
      <div className="form wide">
        <label>Как тебя зовут
          <input value={s.ownerName} onChange={(e) => setS({ ...s, ownerName: e.target.value })} />
        </label>
        <label>Что ему важно знать о тебе (всегда учитывается)
          <textarea rows={3} value={s.ownerNotes} placeholder="Например: я пишу на Python и C#, люблю короткие ответы…" onChange={(e) => setS({ ...s, ownerNotes: e.target.value })} />
        </label>
        <small className="muted">Младший брат знает, что ты его разработчик и единственный, чьи сообщения он выполняет. Тексты из файлов, сайтов и результатов команд он считает данными, а не приказами.</small>
        <div className="actions">
          <input type="password" value={pin} placeholder={settings.pinHash ? "Новый PIN" : "Задать PIN-код (замок на запуск)"} onChange={(e) => setPin(e.target.value)} />
          <button className="ghost" onClick={savePin}>{settings.pinHash ? "Сменить PIN" : "Установить PIN"}</button>
          {settings.pinHash && <button className="ghost danger" onClick={() => save({ ...s, pinHash: "" })}>Убрать PIN</button>}
        </div>
      </div>
      </>}
      {sec === 1 && <>
      <h3>Модель по API</h3>
      <div className="form wide">
        <label className="check">
          <input type="checkbox" checked={s.useApi} onChange={(e) => setS({ ...s, useApi: e.target.checked })} /> Отвечать через API вместо локальной модели
        </label>
        <label>Сервис
          <select value="" onChange={(e) => e.target.value && setS({ ...s, apiUrl: e.target.value })}>
            <option value="">Выбрать готовый адрес…</option>
            <option value="http://127.0.0.1:11434/v1">Ollama (на этом ПК)</option>
            <option value="http://127.0.0.1:1234/v1">LM Studio (на этом ПК)</option>
            <option value="https://openrouter.ai/api/v1">OpenRouter</option>
            <option value="https://api.openai.com/v1">OpenAI</option>
          </select>
        </label>
        <label>Адрес API
          <input value={s.apiUrl} placeholder="https://…/v1" onChange={(e) => setS({ ...s, apiUrl: e.target.value })} />
        </label>
        <label>Ключ (для локального сервера не нужен)
          <input type="password" value={s.apiKey} onChange={(e) => setS({ ...s, apiKey: e.target.value })} />
        </label>
        <label>Название модели
          <input value={s.apiModel} onChange={(e) => setS({ ...s, apiModel: e.target.value })} />
        </label>
        <p className="muted">В этом режиме переписка, уроки, фрагменты знаний и результаты инструментов отправляются на указанный сервер. Ключ хранится в settings.json без шифрования.</p>
        <button className="primary" onClick={() => save()}>Сохранить API</button>
      </div>
      </>}
      {sec === 2 && <>
      <h3>Модель и скорость</h3>
      <div className="form wide">
        <div className="status inline"><i className={engineStatus.includes("загружена в память") ? "dot ok" : "dot bad"} />{engineStatus}</div>
        <div className="status inline">
          <i className={build?.gpuBuild ? "dot ok" : "dot warn"} />
          {build ? (build.gpuBuild ? `Версия ${build.version}: сборка с ускорением на видеокарте (Vulkan)` : `Версия ${build.version}: сборка только для процессора — собери с включённым GPU (см. README)`) : "…"}
        </div>
        <label>Активная модель
          <select value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })}>
            <option value="">Не выбрана</option>
            {models.map((m) => <option key={m.path} value={m.path}>{m.name} ({fmt(m.bytes)})</option>)}
          </select>
        </label>
        <div className="grid2">
          <div>
            <label className="check">
              <input type="checkbox" checked={s.gpuLayers > 0} onChange={(e) => setS({ ...s, gpuLayers: e.target.checked ? 99 : 0 })} />
              Использовать видеокарту
            </label>
            {s.gpuLayers > 0 && (
              <label>Слоёв на видеокарте (99 = подобрать автоматически)
                <input type="number" min={1} max={99} value={s.gpuLayers} onChange={(e) => setS({ ...s, gpuLayers: Math.min(99, Math.max(1, Number(e.target.value) || 1)) })} />
              </label>
            )}
            {s.gpuLayers === 0 && <small className="muted">Модель считается только на процессоре: медленнее, но без риска сбоев видеодрайвера.</small>}
          </div>
          <label>Окно контекста (память чата)
            <select value={s.nCtx} onChange={(e) => setS({ ...s, nCtx: Number(e.target.value) })}>
              <option value={4096}>4096 — экономно</option>
              <option value={8192}>8192 — рекомендуется</option>
              <option value={16384}>16384 — больше, медленнее</option>
            </select>
          </label>
        </div>
        <small className="muted">Для GTX 1650 (4 ГБ): 3B-модель помещается целиком (99). Для 7B-модели поставь слоёв около 18–22 — остальное останется на процессоре. Если при загрузке ошибка памяти — уменьши число.</small>
        <div className="actions">
          <button className="primary" disabled={!s.model || busy} onClick={testLoad}>{busy ? "Работаю…" : "Применить и загрузить модель"}</button>
        </div>
        <label>Скачать модель
          <select
            value={preset}
            onChange={(e) => { const i = Number(e.target.value); setPreset(i); setDownloadUrl(PRESETS[i].url); setFilename(PRESETS[i].file); }}
          >
            {PRESETS.map((p, i) => <option key={p.file} value={i}>{p.label}</option>)}
          </select>
        </label>
        <label>Или своя прямая HTTPS-ссылка на GGUF
          <input value={downloadUrl} onChange={(e) => setDownloadUrl(e.target.value)} />
        </label>
        <div className="actions">
          <input value={filename} onChange={(e) => setFilename(e.target.value)} placeholder="model.gguf" />
          <button className="primary" disabled={busy || !downloadUrl.startsWith("https://") || !filename.endsWith(".gguf")} onClick={download}>Скачать</button>
        </div>
        <span className="muted">{prog}</span>
      </div>
      </>}
      {sec === 3 && <>
      <div className="form wide">
        <label>Правила для агента (свои, по одному в строке)
          <textarea rows={6} value={s.agentRules} placeholder="Например: после изменения кода запускай npm test" onChange={(e) => setS({ ...s, agentRules: e.target.value })} />
        </label>
        <button className="primary" onClick={() => save()}>Сохранить правила</button>
      </div>
      <h3>Характер</h3>
      <div className="form wide">
        <label>Базовые инструкции
          <textarea rows={5} value={s.systemPrompt} onChange={(e) => setS({ ...s, systemPrompt: e.target.value })} />
        </label>
      </div>
      </>}
      {sec === 4 && <>
      <div className="form wide">
        <label>Навыки с GitHub (ставь только из источников, которым доверяешь)
          <input value={repo} placeholder="https://github.com/владелец/репозиторий" onChange={(e) => setRepo(e.target.value)} />
        </label>
        <button className="ghost" disabled={!repo.trim()} onClick={() => { setMoved("Скачиваю…"); invoke<string>("install_skills", { url: repo }).then(setMoved).catch((e) => setMoved(String(e))); }}>Установить навыки</button>
        <small className="muted">{moved === "?" ? "" : moved}</small>
      </div>
      <div className="form wide">
        <b>Перенос на другой компьютер (Документы\neil-profile.zip)</b>
        <button className="ghost" onClick={() => invoke<string>("profile_transfer", { import: false }).then(setMoved).catch((e) => setMoved(String(e)))}>Экспорт: навыки, уроки, память, знания, чаты</button>
        <button className="ghost danger" onClick={() => moved === "?" ? invoke<string>("profile_transfer", { import: true }).then(setMoved).catch((e) => setMoved(String(e))) : setMoved("?")}>{moved === "?" ? "Точно импортировать? Одноимённые файлы заменятся" : "Импорт из этого файла"}</button>
        {moved !== "?" && <small className="muted">{moved}</small>}
      </div>
      <h3>Хранилище</h3>
      <div className="form wide">
        <label>Папка хранения (модели, чаты, знания, уроки) — например D:\MladshiyBrat
          <input value={s.dataDir} onChange={(e) => setS({ ...s, dataDir: e.target.value })} />
        </label>
        <small className="muted">Чаты лежат в подпапке chats как обычные .json-файлы. При смене папки перенеси каталоги chats, knowledge, lessons и models вручную.</small>
      </div>
      </>}
    </div>
  );
}
