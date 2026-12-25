//! Сайт-визитка по готовому шаблону: дизайн и кнопки делает программа, модель пишет только тексты.
use std::path::Path;

pub const KEYS: [&str; 9] = ["NAME", "SLOGAN", "ABOUT", "S1", "D1", "S2", "D2", "S3", "D3"];
const DEFAULTS: [&str; 9] = ["Моя компания", "Технологии, которые работают на вас", "Мы создаём удобные и надёжные цифровые решения.",
    "Консультации", "Разбираем задачу и предлагаем решение.", "Разработка", "Создаём продукт под ваши цели.", "Поддержка", "Сопровождаем после запуска."];

pub const ASK: &str = "Ты пишешь тексты для сайта-визитки. Ответь РОВНО девятью строками, без пояснений:\nNAME: название\nSLOGAN: короткий слоган\nABOUT: два предложения о компании\nS1: услуга\nD1: одно предложение\nS2: услуга\nD2: одно предложение\nS3: услуга\nD3: одно предложение\nНе выдумывай адреса, телефоны и цифры.";

/// Маршрут: просьба о новом сайте или о правке уже сделанного.
pub fn wants(last: &str, history: &str, project: &str) -> bool {
    let (last, history) = (last.to_lowercase(), history.to_lowercase());
    let has = |t: &str, keys: &[&str]| keys.iter().any(|k| t.contains(k));
    let about_site = has(&history, &["сайт", "site", "лендинг", "визитк"]);
    let dir = Path::new(project);
    let exists = dir.join("index.html").is_file() && (about_site || dir.join("site-data.json").is_file());
    let make = has(&last, &["сдела", "созда", "придума", "делай", "yap", "oluştur", "create", "make"]);
    let change = has(&last, &["измен", "обнов", "добав", "исправ", "передела", "фон", "цвет", "стил", "дизайн", "красив", "светл", "темн", "тёмн",
        "кнопк", "текст", "не работает", "хуже", "ужас", "плохо", "кринж", "не связан", "ничего не", "güncelle", "değiştir"]);
    (make && about_site) || (exists && (make || change))
}

/// Берём из ответа модели только строки «КЛЮЧ: значение»; чего нет — остаётся прежним.
pub fn merge(old: &[String], reply: &str) -> Vec<String> {
    KEYS.iter().enumerate().map(|(i, key)| {
        reply.lines().find_map(|l| l.trim().trim_start_matches(['-', '*', ' ']).strip_prefix(&format!("{key}:")))
            .map(|v| v.trim().trim_matches('*').trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| old.get(i).cloned().unwrap_or_else(|| DEFAULTS[i].to_string()))
    }).collect()
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// (файл, содержимое)
pub fn render(t: &[String], request: &str) -> Vec<(&'static str, String)> {
    let v: Vec<String> = t.iter().map(|s| esc(s)).collect();
    let r = request.to_lowercase();
    // последнее упоминание темы важнее
    let light = r.rfind("светл").map(|a| r.rfind("темн").max(r.rfind("тёмн")).map_or(true, |b| a > b)).unwrap_or(false);
    let (bg, fg, card) = if light { ("#f6f7fb", "#171a26", "#ffffff") } else { ("#0b0d17", "#eef0ff", "#161a2b") };
    let cards: String = (0..3).map(|i| format!("<article class=\"card\"><h3>{}</h3><p>{}</p></article>\n", v[3 + i * 2], v[4 + i * 2])).collect();
    let html = format!(r##"<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{n}</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<header><b>{n}</b><nav><a href="#about">О нас</a><a href="#services">Услуги</a><a href="#contact">Контакты</a></nav></header>
<section class="hero"><h1>{n}</h1><p>{slogan}</p><a class="btn" href="#services">Что мы делаем</a></section>
<section id="about"><h2>О компании</h2><p>{about}</p></section>
<section id="services"><h2>Услуги</h2><div class="grid">
{cards}</div></section>
<section id="contact"><h2>Контакты</h2><p>Расскажите о своей задаче.</p><button class="btn" id="hello">Связаться</button><p id="note" hidden>Добавьте сюда свою почту или телефон.</p></section>
<footer>© {n}</footer>
<script src="script.js"></script>
</body>
</html>
"##, n = v[0], slogan = v[1], about = v[2], cards = cards);
    let css = format!(":root{{--bg:{bg};--fg:{fg};--card:{card};--a:#7c5cff;--b:#22d3ee}}\n{}", CSS);
    let js = "document.getElementById('hello').addEventListener('click', () => {\n  document.getElementById('note').hidden = false;\n});\n".to_string();
    vec![("index.html", html), ("style.css", css), ("script.js", js)]
}

const CSS: &str = r#"*{box-sizing:border-box;margin:0}
html{scroll-behavior:smooth}
body{font:17px/1.6 "Segoe UI",system-ui,sans-serif;background:var(--bg);color:var(--fg)}
header{position:sticky;top:0;display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;padding:16px 6vw;background:var(--bg);border-bottom:1px solid #8883}
nav a{color:var(--fg);text-decoration:none;margin-left:20px;opacity:.75}
nav a:hover{opacity:1}
section{max-width:1040px;margin:auto;padding:72px 24px}
.hero{text-align:center;padding-top:120px}
h1{font-size:clamp(40px,8vw,84px);line-height:1.1;background:linear-gradient(90deg,var(--a),var(--b));-webkit-background-clip:text;background-clip:text;color:transparent}
h2{font-size:32px;margin-bottom:20px}
.hero p{font-size:22px;opacity:.8;margin:16px 0 32px}
.btn{display:inline-block;padding:14px 28px;border:0;border-radius:999px;background:linear-gradient(90deg,var(--a),var(--b));color:#fff;font:inherit;text-decoration:none;cursor:pointer;margin-top:12px}
.btn:hover{filter:brightness(1.15)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:20px}
.card{background:var(--card);padding:28px;border-radius:18px;border:1px solid #8883;transition:transform .2s}
.card:hover{transform:translateY(-6px)}
footer{text-align:center;padding:32px;opacity:.6}
"#;
