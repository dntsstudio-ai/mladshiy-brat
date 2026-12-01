import { useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { DownloadEv, DrawEv, ImageMeta, LocalModel, SdStatus, fmt } from "./api";
import { Icon } from "./ui";

const PRESET = {
  name: "v1-5-pruned-emaonly-fp16.safetensors",
  url: "https://huggingface.co/Comfy-Org/stable-diffusion-v1-5-archive/resolve/main/v1-5-pruned-emaonly-fp16.safetensors",
  label: "Stable Diffusion 1.5 (около 2 ГБ, подходит для GTX 1650)",
};

const SIZES = [
  { l: "512 × 512", w: 512, h: 512 },
  { l: "512 × 768 (портрет)", w: 512, h: 768 },
  { l: "768 × 512 (пейзаж)", w: 768, h: 512 },
  { l: "384 × 384 (быстро)", w: 384, h: 384 },
];

export default function Draw() {
  const [st, setSt] = useState<SdStatus | null>(null);
  const [note, setNote] = useState("");
  const [busyDl, setBusyDl] = useState(false);
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [neg, setNeg] = useState("blurry, low quality, deformed, extra fingers, watermark, text");
  const [steps, setSteps] = useState(20);
  const [cfg, setCfg] = useState(7);
  const [size, setSize] = useState(0);
  const [seed, setSeed] = useState("");
  const [translate, setTranslate] = useState(true);
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<{ step: number; total: number } | null>(null);
  const [status, setStatus] = useState("");
  const [enPrompt, setEnPrompt] = useState("");
  const [image, setImage] = useState("");
  const [lastSeed, setLastSeed] = useState<number | null>(null);
  const [gallery, setGallery] = useState<ImageMeta[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const loadingThumbs = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    try {
      const s = await invoke<SdStatus>("sd_status");
      setSt(s);
      setModel((m) => (m && s.models.some((x: LocalModel) => x.path === m) ? m : s.models[0]?.path ?? ""));
    } catch (e) {
      setNote(String(e));
    }
  }, []);
  const loadGallery = useCallback(async () => {
    try {
      setGallery(await invoke<ImageMeta[]>("sd_gallery"));
    } catch {
      /* галерея необязательна */
    }
  }, []);

  useEffect(() => {
    refresh();
    loadGallery();
  }, [refresh, loadGallery]);

  useEffect(() => {
    gallery.slice(0, 12).forEach((g) => {
      if (thumbs[g.id] || loadingThumbs.current.has(g.id)) return;
      loadingThumbs.current.add(g.id);
      invoke<string>("sd_image", { id: g.id })
        .then((u) => setThumbs((t) => ({ ...t, [g.id]: u })))
        .catch(() => undefined);
    });
  }, [gallery, thumbs]);

  async function download(kind: "engine" | "model") {
    setBusyDl(true);
    setNote("");
    try {
      const ch = new Channel<DownloadEv>();
      ch.onmessage = (m) => setNote(m.percent != null ? `${m.status} · ${m.percent.toFixed(0)}%` : m.status);
      if (kind === "engine") await invoke("sd_install_engine", { onEvent: ch });
      else await invoke("sd_download_model", { url: PRESET.url, filename: PRESET.name, onEvent: ch });
      await refresh();
    } catch (e) {
      setNote(`Ошибка: ${String(e)}`);
    } finally {
      setBusyDl(false);
    }
  }

  async function go() {
    setRunning(true);
    setProg(null);
    setEnPrompt("");
    setNote("");
    setStatus("Подготовка…");
    try {
      const ch = new Channel<DrawEv>();
      ch.onmessage = (m) => {
        if (m.event === "status") setStatus(m.data);
        else if (m.event === "progress") setProg(m.data);
        else if (m.event === "prompt") setEnPrompt(m.data);
      };
      const sz = SIZES[size];
      const r = await invoke<{ id: string; dataUrl: string; seed: number }>("sd_generate", {
        prompt, negative: neg, model, steps, cfg, width: sz.w, height: sz.h,
        seed: seed.trim() === "" || isNaN(Number(seed)) ? -1 : Math.trunc(Number(seed)),
        translate, onEvent: ch,
      });
      setImage(r.dataUrl);
      setLastSeed(r.seed);
      setThumbs((t) => ({ ...t, [r.id]: r.dataUrl }));
      loadGallery();
      setStatus("Готово");
    } catch (e) {
      setStatus("");
      setNote(String(e));
    } finally {
      setRunning(false);
      setProg(null);
    }
  }

  async function open(id: string) {
    try {
      setImage(thumbs[id] ?? (await invoke<string>("sd_image", { id })));
      const g = gallery.find((x) => x.id === id);
      if (g) { setPrompt(g.prompt); setLastSeed(g.seed); }
    } catch (e) {
      setNote(String(e));
    }
  }

  async function remove(id: string) {
    await invoke("sd_delete_image", { id });
    setThumbs((t) => { const n = { ...t }; delete n[id]; return n; });
    loadGallery();
  }

  const ready = !!st?.engine && (st?.models.length ?? 0) > 0;
  const pct = prog ? Math.round((prog.step / prog.total) * 100) : 0;

  return (
    <div className="page">
      <header className="bar"><h2>Рисование</h2></header>
      <div className="info">
        <b>Как это работает.</b> Картинки рисует нейросеть Stable Diffusion прямо на твоём компьютере (stable-diffusion.cpp, на видеокарте через Vulkan). Описание можно писать по-русски — Младший брат переведёт его на английский.
        Перед рисованием текстовая модель выгружается из видеопамяти (4 ГБ на двоих не хватит), поэтому после рисования следующему ответу в чате нужно несколько секунд на возвращение модели.
      </div>

      {!ready && st && (
        <div className="form wide">
          <h3 style={{ margin: 0 }}>Первая настройка</h3>
          <div className="actions">
            <span>{st.engine ? "✓ Движок рисования установлен" : "1. Движок рисования (около 30–60 МБ)"}</span>
            {!st.engine && <button className="primary" disabled={busyDl} onClick={() => download("engine")}>Установить движок</button>}
          </div>
          <div className="actions">
            <span>{st.models.length ? `✓ Модель: ${st.models[0].name}` : `2. ${PRESET.label}`}</span>
            {!st.models.length && <button className="primary" disabled={busyDl} onClick={() => download("model")}>Скачать модель</button>}
          </div>
          <small className="muted">Свои модели (.safetensors, .ckpt, .gguf) можно положить в папку sd/models внутри папки хранения.</small>
          {note && <small className={note.startsWith("Ошибка") ? "err-text" : "muted"}>{note}</small>}
        </div>
      )}

      {ready && (
        <div className="draw-grid">
          <div className="form">
            <label>Что нарисовать
              <textarea rows={4} value={prompt} placeholder="Например: рыжий кот-космонавт на Луне, цифровая живопись" onChange={(e) => setPrompt(e.target.value)} />
            </label>
            <label>Чего не должно быть
              <input value={neg} onChange={(e) => setNeg(e.target.value)} />
            </label>
            <div className="grid2">
              <label>Размер
                <select value={size} onChange={(e) => setSize(Number(e.target.value))}>
                  {SIZES.map((s, i) => <option key={s.l} value={i}>{s.l}</option>)}
                </select>
              </label>
              <label>Модель
                <select value={model} onChange={(e) => setModel(e.target.value)}>
                  {st!.models.map((m) => <option key={m.path} value={m.path}>{m.name} ({fmt(m.bytes)})</option>)}
                </select>
              </label>
            </div>
            <div className="grid2">
              <label>Шагов: {steps} <small className="muted">(больше — лучше и дольше)</small>
                <input type="range" min={8} max={40} value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
              </label>
              <label>Следование описанию: {cfg}
                <input type="range" min={3} max={12} step={0.5} value={cfg} onChange={(e) => setCfg(Number(e.target.value))} />
              </label>
            </div>
            <div className="grid2">
              <label>Seed <small className="muted">(пусто — случайный)</small>
                <input value={seed} inputMode="numeric" onChange={(e) => setSeed(e.target.value)} />
              </label>
              <label className="check" style={{ alignSelf: "end", paddingBottom: 8 }}>
                <input type="checkbox" checked={translate} onChange={(e) => setTranslate(e.target.checked)} />
                Перевести описание на английский
              </label>
            </div>
            <div className="actions">
              {!running ? (
                <button className="primary" disabled={!prompt.trim() || !model} onClick={go}>Нарисовать</button>
              ) : (
                <button className="ghost danger" onClick={() => invoke("sd_stop")}>Остановить</button>
              )}
              <span className="muted">{status}</span>
            </div>
            {running && (
              <div className="progress"><i style={{ width: `${prog ? pct : 4}%` }} /></div>
            )}
            {running && prog && <small className="muted">Шаг {prog.step} из {prog.total}</small>}
            {enPrompt && <small className="muted">Английский запрос: {enPrompt}</small>}
            {note && <pre className="detail err-text">{note}</pre>}
          </div>

          <div className="draw-out">
            {image ? (
              <>
                <img src={image} alt="Результат" />
                {lastSeed != null && <small className="muted">seed {lastSeed}</small>}
              </>
            ) : (
              <div className="muted draw-empty"><Icon name="image" />Здесь появится картинка</div>
            )}
          </div>
        </div>
      )}

      {ready && gallery.length > 0 && (
        <>
          <h3>Мои картинки ({gallery.length})</h3>
          <div className="gallery">
            {gallery.map((g) => (
              <div className="thumb" key={g.id} title={g.prompt} onClick={() => open(g.id)}>
                {thumbs[g.id] ? <img src={thumbs[g.id]} alt="" /> : <div className="ph" />}
                <button className="mini danger" onClick={(e) => { e.stopPropagation(); remove(g.id); }}>×</button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
