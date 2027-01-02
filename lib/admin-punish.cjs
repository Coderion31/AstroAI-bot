"use strict";

// Ручное наказание участников группы через /AstroAI admin ban|mute|punish.
// Админ выбирает пользователя (реплай или ID/@username), меру наказания,
// при необходимости свой срок, и пишет причину. Наказанный уведомляется в чате.

const { isAnonymousGroupAdmin } = require("./anonymous-admin.cjs");

const SESSION_TTL = 900;
const MAX_REASON = 200;
const EXECUTION_SERVICE = "Служба Групповой Безопасности 1324 (СГБ 1324)";
const MAX_CUSTOM_SECONDS = 366 * 24 * 60 * 60;
const MIN_CUSTOM_SECONDS = 60;
const MEMORY_LIMIT = 300;
const memoryStore = new Map();

const MEASURES = Object.freeze([
  { key: 1, type: "mute", seconds: 3 * 60 * 60, label: "мут на 3 часа", menu: "Мут на 3 часа" },
  { key: 2, type: "ban", seconds: 24 * 60 * 60, label: "бан на 1 день", menu: "Бан на 1 день" },
  { key: 3, type: "ban", seconds: 7 * 24 * 60 * 60, label: "бан на 7 дней", menu: "Бан на 7 дней" },
  { key: 4, type: "ban", seconds: 30 * 24 * 60 * 60, label: "бан на 30 дней", menu: "Бан на 30 дней" },
  { key: 5, type: "ban", seconds: 0, label: "вечный бан", menu: "Вечный бан" },
  { key: 6, type: "custom", targetType: "mute", label: "мут на свой срок", menu: "Мут на свой срок" },
  { key: 7, type: "custom", targetType: "ban", label: "бан на свой срок", menu: "Бан на свой срок" },
  { key: 8, type: "ban", seconds: 0, label: "Расстрел", menu: "Расстрел", icon: "🔫", flavor: "{user} умер от того, что был расстрелян" },
  { key: 9, type: "ban", seconds: 0, label: "Расстрел в упор", menu: "Расстрел в упор", icon: "🔫", flavor: "{user} умер от того, что был расстрелян в упор" },
  { key: 10, type: "ban", seconds: 0, label: "Расстрел из автомата", menu: "Расстрел из автомата", icon: "🔫", flavor: "{user} умер от того, что был расстрелян из автомата" },
  { key: 11, type: "ban", seconds: 0, label: "Казнь: Электрический стул", menu: "Казнь: Электрический стул", icon: "⚡", flavor: "{user} умер от удара током на электрическом стуле" },
  { key: 12, type: "ban", seconds: 0, label: "Казнь: Виселица", menu: "Казнь: Виселица", icon: "🪢", flavor: "{user} умер от того, что был повешен" },
  { key: 13, type: "ban", seconds: 0, label: "Казнь: Гильотина", menu: "Казнь: Гильотина", icon: "🪓", flavor: "{user} умер от того, что был обезглавлен на гильотине" },
  { key: 14, type: "ban", seconds: 0, label: "Казнь: Газовая камера", menu: "Казнь: Газовая камера", icon: "☠️", flavor: "{user} умер от того, что задохнулся газом" },
  { key: 15, type: "ban", seconds: 0, label: "Казнь: Смертельная инъекция", menu: "Казнь: Смертельная инъекция", icon: "💉", flavor: "{user} умер от смертельной инъекции" },
  { key: 16, type: "pardon", label: "Помилование с того света", menu: "Помилование с того света" }
]);

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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
    } catch { /* запасная память процесса */ }
  }
  const rec = memoryStore.get(key);
  if (rec && rec.until > Date.now()) return rec.value;
  if (rec) memoryStore.delete(key);
  return null;
}

async function storeSet(cache, key, value, ttl) {
  memorySet(key, value, ttl);
  if (cache) {
    try { await cache.set(key, value, { ttl }); } catch { /* память уже обновлена */ }
  }
}

async function storeDelete(cache, key) {
  memoryStore.delete(key);
  if (cache) {
    try { await cache.delete(key); } catch { /* игнорируем */ }
  }
}

function botIdFromToken(token) {
  return String(token || "").split(":")[0];
}

function parseCommand(text, botUsername = "AstroAI_1324bot") {
  const input = String(text || "").trim();
  const m = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+admin\s+(ban|mute|punish|наказать|забанить|бан)\b(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (m[1] && botUsername && m[1].toLowerCase() !== String(botUsername).toLowerCase()) return null;
  return { action: "start", command: m[2].toLowerCase(), arg: (m[3] || "").trim() };
}

function genuineRequester(message) {
  if (isAnonymousGroupAdmin(message)) return true;
  const id = message && message.from ? message.from.id : null;
  return Number.isSafeInteger(id) && id > 0 && !message.from.is_bot &&
    !message.sender_chat && !message.forward_origin && !message.forward_date &&
    !message.forward_from && !message.forward_from_chat && !message.is_automatic_forward && !message.via_bot;
}

function sessionKey(message) {
  const chatId = message.chat.id;
  const thread = message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0
    ? message.message_thread_id : 0;
  return "adminpunish:" + chatId + ":" + thread + ":" + message.from.id;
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

function forceReplyFields(message, placeholder) {
  const out = replyFields(message);
  const markup = { force_reply: true, selective: true };
  const hint = String(placeholder || "").trim().slice(0, 64);
  if (hint) markup.input_field_placeholder = hint;
  out.reply_markup = markup;
  return out;
}

function sessionReplyFields(session) {
  const out = {};
  if (session.thread && Number.isSafeInteger(session.thread) && session.thread > 0) {
    out.message_thread_id = session.thread;
  }
  if (session.target && Number.isSafeInteger(session.target.messageId) && session.target.messageId > 0) {
    out.reply_parameters = { message_id: session.target.messageId, allow_sending_without_reply: true };
  }
  return out;
}

function targetLabel(target) {
  const name = target && target.name ? target.name : "Пользователь";
  const username = target && target.username ? " (@" + escapeHtml(target.username) + ")" : "";
  return "<b>" + escapeHtml(name) + "</b>" + username + ", ID <code>" + escapeHtml(target && target.id) + "</code>";
}

function measurePrompt(target) {
  return (
    "🛠️ <b>Ручное наказание</b>\n" +
    "Кому: " + targetLabel(target) + "\n\n" +
    "Выбери меру наказания — напиши номер:\n" +
    MEASURES.map(item => item.key + ". " + item.menu).join("\n") + "\n" +
    "0. Отмена"
  );
}

function reasonPrompt(target) {
  return (
    "Напиши причину наказания для " + targetLabel(target) +
    " (до " + MAX_REASON + " символов) или «без причины»."
  );
}

function customDurationPrompt(type) {
  return (
    (type === "mute" ? "Мут" : "Бан") + " на свой срок.\n" +
    "Напиши срок: например <code>30м</code>, <code>2ч</code>, <code>12ч</code>, <code>5д</code> (от 1 минуты до 366 дней)."
  );
}

async function sendPrompt(message, ctx, cache, key, session, text, placeholder) {
  const response = await ctx.send(Object.assign(forceReplyFields(message, placeholder), { text })).catch(() => null);
  if (response && response.ok && response.result && Number.isSafeInteger(response.result.message_id)) {
    session.promptId = response.result.message_id;
  } else {
    session.promptId = null;
  }
  session.updatedAt = Date.now();
  await storeSet(cache, key, session, SESSION_TTL);
  return true;
}

function addressedToPrompt(message, session, token) {
  const reply = message.reply_to_message;
  if (!reply) return false;
  if (session.promptId && reply.message_id === session.promptId) return true;
  if (!session.promptId) {
    const botId = botIdFromToken(token);
    return Boolean(botId) && String(reply.from && reply.from.id) === botId;
  }
  return false;
}

async function adminAllowed(message, ctx, chatId) {
  if (isAnonymousGroupAdmin(message)) return true;
  return ctx.isChatAdmin(chatId, message.from && message.from.id);
}

function parseDuration(text) {
  const input = String(text || "").trim().toLowerCase().replace(/\s+/g, "");
  const m = input.match(/^(\d{1,4})(минута|минуты|минут|мин|м|ч|час|часа|часов|д|дн|дня|дней|день|нед|неделя|недели|недель|н)$/u);
  if (!m) return null;
  const amount = Number(m[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;
  const unit = m[2];
  let multiplier = 0;
  if (/^(минута|минуты|минут|мин|м)$/.test(unit)) multiplier = 60;
  else if (/^(ч|час|часа|часов)$/.test(unit)) multiplier = 60 * 60;
  else if (/^(д|дн|дня|дней|день)$/.test(unit)) multiplier = 24 * 60 * 60;
  else if (/^(нед|неделя|недели|недель|н)$/.test(unit)) multiplier = 7 * 24 * 60 * 60;
  const seconds = amount * multiplier;
  if (!Number.isFinite(seconds) || seconds < MIN_CUSTOM_SECONDS || seconds > MAX_CUSTOM_SECONDS) return null;
  return seconds;
}

function pluralRu(n, one, few, many) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 10 || n100 >= 20)) return few;
  return many;
}

function formatDuration(seconds) {
  if (seconds % 86400 === 0) {
    const days = seconds / 86400;
    return days + " " + pluralRu(days, "день", "дня", "дней");
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return hours + " " + pluralRu(hours, "час", "часа", "часов");
  }
  const minutes = Math.round(seconds / 60);
  return minutes + " " + pluralRu(minutes, "минута", "минуты", "минут");
}

async function resolveUsername(username, ctx) {
  const lower = String(username || "").toLowerCase();
  const cache = safeCache(ctx.getUserIdCache);
  if (cache) {
    try {
      const rec = await cache.get("user:" + lower);
      if (rec && Number.isSafeInteger(Number(rec.id)) && Number(rec.id) > 0) {
        const name = [rec.firstName, rec.lastName].filter(Boolean).join(" ") || rec.username || ("ID " + rec.id);
        return { id: Number(rec.id), name, username: rec.username || username };
      }
    } catch { /* пробуем getChat */ }
  }
  if (!ctx.token) return null;
  try {
    const response = await fetch("https://api.telegram.org/bot" + ctx.token + "/getChat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: "@" + username }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await response.json().catch(() => null);
    if (!data || !data.ok || !data.result || data.result.type !== "private") return null;
    if (data.result.is_bot) return { error: "Нельзя наказать бота." };
    const id = Number(data.result.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const name = [data.result.first_name, data.result.last_name].filter(Boolean).join(" ") || data.result.username || ("ID " + id);
    return { id, name, username: data.result.username || username };
  } catch {
    return null;
  }
}

async function parseTarget(message, arg, ctx) {
  const raw = String(arg || "").trim();
  if (raw) {
    const token = raw.split(/\s+/)[0];
    if (/^[1-9]\d{0,15}$/.test(token)) {
      const id = Number(token);
      if (!Number.isSafeInteger(id) || id <= 0) return { error: "Некорректный ID пользователя." };
      return { target: { id, name: "ID " + id, username: "", messageId: null } };
    }
    const username = String(token).replace(/^@/, "");
    if (!/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(username)) {
      return { error: "Не понял, кого наказать. Укажи числовой ID или @username." };
    }
    const found = await resolveUsername(username, ctx);
    if (!found) return { error: "Не удалось найти пользователя @" + escapeHtml(username) + ". Укажи числовой ID или ответь на его сообщение." };
    if (found.error) return { error: found.error };
    return { target: { ...found, messageId: null } };
  }
  const reply = message.reply_to_message;
  if (reply && reply.from) {
    const from = reply.from;
    const id = Number(from.id);
    if (!Number.isSafeInteger(id) || id <= 0 || from.is_bot) {
      return { error: "Нельзя наказать бота или анонимного администратора. Ответь на сообщение участника." };
    }
    if (reply.sender_chat && String(reply.sender_chat.id) === String(message.chat.id)) {
      return { error: "Нельзя наказать анонимного администратора. Ответь на сообщение участника." };
    }
    const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username || ("ID " + id);
    return {
      target: {
        id,
        name,
        username: from.username || "",
        messageId: Number.isSafeInteger(reply.message_id) ? reply.message_id : null
      }
    };
  }
  return { empty: true };
}

async function validateTarget(target, message, chatId, ctx) {
  if (!target || !Number.isSafeInteger(target.id) || target.id <= 0) return "Некорректный ID пользователя.";
  const botId = botIdFromToken(ctx.token);
  if (botId && String(target.id) === String(botId)) return "Нельзя наказать бота.";
  if (message.from && String(target.id) === String(message.from.id)) return "Нельзя наказать самого себя.";
  const targetIsAdmin = await ctx.isChatAdmin(chatId, target.id);
  if (targetIsAdmin === true) return "Нельзя наказать администратора группы.";
  if (targetIsAdmin === null || targetIsAdmin === undefined) {
    return "Не удалось проверить права пользователя. Попробуй ещё раз чуть позже.";
  }
  return "";
}

async function applyPunishment(message, ctx, cache, key, session, reason) {
  await storeDelete(cache, key);
  const measure = session.measure;
  const target = session.target;
  const chatId = String(message.chat.id);
  const untilUnix = measure.seconds > 0 ? Math.floor(Date.now() / 1000) + measure.seconds : 0;
  let action = null;
  try {
    action = measure.type === "mute"
      ? await ctx.restrict(chatId, target.id, untilUnix)
      : await ctx.ban(chatId, target.id, untilUnix);
  } catch {
    action = null;
  }
  let result = null;
  if (action) {
    try { result = await action.json(); } catch { result = null; }
  }
  if (!result || !result.ok) {
    await ctx.send(Object.assign({}, replyFields(message), {
      text: "⚠️ Не удалось применить наказание (" + escapeHtml(result && result.description || "ошибка Telegram") + ").\nПроверь, что бот — админ группы с правом ограничивать участников."
    })).catch(() => null);
    return true;
  }

  const mention = '<a href="tg://user?id=' + target.id + '">' + escapeHtml(target.name) + "</a>";
  const reasonText = reason ? " Причина: " + escapeHtml(reason) + "." : "";
  const icon = measure.icon || (measure.type === "mute" ? "🔇" : "🚫");
  const subject = target.username ? "@" + target.username : (target.name || ("ID " + target.id));
  const flavor = measure.flavor ? " — " + escapeHtml(measure.flavor.replace("{user}", subject)) + "." : ".";
  const base = icon + " " + mention + ", администратор назначил: <b>" + escapeHtml(measure.label) + "</b>" + flavor;
  let text;
  if (measure.flavor) {
    const lines = [base, "Исполнитель: " + escapeHtml(EXECUTION_SERVICE) + "."];
    if (reason) lines.push("Причина: " + escapeHtml(reason) + ".");
    text = lines.join("\n");
  } else {
    text = base + reasonText;
  }
  const sent = await ctx.send(Object.assign({}, sessionReplyFields(session), { text })).catch(() => null);
  if (!sent || !sent.ok) {
    await ctx.send(Object.assign({}, replyFields(message), {
      text: "✅ Наказание применено: " + escapeHtml(measure.label) + " для " + mention + ", но сообщение в чат отправить не удалось."
    })).catch(() => null);
  }
  return true;
}

async function applyPardon(message, ctx, cache, key, session) {
  await storeDelete(cache, key);
  const target = session.target;
  const chatId = String(message.chat.id);
  let unmuteOk = false;
  let unbanOk = false;
  try {
    const response = typeof ctx.unmute === "function" ? await ctx.unmute(chatId, target.id) : null;
    if (response) unmuteOk = Boolean((await response.json().catch(() => null))?.ok);
  } catch { /* проверим ниже */ }
  try {
    const response = typeof ctx.unban === "function" ? await ctx.unban(chatId, target.id) : null;
    if (response) unbanOk = Boolean((await response.json().catch(() => null))?.ok);
  } catch { /* проверим ниже */ }
  try {
    if (typeof ctx.resetWarnings === "function") await ctx.resetWarnings(chatId, target.id);
  } catch { /* сброс предупреждений необязателен для сообщения */ }

  if (!unbanOk && !unmuteOk) {
    await ctx.send(Object.assign({}, replyFields(message), {
      text: "⚠️ Не удалось применить помилование с того света. Проверь, что бот — админ группы с правом ограничивать участников."
    })).catch(() => null);
    return true;
  }

  const who = target.username
    ? "@" + escapeHtml(target.username)
    : '<a href="tg://user?id=' + target.id + '">' + escapeHtml(target.name) + "</a>";
  const text = "🕊️ " + who + ", помилован с того света.";
  const sent = await ctx.send(Object.assign({}, sessionReplyFields(session), { text })).catch(() => null);
  if (!sent || !sent.ok) {
    await ctx.send(Object.assign({}, replyFields(message), {
      text: "🕊️ Помилование с того света применено, но сообщение в чат отправить не удалось."
    })).catch(() => null);
  }
  return true;
}

async function handle(message, ctx = {}) {
  if (!message || !message.chat || !message.from) return false;
  const cache = safeCache(ctx.getCache);
  const key = sessionKey(message);
  const text = typeof message.text === "string" ? message.text.trim() : "";
  const cmd = parseCommand(text, ctx.botUsername);

  if (cmd) {
    if (!genuineRequester(message)) return true;
    const chat = message.chat || {};
    if (chat.type !== "group" && chat.type !== "supergroup") {
      await ctx.send(Object.assign({}, replyFields(message), {
        text: "Эта команда работает только в группах и доступна их администраторам."
      })).catch(() => null);
      return true;
    }
    const chatId = String(chat.id);
    const allowed = await adminAllowed(message, ctx, chatId);
    if (allowed === null || allowed === undefined) {
      await ctx.send(Object.assign({}, replyFields(message), {
        text: "⚠️ Не удалось проверить права администратора. Попробуй ещё раз чуть позже."
      })).catch(() => null);
      return true;
    }
    if (!allowed) {
      await ctx.send(Object.assign({}, replyFields(message), {
        text: "⛔ Эта команда только для админов группы."
      })).catch(() => null);
      return true;
    }

    const thread = message.is_topic_message && Number.isSafeInteger(message.message_thread_id) ? message.message_thread_id : 0;
    const parsed = await parseTarget(message, cmd.arg, ctx);
    if (parsed && parsed.empty) {
      const session = {
        chatId: chat.id,
        chatType: chat.type,
        thread,
        adminId: message.from.id,
        step: "target",
        target: null,
        measure: null,
        customType: null,
        promptId: null,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      return sendPrompt(message, ctx, cache, key, session,
        "Кого наказать? Ответь на сообщение участника или укажи ID/@username:\n<code>/AstroAI admin ban ID</code>",
        "ID или @username");
    }
    if (parsed.error) {
      await ctx.send(Object.assign({}, replyFields(message), { text: "⚠️ " + parsed.error })).catch(() => null);
      return true;
    }
    const target = parsed.target;
    const targetError = await validateTarget(target, message, chatId, ctx);
    if (targetError) {
      await ctx.send(Object.assign({}, replyFields(message), {
        text: "⚠️ " + targetError + "\nПример: <code>/AstroAI admin ban ID</code> или ответь на сообщение участника."
      })).catch(() => null);
      return true;
    }
    const session = {
      chatId: chat.id,
      chatType: chat.type,
      thread,
      adminId: message.from.id,
      step: "measure",
      target,
      measure: null,
      customType: null,
      promptId: null,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    return sendPrompt(message, ctx, cache, key, session, measurePrompt(target), "Номер меры");
  }

  const session = await storeGet(cache, key);
  if (!session || typeof session !== "object" || !session.step) return false;
  if (text.startsWith("/")) {
    await storeDelete(cache, key);
    return false;
  }
  if (!genuineRequester(message)) return false;
  if (!addressedToPrompt(message, session, ctx.token)) return false;
  if (!message.text) {
    return sendPrompt(message, ctx, cache, key, session, "⚠️ Напиши ответ текстом.", session.step === "measure" ? "Номер меры" : "Ответ");
  }

  const chat = message.chat || {};
  const chatId = String(chat.id);
  const allowed = await adminAllowed(message, ctx, chatId);
  if (allowed !== true) {
    await storeDelete(cache, key);
    await ctx.send(Object.assign({}, replyFields(message), {
      text: allowed === null || allowed === undefined
        ? "⚠️ Не удалось проверить права администратора. Наказание отменено."
        : "⛔ Эта команда только для админов группы. Наказание отменено."
    })).catch(() => null);
    return true;
  }

  if (/^(отмена|cancel|0)$/i.test(text)) {
    await storeDelete(cache, key);
    await ctx.send(Object.assign({}, replyFields(message), { text: "Наказание отменено." })).catch(() => null);
    return true;
  }

  if (session.step === "target") {
    const parsed = await parseTarget(message, text, ctx);
    if (!parsed || parsed.empty) {
      return sendPrompt(message, ctx, cache, key, session, "⚠️ Укажи ID/@username или ответь на сообщение участника.", "ID или @username");
    }
    if (parsed.error) {
      return sendPrompt(message, ctx, cache, key, session, "⚠️ " + parsed.error, "ID или @username");
    }
    const targetError = await validateTarget(parsed.target, message, chatId, ctx);
    if (targetError) {
      return sendPrompt(message, ctx, cache, key, session, "⚠️ " + targetError, "ID или @username");
    }
    session.target = parsed.target;
    session.step = "measure";
    return sendPrompt(message, ctx, cache, key, session, measurePrompt(session.target), "Номер меры");
  }

  if (session.step === "measure") {
    const choice = Number((text.match(/^(\d{1,2})\.?$/) || [])[1]);
    const measure = MEASURES.find(item => item.key === choice);
    if (!measure) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Нет такой меры. Напиши номер от 1 до " + MEASURES[MEASURES.length - 1].key + " или 0 для отмены.\n\n" + measurePrompt(session.target),
        "Номер меры");
    }
    if (measure.type === "pardon") {
      return applyPardon(message, ctx, cache, key, session);
    }
    if (measure.type === "custom") {
      if (measure.targetType === "mute" && session.chatType !== "supergroup") {
        return sendPrompt(message, ctx, cache, key, session,
          "⚠️ Мут доступен только в супергруппах. Выбери бан или другую меру.\n\n" + measurePrompt(session.target),
          "Номер меры");
      }
      session.step = "custom_duration";
      session.customType = measure.targetType;
      return sendPrompt(message, ctx, cache, key, session, customDurationPrompt(measure.targetType), "Например, 2ч или 5д");
    }
    if (measure.type === "mute" && session.chatType !== "supergroup") {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Мут доступен только в супергруппах. Выбери бан или другую меру.\n\n" + measurePrompt(session.target),
        "Номер меры");
    }
    session.measure = {
      type: measure.type,
      seconds: measure.seconds,
      label: measure.label,
      icon: measure.icon || "",
      flavor: measure.flavor || ""
    };
    session.step = "reason";
    return sendPrompt(message, ctx, cache, key, session, reasonPrompt(session.target), "Причина");
  }

  if (session.step === "custom_duration") {
    const seconds = parseDuration(text);
    if (!seconds) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Не понял срок. Напиши, например: <code>30м</code>, <code>2ч</code>, <code>12ч</code>, <code>5д</code> (от 1 минуты до 366 дней).",
        "Например, 2ч или 5д");
    }
    const type = session.customType === "mute" ? "mute" : "ban";
    if (type === "mute" && session.chatType !== "supergroup") {
      session.step = "measure";
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Мут доступен только в супергруппах. Выбери бан.\n\n" + measurePrompt(session.target),
        "Номер меры");
    }
    const durationLabel = formatDuration(seconds);
    session.measure = {
      type,
      seconds,
      label: (type === "mute" ? "мут на " : "бан на ") + durationLabel
    };
    session.step = "reason";
    return sendPrompt(message, ctx, cache, key, session, reasonPrompt(session.target), "Причина");
  }

  if (session.step === "reason") {
    let reason = text.replace(/\s+/g, " ").trim();
    if (/^(без причины|без|пропустить|skip|-)$/i.test(reason)) reason = "";
    if (reason.length > MAX_REASON) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Причина слишком длинная (максимум " + MAX_REASON + " символов). Напиши короче или «без причины».",
        "Причина");
    }
    return applyPunishment(message, ctx, cache, key, session, reason);
  }

  await storeDelete(cache, key);
  return false;
}

module.exports = {
  handle,
  parseCommand,
  parseDuration,
  formatDuration,
  MEASURES,
  SESSION_TTL
};
