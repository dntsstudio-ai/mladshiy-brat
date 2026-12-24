import { useEffect, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

export default function Codex({ active }: { active: boolean }) {
  const [ready, setReady] = useState(false);
  const [dir, setDir] = useState("");
  const [task, setTask] = useState("");
  const [mode, setMode] = useState("read");
  const [screen, setScreen] = useState(false);
  const [resume, setResume] = useState(false);
  const [web, setWeb] = useState(false);
  const [image, setImage] = useState("");
  const [projects, setProjects] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("codex-projects") || "[]"); } catch { return []; }
  });
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  useEffect(() => { invoke<boolean>("codex_installed").then(setReady); }, []);

  const add = (l: string) => setLog((x) => [...x.slice(-500), l]);
  async function call(cmd: string, args: Record<string, unknown>) {
    setBusy(true);
    setAsk(false);
    setLog([]);
    const onLine = new Channel<string>();
    onLine.onmessage = add;
    try {
      await invoke(cmd, { ...args, onLine });
      add("Готово.");
    } catch (e) {
      add(String(e));
    }
    setReady(await invoke<boolean>("codex_installed"));
    setBusy(false);
  }
  const run = () => call("codex_run", { project: dir, task, mode, screen, resume, web, image: image.trim() });
  function keep(list: string[]) {
    setProjects(list);
    try { localStorage.setItem("codex-projects", JSON.stringify(list)); } catch { /* ignore */ }
  }
  function open() {
    setAsk(false);
    invoke("codex_open", { project: dir, mode }).catch((e) => add(String(e)));
  }

  return (
    <div className="page" style={{ display: active ? "block" : "none" }}>
      <h2>Codex</h2>
      <p className="muted">Агент OpenAI для работы с кодом и файлами. Если в Настройках включена модель по API, Codex использует её (сервер должен поддерживать Responses API). Иначе откройте полный Codex и войдите в OpenAI.</p>
      {!ready ? (
        <button className="primary" disabled={busy} onClick={() => call("codex_install", {})}>Установить Codex (около 200 МБ)</button>
      ) : (
        <div className="form wide">
          <div>
            <b>Проекты</b>
            {projects.map((p) => (
              <div key={p}>
                <button className={dir === p ? "primary" : "ghost"} onClick={() => { setDir(p); setAsk(false); }}>{p}</button>
                <button className="mini danger" onClick={() => keep(projects.filter((x) => x !== p))}>Убрать</button>
              </div>
            ))}
          </div>
          <label>Папка проекта
            <input value={dir} placeholder="D:\Projects\my-app" onChange={(e) => { setDir(e.target.value); setAsk(false); }} />
          </label>
          <button className="ghost" disabled={!dir || projects.includes(dir)} onClick={() => keep([...projects, dir])}>Добавить в проекты</button>
          <label>Доступ
            <select value={mode} onChange={(e) => { setMode(e.target.value); setAsk(false); }}>
              <option value="read">Только чтение</option>
              <option value="write">Изменения в папке проекта</option>
              <option value="full">Полный доступ к компьютеру (опасно)</option>
            </select>
          </label>
          <button className="ghost" disabled={!dir} onClick={open}>Открыть полный Codex (отдельное окно)</button>
          {mode === "full" && <p className="err-text">Полный доступ: Codex может изменять и удалять любые файлы и запускать любые программы, часто без вопросов.</p>}
          <label>Быстрая задача
            <textarea rows={4} value={task} onChange={(e) => setTask(e.target.value)} />
          </label>
          <label className="check">
            <input type="checkbox" checked={screen} onChange={(e) => setScreen(e.target.checked)} /> Приложить снимок всех экранов (быстрая задача; уйдёт на сервер модели)
          </label>
          <label className="check">
            <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} /> Продолжить прошлую задачу в этой папке
          </label>
          <label className="check">
            <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} /> Поиск в интернете
          </label>
          <label>Картинка (полный путь, необязательно)
            <input value={image} onChange={(e) => setImage(e.target.value)} />
          </label>
          <button className="ghost" onClick={() => invoke("codex_config").catch((e) => add(String(e)))}>Настройки Codex (config.toml, MCP)</button>
          {ask && <p className="err-text">Codex будет действовать без вопросов по каждому шагу. <button className="mini danger" onClick={run}>Запустить</button></p>}
          {busy
            ? <button className="ghost danger" onClick={() => invoke("codex_stop")}>Остановить</button>
            : <button className="primary" disabled={!dir || !task.trim()} onClick={() => (mode === "read" ? run() : setAsk(true))}>Выполнить</button>}
        </div>
      )}
      <pre style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>{log.join("\n")}</pre>
    </div>
  );
}
