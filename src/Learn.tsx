import { useCallback, useEffect, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Lesson, Settings, fmtDate } from "./api";
import { Modal } from "./ui";

export default function Learn({ settings, onSave }: { settings: Settings; onSave: (s: Settings) => Promise<void> }) {
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [note, setNote] = useState("");
  const [teacher, setTeacher] = useState({
    url: settings.teacherUrl, key: settings.teacherKey, model: settings.teacherModel,
  });
  const [prompts, setPrompts] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [prog, setProg] = useState("");
  const [running, setRunning] = useState(false);
  const [exported, setExported] = useState("");

  const load = useCallback(async () => setLessons(await invoke<Lesson[]>("list_lessons")), []);
  useEffect(() => {
    load().catch((e) => setNote(String(e)));
  }, [load]);

  async function add() {
    try {
      await invoke("add_lesson", { instruction: q, response: a, source: "owner" });
      setQ("");
      setA("");
      setNote("");
      await load();
    } catch (e) {
      setNote(String(e));
    }
  }

  async function runTeacher() {
    setConfirm(false);
    setRunning(true);
    setProg("Сохраняю настройки учителя…");
    try {
      await onSave({ ...settings, teacherUrl: teacher.url.trim(), teacherKey: teacher.key.trim(), teacherModel: teacher.model.trim() });
      const list = prompts.split("\n").map((s) => s.trim()).filter(Boolean);
      const ch = new Channel<{ done: number; total: number; status: string }>();
      ch.onmessage = (m) => setProg(`${m.done} из ${m.total}. ${m.status}`);
      await invoke("teacher_generate", { prompts: list, onEvent: ch });
      setProg("Готово — ответы учителя добавлены в уроки");
      setPrompts("");
      await load();
    } catch (e) {
      setProg(`Ошибка: ${String(e)}`);
    } finally {
      setRunning(false);
    }
  }

  async function exportJsonl() {
    try {
      setExported(await invoke<string>("export_lessons"));
    } catch (e) {
      setExported(String(e));
    }
  }

  const count = prompts.split("\n").filter((s) => s.trim()).length;
  const host = (() => {
    try { return new URL(teacher.url).host; } catch { return teacher.url; }
  })();

  return (
    <div className="page">
      <header className="bar"><h2>Обучение</h2></header>
      <div className="info">
        <b>Как он учится.</b> «Урок» — это пара «вопрос → эталонный ответ». Когда ты задаёшь похожий вопрос, Младший брат находит подходящие уроки и отвечает по ним — это работает сразу, без долгого обучения.
        Уроки пополняются тремя способами: кнопками «Запомнить» и «Исправить» под ответами в чате, вручную здесь и с помощью «учителя» — более сильной модели по API.
        Из накопленных уроков можно выгрузить файл для настоящего дообучения весов (LoRA) на мощном компьютере или в облаке — на GTX 1650 это не потянуть.
      </div>

      <h3>Добавить урок</h3>
      <div className="form wide">
        <label>Вопрос или задача
          <textarea rows={2} value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label>Идеальный ответ
          <textarea rows={4} value={a} onChange={(e) => setA(e.target.value)} />
        </label>
        <div className="actions">
          <button className="primary" disabled={!q.trim() || !a.trim()} onClick={add}>Сохранить урок</button>
          <span className="muted">{note}</span>
        </div>
      </div>

      <h3>Учитель (другая модель по API)</h3>
      <div className="form wide">
        <small className="muted">Подойдёт любой OpenAI-совместимый сервис (OpenAI, OpenRouter, DeepSeek, Groq и т. п.). Ключ хранится только в настройках на этом компьютере. Запросы уходят в интернет — только когда ты сам подтвердишь.</small>
        <label>Адрес API (заканчивается на /v1)
          <input value={teacher.url} placeholder="https://api.openai.com/v1" onChange={(e) => setTeacher({ ...teacher, url: e.target.value })} />
        </label>
        <div className="grid2">
          <label>Ключ API
            <input type="password" value={teacher.key} onChange={(e) => setTeacher({ ...teacher, key: e.target.value })} />
          </label>
          <label>Модель учителя
            <input value={teacher.model} placeholder="например gpt-4o-mini" onChange={(e) => setTeacher({ ...teacher, model: e.target.value })} />
          </label>
        </div>
        <label>Вопросы для учителя (по одному в строке)
          <textarea rows={5} value={prompts} onChange={(e) => setPrompts(e.target.value)} placeholder={"Объясни, что такое рекурсия, простыми словами\nНапиши функцию на Python для проверки палиндрома"} />
        </label>
        <div className="actions">
          <button className="primary" disabled={running || !count || !teacher.url || !teacher.key || !teacher.model} onClick={() => setConfirm(true)}>
            {running ? "Идёт обучение…" : `Спросить учителя (${count})`}
          </button>
          <span className="muted">{prog}</span>
        </div>
      </div>

      <h3>Выгрузка для дообучения</h3>
      <div className="form wide">
        <div className="actions">
          <button className="ghost" onClick={exportJsonl}>Выгрузить уроки в JSONL</button>
          {exported && !exported.startsWith("Уроков") && <button className="ghost" onClick={() => invoke("reveal_path", { path: exported })}>Показать файл</button>}
        </div>
        {exported && <small className="muted">{exported}</small>}
      </div>

      <h3>Уроки ({lessons.length})</h3>
      <div className="list">
        {lessons.map((l) => (
          <div className="row lesson" key={l.id}>
            <div>
              <div className="l-q">{l.instruction}</div>
              <div className="l-a">{l.response.length > 220 ? l.response.slice(0, 220) + "…" : l.response}</div>
              <small>{l.source === "teacher" ? "от учителя" : "от тебя"} · {fmtDate(l.ts)}</small>
            </div>
            <button className="ghost danger" onClick={async () => { await invoke("delete_lesson", { id: l.id }); load(); }}>Удалить</button>
          </div>
        ))}
        {lessons.length === 0 && <div className="muted">Пока пусто. Нажми «Запомнить» под удачным ответом в чате или добавь урок выше.</div>}
      </div>

      {confirm && (
        <Modal
          title="Отправить вопросы в интернет?"
          actions={
            <>
              <button className="ghost" onClick={() => setConfirm(false)}>Отмена</button>
              <button className="primary" onClick={runTeacher}>Отправить</button>
            </>
          }
        >
          <p>Вопросов: <b>{count}</b>. Они будут отправлены на <b>{host}</b>, а ответы сохранятся как уроки.</p>
        </Modal>
      )}
    </div>
  );
}
