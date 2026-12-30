"use strict";

const { createHmac, timingSafeEqual } = require("node:crypto");
const { SIGNALS, contextualSignals } = require("./gint-signals.cjs");

const DAY = 86400;
const DAYS = 30;
const MAX_PER_DAY = 200;
const SIGNALS_PER_DAY = 200;
const AUTH_LIMIT = 5;
const AUTH_TTL_SECONDS = 15 * 60;
const PASSWORD_DOMAIN = "gint-password-v1\0";
const PASSWORD_FORMAT = /^[A-Za-z0-9_-]{32}$/;
const PASSWORD_HELP = "Введите пароль в одной команде в личке: /AstroAI GINT ПАРОЛЬ или /AstroAI GINT ID_ГРУППЫ ПАРОЛЬ.";
const KINDS = Object.freeze({
  join: "Зафиксированные вступления",
  ad_removed: "Удалённые рекламные публикации",
  ad_warning: "Отправленные предупреждения о рекламе",
  ad_mute: "Применённые ограничения за рекламу",
  ad_ban: "Применённые баны за рекламу",
  word_removed: "Публикации, удалённые по словарю правил",
  word_warning: "Отправленные предупреждения по словарю правил",
  word_mute: "Применённые ограничения по словарю правил",
  word_ban: "Применённые баны по словарю правил"
});
const WRITE_SCRIPT = [
  "if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then return 0 end",
  "if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then",
  " redis.call('HSET', KEYS[1], '_overflow', '!')",
  " redis.call('EXPIREAT', KEYS[1], ARGV[4])",
  " return 2",
  "end",
  "redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])",
  "redis.call('EXPIREAT', KEYS[1], ARGV[4])",
  "return 1"
].join("\n");
const READ_SCRIPT = [
  "local out = {}",
  "for _,key in ipairs(KEYS) do",
  " for _,value in ipairs(redis.call('HVALS', key)) do",
  "  table.insert(out,value)",
  " end",
  "end",
  "return out"
].join("\n");

const AUTH_SCRIPT = [
  "local attempts = tonumber(redis.call('GET', KEYS[1]) or '0')",
  "if not attempts or attempts < 0 or attempts ~= math.floor(attempts) then return -1 end",
  "if attempts > 0 and redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end",
  "if attempts >= tonumber(ARGV[2]) then return 0 end",
  "if ARGV[1] == '1' then redis.call('DEL', KEYS[1]); return 1 end",
  "local count = redis.call('INCR', KEYS[1])",
  "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[3]) end",
  "return 0"
].join("\n");

function passwordVerifier(raw) {
  const match = typeof raw === "string" && raw.match(/^v1:([a-f0-9]{64}):([a-f0-9]{64})$/);
  return match ? { salt: Buffer.from(match[1], "hex"), hash: Buffer.from(match[2], "hex") } : null;
}

function safeId(value, negative = false) {
  const pattern = negative ? /^-[1-9]\d*$/ : /^[1-9]\d*$/;
  if (!pattern.test(String(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && Math.abs(n) < 2 ** 52 ? n : null;
}

function parseIds(raw, negative, limit, exact = false) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parts = raw.split(",").map(value => value.trim());
  const ids = parts.map(value => safeId(value, negative));
  if (ids.length > limit || (exact && ids.length !== limit) ||
      ids.includes(null) || new Set(ids).size !== ids.length) return null;
  return new Set(ids);
}

function configuration(env, now) {
  if (env.GINT_ACTIVATION !== "notified-private-v1" || env.VERCEL_ENV !== "production") return null;
  const activatedAt = safeId(env.GINT_ACTIVATED_AT);
  if (activatedAt === null || activatedAt > Math.floor(now() / 1000)) return null;
  const viewers = parseIds(env.GINT_ALLOWED_USER_IDS, false, 3, true);
  const groups = parseIds(env.GINT_ENABLED_CHAT_IDS, true, 10);
  const token = env.GINT_KV_REST_API_TOKEN;
  const key = env.GINT_HMAC_KEY;
  if (!viewers || !groups || typeof token !== "string" || !token.trim() ||
      typeof key !== "string" || !/^[a-f0-9]{64}$/i.test(key)) return null;
  try {
    const url = new URL(env.GINT_KV_REST_API_URL);
    if (url.protocol !== "https:" || !url.hostname.endsWith(".upstash.io") ||
        url.username || url.password || url.port || url.search || url.hash ||
        url.pathname !== "/") return null;
    const candidateAt = safeId(env.GINT_CONTEXT_SIGNALS_ACTIVATED_AT);
    const signalsActivatedAt = groups.size === 1 && candidateAt !== null &&
      candidateAt >= activatedAt && candidateAt <= Math.floor(now() / 1000) ? candidateAt : null;
    return { viewers, groups, token, activatedAt, signalsActivatedAt,
      key: Buffer.from(key, "hex"), url: url.href,
      verifier: passwordVerifier(env.GINT_PASSWORD_VERIFIER) };
  } catch {
    return null;
  }
}

function createGint({ env = process.env, fetchImpl = globalThis.fetch,
  isChatAdmin, sendPrivate, deletePrivateCommand = async () => {}, now = Date.now, onError = () => {} }) {
  const config = configuration(env, now);

  function digest(...values) {
    return createHmac("sha256", config.key).update(JSON.stringify(values)).digest("hex");
  }

  function dayKey(chatId, day) {
    return "gint:v1:" + digest("chat", chatId) + ":" + day;
  }

  function signalDayKey(chatId, day) {
    return "gint:signals:v1:" + digest("chat", chatId) + ":" + day;
  }

  function eligibleGroup(message) {
    const chat = message?.chat;
    const chatId = safeId(chat?.id, true);
    if (!config || !config.groups.has(chatId) ||
        !["group", "supergroup"].includes(chat?.type)) return null;
    return chatId;
  }

  async function redis(command) {
    const response = await fetchImpl(config.url, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json" },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) throw new Error("GINT storage unavailable");
    const result = await response.json();
    if (!result || typeof result !== "object" || result.error ||
        !Object.hasOwn(result, "result")) throw new Error("Invalid GINT storage response");
    return result.result;
  }

  async function authenticate(userId, password) {
    if (!config.verifier) return false;
    const actual = createHmac("sha256", config.verifier.salt)
      .update(PASSWORD_DOMAIN).update(password, "utf8").digest();
    const matches = timingSafeEqual(actual, config.verifier.hash) && PASSWORD_FORMAT.test(password);
    try {
      const result = await redis(["EVAL", AUTH_SCRIPT, 1, "gint:auth:v1:" + digest("auth-caller", userId),
        matches ? "1" : "0", AUTH_LIMIT, AUTH_TTL_SECONDS]);
      if (result !== 0 && result !== 1) throw new Error("Invalid GINT auth state");
      return matches && result === 1;
    } catch {
      onError("GINT auth storage unavailable");
      return false;
    }
  }

  function timestamp(message) {
    const seconds = Math.floor(now() / 1000);
    const date = message?.date;
    if (!config || !Number.isSafeInteger(date) || date < config.activatedAt || date > seconds + 60) return null;
    const day = Math.floor(date / DAY);
    return day >= Math.floor(seconds / DAY) - (DAYS - 1) ? date : null;
  }

  async function writeEvent(message, subject, kind) {
    const chatId = eligibleGroup(message);
    const date = timestamp(message);
    const messageId = safeId(message?.message_id);
    const subjectId = safeId(subject?.id);
    if (chatId === null || date === null || messageId === null || subjectId === null ||
        subject?.is_bot || message?.sender_chat || message?.forward_origin ||
        message?.is_automatic_forward || !Object.hasOwn(KINDS, kind)) return false;
    const day = Math.floor(date / DAY);
    const album = typeof message.media_group_id === "string" &&
      /^\d{1,32}$/.test(message.media_group_id) ? message.media_group_id : null;
    const reference = digest("event", chatId, album ?? messageId,
      album === null ? "message" : "album", subjectId, kind);
    const record = JSON.stringify({ subject: digest("subject", chatId, subjectId), kind, date });
    try {
      const result = await redis(["EVAL", WRITE_SCRIPT, 1, dayKey(chatId, day),
        reference, record, MAX_PER_DAY, (day + DAYS) * DAY]);
      if (![0, 1, 2].includes(result)) throw new Error("Invalid GINT storage write result");
      return result === 1;
    } catch {
      onError("GINT event storage unavailable");
      return false;
    }
  }

  async function observeJoins(message) {
    if (!eligibleGroup(message) || !Array.isArray(message.new_chat_members)) return;
    const subjects = message.new_chat_members.slice(0, 100);
    for (let i = 0; i < subjects.length; i += 10) {
      await Promise.all(subjects.slice(i, i + 10).map(subject => writeEvent(message, subject, "join")));
    }
  }

  async function observeContextSignals(message) {
    const chatId = eligibleGroup(message);
    if (chatId === null || config.signalsActivatedAt === null) return 0;
    const date = timestamp(message);
    const messageId = safeId(message?.message_id);
    const subjectId = safeId(message?.from?.id);
    if (date === null || date < config.signalsActivatedAt || messageId === null ||
        subjectId === null || message.from.id !== subjectId || message.from.is_bot ||
        message.sender_chat || message.forward_origin || message.forward_date ||
        message.forward_from || message.forward_from_chat || message.is_automatic_forward ||
        message.via_bot || message.edit_date || message.new_chat_members || message.left_chat_member ||
        typeof message.text !== "string") return 0;
    const kinds = contextualSignals(message);
    const day = Math.floor(date / DAY);
    const subject = digest("subject", chatId, subjectId);
    // One possible signal per category and original message. No raw text or URL leaves memory.
    const writes = await Promise.all(kinds.filter(kind => Object.hasOwn(SIGNALS, kind)).map(async kind => {
      const reference = digest("signal-message", chatId, messageId, kind);
      const record = JSON.stringify({ subject, kind, date });
      try {
        const result = await redis(["EVAL", WRITE_SCRIPT, 1, signalDayKey(chatId, day),
          reference, record, SIGNALS_PER_DAY, (day + DAYS) * DAY]);
        if (![0, 1, 2].includes(result)) throw new Error("Invalid GINT signal write result");
        return result === 1;
      } catch {
        onError("GINT contextual signal storage unavailable");
        return false;
      }
    }));
    return writes.filter(Boolean).length;
  }

  async function recordAction(message, kind) {
    if (kind === "join") return false;
    return writeEvent(message, message?.from, kind);
  }

  async function readContextSignals(chatId, subjectHash, first, today) {
    const keys = Array.from({ length: DAYS }, (_, i) => signalDayKey(chatId, first + i));
    const data = await redis(["EVAL", READ_SCRIPT, keys.length, ...keys]);
    if (!Array.isArray(data) || data.length > DAYS * (SIGNALS_PER_DAY + 1)) {
      throw new Error("Invalid GINT contextual signal data");
    }
    const counts = Object.fromEntries(Object.keys(SIGNALS).map(kind => [kind, 0]));
    let overflow = false;
    for (const raw of data) {
      if (raw === "!") { overflow = true; continue; }
      if (typeof raw !== "string" || raw.length > 200) throw new Error("Invalid GINT signal");
      const item = JSON.parse(raw);
      if (!item || Object.keys(item).length !== 3 || !/^[a-f0-9]{64}$/.test(item.subject) ||
          !Object.hasOwn(SIGNALS, item.kind) || !Number.isSafeInteger(item.date) ||
          item.date < first * DAY || item.date > (today + 1) * DAY + 60) {
        throw new Error("Invalid GINT signal");
      }
      if (item.date < config.signalsActivatedAt || (subjectHash && subjectHash !== item.subject)) continue;
      counts[item.kind]++;
    }
    return { counts, overflow };
  }

  async function readReport(chatId, subjectId) {
    const today = Math.floor(now() / 1000 / DAY);
    const first = today - DAYS + 1;
    const keys = Array.from({ length: DAYS }, (_, i) => dayKey(chatId, first + i));
    const data = await redis(["EVAL", READ_SCRIPT, keys.length, ...keys]);
    if (!Array.isArray(data) || data.length > DAYS * (MAX_PER_DAY + 1)) {
      throw new Error("Invalid GINT storage data");
    }
    const subjectHash = subjectId === null ? null : digest("subject", chatId, subjectId);
    const counts = Object.fromEntries(Object.keys(KINDS).map(kind => [kind, 0]));
    let latestJoin = null;
    let overflow = false;
    for (const raw of data) {
      if (raw === "!") { overflow = true; continue; }
      if (typeof raw !== "string" || raw.length > 200) throw new Error("Invalid GINT event");
      const item = JSON.parse(raw);
      if (!item || Object.keys(item).length !== 3 || !/^[a-f0-9]{64}$/.test(item.subject) ||
          !Object.hasOwn(KINDS, item.kind) || !Number.isSafeInteger(item.date) ||
          item.date < first * DAY || item.date > (today + 1) * DAY + 60) {
        throw new Error("Invalid GINT event");
      }
      if (item.date < config.activatedAt || (subjectHash && subjectHash !== item.subject)) continue;
      counts[item.kind]++;
      if (item.kind === "join" && (latestJoin === null || item.date > latestJoin)) latestJoin = item.date;
    }

    const signalLines = [];
    if (config.signalsActivatedAt !== null) {
      signalLines.push("", "Возможные сигналы для ручной проверки",
        "Учёт включён с (UTC): " + new Date(config.signalsActivatedAt * 1000).toISOString());
      try {
        const { counts: signalCounts, overflow: signalOverflow } =
          await readContextSignals(chatId, subjectHash, first, today);
        signalLines.push(...Object.entries(SIGNALS).map(([kind, label]) => label + ": " + signalCounts[kind]));
        if (signalOverflow) signalLines.push("Достигнут отдельный дневной лимит: часть сигналов не вошла в счётчик.");
      } catch {
        signalLines.push("Данные сигналов временно недоступны.");
      }
      signalLines.push("Ограниченные правила для отдельных сообщений; возможны пропуски и ошибки. Не доказательство нарушения или намерений.",
        "Одно сообщение может содержать несколько разных сигналов; показатели не складываются. Автоматические наказания по этим сигналам не назначаются.",
        "Ссылки проверяются только по наблюдаемой структуре и явному запросу данных; репутация домена не проверяется.");
    }

    const asDate = (day) => new Date(day * DAY * 1000).toISOString().slice(0, 10);
    const lines = [
      "GINT · Group Intelligence",
      "Группа: " + chatId,
      subjectId === null ? "Сводка по наблюдаемым событиям группы" : "События участника: ID " + subjectId,
      "Период (UTC): " + asDate(first) + " — " + asDate(today),
      "Учитываются сообщения не ранее включения: " + new Date(config.activatedAt * 1000).toISOString(),
      "",
      ...Object.entries(KINDS).map(([kind, label]) => label + ": " + counts[kind]),
      ...(subjectId !== null ? ["Последнее наблюдаемое вступление: " +
        (latestJoin === null ? "не зафиксировано" : new Date(latestJoin * 1000).toISOString())] : []),
      "",
      "Один случай может включать удаление и предупреждение/ограничение; показатели не складываются.",
      "Это результаты автоматической модерации, возможны ошибки; не доказательство намерений.",
      "Только доставленные и сохранённые события после включения. Старые сообщения не загружаются.",
      "Нули означают отсутствие сохранённых событий, а не отсутствие нарушений.",
      ...(overflow ? ["Часть событий не вошла в отчёт: достигнут дневной лимит хранения."] : []),
      ...signalLines
    ];
    return lines.join("\n");
  }

  async function authorizedAdmin(chatId, userId) {
    try { return await isChatAdmin(chatId, userId) === true; }
    catch { return false; }
  }

  async function handle(message, { edited = false } = {}) {
    const commandText = typeof message?.text === "string" ? message.text : message?.caption;
    const match = typeof commandText === "string" &&
      commandText.replace(/^[\s\p{Cf}]+/u, "").match(/^\/astroai(?:@([a-z0-9_]+))?\s+gint([\s\S]*)$/i);
    if (!match) return false;
    // Captions can contain accidentally pasted credentials, but only plain text authenticates.
    if (typeof message.text !== "string") return true;
    const userId = safeId(message?.from?.id);
    if (edited || !config || !config.viewers.has(userId) || message.from.id !== userId || message.from.is_bot ||
        message.chat?.type !== "private" || message.chat.id !== userId ||
        message.sender_chat || message.forward_origin || message.is_automatic_forward ||
        message.via_bot || message.forward_date || message.forward_from || message.forward_from_chat) return true;
    if (match[1] || (match[2] && !/^\s/.test(match[2]))) return true;
    const args = (match[2] || "").trim();
    const parts = args ? args.split(/\s+/) : [];
    const explicitChatId = safeId(parts[0], true);
    const chatId = explicitChatId !== null ? explicitChatId :
      config.groups.size === 1 ? [...config.groups][0] : null;
    const subjectId = explicitChatId !== null && parts.length === 3 ? safeId(parts[1]) : null;
    const password = explicitChatId !== null && [2, 3].includes(parts.length) ? parts.at(-1) :
      explicitChatId === null && parts.length === 1 ? parts[0] : null;
    // Delete only the initiating allowlisted user's credential-bearing private message.
    const commandId = safeId(message.message_id);
    if (password !== null && PASSWORD_FORMAT.test(password) && commandId !== null) {
      try { await deletePrivateCommand(userId, commandId); } catch { }
    }
    if (!config.verifier) {
      await sendPrivate(userId, "Отчёты GINT временно недоступны.");
      return true;
    }
    if (password === null || (explicitChatId !== null && parts.length > 3) ||
        (parts.length === 3 && subjectId === null) || !config.groups.has(chatId)) {
      await sendPrivate(userId, PASSWORD_HELP);
      return true;
    }
    if (!await authorizedAdmin(chatId, userId)) return true;
    if (!await authenticate(userId, password)) {
      await sendPrivate(userId, "Доступ к отчёту GINT не подтверждён. Проверьте пароль или повторите через 15 минут.");
      return true;
    }
    let report;
    try {
      report = await readReport(chatId, subjectId);
    } catch {
      report = "Статистика GINT временно недоступна. Данные не получены.";
    }
    if (await authorizedAdmin(chatId, userId)) await sendPrivate(userId, report);
    return true;
  }

  return { handle, observeJoins, observeContextSignals, recordAction };
}

// A malformed public GINT command still enters ordinary moderation, but a
// generated-password-shaped token must never be echoed as a violation.
function maskGroupPassword(message) {
  const ranges = [];
  const field = typeof message.text === "string" ? "text" : "caption";
  const entitiesField = field === "text" ? "entities" : "caption_entities";
  const text = message[field].replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/g,
    (token, offset) => {
      ranges.push([offset, offset + token.length]);
      return " ".repeat(token.length);
    });
  if (!ranges.length) return message;
  const entities = (Array.isArray(message[entitiesField]) ? message[entitiesField] : []).filter(entity =>
    !ranges.some(([from, to]) => entity.offset < to && entity.offset + entity.length > from));
  return { ...message, [field]: text, [entitiesField]: entities };
}

module.exports = { createGint, maskGroupPassword };
