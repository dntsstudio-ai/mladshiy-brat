import { createPortal } from "react-dom";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import {
  ChatData, ChatEvent, ChatMeta, LocalModel, Msg, Phase, Settings, loadFlag, saveFlag,
} from "./api";
import { Icon, Modal, Orb, PHASE_LABEL } from "./ui";

type Approval = { id: string; name: string; detail: string };

/* ───────────── Отображение сообщений ───────────── */

const SEG = /(<tool_call>[\s\S]*?(?:<\/tool_call>|$)|<tool_response>[\s\S]*?(?:<\/tool_response>|$)|```[\s\S]*?(?:```|$))/;

function CodeBlock({ raw }: { raw: string }) {
  let body = raw.replace(/^```/, "").replace(/```$/, "");
  let lang = "";
  const nl = body.indexOf("\n");
  if (nl >= 0 && !/\s/.test(body.slice(0, nl).trim()) && body.slice(0, nl).length < 20) {
    lang = body.slice(0, nl).trim();
    body = body.slice(nl + 1);
  }
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <div className="code-head">
        <span>{lang || "код"}</span>
        <button
          className="mini"
          onClick={() => {
            navigator.clipboard?.writeText(body.replace(/\n$/, "")).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            });
          }}
        >
          {copied ? "Скопировано" : "Копировать"}
        </button>
      </div>
      <pre>{body.replace(/\n$/, "")}</pre>
    </div>
  );
}

function ToolCall({ raw }: { raw: string }) {
  const inner = raw.replace(/^<tool_call>/, "").replace(/<\/tool_call>$/, "").trim();
  let label = "готовит вызов инструмента…";
  try {
    const v = JSON.parse(inner);
    const a = v.arguments || v.parameters || {};
    const first = typeof a === "object" && a ? String(Object.values(a)[0] ?? "") : "";
    label = `${v.name}${first ? ` — ${first.length > 70 ? first.slice(0, 70) + "…" : first}` : ""}`;
  } catch {
    /* ещё пишется */
  }
  return <div className="chip">🔧 {label}</div>;
}

function ToolResp({ raw }: { raw: string }) {
  const inner = raw.replace(/^<tool_response>\s*/, "").replace(/\s*<\/tool_response>$/, "");
  return (
    <details className="tresp">
      <summary>Результат инструмента</summary>
      <pre>{inner}</pre>
    </details>
  );
}

function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/);
  return (
    <span className="txt">
      {parts.map((p, i) => {
        if (p.length > 2 && p.startsWith("`") && p.endsWith("`")) return <code key={i}>{p.slice(1, -1)}</code>;
        if (p.length > 4 && p.startsWith("**") && p.endsWith("**")) return <b key={i}>{p.slice(2, -2)}</b>;
        return <span key={i}>{p}</span>;
      })}
    </span>
  );
}

const Rich = memo(function Rich({ text }: { text: string }) {
  const parts = text.split(SEG);
  return (
    <>
      {parts.map((p, i) => {
        if (!p) return null;
        if (p.startsWith("<tool_call>")) return <ToolCall key={i} raw={p} />;
        if (p.startsWith("<tool_response>")) return <ToolResp key={i} raw={p} />;
        if (p.startsWith("```")) return <CodeBlock key={i} raw={p} />;
        return <Inline key={i} text={p} />;
      })}
    </>
  );
});

function Trace({ m, live, phase }: { m: Msg; live: boolean; phase: Phase }) {
  const steps = m.steps || [];
  const thought = m.thought || "";
  if (!steps.length && !thought && !live) return null;
  const last = steps[steps.length - 1];
  return (
    <details className={`trace ${live ? "live" : ""}`}>
      <summary>
        <Orb phase={live ? phase : "idle"} small />
        <span className="trace-title">{live ? PHASE_LABEL[phase] : "Ход мысли"}</span>
        <small>{steps.length ? `· шагов: ${steps.length}` : ""}</small>
        {live && last && <em>{last}</em>}
        <span className="trace-chev"><Icon name="chevron" /></span>
      </summary>
      {steps.length > 0 && (
        <ol className="steps">
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
      )}
      {thought && (
        <div className="thought">
          <b>Размышление</b>
          <pre>{thought}</pre>
        </div>
      )}
    </details>
  );
}

const MessageView = memo(function MessageView(props: {
  m: Msg; index: number; live: boolean; phase: Phase;
  onLike: (i: number) => void; onFix: (i: number) => void;
}) {
  const { m, index, live, phase } = props;
  return (
    <div className={`msg ${m.role} ${m.error ? "err" : ""}`}>
      {m.role === "assistant" && <Trace m={m} live={live} phase={phase} />}
      {(m.content || m.role === "user") && (
        <div className="bubble">
          <Rich text={m.content} />
          {live && phase === "answering" && <i className="cursor" />}
        </div>
      )}
      {m.sources && m.sources.length > 0 && <div className="src">Использовано: {m.sources.join(", ")}</div>}
      {m.role === "assistant" && !live && m.content && !m.error && (
        <div className="msg-actions">
          <button className="mini" title="Запомнить этот ответ как эталон" onClick={() => props.onLike(index)}><Icon name="thumb" />Запомнить</button>
          <button className="mini" title="Исправить и запомнить исправленный ответ" onClick={() => props.onFix(index)}><Icon name="edit" />Исправить</button>
        </div>
      )}
    </div>
  );
});

/* ───────────── Экран чата ───────────── */

export default function ChatView({
  mode, active, settings, models, setModel, onOpen,
}: {
  onOpen: () => void;
  mode: "chat" | "code";
  active: boolean;
  settings: Settings;
  models: LocalModel[];
  setModel: (path: string) => void;
}) {
  const [metas, setMetas] = useState<ChatMeta[]>([]);
  const [chat, setChat] = useState<ChatData | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [mem, setMem] = useState(true);
  const [tools, setTools] = useState(() => loadFlag(`tools2-${mode}`, true));
  const [think, setThink] = useState(() => loadFlag("think", true));
  const [approval, setApproval] = useState<Approval | null>(null);
  const [fix, setFix] = useState<{ idx: number; text: string } | null>(null);
  const [toast, setToast] = useState("");
  const [delAsk, setDelAsk] = useState("");
  const newRef = useRef(() => {});
  newRef.current = () => { if (!busy) createChat(); };
  useEffect(() => {
    const f = () => newRef.current();
    window.addEventListener("new-chat", f);
    return () => window.removeEventListener("new-chat", f);
  }, []);
  const [project, setProject] = useState("");
  const [newDir, setNewDir] = useState("");
  const [projects, setProjects] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem("projects") || "[]"); } catch { return []; }
  });
  const keepProjects = (list: string[]) => {
    setProjects(list);
    try { localStorage.setItem("projects", JSON.stringify(list)); } catch { /* ignore */ }
  };

  const chatRef = useRef<ChatData | null>(null);
  const msgsRef = useRef<Msg[]>([]);
  const pending = useRef("");
  const pendingThought = useRef("");
  const raf = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const setM = useCallback((fn: (p: Msg[]) => Msg[]) => {
    const n = fn(msgsRef.current);
    msgsRef.current = n;
    setMsgs(n);
  }, []);
  const patchLast = useCallback((fn: (m: Msg) => Msg) => {
    setM((p) => {
      if (!p.length) return p;
      const c = [...p];
      c[c.length - 1] = fn(c[c.length - 1]);
      return c;
    });
  }, [setM]);

  const say = (t: string) => {
    setToast(t);
    setTimeout(() => setToast(""), 2200);
  };

  const refreshList = useCallback(async () => {
    try {
      setMetas(await invoke<ChatMeta[]>("list_chats", { mode }));
    } catch {
      /* ignore */
    }
  }, [mode]);

  const setCurrent = (c: ChatData | null) => {
    chatRef.current = c;
    setChat(c);
  };

  const openChat = useCallback(async (id: string) => {
    const c = await invoke<ChatData>("load_chat", { id });
    setCurrent(c);
    msgsRef.current = c.messages;
    setMsgs(c.messages);
    stick.current = true;
  }, []);

  const createChat = useCallback(async () => {
    const c = await invoke<ChatData>("new_chat", { mode, projectDir: project });
    setCurrent(c);
    msgsRef.current = [];
    setMsgs([]);
    await refreshList();
  }, [mode, refreshList, project]);

  // Первая загрузка: открываем самый свежий чат или создаём новый.
  useEffect(() => {
    (async () => {
      try {
        const list = await invoke<ChatMeta[]>("list_chats", { mode });
        setMetas(list);
        if (list.length) await openChat(list[0].id);
        else await createChat();
      } catch {
        /* папка хранения ещё не настроена */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Прокрутка: только если пользователь у нижнего края.
  useLayoutEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs, active]);

  async function persist(m: Msg[]) {
    const c = chatRef.current;
    if (!c) return;
    await invoke("save_chat", { chat: { ...c, messages: m } });
  }

  /* Плавный «набор» текста: токены копятся в буфере, на экран выводятся по кадрам. */
  const pump = useCallback(() => {
    raf.current = 0;
    if (pending.current) {
      let n = Math.max(2, Math.ceil(pending.current.length / 4));
      const code = pending.current.charCodeAt(Math.min(n, pending.current.length) - 1);
      if (code >= 0xd800 && code <= 0xdbff) n++;
      const take = pending.current.slice(0, n);
      pending.current = pending.current.slice(n);
      patchLast((m) => ({ ...m, content: m.content + take }));
    }
    if (pendingThought.current) {
      const n = Math.max(3, Math.ceil(pendingThought.current.length / 4));
      const take = pendingThought.current.slice(0, n);
      pendingThought.current = pendingThought.current.slice(n);
      patchLast((m) => ({ ...m, thought: (m.thought || "") + take }));
    }
    if (pending.current || pendingThought.current) raf.current = requestAnimationFrame(pump);
  }, [patchLast]);
  const kick = useCallback(() => {
    if (!raf.current) raf.current = requestAnimationFrame(pump);
  }, [pump]);

  async function send() {
    const text = input.trim();
    const c0 = chatRef.current;
    if (!text || busy || !c0) return;
    const history: Msg[] = [...msgsRef.current, { role: "user", content: text }];
    let c: ChatData = c0;
    if (c.title === "Новый чат" && !c.titled) {
      c = { ...c, title: text.replace(/\s+/g, " ").slice(0, 34) };
      setCurrent(c);
    }
    setM(() => [...history, { role: "assistant", content: "", steps: [], thought: "" }]);
    setInput("");
    setBusy(true);
    setPhase("loading");
    stick.current = true;
    pending.current = "";
    pendingThought.current = "";
    let errText = "";
    await persist(history).catch(() => undefined);
    refreshList();

    const ch = new Channel<ChatEvent>();
    ch.onmessage = (e) => {
      switch (e.event) {
        case "token": pending.current += e.data; kick(); break;
        case "thought": pendingThought.current += e.data; kick(); break;
        case "sources": patchLast((m) => ({ ...m, sources: e.data })); break;
        case "phase": setPhase(e.data as Phase); break;
        case "step": patchLast((m) => ({ ...m, steps: [...(m.steps || []), e.data] })); break;
        case "summary":
          if (chatRef.current) {
            chatRef.current = { ...chatRef.current, summary: e.data.text, summarized: chatRef.current.summarized + e.data.dropped };
          }
          break;
        case "approval": setApproval(e.data); break;
        case "error": errText = e.data; break;
        default: break;
      }
    };
    const sendable = history.filter((m) => !m.error && (m.role === "user" || m.content.trim()));
    const cur = chatRef.current || c;
    try {
      await invoke("chat", {
        messages: sendable.slice(cur.summarized).map(({ role, content }) => ({ role, content })),
        summary: cur.summary,
        useMemory: mem,
        tools,
        think,
        mode,
        projectDir: cur.projectDir || "",
        onEvent: ch,
      });
    } catch (err) {
      errText = String(err);
    }

    // Дожидаемся, пока «печатающий» буфер выльется на экран (но не дольше 4 секунд).
    const t0 = Date.now();
    while ((pending.current || pendingThought.current) && Date.now() - t0 < 4000) {
      await new Promise((r) => setTimeout(r, 40));
    }
    if (pending.current || pendingThought.current) {
      const rest = pending.current;
      const restT = pendingThought.current;
      pending.current = "";
      pendingThought.current = "";
      patchLast((m) => ({ ...m, content: m.content + rest, thought: (m.thought || "") + restT }));
    }
    if (errText) {
      patchLast((m) => ({ ...m, content: (m.content ? m.content + "\n\n" : "") + errText, error: true }));
    }
    setApproval(null);
    setPhase("idle");
    setBusy(false);
    const finalMsgs = msgsRef.current;
    await persist(finalMsgs).catch(() => undefined);
    refreshList();

    // Название чата определяется по первому сообщению.
    const cid = c.id;
    const latest = chatRef.current;
    if (latest && latest.id === cid && !latest.titled && !errText && finalMsgs[finalMsgs.length - 1]?.content) {
      const first = finalMsgs.find((m) => m.role === "user")?.content || text;
      invoke<string>("suggest_title", { text: first })
        .then(async (t) => {
          const d = await invoke<ChatData>("load_chat", { id: cid });
          d.title = t;
          d.titled = true;
          await invoke("save_chat", { chat: d });
          if (chatRef.current?.id === cid) setCurrent({ ...chatRef.current, title: t, titled: true });
          refreshList();
        })
        .catch(() => undefined);
    }
  }

  async function stop() {
    await invoke("stop_generation");
  }

  async function answer(allow: boolean) {
    if (!approval) return;
    const id = approval.id;
    setApproval(null);
    await invoke("respond_approval", { id, allow });
  }

  async function removeChat(id: string) {
    await invoke("delete_chat", { id });
    setDelAsk("");
    const list = await invoke<ChatMeta[]>("list_chats", { mode });
    setMetas(list);
    if (chatRef.current?.id === id) {
      if (list.length) await openChat(list[0].id);
      else await createChat();
    }
  }

  function userBefore(i: number): string {
    for (let k = i - 1; k >= 0; k--) if (msgsRef.current[k].role === "user") return msgsRef.current[k].content;
    return "";
  }

  // Стабильные обработчики: иначе все сообщения перерисовывались бы на каждый кадр печати.
  const like = useCallback(async (i: number) => {
    let q = "";
    for (let k = i - 1; k >= 0; k--) {
      if (msgsRef.current[k].role === "user") { q = msgsRef.current[k].content; break; }
    }
    try {
      await invoke("add_lesson", { instruction: q, response: msgsRef.current[i].content, source: "owner" });
      setToast("Запомнил как эталонный ответ");
    } catch (e) {
      setToast(String(e));
    }
    setTimeout(() => setToast(""), 2200);
  }, []);
  const openFix = useCallback((idx: number) => setFix({ idx, text: msgsRef.current[idx].content }), []);

  async function saveFix() {
    if (!fix) return;
    try {
      await invoke("add_lesson", { instruction: userBefore(fix.idx), response: fix.text, source: "owner" });
      say("Урок сохранён — буду отвечать так");
      setFix(null);
    } catch (e) {
      say(String(e));
    }
  }

  const modelOk = settings.useApi || (!!settings.model && models.some((m) => m.path === settings.model));

  return (
    <div className="chatpage" style={{ display: active ? "flex" : "none" }}>
      {createPortal(<div className="side-chats" onClick={onOpen}>
        <div className="chat-list">
          <div className="muted pad">Проекты</div>
          {projects.map((p) => (
            <div key={p || "all"} className={`chat-item ${project === p ? "on" : ""}`} onClick={() => setProject(project === p ? "" : p)}>
              <div className="ci-main" title={p}><div className="ci-title">📁 {p.split(/[\\/]/).filter(Boolean).pop()}</div></div>
              {(delAsk === p
                ? <button className="mini danger" onClick={(e) => { e.stopPropagation(); keepProjects(projects.filter((x) => x !== p)); setProject(""); }}>Убрать?</button>
                : <button className="icon-btn" title="Убрать из списка (файлы останутся)" onClick={(e) => { e.stopPropagation(); setDelAsk(p); setTimeout(() => setDelAsk(""), 2500); }}><Icon name="trash" /></button>)}
            </div>
          ))}
          <input value={newDir} placeholder="+ папка проекта, Enter" onChange={(e) => setNewDir(e.target.value)}
            onKeyDown={(e) => {
              const d = newDir.trim();
              if (e.key !== "Enter" || !d) return;
              if (!projects.includes(d)) keepProjects([...projects, d]);
              setProject(d);
              setNewDir("");
            }} />
          <div className="muted pad">Недавние</div>
          {metas.filter((c) => !project || c.projectDir === project).map((c) => (
            <div key={c.id} className={`chat-item ${chat?.id === c.id ? "on" : ""}`} onClick={() => !busy && openChat(c.id)}>
              <div className="ci-main">
                <div className="ci-title">{c.title}</div>
              </div>
              {delAsk === c.id ? (
                <button className="mini danger" onClick={(e) => { e.stopPropagation(); removeChat(c.id); }}>Удалить?</button>
              ) : (
                <button className="icon-btn" title="Удалить чат" onClick={(e) => { e.stopPropagation(); setDelAsk(c.id); setTimeout(() => setDelAsk(""), 2500); }}><Icon name="trash" /></button>
              )}
            </div>
          ))}
          {metas.length === 0 && <div className="muted pad">Чатов пока нет</div>}
        </div>
      </div>, document.getElementById("side-slot") || document.body)}

      <section className="chat">
        <header className="bar">
          <div className="bar-left">
            <Orb phase={phase} />
            <div>
              <div className="bar-title">{chat?.title || (mode === "code" ? "Программирование" : "Чат")}</div>
              <small className={`state ${phase}`}>{PHASE_LABEL[phase]}</small>
            </div>
          </div>
          <div className="bar-right">
            <label className="check" title="Искать ответы в загруженных документах (вкладка «Знания»)">
              <input type="checkbox" checked={mem} onChange={(e) => setMem(e.target.checked)} /> Знания
            </label>
            <label className="check" title="Перед ответом коротко размышлять — план виден в «Ходе мысли»">
              <input type="checkbox" checked={think} onChange={(e) => { setThink(e.target.checked); saveFlag("think", e.target.checked); }} /> Размышлять
            </label>
            <label className="check" title="Разрешить просить доступ к файлам, командам и интернету. Каждое действие — только с твоего разрешения.">
              <input type="checkbox" checked={tools} onChange={(e) => { setTools(e.target.checked); saveFlag(`tools2-${mode}`, e.target.checked); }} /> Доступ к ПК и сети
            </label>
            <select value={settings.model} onChange={(e) => setModel(e.target.value)} disabled={busy}>
              <option value="">Выбрать модель</option>
              {models.map((m) => <option key={m.path} value={m.path}>{m.name}</option>)}
            </select>
          </div>
        </header>

        {busy && tools && (
          <div className="projectbar">
            <span>Дополнить задачу</span>
            <input placeholder="Например: добавь цены (Enter)" onKeyDown={(e) => {
              const text = e.currentTarget.value.trim();
              if (e.key !== "Enter" || !text) return;
              e.currentTarget.value = "";
              invoke("interject", { text }).then(() => say("Принято: учту после текущего шага")).catch((x) => say(String(x)));
            }} />
          </div>
        )}

        {tools && chat && (
          <div className="projectbar">
            <span>Папка проекта</span>
            <input
              value={chat.projectDir}
              placeholder="например D:\Projects\my-app (необязательно)"
              onChange={(e) => setCurrent({ ...chat, projectDir: e.target.value })}
              onBlur={() => persist(msgsRef.current).catch(() => undefined)}
            />
          </div>
        )}

        <div
          className="msgs"
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
          }}
        >
          {msgs.length === 0 && (
            <div className="empty">
              <div className="logo big" />
              <h1>{mode === "code" ? "Давай писать код" : "Привет! Я твой младший брат."}</h1>
              <p>
                {modelOk
                  ? mode === "code"
                    ? "Опиши задачу. С включённым доступом я могу читать и править файлы проекта и запускать команды — каждый раз спрашивая тебя."
                    : "Спрашивай что угодно. Этот чат сохраняется на диске, и я буду помнить всё, о чём мы здесь говорили."
                  : "Сначала выбери модель: Настройки → Модель."}
              </p>
            </div>
          )}
          <div className="thread">
            {msgs.map((m, i) => (
              <MessageView
                key={i}
                m={m}
                index={i}
                live={busy && i === msgs.length - 1 && m.role === "assistant"}
                phase={busy && i === msgs.length - 1 && m.role === "assistant" ? phase : "idle"}
                onLike={like}
                onFix={openFix}
              />
            ))}
          </div>
        </div>

        <div className="composer">
          <label className="ghost" title="Прикрепить текстовые файлы">📎
            <input type="file" multiple hidden onChange={async (e) => {
              const picked: File[] = Array.from(e.target.files || []);
              e.target.value = "";
              for (const f of picked) {
                const text = f.size <= 200_000 ? await f.text() : "";
                if (!text || text.includes("\u0000")) { say(`${f.name}: пока читаю только текстовые файлы до 200 КБ`); continue; }
                const cut = text.length > 6000 ? "\n…(обрезано)" : "";
                setInput((v) => `${v}\n\nФайл ${f.name}:\n\`\`\`\n${text.slice(0, 6000)}${cut}\n\`\`\``);
              }
            }} />
          </label>
          <textarea
            value={input}
            placeholder={mode === "code" ? "Опиши задачу или вставь код… (Enter — отправить)" : "Напиши сообщение… (Enter — отправить, Shift+Enter — новая строка)"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
          />
          {busy ? (
            <button className="stopbtn" onClick={stop} title="Остановить"><Icon name="stop" /></button>
          ) : (
            <button className="primary sendbtn" onClick={send} disabled={!input.trim()} title="Отправить"><Icon name="send" /></button>
          )}
        </div>
      </section>

      {approval && (
        <Modal
          title="Разрешить действие?"
          actions={
            <>
              <button className="ghost" onClick={() => answer(false)}>Отклонить</button>
              <button className="ghost" onClick={async () => { await invoke("allow_files"); await answer(true); }}>Разрешить все файлы проекта (эта задача)</button>
              <button className="primary" onClick={() => answer(true)}>Разрешить один раз</button>
            </>
          }
        >
          <p className="muted">Младший брат просит:</p>
          <p><b>{approval.name}</b></p>
          <pre className="detail">{approval.detail}</pre>
        </Modal>
      )}

      {fix && (
        <Modal
          title="Исправить и запомнить"
          actions={
            <>
              <button className="ghost" onClick={() => setFix(null)}>Отмена</button>
              <button className="primary" onClick={saveFix} disabled={!fix.text.trim()}>Сохранить урок</button>
            </>
          }
        >
          <p className="muted">Вопрос: {userBefore(fix.idx).slice(0, 160)}</p>
          <textarea rows={9} value={fix.text} onChange={(e) => setFix({ ...fix, text: e.target.value })} />
          <p className="muted">В похожих вопросах я буду опираться на этот ответ. Все уроки можно выгрузить для настоящего дообучения (вкладка «Обучение»).</p>
        </Modal>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
