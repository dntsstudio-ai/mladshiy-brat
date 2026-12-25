export type Settings = {
  dataDir: string;
  model: string;
  systemPrompt: string;
  ownerName: string;
  ownerNotes: string;
  gpuLayers: number;
  nCtx: number;
  pinHash: string;
  teacherUrl: string;
  teacherKey: string;
  teacherModel: string;
  useApi: boolean;
  apiUrl: string;
  apiKey: string;
  apiModel: string;
  autoRead: boolean;
  autoWeb: boolean;
  agentRules: string;
};

export type LocalModel = { name: string; path: string; bytes: number };
export type BuildInfo = { gpuBuild: boolean; version: string };

export type Msg = {
  role: "user" | "assistant";
  content: string;
  sources?: string[];
  error?: boolean;
  steps?: string[];
  thought?: string;
};

export type ChatData = {
  id: string;
  title: string;
  mode: string;
  created: number;
  updated: number;
  projectDir: string;
  summary: string;
  summarized: number;
  titled: boolean;
  messages: Msg[];
};

export type ChatMeta = { id: string; title: string; mode: string; updated: number; count: number; projectDir: string };

export type Phase = "idle" | "loading" | "thinking" | "answering" | "waiting" | "tool";

export type ChatEvent =
  | { event: "token"; data: string }
  | { event: "thought"; data: string }
  | { event: "sources"; data: string[] }
  | { event: "phase"; data: string }
  | { event: "step"; data: string }
  | { event: "summary"; data: { text: string; dropped: number } }
  | { event: "notice"; data: string }
  | { event: "approval"; data: { id: string; name: string; detail: string } }
  | { event: "done" }
  | { event: "error"; data: string };

export type DocInfo = { id: string; name: string; added: number; rawBytes: number; storedBytes: number; chunks: number };
export type Lesson = { id: string; instruction: string; response: string; source: string; ts: number };

export const fmt = (n: number) =>
  n < 1024 ? `${n} Б` : n < 1048576 ? `${(n / 1024).toFixed(1)} КБ` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} МБ` : `${(n / 1073741824).toFixed(2)} ГБ`;

export const fmtDate = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const same = d.toDateString() === today.toDateString();
  return same
    ? d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
};

export function loadFlag(key: string, def: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? def : v === "1";
  } catch {
    return def;
  }
}

export function saveFlag(key: string, v: boolean) {
  try {
    localStorage.setItem(key, v ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function cyrb53(str: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

export async function hashPin(pin: string): Promise<string> {
  const text = `mladshiy-brat:${pin}`;
  try {
    if (globalThis.crypto && globalThis.crypto.subtle) {
      const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* fallthrough */
  }
  return cyrb53(text);
}

export type DownloadEv = { status: string; percent: number | null };
export type SdStatus = { engine: boolean; models: LocalModel[] };
export type ImageMeta = { id: string; prompt: string; seed: number; ts: number };
export type DrawEv =
  | { event: "status"; data: string }
  | { event: "progress"; data: { step: number; total: number } }
  | { event: "prompt"; data: string };
