import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

type Settings = { dataDir: string; model: string; systemPrompt: string };
type LocalModel = { name: string; path: string; bytes: number };
type Msg = { role: "user" | "assistant"; content: string; sources?: string[]; error?: boolean };
type ChatEvent =
  | { event: "token"; data: string }
  | { event: "sources"; data: string[] }
  | { event: "done" }
  | { event: "error"; data: string };
type DocInfo = { id: string; name: string; added: number; rawBytes: number; storedBytes: number; chunks: number };
type Tab = "chat" | "memory" | "settings";

const fmt = (n: number) =>
  n < 1024 ? `${n} Б` : n < 1048576 ? `${(n / 1024).toFixed(1)} КБ` : `${(n / 1048576).toFixed(1)} МБ`;

const SOON = [
  { icon: "image", title: "Рисование", sub: "Stable Diffusion" },
  { icon: "film", title: "Видео и монтаж", sub: "ffmpeg + модели" },
  { icon: "code", title: "Программирование", sub: "кодовая модель" },
  { icon: "brain", title: "Обучение", sub: "LoRA и дистилляция" },
];

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    chat: "M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z",
    book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
    settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.6 2.8-.2-.1a1.7 1.7 0 0 0-1.8.2l-.2.1h-3.2l-.1-.2a1.7 1.7 0 0 0-1.5-1l-.2-.1-1.6-2.8.1-.2a1.7 1.7 0 0 0-.3-1.8l-.1-.2v-3.2l.2-.1a1.7 1.7 0 0 0 1-1.5l.1-.2 2.8-1.6.2.1a1.7 1.7 0 0 0 1.8-.3l.2-.1h3.2l.1.2a1.7 1.7 0 0 0 1.5 1l.2.1 1.6 2.8-.1.2a1.7 1.7 0 0 0 .3 1.8l.1.2v3.2z",
    image: "M3 3h18v18H3z M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M21 15l-5-5L5 21",
    film: "M4 4h16v16H4z M4 8h16 M4 16h16 M8 4v4 M16 4v4 M8 16v4 M16 16v4",
    code: "m8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12",
    brain: "M12 18V5a3 3 0 0 0-5.8-.9A4 4 0 0 0 4 11a4 4 0 0 0 2 7.5h6zm0 0V5a3 3 0 0 1 5.8-.9A4 4 0 0 1 20 11a4 4 0 0 1-2 7.5H12z",
  };
  return <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name] || paths.brain} /></svg>;
}

export default function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<LocalModel[]>([]);
  const [engineStatus, setEngineStatus] = useState("Проверка локального движка…");

  const refresh = useCallback(async () => {
    try {
      setModels(await invoke<LocalModel[]>("local_models"));
      setEngineStatus(await invoke<string>("engine_status"));
    } catch (e) {
      setEngineStatus(String(e));
      setModels([]);
    }
  }, []);

  useEffect(() => {
    invoke<Settings>("get_settings").then(setSettings);
    refresh();
  }, [refresh]);

  async function save(s: Settings) {
    await invoke("save_settings", { settings: s });
    setSettings(s);
    refresh();
  }

  if (!settings) return <div className="boot">Загрузка…</div>;

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <div className="logo" />
          <span>Младший брат</span>
        </div>
        <button className={`nav ${tab === "chat" ? "on" : ""}`} onClick={() => setTab("chat")}><Icon name="chat" />Чат</button>
        <button className={`nav ${tab === "memory" ? "on" : ""}`} onClick={() => setTab("memory")}><Icon name="book" />Память</button>
        <button className={`nav ${tab === "settings" ? "on" : ""}`} onClick={() => setTab("settings")}><Icon name="settings" />Настройки</button>
        <div className="soon-title">Скоро</div>
        {SOON.map((s) => (
          <div className="soon" key={s.title}>
            <Icon name={s.icon} />
            <div>
              <div>{s.title}</div>
              <small>{s.sub}</small>
            </div>
          </div>
        ))}
        <div className="spacer" />
        <div className="status">
          <i className={engineStatus.includes("загружена в память") ? "dot ok" : "dot bad"} />
          {engineStatus}
        </div>
      </aside>
      <main className="main">
        {tab === "chat" && (
          <Chat settings={settings} models={models} engineStatus={engineStatus} setModel={async (m) => { await invoke("select_model", { path: m }); await save({ ...settings, model: m }); }} />
        )}
        {tab === "memory" && <Memory />}
        {tab === "settings" && <SettingsView settings={settings} onSave={save} engineStatus={engineStatus} models={models} refresh={refresh} />}
      </main>
    </div>
  );
}

function Chat({ settings, models, setModel }: { settings: Settings; models: LocalModel[]; engineStatus: string; setModel: (m: string) => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [mem, setMem] = useState(true);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs]);

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const history: Msg[] = [...msgs, { role: "user", content: text }];
    setMsgs([...history, { role: "assistant", content: "" }]);
    setInput("");
    setBusy(true);
    const patch = (fn: (m: Msg) => Msg) =>
      setMsgs((p) => {
        const c = [...p];
        c[c.length - 1] = fn(c[c.length - 1]);
        return c;
      });
    const ch = new Channel<ChatEvent>();
    ch.onmessage = (e) => {
      if (e.event === "token") patch((m) => ({ ...m, content: m.content + e.data }));
      else if (e.event === "sources") patch((m) => ({ ...m, sources: e.data }));
      else if (e.event === "error") patch((m) => ({ ...m, content: e.data, error: true }));
    };
    try {
      await invoke("chat", {
        messages: history.map(({ role, content }) => ({ role, content })),
        useMemory: mem,
        onEvent: ch,
      });
    } catch (err) {
      patch((m) => ({ ...m, content: String(err), error: true }));
    }
    setBusy(false);
  }

  return (
    <div className="chat">
      <header className="bar">
        <h2>Чат</h2>
        <div className="bar-right">
          <label className="check">
            <input type="checkbox" checked={mem} onChange={(e) => setMem(e.target.checked)} /> Использовать память
          </label>
          <select value={settings.model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Выбрать локальную модель</option>
            {models.map((m) => <option key={m.path} value={m.path}>{m.name}</option>)}
          </select>
          <button className="ghost" onClick={() => setMsgs([])}>Очистить</button>
        </div>
      </header>
      <div className="msgs">
        {msgs.length === 0 && (
          <div className="empty">
            <div className="logo big" />
            <h1>Привет! Я твой младший брат.</h1>
            <p>
              {settings.model && models.some((m) => m.path === settings.model)
                ? "Спроси что угодно. Модель работает непосредственно на твоём компьютере."
                : "Скачай GGUF-модель в настройках и выбери её. Для работы не нужны облачные API."}
            </p>
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role} ${m.error ? "err" : ""}`}>
            <div className="bubble">{m.content || (busy && i === msgs.length - 1 ? "…" : "")}</div>
            {m.sources && m.sources.length > 0 && <div className="src">Из памяти: {m.sources.join(", ")}</div>}
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="composer">
        <textarea
          value={input}
          placeholder="Напиши сообщение… (Enter — отправить, Shift+Enter — новая строка)"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          rows={2}
        />
        <button className="primary" onClick={send} disabled={busy || !input.trim()}>
          {busy ? "…" : "Отправить"}
        </button>
      </div>
    </div>
  );
}

const TEXT_RE = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|log|ini|ya?ml|toml|py|js|ts|tsx|jsx|java|kt|cs|cpp|c|h|rs|go|php|rb|sql|css|srt)$/i;

function Memory() {
  const [docs, setDocs] = useState<DocInfo[]>([]);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [drag, setDrag] = useState(false);

  const load = useCallback(async () => setDocs(await invoke<DocInfo[]>("list_docs")), []);
  useEffect(() => {
    load().catch((e) => setNote(String(e)));
  }, [load]);

  async function addFiles(files: FileList | File[]) {
    const notes: string[] = [];
    for (const f of Array.from(files)) {
      if (!TEXT_RE.test(f.name)) {
        notes.push(`${f.name}: этот формат пока не поддерживается (PDF и DOCX — в следующей версии)`);
        continue;
      }
      try {
        await invoke("add_doc", { name: f.name, text: await f.text() });
      } catch (e) {
        notes.push(`${f.name}: ${e}`);
      }
    }
    setNote(notes.join("\n"));
    await load();
  }

  async function addText() {
    try {
      await invoke("add_doc", { name: name.trim() || "Заметка", text });
      setName("");
      setText("");
      setNote("");
      await load();
    } catch (e) {
      setNote(String(e));
    }
  }

  const raw = docs.reduce((a, d) => a + d.rawBytes, 0);
  const stored = docs.reduce((a, d) => a + d.storedBytes, 0);

  return (
    <div className="page">
      <header className="bar"><h2>Память</h2></header>
      <div className="stats">
        <div className="card"><small>Документов</small><b>{docs.length}</b></div>
        <div className="card"><small>Исходный размер</small><b>{fmt(raw)}</b></div>
        <div className="card"><small>После сжатия</small><b>{fmt(stored)}</b></div>
        <div className="card"><small>Сжатие</small><b>{stored ? `×${(raw / stored).toFixed(1)}` : "—"}</b></div>
      </div>
      <div
        className={`drop ${drag ? "over" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}
      >
        <p>Перетащи сюда текстовые файлы или</p>
        <label className="primary file">
          Выбрать файлы
          <input type="file" multiple hidden onChange={(e) => e.target.files && addFiles(e.target.files)} />
        </label>
      </div>
      <div className="paste">
        <input placeholder="Название" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea placeholder="Или вставь любой текст — заметки, статью, код…" value={text} onChange={(e) => setText(e.target.value)} rows={4} />
        <button className="primary" disabled={!text.trim()} onClick={addText}>Запомнить</button>
      </div>
      {note && <pre className="note">{note}</pre>}
      <div className="list">
        {docs.map((d) => (
          <div className="row" key={d.id}>
            <div>
              <div>{d.name}</div>
              <small>{d.chunks} фрагм. · {fmt(d.rawBytes)} → {fmt(d.storedBytes)}</small>
            </div>
            <button className="ghost danger" onClick={async () => { await invoke("delete_doc", { id: d.id }); load(); }}>Удалить</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function SettingsView({ settings, onSave, engineStatus, models, refresh }: { settings: Settings; onSave: (s: Settings) => Promise<void>; engineStatus: string; models: LocalModel[]; refresh: () => void }) {
  const [s, setS] = useState(settings);
  const [msg, setMsg] = useState("");
  const [downloadUrl, setDownloadUrl] = useState("https://huggingface.co/bartowski/Qwen2.5-3B-Instruct-GGUF/resolve/main/Qwen2.5-3B-Instruct-Q4_K_M.gguf");
  const [filename, setFilename] = useState("Qwen2.5-3B-Instruct-Q4_K_M.gguf");
  const [prog, setProg] = useState("");
  const [loadBusy, setLoadBusy] = useState(false);

  async function testLoad() {
    setLoadBusy(true);
    setProg("Проверяю GGUF и загружаю модель через встроенный llama.cpp…");
    try {
      const result = await invoke<string>("load_model");
      setProg(result);
      refresh();
    } catch (e) {
      setProg(`Ошибка загрузки: ${String(e)}. Подробности: engine.log в папке журналов приложения.`);
      refresh();
    } finally {
      setLoadBusy(false);
    }
  }

  async function save() {
    try {
      await onSave(s);
      setMsg("Сохранено");
    } catch (e) {
      setMsg(String(e));
    }
  }

  async function doPull() {
    const ch = new Channel<{ status: string; percent?: number | null }>();
    ch.onmessage = (m) => setProg(m.status + (m.percent != null ? ` ${m.percent.toFixed(0)}%` : ""));
    try {
      await invoke("download_model", { url: downloadUrl, filename, onEvent: ch });
      refresh();
    } catch (e) {
      setProg(String(e));
    }
  }

  return (
    <div className="page">
      <header className="bar"><h2>Настройки</h2></header>
      <div className="form">
        <label>Папка хранения (отдельный диск, например D:\MladshiyBrat)
          <input value={s.dataDir} onChange={(e) => setS({ ...s, dataDir: e.target.value })} />
        </label>
        <label>Модель по умолчанию
          <select value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })}>
            <option value="">Не выбрана</option>{models.map((m) => <option key={m.path} value={m.path}>{m.name}</option>)}
          </select>
        </label>
        <label>Характер и инструкции
          <textarea rows={4} value={s.systemPrompt} onChange={(e) => setS({ ...s, systemPrompt: e.target.value })} />
        </label>
        <div className="actions">
          <button className="primary" onClick={save}>Сохранить</button>
          <span className="muted">{msg}</span>
        </div>
        <small className="muted">При смене папки перенеси каталоги knowledge и models вручную.</small>
      </div>
      <h3>Модели</h3>
      <div className="form">
        <div className="status"><i className={engineStatus.includes("загружена в память") ? "dot ok" : "dot bad"} />{engineStatus}</div>
        <label>Прямая HTTPS-ссылка на GGUF-файл
          <input value={downloadUrl} onChange={(e) => setDownloadUrl(e.target.value)} placeholder="https://huggingface.co/.../model.gguf" />
        </label>
        <div className="actions">
          <input value={filename} onChange={(e) => setFilename(e.target.value)} placeholder="model.gguf" />
          <button className="primary" disabled={!downloadUrl.startsWith("https://") || !filename.endsWith(".gguf")} onClick={doPull}>Скачать локально</button>
        </div>
        <div className="muted">Локальные модели: {models.length}. Файлы сохраняются в папку models внутри выбранного хранилища.</div>
        <div className="actions">
          <button className="primary" disabled={!s.model || loadBusy} onClick={testLoad}>{loadBusy ? "Загружаю…" : "Проверить и загрузить модель"}</button>
        </div>
        <small className="muted">Диагностический журнал: папка журналов приложения, файл engine.log. В нём сохраняются сообщения встроенного llama.cpp.</small>
        <span className="muted">{prog}</span>
      </div>
    </div>
  );
}
