import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { DocInfo, fmt } from "./api";

const TEXT_RE = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|log|ini|ya?ml|toml|py|js|ts|tsx|jsx|java|kt|cs|cpp|c|h|rs|go|php|rb|sql|css|srt)$/i;

export default function Knowledge() {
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
      <header className="bar"><h2>Знания</h2></header>
      <div className="info">
        <b>Зачем это нужно?</b> Это библиотека документов, которую Младший брат может «открывать», когда отвечает: конспекты, инструкции, код, заметки.
        Он не читает всё подряд — перед каждым ответом находит 3–4 самых подходящих фрагмента и опирается на них.
        Это <u>не</u> история чатов: диалоги хранятся отдельно (слева на вкладке «Чат») и запоминаются сами. Включить или выключить библиотеку можно галочкой «Знания» в чате.
      </div>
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
        <button className="primary" disabled={!text.trim()} onClick={addText}>Добавить в знания</button>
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
