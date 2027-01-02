"use strict";

// /AstroAI User ID — узнать Telegram ID пользователя (или чата/канала) по @username.
// Источники:
//   1) собственный справочник username → ID: бот запоминает только тех, чьи сообщения
//      он и так получает (написали в чат с ботом, участники, авторы реплаев); TTL 30 дней;
//   2) Telegram Bot API getChat("@username") — работает для каналов, групп и тех
//      пользователей, которых Telegram разрешает ботам. Произвольного пользователя
//      по нику Bot API искать не умеет — тогда честно отвечаем, как его найти.

const USER_TTL = 30 * 24 * 3600; // 30 дней
const MEMORY_LIMIT = 500;
const TELEGRAM_TIMEOUT_MS = 8000;
const USERNAME_RE = /^[A-Za-z0-9_]{3,32}$/;

const memoryStore = new Map();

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

function normalizeUsername(raw) {
  return String(raw || "")
    .trim()
    .replace(/^@+/, "")
    .replace(/[.,;:!?]+$/g, "");
}

function userKey(usernameLower) {
  return "user:" + usernameLower;
}

function prepareUserRecord(user) {
  if (!user || typeof user !== "object") return null;
  const id = Number(user.id);
  if (!Number.isSafeInteger(id) || id === 0) return null;
  const username = normalizeUsername(user.username || "");
  if (!USERNAME_RE.test(username)) return null;
  return {
    key: userKey(username.toLowerCase()),
    record: {
      id,
      username,
      firstName: String(user.first_name || "").slice(0, 64),
      lastName: String(user.last_name || "").slice(0, 64)
    }
  };
}

// ---------- Разбор команды ----------

function parseCommand(text, botUsername = "AstroAI_1324bot") {
  const input = String(text || "").trim();
  const own = String(botUsername || "").toLowerCase();
  let m = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+(?:user\s*id|userid|user_id|id)\b(?:\s+([\s\S]+))?$/i);
  if (!m) m = input.match(/^\/id(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i);
  if (!m) return null;
  if (m[1] && own && m[1].toLowerCase() !== own) return null;
  return { arg: (m[2] || "").trim() };
}

// ---------- Справочник: запоминаем только то, что бот и так видит ----------

async function observe(message, ctx = {}) {
  if (!message || typeof message !== "object") return null;
  const users = [];
  if (message.from && !message.from.is_bot) users.push(message.from);
  if (Array.isArray(message.new_chat_members)) {
    for (const member of message.new_chat_members) {
      if (member && !member.is_bot) users.push(member);
    }
  }
  const replyFrom = message.reply_to_message && message.reply_to_message.from;
  if (replyFrom && !replyFrom.is_bot) users.push(replyFrom);
  if (!users.length) return null;
  const cache = safeCache(ctx.getCache);
  for (const user of users) {
    const prepared = prepareUserRecord(user);
    if (prepared) await storeSet(cache, prepared.key, prepared.record, USER_TTL);
  }
  return null;
}

// ---------- Telegram getChat ----------

async function lookupTelegram(chatIdOrUsername, ctx) {
  if (!ctx || !ctx.token) return null;
  const fetcher = typeof ctx.fetcher === "function" ? ctx.fetcher : fetch;
  const url = "https://api.telegram.org/bot" + ctx.token + "/getChat";
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatIdOrUsername }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS)
    });
    const data = await response.json().catch(() => null);
    if (data && data.ok === true && data.result && Number.isSafeInteger(data.result.id)) return data.result;
  } catch { /* недоступно или сеть */ }
  return null;
}

// ---------- Формат ответа ----------

const TYPE_LABELS = {
  private: "пользователь",
  group: "группа",
  supergroup: "супергруппа",
  channel: "канал"
};

function personName(obj) {
  return [obj.first_name, obj.last_name].filter(Boolean).join(" ").trim();
}

function formatActor(user) {
  const id = Number(user.id);
  const lines = ["🆔 <b>ID:</b> <code>" + id + "</code>"];
  const name = personName(user);
  if (name) lines.push("👤 <b>Имя:</b> " + escapeHtml(clip(name, 100)));
  const username = normalizeUsername(user.username || "");
  lines.push(username ? "🔗 <b>Юзернейм:</b> @" + escapeHtml(username) : "🔗 <b>Юзернейм:</b> не установлен");
  return lines.join("\n");
}

function formatRecord(record) {
  return formatActor({
    id: record.id,
    first_name: record.firstName || "",
    last_name: record.lastName || "",
    username: record.username || ""
  });
}

function formatEntity(result) {
  const lines = ["🆔 <b>ID:</b> <code>" + Number(result.id) + "</code>"];
  if (result.title) lines.push("💬 <b>Название:</b> " + escapeHtml(clip(result.title, 100)));
  else {
    const name = personName(result);
    if (name) lines.push("👤 <b>Имя:</b> " + escapeHtml(clip(name, 100)));
  }
  const type = typeof result.type === "string" ? TYPE_LABELS[result.type] : "";
  if (type) lines.push("📃 <b>Тип:</b> " + escapeHtml(type));
  if (result.username) lines.push("🔗 <b>Юзернейм:</b> @" + escapeHtml(normalizeUsername(result.username)));
  return lines.join("\n");
}

const NOT_FOUND_HINT =
  "Telegram не позволяет ботам искать произвольных пользователей по @username: " +
  "ID известен только для тех, кто писал в чатах, где есть бот, или запускал его.\n\n" +
  "Как узнать ID:\n" +
  "• ответь этой командой на сообщение пользователя: <code>/AstroAI User ID</code>\n" +
  "• или попроси его написать боту в личку и повтори запрос.";

// ---------- Основной обработчик ----------

// Возвращает true, если сообщение забрал User ID (это команда).
async function handle(message, ctx = {}) {
  if (!message || typeof message.text !== "string" || !message.chat || !message.from) return false;
  const cmd = parseCommand(message.text, ctx.botUsername);
  if (!cmd) return false;
  if (!genuineRequester(message)) return true;

  const cache = safeCache(ctx.getCache);
  const arg = cmd.arg.trim();

  if (!arg) {
    const replied = message.reply_to_message && message.reply_to_message.from;
    const target = replied && Number.isSafeInteger(replied.id)
      ? { id: replied.id, first_name: replied.first_name || "", last_name: replied.last_name || "", username: replied.username || "" }
      : { id: message.from.id, first_name: message.from.first_name || "", last_name: message.from.last_name || "", username: message.from.username || "" };
    const header = replied ? "👤 <b>Автор сообщения</b>\n" : "👤 <b>Твой профиль</b>\n";
    await say(message, ctx,
      header + formatActor(target) + "\n\n" +
      "Узнать чужой ID: <code>/AstroAI User ID @username</code> или ответь этой командой на его сообщение.");
    return true;
  }

  const tokens = arg.split(/\s+/);
  if (tokens.length > 1) {
    await say(message, ctx, "⚠️ Укажи один юзернейм или ID.\nПример: <code>/AstroAI User ID @username</code>");
    return true;
  }
  const token = tokens[0];

  if (/^-?\d{1,20}$/.test(token)) {
    const result = await lookupTelegram(token, ctx);
    if (result) {
      await say(message, ctx, formatEntity(result));
      return true;
    }
    await say(message, ctx, "🆔 <b>ID:</b> <code>" + token + "</code>");
    return true;
  }

  const username = normalizeUsername(token);
  if (!USERNAME_RE.test(username)) {
    await say(message, ctx,
      "⚠️ Неверный юзернейм. Нужны латинские буквы, цифры и «_» (3–32 символа).\n" +
      "Пример: <code>/AstroAI User ID @username</code>");
    return true;
  }

  const cached = await storeGet(cache, userKey(username.toLowerCase()));
  if (cached && Number.isSafeInteger(cached.id)) {
    await say(message, ctx, formatRecord(cached));
    return true;
  }

  const result = await lookupTelegram("@" + username, ctx);
  if (result) {
    if (result.type === "private" && result.username) {
      const prepared = prepareUserRecord({
        id: result.id,
        username: result.username,
        first_name: result.first_name || "",
        last_name: result.last_name || ""
      });
      if (prepared) await storeSet(cache, prepared.key, prepared.record, USER_TTL);
    }
    await say(message, ctx, formatEntity(result));
    return true;
  }

  await say(message, ctx, "🔎 Не удалось найти ID для @" + escapeHtml(username) + ".\n\n" + NOT_FOUND_HINT);
  return true;
}

module.exports = {
  handle,
  observe,
  parseCommand,
  normalizeUsername,
  formatActor,
  formatEntity,
  USERNAME_RE,
  USER_TTL
};
