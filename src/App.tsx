import Codex from "./Codex";
import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { BuildInfo, LocalModel, Settings, hashPin } from "./api";
import { Icon } from "./ui";
import ChatView from "./ChatView";
import Knowledge from "./Knowledge";
import Learn from "./Learn";
import Draw from "./Draw";
import SettingsView from "./Settings";

type Tab = "chat" | "code" | "knowledge" | "learn" | "draw" | "codex" | "settings";


function Lock({ hash, onOk }: { hash: string; onOk: () => void }) {
  const [pin, setPin] = useState("");
  const [bad, setBad] = useState(false);
  async function check() {
    if ((await hashPin(pin)) === hash) onOk();
    else {
      setBad(true);
      setPin("");
    }
  }
  return (
    <div className="lock">
      <div className="lock-card">
        <div className="logo big" />
        <h2>Младший брат</h2>
        <p className="muted">Введи PIN владельца</p>
        <input
          type="password"
          autoFocus
          value={pin}
          className={bad ? "bad" : ""}
          onChange={(e) => { setPin(e.target.value); setBad(false); }}
          onKeyDown={(e) => e.key === "Enter" && check()}
        />
        <button className="primary" onClick={check}>Войти</button>
        {bad && <small className="err-text">Неверный PIN</small>}
      </div>
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState<Tab>("chat");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [models, setModels] = useState<LocalModel[]>([]);
  const [engineStatus, setEngineStatus] = useState("Проверка локального движка…");
  const [build, setBuild] = useState<BuildInfo | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [crash, setCrash] = useState("");
  const [more, setMore] = useState(false);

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
    invoke<string>("crash_note").then(setCrash).catch(() => undefined);
    invoke<BuildInfo>("build_info").then(setBuild).catch(() => undefined);
    refresh();
  }, [refresh]);

  async function save(s: Settings) {
    await invoke("save_settings", { settings: s });
    setSettings(s);
    refresh();
  }

  if (!settings) return <div className="boot">Загрузка…</div>;
  if (settings.pinHash && !unlocked) return <Lock hash={settings.pinHash} onOk={() => setUnlocked(true)} />;

  const nav = (t: Tab, icon: string, label: string) => (
    <button className={`nav ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}><Icon name={icon} />{label}</button>
  );
  const pick = async (path: string) => {
    try {
      if (path) await invoke("select_model", { path });
      await save({ ...settings, model: path });
    } catch (e) {
      setEngineStatus(String(e));
    }
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <img src="/logo.png" alt="NEIL AI" width="32" height="32" />
          <span>NEIL AI</span>
        </div>
        <button className="nav" onClick={() => { setTab("chat"); window.dispatchEvent(new Event("new-chat")); }}><Icon name="plus" />Новый чат</button>
        {nav("knowledge", "book", "Библиотека")}
        {nav("learn", "brain", "Обучение")}
        <button className="nav" onClick={() => invoke("open_skills")}><Icon name="brain" />Плагины (навыки)</button>
        <button className="nav" onClick={() => setMore(!more)}><Icon name="plus" />Ещё</button>
        {more && <>{nav("codex", "code", "Codex")}{nav("draw", "image", "Рисование")}</>}
        <div id="side-slot" />
        {nav("settings", "settings", "Настройки")}
        <div className="status">
          <i className={engineStatus.includes("загружена в память") ? "dot ok" : "dot bad"} />
          {engineStatus}
        </div>
      </aside>
      <main className="main">
        {crash && (
          <div className="crashbar">
            <span>{crash}</span>
            <button className="mini" onClick={() => setCrash("")}>Понятно</button>
          </div>
        )}
        {/* Чаты не размонтируются при смене вкладки: генерация и черновики не теряются. */}
        <ChatView onOpen={() => setTab("chat")} mode="chat" active={tab === "chat"} settings={settings} models={models} setModel={pick} />
        <Codex active={tab === "codex"} />
        {tab === "knowledge" && <Knowledge />}
        {tab === "draw" && <Draw />}
        {tab === "learn" && <Learn settings={settings} onSave={save} />}
        {tab === "settings" && (
          <SettingsView settings={settings} onSave={save} engineStatus={engineStatus} models={models} refresh={refresh} build={build} />
        )}
      </main>
    </div>
  );
}
