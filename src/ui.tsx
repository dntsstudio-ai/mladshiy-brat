import { ReactNode } from "react";
import type { Phase } from "./api";

const PATHS: Record<string, string> = {
  chat: "M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8z",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
  settings: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.6 2.8-.2-.1a1.7 1.7 0 0 0-1.8.2l-.2.1h-3.2l-.1-.2a1.7 1.7 0 0 0-1.5-1l-.2-.1-1.6-2.8.1-.2a1.7 1.7 0 0 0-.3-1.8l-.1-.2v-3.2l.2-.1a1.7 1.7 0 0 0 1-1.5l.1-.2 2.8-1.6.2.1a1.7 1.7 0 0 0 1.8-.3l.2-.1h3.2l.1.2a1.7 1.7 0 0 0 1.5 1l.2.1 1.6 2.8-.1.2a1.7 1.7 0 0 0 .3 1.8l.1.2v3.2z",
  image: "M3 3h18v18H3z M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z M21 15l-5-5L5 21",
  film: "M4 4h16v16H4z M4 8h16 M4 16h16 M8 4v4 M16 4v4 M8 16v4 M16 16v4",
  code: "m8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12",
  brain: "M12 18V5a3 3 0 0 0-5.8-.9A4 4 0 0 0 4 11a4 4 0 0 0 2 7.5h6zm0 0V5a3 3 0 0 1 5.8-.9A4 4 0 0 1 20 11a4 4 0 0 1-2 7.5H12z",
  plus: "M12 5v14M5 12h14",
  trash: "M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  stop: "M7 7h10v10H7z",
  thumb: "M7 10v11H3V10zm4 11h7a2 2 0 0 0 2-1.7l1-6A2 2 0 0 0 19 11h-5V6a3 3 0 0 0-3-3l-4 7v11z",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  copy: "M9 9h11v11H9z M5 15H4V4h11v1",
  lock: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 8 0v4",
  chevron: "m9 6 6 6-6 6",
};

export function Icon({ name }: { name: string }) {
  return (
    <svg className="ui-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name] || PATHS.brain} />
    </svg>
  );
}

export const PHASE_LABEL: Record<Phase, string> = {
  idle: "Готов",
  loading: "Загружает модель…",
  thinking: "Думает…",
  answering: "Отвечает…",
  waiting: "Ждёт разрешения…",
  tool: "Работает с инструментом…",
};

/** Индикатор состояния: звёздочка, которая вращается, пульсирует или спит. */
export function Orb({ phase, small }: { phase: Phase; small?: boolean }) {
  return (
    <svg className={`orb ${phase} ${small ? "small" : ""}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2 13.9 9.1 21 12 13.9 14.9 12 22 10.1 14.9 3 12 10.1 9.1z" />
    </svg>
  );
}

export function Modal({ title, children, actions }: { title: string; children: ReactNode; actions: ReactNode }) {
  return (
    <div className="modal-back">
      <div className="modal" role="dialog" aria-modal="true">
        <h3>{title}</h3>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">{actions}</div>
      </div>
    </div>
  );
}
