import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

type Settings = { dataDir: string; ollamaUrl: string; model: string; systemPrompt: string };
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
  { icon: "🎨", title: "Рисование", sub: "Stable Diffusion" },
  { icon: "🎬", title: "Видео и монтаж", sub: "ffmpeg + модели" },
  { icon: "💻", title: "Программирование", sub: "кодовая модель" },
  { icon: "🧠", title: "Обучение", sub: "LoRA и дистилляция" },
];

export default function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [online, setOnline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setModels(await invoke<string[]>("ollama_models"));
      setOnline(true);
    } catch {
      setOnline(false);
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
        <button className={`nav ${tab === "chat" ? "on" : ""}`} onClick={() => setTab("chat")}>💬 Чат</button>
        <button className={`nav ${tab === "memory" ? "on" : ""}`} onClick={() => setTab("memory")}>📚 Память</button>
        <button className={`nav ${tab === "settings" ? "on" : ""}`} onClick={() => setTab("settings")}>⚙️ Настройки</button>
        <div className="soon-title">Скоро</div>
        {SOON.map((s) => (
          <div className="soon" key={s.title}>
            <span>{s.icon}</span>
            <div>
              <div>{s.title}</div>
              <small>{s.sub}</small>
            </div>
          </div>
        ))}
        <div className="spacer" />
        <div className="status">
          <i className={online ? "dot ok" : "dot bad"} />
          {online ? "Ollama подключена" : "Ollama не найдена"}
        </div>
      </aside>
      <main className="main">
        {tab === "chat" && (
          <Chat settings={settings} models={models} online={online} setModel={(m) => save({ ...settings, model: m })} />
        )}
        {tab === "memory" && <Memory />}
        {tab === "settings" && <SettingsView settings={settings} onSave={save} online={online} models={models} refresh={refresh} />}
      </main>
    </div>
  );
}

function Chat({ settings, models, online, setModel }: { settings: Settings; models: string[]; online: boolean; setModel: (m: string) => void }) {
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
            {!models.includes(settings.model) && <option value={settings.model}>{settings.model}</option>}
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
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
              {online
                ? "Спроси что угодно. Всё, что ты загрузишь во вкладке «Память», я смогу использовать в ответах."
                : "Сначала установи и запусти Ollama (ollama.com), затем скачай модель в «Настройках»."}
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

function SettingsView({ settings, onSave, online, models, refresh }: { settings: Settings; onSave: (s: Settings) => Promise<void>; online: boolean; models: string[]; refresh: () => void }) {
  const [s, setS] = useState(settings);
  const [msg, setMsg] = useState("");
  const [pull, setPull] = useState("qwen2.5:3b");
  const [prog, setProg] = useState("");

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
      await invoke("pull_model", { name: pull, onEvent: ch });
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
        <label>Адрес Ollama
          <input value={s.ollamaUrl} onChange={(e) => setS({ ...s, ollamaUrl: e.target.value })} />
        </label>
        <label>Модель по умолчанию
          <input list="m" value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })} />
          <datalist id="m">{models.map((m) => <option key={m} value={m} />)}</datalist>
        </label>
        <label>Характер и инструкции
          <textarea rows={4} value={s.systemPrompt} onChange={(e) => setS({ ...s, systemPrompt: e.target.value })} />
        </label>
        <div className="actions">
          <button className="primary" onClick={save}>Сохранить</button>
          <span className="muted">{msg}</span>
        </div>
        <small className="muted">Уже сохранённые данные при смене папки не переносятся — перенеси папку «knowledge» вручную.</small>
      </div>
      <h3>Модели</h3>
      <div className="form">
        <div className="status"><i className={online ? "dot ok" : "dot bad"} />{online ? `Ollama работает, моделей: ${models.length}` : "Ollama не запущена — установи её с ollama.com"}</div>
        <div className="actions">
          <input value={pull} onChange={(e) => setPull(e.target.value)} placeholder="например qwen2.5:3b" />
          <button className="primary" disabled={!online} onClick={doPull}>Скачать модель</button>
        </div>
        <span className="muted">{prog}</span>
      </div>
    </div>
  );
}
