"use strict";

// /AstroAI Talk — разговор с ИИ-собеседником.
// Бот отвечает как человек, помнит последние реплики разговора (контекст) и может
// помочь делом: объяснить тему, написать код и т. п.
// Внешний сервис — Nixory AI (OpenAI-совместимый /v1/chat/completions).
// Ключ хранится только в переменной окружения TALK_API_KEY и никогда не попадает в код.
// Адрес и модель можно переопределить через TALK_API_URL / TALK_MODEL.

const DEFAULT_API_URL = "https://nixoryabuse.eu.cc/v1/chat/completions";
const DEFAULT_MODEL = "deepseek-v4.1-flash-1017:omicron";

// Все модели Nixory из конфигурации провайдера. Первая выбранная по смыслу запроса,
// остальные используются как резерв, если модель недоступна или вернула ошибку.
const MODEL_CATALOG = Object.freeze([
  { id: "deepseek-v4.1-flash-1017:omicron", name: "DeepSeek V4.1 Flash 1017 · Омикрон" },
  { id: "glm-5.3-flash:omicron", name: "GLM 5.3 Flash · Омикрон" },
  { id: "glm-5.3-flash:pi", name: "GLM 5.3 Flash · Пи" },
  { id: "claude-haiku-5-5:beta", name: "Claude Haiku 5.5 · Бета" },
  { id: "gemini-3.8-flash:beta", name: "Gemini 3.8 Flash · Бета" },
  { id: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash 1214 · Гамма" },
  { id: "claude-haiku-5-5:delta", name: "Claude Haiku 5.5 · Дельта" },
  { id: "gpt-6-luna:delta", name: "GPT-6 Luna · Дельта" },
  { id: "deepseek-v4.1-flash:delta", name: "DeepSeek V4.1 Flash · Дельта" },
  { id: "deepseek-v4.1-flash-1214:delta", name: "DeepSeek V4.1 Flash 1214 · Дельта" }
]);
const MODELS = Object.freeze(MODEL_CATALOG.map(item => item.id));

const CODE_MODEL = "gpt-6-luna:delta";
const MATH_MODEL = "claude-haiku-5-5:delta";
const CREATIVE_MODEL = "gemini-3.8-flash:beta";
const DOCS_MODEL = "glm-5.3-flash:omicron";

const CODE_HINTS = [
  "```", "код", "программ", "скрипт", "python", "питон", "javascript", "typescript",
  "java", "c++", "c#", "php", "sql", "html", "css", "react", "node.js", "npm", "git",
  "regex", "регулярн", "ошибк", "баг", "отлад", "дебаг", "функци", "алгоритм",
  "верстк", "api", "json", "массив", "цикл", "сервер", "компил", "переменн"
];
const MATH_HINTS = [
  "посчита", "вычисл", "уравнен", "формул", "математ", "геометр", "алгебр", "процент",
  "интеграл", "производн", "вероятн", "статистик", "логик", "анализ", "сравни", "бюджет",
  "финанс", "таблиц", "excel", "эксел", "задач"
];
const CREATIVE_HINTS = [
  "стих", "поэм", "рассказ", "сказк", "сочинен", "поздрав", "письм", "эссе", "фанфик",
  "сценар", "перевед", "перевод", "слоган", "шутк", "анекдот", "творческ"
];
const DOCS_HINTS = [
  "конспект", "реферат", "документ", "инструкц", "резюме", "план ", "планир", "пошагов",
  "объясни", "почему", "как работать", "правил"
];

// Общий бюджет ожидания на все попытки, чтобы уложиться в лимит функции Vercel.
const TOTAL_TIMEOUT_MS = 240000;

const MAX_INPUT = 1500;
const MAX_STORED_USER = 1000;
const MAX_STORED_ASSISTANT = 3000;
const MAX_HISTORY = 12;
const MAX_ANSWER_RAW = 6000;
const MAX_HTML = 3900;
const MAX_RESPONSE_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 60000;
const DEFAULT_RETRY_SECONDS = 45;

// Режим разговора и контекст живут 20 минут после последней реплики.
const MODE_TTL = 1200;
const HIST_TTL = 1200;

const STOP_WORDS = new Set([
  "stop", "стоп", "выход", "выйти", "выйди", "off", "end", "exit", "quit",
  "хватит", "закончить", "завершить", "замолчи"
]);
const CLEAR_WORDS = new Set([
  "clear", "сброс", "сбросить", "очистить", "очисти", "забудь", "new", "новый",
  "новый чат", "начать заново", "с чистого листа"
]);
const HELP_WORDS = new Set(["help", "помощь", "справка", "?", "команды"]);

const MEMORY_LIMIT = 300;
const memoryStore = new Map();

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clip(s, n) {
  const chars = Array.from(String(s));
  return chars.length <= n ? chars.join("") : chars.slice(0, n).join("");
}

function toCodePoints(s) {
  return Array.from(String(s));
}

// ---------- Хранилище: кэш Vercel + запасная память процесса ----------

function safeCache(getter) {
  try { return getter ? getter() : null; } catch { return null; }
}

function memorySet(key, value, ttl) {
  const ttlMs = Math.max(1, Number(ttl) || 1) * 1000;
  memoryStore.delete(key);
  memoryStore.set(key, { value, until: Date.now() + ttlMs });
  while (memoryStore.size > MEMORY_LIMIT) {
    const oldest = memoryStore.keys().next().value;
    memoryStore.delete(oldest);
  }
}

async function storeGet(cache, key) {
  if (cache) {
    try {
      const value = await cache.get(key);
      if (value !== undefined && value !== null) return value;
    } catch { /* переходим к памяти процесса */ }
  }
  const rec = memoryStore.get(key);
  if (rec && rec.until > Date.now()) return rec.value;
  if (rec) memoryStore.delete(key);
  return null;
}

async function storeSet(cache, key, value, ttl) {
  memorySet(key, value, ttl);
  if (cache) {
    try { await cache.set(key, value, { ttl }); } catch { /* память процесса уже обновлена */ }
  }
}

async function storeDelete(cache, key) {
  memoryStore.delete(key);
  if (cache) {
    try { await cache.delete(key); } catch { /* игнорируем */ }
  }
}

function conversationKey(message) {
  const chatId = message.chat.id;
  const thread = message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0
    ? message.message_thread_id : 0;
  return chatId + ":" + thread + ":" + message.from.id;
}

const modeKey = key => "mode:" + key;
const histKey = key => "hist:" + key;
const coolKey = key => "cool:" + key;

async function getMode(cache, key) {
  const value = await storeGet(cache, modeKey(key));
  return Boolean(value && typeof value === "object" && Number(value.until) > Date.now());
}

async function activateMode(cache, key) {
  await storeSet(cache, modeKey(key), { until: Date.now() + MODE_TTL * 1000 }, MODE_TTL);
}

async function deactivate(cache, key) {
  await storeDelete(cache, modeKey(key));
  await storeDelete(cache, histKey(key));
  await storeDelete(cache, coolKey(key));
}

async function getHistory(cache, key) {
  const raw = await storeGet(cache, histKey(key));
  if (!Array.isArray(raw)) return [];
  const clean = [];
  for (const item of raw.slice(-MAX_HISTORY)) {
    if (!item || typeof item !== "object") continue;
    if (item.role !== "user" && item.role !== "assistant") continue;
    if (typeof item.content !== "string" || !item.content.trim()) continue;
    clean.push({ role: item.role, content: item.content.slice(0, MAX_STORED_ASSISTANT) });
  }
  return clean.slice(-MAX_HISTORY);
}

// ---------- Конфигурация внешнего ИИ ----------

function configFromEnv(env = process.env) {
  let url = String((env && env.TALK_API_URL) || DEFAULT_API_URL).trim();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) url = DEFAULT_API_URL;
  } catch {
    url = DEFAULT_API_URL;
  }
  const customModel = String((env && env.TALK_MODEL) || "").trim();
  const model = customModel || DEFAULT_MODEL;
  return {
    url,
    apiKey: String((env && env.TALK_API_KEY) || "").trim(),
    model,
    explicitModel: Boolean(customModel),
    models: MODELS
  };
}

// ---------- Автовыбор модели по смыслу запроса ----------

function hasAnyHint(text, hints) {
  return hints.some(hint => text.includes(hint));
}

function selectModel(messages) {
  const items = Array.isArray(messages) ? messages : [{ role: "user", content: String(messages || "") }];
  const userTexts = items
    .filter(item => item && item.role === "user" && typeof item.content === "string")
    .map(item => item.content.toLowerCase());
  const current = userTexts.at(-1) || "";
  // Короткая реплика («а пример?», «спасибо») продолжает тему прошлого запроса.
  const context = current.length < 25 && userTexts.length > 1 ? userTexts.slice(-2).join("\n") : current;
  if (hasAnyHint(context, CODE_HINTS)) return CODE_MODEL;
  if (hasAnyHint(context, MATH_HINTS)) return MATH_MODEL;
  if (hasAnyHint(context, CREATIVE_HINTS)) return CREATIVE_MODEL;
  if (hasAnyHint(context, DOCS_HINTS)) return DOCS_MODEL;
  return DEFAULT_MODEL;
}

function modelCandidates(messages, config = {}) {
  const explicit = config.explicitModel === true ||
    (config.explicitModel === undefined && config.model && config.model !== DEFAULT_MODEL);
  const primary = explicit ? String(config.model || "").trim() || DEFAULT_MODEL : selectModel(messages);
  const fallback = Array.isArray(config.models) && config.models.length ? config.models : MODELS;
  const out = [primary];
  for (const model of fallback) {
    if (model && !out.includes(model)) out.push(model);
  }
  for (const model of MODELS) {
    if (!out.includes(model)) out.push(model);
  }
  return out;
}

// ---------- Разбор текста и команд ----------

function parseTalkArgs(raw) {
  const text = String(raw || "").trim();
  if (!text) return { action: "start" };
  const normalized = text.toLowerCase().replace(/[.!?…,:;]+$/g, "").replace(/\s+/g, " ").trim();
  if (STOP_WORDS.has(normalized)) return { action: "stop" };
  if (CLEAR_WORDS.has(normalized)) return { action: "clear" };
  if (HELP_WORDS.has(normalized)) return { action: "help" };
  return { action: "say", text };
}

function parseCommand(text, botUsername = "AstroAI_1324bot") {
  const input = String(text || "").trim();
  const own = String(botUsername || "").toLowerCase();
  let addressed = null;
  let rest = null;
  let m = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+talk(?:\s+([\s\S]+))?$/i);
  if (m) { addressed = m[1] || null; rest = m[2] || ""; }
  if (!m) {
    m = input.match(/^\/talk(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
    if (m) { addressed = m[1] || null; rest = m[2] || ""; }
  }
  if (!m) return null;
  if (addressed && own && addressed.toLowerCase() !== own) return null;
  return parseTalkArgs(rest);
}

function botIdFromToken(token) {
  return String(token || "").split(":")[0];
}

function genuineRequester(message) {
  if (require("./anonymous-admin.cjs").isAnonymousGroupAdmin(message)) return true;
  const id = message && message.from ? message.from.id : null;
  return Number.isSafeInteger(id) && id > 0 && !message.from.is_bot &&
    !message.sender_chat && !message.forward_origin && !message.forward_date &&
    !message.forward_from && !message.forward_from_chat && !message.is_automatic_forward && !message.via_bot;
}

function isReplyToBot(message, token) {
  const botId = botIdFromToken(token);
  const authorId = message && message.reply_to_message && message.reply_to_message.from
    ? String(message.reply_to_message.from.id) : "";
  return Boolean(botId) && authorId === botId;
}

function stripBotMention(text, botUsername) {
  const name = String(botUsername || "").replace(/^@/, "").trim();
  if (!name) return { found: false, text: String(text || "").trim() };
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(^|\\s)@" + escaped + "(?![a-z0-9_])[,:]?(\\s+|$)", "i");
  const m = re.exec(text);
  if (!m) return { found: false, text: String(text || "").trim() };
  const without = (text.slice(0, m.index) + " " + text.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
  return { found: true, text: without };
}

function replyFields(message) {
  const out = {};
  if (message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0) {
    out.message_thread_id = message.message_thread_id;
  }
  if (Number.isSafeInteger(message.message_id) && message.message_id > 0) {
    out.reply_parameters = { message_id: message.message_id, allow_sending_without_reply: true };
  }
  return out;
}

// ---------- Тексты сообщений ----------

function helpText(botUsername = "AstroAI_1324bot") {
  return (
    "💬 <b>AstroAI Talk</b> — живой разговор с ИИ-собеседником\n\n" +
    "Я отвечаю как собеседник, помню контекст разговора и могу помочь делом: объяснить тему, подсказать идею, написать код — например, калькулятор на Python.\n\n" +
    "<b>Как пользоваться</b>\n" +
    "<code>/AstroAI Talk</code> — включить режим разговора, дальше просто пиши сообщения\n" +
    "<code>/AstroAI Talk Привет! Напиши калькулятор на Python</code> — начать сразу с вопроса\n\n" +
    "<b>Управление</b>\n" +
    "<code>/AstroAI Talk stop</code> — выйти из разговора и очистить контекст\n" +
    "<code>/AstroAI Talk clear</code> — очистить только контекст\n\n" +
    "В группе отвечаю на <code>/AstroAI Talk …</code>, на упоминание @" + escapeHtml(botUsername) +
    " и на ответы на мои сообщения в режиме разговора.\n\n" +
    "⚠️ Сообщения передаются внешнему ИИ-сервису Nixory AI; контекст хранится не дольше 20 минут. " +
    "Не отправляй пароли, документы и другие личные данные. Ответы генерирует ИИ — важные факты проверяй."
  );
}

const START_TEXT =
  "💬 <b>Режим разговора включён.</b> Пиши сообщение — отвечу и запомню контекст.\n" +
  "Выйти: <code>/AstroAI Talk stop</code>";

const ALREADY_TEXT =
  "💬 Режим разговора уже включён. Просто пиши сообщения; выйти — <code>/AstroAI Talk stop</code>.";

const STOP_TEXT = "👋 Вышел из режима разговора, контекст очищен. Вернуться: <code>/AstroAI Talk</code>";
const CLEAR_TEXT = "🧹 Контекст разговора очищен. Продолжай — начнём с чистого листа.";

// ---------- Форматирование ответа ----------

function formatInline(escaped) {
  return escaped.replace(/`([^`\n]+)`/g, "<code>$1</code>");
}

// Безопасный HTML для Telegram: сначала экранируем всё, затем превращаем
// блоки ``` в <pre><code>, а `…` — в <code>. Никакой HTML от модели не проходит.
function formatAnswer(raw) {
  const text = String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (!text) return "";
  const fence = /```([a-zA-Z0-9_+#.:-]*)[ \t]*\n?([\s\S]*?)(?:```|$)/g;
  let out = "";
  let last = 0;
  let m;
  while ((m = fence.exec(text))) {
    if (m.index > last) out += formatInline(escapeHtml(text.slice(last, m.index)));
    const lang = m[1].toLowerCase().replace(/[^a-z0-9_+#.-]/g, "");
    const code = escapeHtml(m[2].replace(/\n+$/, ""));
    out += lang
      ? '<pre><code class="language-' + lang + '">' + code + "</code></pre>"
      : "<pre>" + code + "</pre>";
    last = fence.lastIndex;
  }
  if (last < text.length) out += formatInline(escapeHtml(text.slice(last)));
  return out.trim();
}

function safeCut(text, index) {
  let cut = Math.max(0, Math.min(index, text.length));
  if (cut > 0 && cut < text.length) {
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  }
  return cut;
}

function fitAnswer(raw, limit = MAX_HTML) {
  const text = String(raw || "").trim();
  const full = formatAnswer(text);
  if (full.length <= limit) return full;
  const suffix = "\n\n… (ответ сокращён)";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = text.slice(0, safeCut(text, mid)) + suffix;
    if (formatAnswer(candidate).length <= limit) low = mid;
    else high = mid - 1;
  }
  return formatAnswer(text.slice(0, safeCut(text, low)) + suffix);
}

// ---------- Запрос к ИИ ----------

function clampWait(seconds) {
  const n = Math.ceil(Number(seconds) || 0);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RETRY_SECONDS;
  return Math.min(300, Math.max(1, n));
}

function retrySeconds(value, now = Date.now()) {
  const raw = String(value || "").trim();
  if (/^\d+$/.test(raw)) return clampWait(Number(raw));
  const at = Date.parse(raw);
  if (Number.isFinite(at)) return clampWait((at - now) / 1000);
  return DEFAULT_RETRY_SECONDS;
}

async function readBoundedText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const declared = response.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw new Error("size");
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("size");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("size");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks, total));
}

function systemPrompt(firstName) {
  const name = typeof firstName === "string" ? firstName.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 64) : "";
  return (
    "Ты — AstroAI, дружелюбный и внимательный собеседник в Telegram. " +
    "Отвечай живо и по-делу, как человек, который внимательно слушает.\n" +
    "Правила:\n" +
    "- Отвечай на языке собеседника (по умолчанию по-русски).\n" +
    "- Учитывай контекст всего разговора и ссылайся на сказанное раньше.\n" +
    "- Если вопрос неясен — коротко уточни, задай не больше одного вопроса за раз.\n" +
    "- Помогай с учёбой, работой, бытом и кодом: объясняй понятно, при необходимости давай готовый рабочий пример.\n" +
    "- Код оформляй в блоке ```язык … ``` и коротко поясняй, как его запустить.\n" +
    "- У тебя нет доступа к интернету в реальном времени: если данных не хватает, честно скажи об этом и не выдумывай факты.\n" +
    "- Не помогай с вредоносным кодом, оружием, наркотиками, обманом людей и другим, что вредит другим; вежливо откажи и предложи безопасную альтернативу.\n" +
    "- Ты пишешь в Telegram: отвечай компактно, без лишних заголовков и длинных вступлений." +
    (name ? "\nИмя собеседника: " + name + "." : "")
  );
}

async function askAI(messages, config = {}, fetcher = fetch) {
  const url = config.url || DEFAULT_API_URL;
  let parsed;
  try { parsed = new URL(url); } catch { return { unavailable: true }; }
  if (parsed.protocol !== "https:") return { unavailable: true };
  if (!config.apiKey) return { notConfigured: true };
  const candidates = modelCandidates(messages, config);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    Authorization: "Bearer " + config.apiKey
  };
  const configuredTimeout = Number(config.timeoutMs);
  const attemptTimeout = configuredTimeout > 0
    ? configuredTimeout
    : Math.max(8000, Math.min(REQUEST_TIMEOUT_MS, Math.floor(TOTAL_TIMEOUT_MS / Math.max(1, candidates.length))));

  for (const model of candidates) {
    const body = { model, messages, temperature: 0.8 };
    let response;
    try {
      response = await fetcher(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(attemptTimeout)
      });
    } catch {
      continue;
    }

    if (response.status === 402 || response.status === 429) {
      const wait = retrySeconds(response.headers.get("retry-after"));
      await response.body?.cancel().catch(() => {});
      return { limited: true, wait };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      continue;
    }

    let data;
    try {
      data = JSON.parse(await readBoundedText(response, MAX_RESPONSE_BYTES));
    } catch {
      continue;
    }
    const raw = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content : null;
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) continue;
    return {
      text: text.length > MAX_ANSWER_RAW ? text.slice(0, MAX_ANSWER_RAW) : text,
      model
    };
  }
  return { unavailable: true };
}

// ---------- Отправка ответа ----------

async function say(message, ctx, text, extra = {}) {
  if (!ctx || typeof ctx.send !== "function") return null;
  return ctx.send(Object.assign(replyFields(message), extra, { text })).catch(() => null);
}

async function deliver(message, raw, ctx) {
  if (!ctx || typeof ctx.send !== "function") return false;
  const html = fitAnswer(raw);
  const result = await ctx.send(Object.assign(replyFields(message), {
    text: html,
    link_preview_options: { is_disabled: true }
  })).catch(() => null);
  if (result && result.ok === true) return true;

  // Если Telegram не принял HTML (например, из-за необычной разметки) — шлём простым текстом.
  const plain = clip(String(raw || "").trim(), 3800);
  if (!plain) return false;
  const fallback = await ctx.send(Object.assign(replyFields(message), {
    text: plain,
    parse_mode: undefined,
    link_preview_options: { is_disabled: true }
  })).catch(() => null);
  return Boolean(fallback && fallback.ok === true);
}

// ---------- Один обмен репликами ----------

async function runExchange(message, key, prompt, history, cache, ctx) {
  const cfg = ctx.config || configFromEnv({});
  const fetcher = typeof ctx.fetcher === "function" ? ctx.fetcher : fetch;
  if (typeof ctx.typing === "function") {
    try { await ctx.typing(message); } catch { /* «печатает…» необязательно */ }
  }
  const messages = [{ role: "system", content: systemPrompt(message.from && message.from.first_name) }]
    .concat(history, [{ role: "user", content: prompt }]);
  const result = await askAI(messages, cfg, fetcher);

  if (result.notConfigured) {
    await say(message, ctx, "⚙️ ИИ-сервис не настроен: добавьте TALK_API_KEY в переменные окружения Vercel.");
    return;
  }
  if (result.limited) {
    await storeSet(cache, coolKey(key), Date.now() + result.wait * 1000, result.wait + 5);
    await say(message, ctx,
      "⏳ ИИ-сервис временно ограничил запросы (лимит бесплатного тарифа). Повтори через " + result.wait + " сек.");
    return;
  }
  if (result.unavailable || !result.text) {
    await say(message, ctx, "⚠️ Не смог получить ответ от ИИ-сервиса. Попробуй позже; автоматически повторы не делаю.");
    return;
  }
  const delivered = await deliver(message, result.text, ctx);
  if (!delivered) return;
  const nextHistory = history.concat([
    { role: "user", content: clip(prompt, MAX_STORED_USER) },
    { role: "assistant", content: clip(result.text, MAX_STORED_ASSISTANT) }
  ]).slice(-MAX_HISTORY);
  await storeSet(cache, histKey(key), nextHistory, HIST_TTL);
}

async function startExchange(message, key, prompt, cache, ctx) {
  const clean = String(prompt || "").trim();
  if (!clean) return false;
  const length = toCodePoints(clean).length;
  if (length > MAX_INPUT) {
    await say(message, ctx, "✂️ Сообщение слишком длинное (" + length + " символов). Сократи до " + MAX_INPUT + " — мне проще ответить по делу.");
    return true;
  }
  const coolUntil = Number(await storeGet(cache, coolKey(key))) || 0;
  if (coolUntil > Date.now()) {
    const wait = Math.max(1, Math.ceil((coolUntil - Date.now()) / 1000));
    await say(message, ctx, "⏳ Подожди ещё " + wait + " сек. — ИИ-сервис ограничивает частоту ответов.");
    return true;
  }
  await activateMode(cache, key);
  const history = await getHistory(cache, key);
  const work = runExchange(message, key, clean, history, cache, ctx).catch(error => {
    console.warn("talk: ошибка обмена", error && error.message || error);
  });
  if (typeof ctx.defer === "function") ctx.defer(work);
  else await work;
  return true;
}

// ---------- Основной обработчик ----------

async function handleCommand(message, cmd, key, cache, ctx) {
  if (cmd.action === "stop") {
    await deactivate(cache, key);
    await say(message, ctx, STOP_TEXT, { link_preview_options: { is_disabled: true } });
    return true;
  }
  if (cmd.action === "clear") {
    await storeDelete(cache, histKey(key));
    await storeDelete(cache, coolKey(key));
    await say(message, ctx, CLEAR_TEXT, { link_preview_options: { is_disabled: true } });
    return true;
  }
  if (cmd.action === "help") {
    await say(message, ctx, helpText(ctx.botUsername), { link_preview_options: { is_disabled: true } });
    return true;
  }
  if (cmd.action === "start") {
    if (await getMode(cache, key)) {
      await say(message, ctx, ALREADY_TEXT, { link_preview_options: { is_disabled: true } });
      return true;
    }
    await activateMode(cache, key);
    await say(message, ctx, START_TEXT, { link_preview_options: { is_disabled: true } });
    return true;
  }
  return startExchange(message, key, cmd.text, cache, ctx);
}

// Возвращает true, если сообщение забрал Talk (ответ уже отправлен или запланирован).
// false — сообщение не относится к разговору и должно идти обычным обработчикам.
async function handle(message, ctx = {}) {
  if (!message || typeof message.text !== "string" || !message.chat || !message.from) return false;
  const text = message.text.trim();
  if (!text) return false;
  const isPrivate = message.chat.type === "private";
  const botUsername = ctx.botUsername || "AstroAI_1324bot";
  const key = conversationKey(message);
  const cache = safeCache(ctx.getCache);

  const cmd = parseCommand(text, botUsername);
  if (cmd) {
    if (!genuineRequester(message)) return true;
    return handleCommand(message, cmd, key, cache, ctx);
  }

  // Любая другая команда выключает режим разговора — чтобы не мешать Music, Calculator и т. д.
  if (text.startsWith("/")) {
    if (await getMode(cache, key)) await deactivate(cache, key);
    return false;
  }

  if (!genuineRequester(message)) return false;
  const mode = await getMode(cache, key);
  let prompt = null;

  if (isPrivate) {
    if (mode) prompt = text;
    else {
      const mention = stripBotMention(text, botUsername);
      if (mention.found && mention.text) prompt = mention.text;
    }
  } else {
    const mention = stripBotMention(text, botUsername);
    if (mention.found) {
      if (mention.text) prompt = mention.text;
    } else if (mode && isReplyToBot(message, ctx.token)) {
      prompt = text;
    }
  }

  if (!prompt) return false;
  return startExchange(message, key, prompt, cache, ctx);
}

// Выключает режим разговора и очищает контекст для этого чата/темы/пользователя.
// Используется другими функциями (например, Games), чтобы не мешать активному диалогу.
async function stopForMessage(message, ctx = {}) {
  if (!message || !message.chat || !message.from) return;
  const cache = safeCache(ctx && ctx.getCache);
  await deactivate(cache, conversationKey(message));
}

module.exports = {
  handle,
  stopForMessage,
  parseCommand,
  parseTalkArgs,
  askAI,
  selectModel,
  modelCandidates,
  formatAnswer,
  fitAnswer,
  stripBotMention,
  configFromEnv,
  retrySeconds,
  helpText,
  systemPrompt,
  MAX_INPUT,
  MAX_HISTORY,
  MAX_HTML,
  MODE_TTL,
  DEFAULT_API_URL,
  DEFAULT_MODEL,
  MODEL_CATALOG,
  MODELS
};
