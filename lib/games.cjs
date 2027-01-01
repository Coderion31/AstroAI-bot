"use strict";

// /AstroAI Games — развлекательные игры бота:
//   • random [N]  — случайные слова
//   • cities      — города (последняя буква → первый город соперника)
//   • chain       — цепочка слов (последняя буква → первая буква следующего слова)
// Состояние активной игры (города/цепочка) хранится в кэше Vercel 30 минут и
// привязано к чату, теме и пользователю. Любая другая команда заканчивает игру.

const fs = require("node:fs");
const path = require("node:path");

const SESSION_TTL = 1800;
const MEMORY_LIMIT = 300;
const memoryStore = new Map();

const AGENT_SKIP = "ьъы"; // эти буквы не считаются последней для хода

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clip(s, n) {
  const chars = Array.from(String(s || ""));
  return chars.length <= n ? chars.join("") : chars.slice(0, n).join("") + "…";
}

function norm(value) {
  return String(value || "").toLowerCase().replace(/ё/g, "е").replace(/[^а-яa-z0-9]+/g, "");
}

function lettersOnly(value) {
  return String(value || "").toLowerCase().replace(/ё/g, "е").replace(/[^а-я]+/g, "");
}

// Последняя «ходовая» буква слова: ь, ъ, ы пропускаем (берём предыдущую).
function nextLetter(word) {
  const s = lettersOnly(word);
  let i = s.length - 1;
  while (i > 0 && AGENT_SKIP.includes(s[i])) i -= 1;
  return s[i] || "";
}

// ---------- Справочники в нормализованном виде ----------

function buildEntries(list, cyrOnly) {
  const seen = new Set();
  const entries = [];
  for (const raw of list) {
    const name = String(raw || "").trim();
    const key = norm(name);
    if (!key || seen.has(key)) continue;
    if (cyrOnly && !/^[а-я]+$/.test(key)) continue;
    seen.add(key);
    entries.push({ key, name, first: key[0], end: nextLetter(name) });
  }
  return entries;
}

function groupByFirst(entries) {
  const map = new Map();
  for (const e of entries) {
    if (!map.has(e.first)) map.set(e.first, []);
    map.get(e.first).push(e);
  }
  return map;
}

let cityEntries = null;
let wordEntries = null;
let cityByKey = null;
let cityByFirst = null;
let wordByFirst = null;

function readJsonArray(fileName) {
  const filePath = path.join(__dirname, "..", "data", fileName);
  const value = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!Array.isArray(value)) throw new Error(fileName + " должен содержать массив");
  return value;
}

function loadCityData() {
  if (cityEntries) return;
  const entries = buildEntries(readJsonArray("cities.json"), true);
  cityEntries = entries;
  cityByKey = new Map(entries.map(e => [e.key, e]));
  cityByFirst = groupByFirst(entries);
}

function loadWordData() {
  if (wordEntries) return;
  const entries = buildEntries(readJsonArray("words.json"), true);
  wordEntries = entries;
  wordByFirst = groupByFirst(entries);
}

function getCityEntries() {
  loadCityData();
  return cityEntries;
}

function getWordEntries() {
  loadWordData();
  return wordEntries;
}

// ---------- Хранилище сессий: кэш Vercel + память процесса ----------

function safeCache(getter) {
  try { return getter ? getter() : null; } catch { return null; }
}

function memorySet(key, value, ttl) {
  const ttlMs = Math.max(1, Number(ttl) || 1) * 1000;
  memoryStore.delete(key);
  memoryStore.set(key, { value, until: Date.now() + ttlMs });
  while (memoryStore.size > MEMORY_LIMIT) memoryStore.delete(memoryStore.keys().next().value);
}

async function storeGet(cache, key) {
  if (cache) {
    try {
      const value = await cache.get(key);
      if (value !== undefined && value !== null) return value;
    } catch { /* память процесса */ }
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

function sessionKey(message) {
  const chatId = message.chat.id;
  const thread = message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0
    ? message.message_thread_id : 0;
  return chatId + ":" + thread + ":" + message.from.id;
}

// ---------- Служебное ----------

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

async function say(message, ctx, text) {
  if (!ctx || typeof ctx.send !== "function") return null;
  return ctx.send(Object.assign(replyFields(message), {
    text,
    link_preview_options: { is_disabled: true }
  })).catch(() => null);
}

function rngOf(ctx) {
  return ctx && typeof ctx.rng === "function" ? ctx.rng : Math.random;
}

function pickIndex(length, ctx) {
  if (length <= 0) return 0;
  const r = Number(rngOf(ctx)());
  const safe = Number.isFinite(r) ? Math.min(0.999999999, Math.max(0, r)) : 0;
  return Math.floor(safe * length);
}

function pickRandom(list, ctx) {
  return list[pickIndex(list.length, ctx)];
}

function pickRandomWords(count, ctx) {
  loadWordData();
  const pool = wordEntries.slice();
  const out = [];
  while (out.length < count && pool.length) {
    const idx = pickIndex(pool.length, ctx);
    out.push(pool.splice(idx, 1)[0].name);
  }
  return out;
}

// ---------- Выбор ответа бота ----------

function chooseCity(letter, used, ctx) {
  loadCityData();
  const all = cityByFirst.get(letter) || [];
  const free = all.filter(e => !used.has(e.key));
  if (!free.length) return null;
  // По возможности оставляем сопернику хотя бы один город на следующую букву.
  const good = free.filter(e => (cityByFirst.get(e.end) || []).some(x => x.key !== e.key && !used.has(x.key)));
  return pickRandom(good.length ? good : free, ctx);
}

function chooseWord(letter, used, ctx) {
  loadWordData();
  const all = wordByFirst.get(letter) || [];
  const free = all.filter(e => !used.has(e.key));
  if (!free.length) return null;
  const good = free.filter(e => (wordByFirst.get(e.end) || []).some(x => x.key !== e.key && !used.has(x.key)));
  return pickRandom(good.length ? good : free, ctx);
}

// ---------- Разбор команды ----------

function parseCommand(text, botUsername = "AstroAI_1324bot") {
  const input = String(text || "").trim();
  const own = String(botUsername || "").toLowerCase();
  let m = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+games(?:\s+([\s\S]+))?$/i);
  if (!m) m = input.match(/^\/games(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (m[1] && own && m[1].toLowerCase() !== own) return null;
  const rest = (m[2] || "").trim();
  if (!rest) return { action: "menu" };
  const head = rest.split(/\s+/)[0].toLowerCase();
  const arg = rest.slice(rest.split(/\s+/)[0].length).trim();
  if (/^(help|справка|помощь|меню|menu|\?)$/i.test(head)) return { action: "menu" };
  if (/^(stop|стоп|выход|выйти|end|off|quit|exit|хватит|конец)$/i.test(head)) return { action: "stop" };
  if (/^(random|рандом|случайные)$/i.test(head)) return { action: "random", arg };
  if (/^(cities|city|города|город)$/i.test(head)) return { action: "cities", arg };
  if (/^(chain|цепочка)$/i.test(head)) return { action: "chain", arg };
  return { action: "unknown", text: rest };
}

function parseRandomCount(arg) {
  const m = String(arg || "").match(/\d{1,4}/);
  if (!m) return 5;
  return Math.max(1, Math.min(20, Number(m[0])));
}

function normalizeCityInput(raw) {
  return String(raw || "")
    .trim()
    .replace(/^город\s+/i, "")
    .replace(/^[«"']+|[»"']+$/g, "")
    .replace(/[.,!?;:]+$/g, "")
    .trim();
}

function cleanWordInput(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/^[«"']+|[»"']+$/g, "")
    .replace(/[.,!?;:]+$/g, "")
    .trim();
  if (!text || /\s/.test(text)) return null;
  if (!/^[а-яёА-ЯЁ-]+$/u.test(text)) return null;
  if (lettersOnly(text).length < 2) return null;
  return text;
}

const MENU_TEXT =
  "🎮 <b>AstroAI Games</b> — игры и развлечения\n\n" +
  "🎲 <code>/AstroAI Games random</code> — случайные слова (можно <code>random 10</code>)\n" +
  "🏙️ <code>/AstroAI Games cities</code> — города: я называю город, ты отвечаешь городом на последнюю букву\n" +
  "🔗 <code>/AstroAI Games chain</code> — цепочка слов: каждое слово начинается с последней буквы предыдущего\n\n" +
  "Можно начать со своего хода:\n" +
  "<code>/AstroAI Games cities Москва</code>\n" +
  "<code>/AstroAI Games chain кот</code>\n\n" +
  "В группе отвечай <b>реплаем</b> на моё сообщение.\n" +
  "Закончить игру: <code>/AstroAI Games stop</code> (или напиши «сдаюсь»).\n\n" +
  "<i>Список игр будет пополняться.</i>";

const SURRENDER_RE = /^(сдаюсь|сдаться|пас|стоп|выход|выйти|хватит|конец|stop|exit|quit|off)[.!?]*$/i;

// ---------- Старт игр ----------

async function startCities(message, arg, key, cache, ctx) {
  loadCityData();
  const raw = normalizeCityInput(arg);
  if (raw) {
    const keyCity = norm(raw);
    const entry = cityByKey.get(keyCity);
    if (!entry) {
      await say(message, ctx,
        "🏙️ Не знаю город «" + escapeHtml(clip(raw, 60)) + "».\n" +
        "Проверь название или запусти игру без города — тогда начну я: <code>/AstroAI Games cities</code>");
      return true;
    }
    const used = new Set([entry.key]);
    const botEntry = chooseCity(entry.end, used, ctx);
    if (!botEntry) {
      await storeDelete(cache, key);
      await say(message, ctx, "🏙️ Ты назвал <b>" + escapeHtml(entry.name) + "</b>.\nМне нечего ответить — <b>ты победил!</b> 🏆");
      return true;
    }
    used.add(botEntry.key);
    await storeSet(cache, key, { game: "cities", used: Array.from(used), nextLetter: botEntry.end }, SESSION_TTL);
    await say(message, ctx,
      "🏙️ <b>Игра «Города»!</b>\n\n" +
      "Ты назвал: <b>" + escapeHtml(entry.name) + "</b>.\n" +
      "Мой ответ: <b>" + escapeHtml(botEntry.name) + "</b>.\n\n" +
      "Тебе нужен город на букву «" + botEntry.end.toUpperCase() + "».\n" +
      "Сдаться: напиши «сдаюсь» или /AstroAI Games stop");
    return true;
  }

  const starters = cityEntries.filter(e => (cityByFirst.get(e.end) || []).some(x => x.key !== e.key));
  const start = pickRandom(starters.length ? starters : cityEntries, ctx);
  await storeSet(cache, key, { game: "cities", used: [start.key], nextLetter: start.end }, SESSION_TTL);
  await say(message, ctx,
    "🏙️ <b>Игра «Города»!</b>\n\n" +
    "Я начинаю: <b>" + escapeHtml(start.name) + "</b>.\n" +
    "Твой ход — назови город на букву «" + start.end.toUpperCase() + "».\n\n" +
    "Выйти: /AstroAI Games stop");
  return true;
}

async function startChain(message, arg, key, cache, ctx) {
  loadWordData();
  const raw = cleanWordInput(arg);
  if (arg) {
    if (!raw) {
      await say(message, ctx,
        "🔗 Нужно одно слово русскими буквами (без пробелов, цифр и знаков).\n" +
        "Например: <code>/AstroAI Games chain кот</code>");
      return true;
    }
    const keyWord = norm(raw);
    const used = new Set([keyWord]);
    const botEntry = chooseWord(nextLetter(raw), used, ctx);
    if (!botEntry) {
      await storeDelete(cache, key);
      await say(message, ctx, "🔗 Ты назвал слово <b>" + escapeHtml(raw) + "</b>.\nМне нечего продолжить — <b>ты победил!</b> 🏆");
      return true;
    }
    used.add(botEntry.key);
    await storeSet(cache, key, { game: "chain", used: Array.from(used), nextLetter: botEntry.end }, SESSION_TTL);
    await say(message, ctx,
      "🔗 <b>Игра «Цепочка слов»!</b>\n\n" +
      "Ты назвал: <b>" + escapeHtml(raw) + "</b>.\n" +
      "Мой ответ: <b>" + escapeHtml(botEntry.name) + "</b>.\n\n" +
      "Продолжи словом на букву «" + botEntry.end.toUpperCase() + "».\n" +
      "Выйти: /AstroAI Games stop");
    return true;
  }

  const starters = wordEntries.filter(e => (wordByFirst.get(e.end) || []).some(x => x.key !== e.key));
  const start = pickRandom(starters.length ? starters : wordEntries, ctx);
  await storeSet(cache, key, { game: "chain", used: [start.key], nextLetter: start.end }, SESSION_TTL);
  await say(message, ctx,
    "🔗 <b>Игра «Цепочка слов»!</b>\n\n" +
    "Я начинаю: <b>" + escapeHtml(start.name) + "</b>.\n" +
    "Продолжи словом на букву «" + start.end.toUpperCase() + "».\n\n" +
    "Выйти: /AstroAI Games stop");
  return true;
}

// ---------- Ходы игроков ----------

async function citiesMove(message, session, key, cache, ctx) {
  loadCityData();
  const typed = normalizeCityInput(message.text);
  const keyCity = norm(typed);
  if (!keyCity || !/^[а-я]+$/.test(keyCity)) {
    await say(message, ctx, "🏙️ Напиши название города русскими буквами или «сдаюсь».");
    return true;
  }
  const entry = cityByKey.get(keyCity);
  if (!entry) {
    await say(message, ctx, "🤔 Не знаю город «" + escapeHtml(clip(typed, 60)) + "». Напиши другой или «сдаюсь».");
    return true;
  }
  if (entry.first !== session.nextLetter) {
    await say(message, ctx,
      "🏙️ Нужен город на букву «" + String(session.nextLetter || "").toUpperCase() + "», а «" +
      escapeHtml(clip(entry.name, 60)) + "» — на «" + entry.first.toUpperCase() + "».");
    return true;
  }
  const used = new Set(Array.isArray(session.used) ? session.used : []);
  if (used.has(keyCity)) {
    await say(message, ctx, "🏙️ Город «" + escapeHtml(clip(entry.name, 60)) + "» уже был — назови другой.");
    return true;
  }
  used.add(keyCity);
  const botEntry = chooseCity(entry.end, used, ctx);
  if (!botEntry) {
    await storeDelete(cache, key);
    await say(message, ctx,
      "✅ <b>" + escapeHtml(entry.name) + "</b> принят.\n\n" +
      "Мне нечего ответить — <b>ты победил!</b> 🏆");
    return true;
  }
  used.add(botEntry.key);
  await storeSet(cache, key, { game: "cities", used: Array.from(used), nextLetter: botEntry.end }, SESSION_TTL);
  await say(message, ctx,
    "✅ <b>" + escapeHtml(entry.name) + "</b> принят.\n\n" +
    "🏙️ Мой ответ: <b>" + escapeHtml(botEntry.name) + "</b>.\n" +
    "Тебе нужен город на букву «" + botEntry.end.toUpperCase() + "».");
  return true;
}

async function chainMove(message, session, key, cache, ctx) {
  loadWordData();
  const cleaned = cleanWordInput(message.text);
  if (!cleaned) {
    await say(message, ctx, "🔗 Нужно одно слово русскими буквами (без пробелов и цифр) или «сдаюсь».");
    return true;
  }
  const letters = lettersOnly(cleaned);
  if (letters[0] !== session.nextLetter) {
    await say(message, ctx,
      "🔗 Нужно слово на букву «" + String(session.nextLetter || "").toUpperCase() + "», а «" +
      escapeHtml(clip(cleaned, 40)) + "» — на «" + (letters[0] || "").toUpperCase() + "».");
    return true;
  }
  const keyWord = norm(cleaned);
  const used = new Set(Array.isArray(session.used) ? session.used : []);
  if (used.has(keyWord)) {
    await say(message, ctx, "🔗 Слово «" + escapeHtml(clip(cleaned, 40)) + "» уже было — назови другое.");
    return true;
  }
  used.add(keyWord);
  const botEntry = chooseWord(nextLetter(letters), used, ctx);
  if (!botEntry) {
    await storeDelete(cache, key);
    await say(message, ctx,
      "✅ <b>" + escapeHtml(cleaned) + "</b> — принято.\n\n" +
      "Мне нечего продолжить цепочку — <b>ты победил!</b> 🏆");
    return true;
  }
  used.add(botEntry.key);
  await storeSet(cache, key, { game: "chain", used: Array.from(used), nextLetter: botEntry.end }, SESSION_TTL);
  await say(message, ctx,
    "✅ <b>" + escapeHtml(cleaned) + "</b> — принято.\n\n" +
    "🔗 Мой ответ: <b>" + escapeHtml(botEntry.name) + "</b>.\n" +
    "Твоя буква — «" + botEntry.end.toUpperCase() + "».");
  return true;
}

// ---------- Обработка команд ----------

async function handleCommand(message, cmd, key, cache, ctx) {
  if (cmd.action === "menu") {
    await say(message, ctx, MENU_TEXT);
    return true;
  }
  if (cmd.action === "unknown") {
    await say(message, ctx, "🤔 Такой игры пока нет.\n\n" + MENU_TEXT);
    return true;
  }
  if (cmd.action === "stop") {
    const session = await storeGet(cache, key);
    await storeDelete(cache, key);
    await say(message, ctx, session
      ? "👋 Игра завершена. Спасибо за партию!\nСыграть ещё: /AstroAI Games"
      : "Сейчас активной игры нет.\nНачать: /AstroAI Games");
    return true;
  }
  if (cmd.action === "random") {
    const count = parseRandomCount(cmd.arg);
    const words = pickRandomWords(count, ctx);
    await say(message, ctx,
      "🎲 <b>Случайные слова</b> (" + words.length + "):\n" +
      words.map((w, i) => (i + 1) + ". " + escapeHtml(w)).join("\n"));
    return true;
  }
  if (cmd.action === "cities") return startCities(message, cmd.arg, key, cache, ctx);
  if (cmd.action === "chain") return startChain(message, cmd.arg, key, cache, ctx);
  return false;
}

// Возвращает true, если сообщение забрал Games (команда или ход в активной игре).
async function handle(message, ctx = {}) {
  if (!message || typeof message.text !== "string" || !message.chat || !message.from) return false;
  const text = message.text.trim();
  if (!text) return false;
  const cache = safeCache(ctx.getCache);
  const key = sessionKey(message);

  const cmd = parseCommand(text, ctx.botUsername);
  if (cmd) {
    if (!genuineRequester(message)) return true;
    // Любая команда Games выключает режим разговора Talk, чтобы не мешать игре.
    if (typeof ctx.stopTalk === "function") {
      try { await ctx.stopTalk(message); } catch { /* необязательно */ }
    }
    return handleCommand(message, cmd, key, cache, ctx);
  }

  // Другая команда заканчивает активную игру и обрабатывается дальше как обычно.
  if (text.startsWith("/")) {
    if (await storeGet(cache, key)) await storeDelete(cache, key);
    return false;
  }

  if (!genuineRequester(message)) return false;
  const session = await storeGet(cache, key);
  if (!session || typeof session !== "object" || (session.game !== "cities" && session.game !== "chain")) return false;
  const isPrivate = message.chat.type === "private";
  if (!isPrivate && !isReplyToBot(message, ctx.token)) return false;

  if (SURRENDER_RE.test(text)) {
    await storeDelete(cache, key);
    await say(message, ctx, "👋 Ты сдался — я победил! 🏆\nИгра окончена. Реванш: /AstroAI Games");
    return true;
  }
  if (session.game === "cities") {
    if (!session.nextLetter) { await storeDelete(cache, key); return false; }
    return citiesMove(message, session, key, cache, ctx);
  }
  if (!session.nextLetter) { await storeDelete(cache, key); return false; }
  return chainMove(message, session, key, cache, ctx);
}

module.exports = {
  handle,
  parseCommand,
  parseRandomCount,
  nextLetter,
  norm,
  MENU_TEXT,
  SESSION_TTL,
  get CITY_ENTRIES() {
    return getCityEntries();
  },
  get WORD_ENTRIES() {
    return getWordEntries();
  }
};
