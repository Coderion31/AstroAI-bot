"use strict";

// /AstroAI Запись на Госрасстрел — шуточная пошаговая запись и талон с сайта
// https://gosrasstrel-test.web.app/. Ничего не сохраняем постоянно: только
// временная сессия диалога в кэше до получения талона.

const { isAnonymousGroupAdmin } = require("./anonymous-admin.cjs");

const SITE_URL = "https://gosrasstrel-test.web.app/";
const REASONS = Object.freeze([
  "Отключили мобильный интернет",
  "Пришла квитанция за ЖКХ",
  "Посмотрел на ключевую ставку",
  "Сказали «сикс-севен» в маршрутке",
  "Мессенджер установился сам",
  "Верните 2016",
  "Можно. А зачем?",
  "Цены на икру к Новому году",
  "Я только спросить",
  "Какая-то бурмалда",
  "Лизнул лёд на Байкале",
  "Застрял в бэкрумс",
  "Вот такие дела, собачка",
  "Возьми телефон, детка"
]);
const TIMES = Object.freeze(["00:01", "06:07", "09:00", "13:37", "23:59"]);
const MAX_NAME = 28;
const SESSION_TTL = 900;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const MEMORY_LIMIT = 300;
const memoryStore = new Map();

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function botIdFromToken(token) {
  return String(token || "").split(":")[0];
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

function parseCommand(text, botUsername = "AstroAI_1324bot") {
  const input = String(text || "").trim();
  const m = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+запись\s+на\s+гос\s*расстрел\s*$/i);
  if (!m) return null;
  if (m[1] && botUsername && m[1].toLowerCase() !== String(botUsername).toLowerCase()) return null;
  return { action: "start" };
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
  return "gosrasstrel:" + chatId + ":" + thread + ":" + message.from.id;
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

function reasonsText() {
  return REASONS.map((reason, index) => (index + 1) + ". " + escapeHtml(reason)).join("\n");
}

function timesText() {
  return TIMES.map((time, index) => (index + 1) + ". " + time).join("\n");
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
  if (message.chat && message.chat.type === "private") return true;
  const reply = message.reply_to_message;
  if (!reply) return false;
  if (session.promptId && reply.message_id === session.promptId) return true;
  if (!session.promptId) {
    const botId = botIdFromToken(token);
    return Boolean(botId) && String(reply.from && reply.from.id) === botId;
  }
  return false;
}

function parseReason(text) {
  const input = String(text || "").trim();
  const number = input.match(/^(\d{1,2})\.?$/);
  if (number) {
    const index = Number(number[1]) - 1;
    if (index >= 0 && index < REASONS.length) return index;
  }
  const lower = input.toLowerCase();
  return REASONS.findIndex(reason => reason.toLowerCase() === lower);
}

function parseDay(text) {
  const m = String(text || "").trim().match(/^(\d{1,2})(?:\s+января(?:\s+2027)?)?$/i);
  if (!m) return null;
  const day = Number(m[1]);
  return Number.isSafeInteger(day) && day >= 1 && day <= 31 ? day : null;
}

function parseTime(text) {
  const input = String(text || "").trim();
  const number = input.match(/^(\d)$/);
  if (number) {
    const index = Number(number[1]) - 1;
    if (index >= 0 && index < TIMES.length) return TIMES[index];
  }
  const normalized = input.replace(".", ":").replace(/\s*мск$/i, "").trim();
  return TIMES.includes(normalized) ? normalized : null;
}

async function fetchTelegramPhoto(message, token) {
  let fileId = "";
  let mimeType = "image/jpeg";
  let filename = "photo.jpg";
  if (Array.isArray(message.photo) && message.photo.length) {
    const best = message.photo[message.photo.length - 1];
    if (best && Number(best.file_size) > PHOTO_MAX_BYTES) throw Object.assign(new Error("PHOTO_SIZE"), { code: "PHOTO_SIZE" });
    fileId = best && best.file_id || "";
  } else if (message.document && message.document.file_id) {
    const doc = message.document;
    if (doc.file_size && Number(doc.file_size) > PHOTO_MAX_BYTES) throw Object.assign(new Error("PHOTO_SIZE"), { code: "PHOTO_SIZE" });
    mimeType = String(doc.mime_type || "").toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mimeType)) throw Object.assign(new Error("PHOTO_TYPE"), { code: "PHOTO_TYPE" });
    if (mimeType === "image/jpg") mimeType = "image/jpeg";
    filename = String(doc.file_name || "photo.jpg").slice(0, 80);
    fileId = doc.file_id;
  }
  if (!fileId) return null;
  if (!token) throw Object.assign(new Error("PHOTO_FETCH"), { code: "PHOTO_FETCH" });
  const infoResponse = await fetch("https://api.telegram.org/bot" + token + "/getFile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_id: fileId }),
    signal: AbortSignal.timeout(15000)
  });
  const info = await infoResponse.json().catch(() => null);
  const filePath = info && info.ok && info.result && info.result.file_path;
  if (!filePath) throw Object.assign(new Error("PHOTO_FETCH"), { code: "PHOTO_FETCH" });
  const fileResponse = await fetch("https://api.telegram.org/file/bot" + token + "/" + String(filePath).split("/").map(encodeURIComponent).join("/"), {
    signal: AbortSignal.timeout(30000)
  });
  if (!fileResponse.ok) throw Object.assign(new Error("PHOTO_FETCH"), { code: "PHOTO_FETCH" });
  const arrayBuffer = await fileResponse.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (!buffer.length) throw Object.assign(new Error("PHOTO_INVALID"), { code: "PHOTO_INVALID" });
  if (buffer.length > PHOTO_MAX_BYTES) throw Object.assign(new Error("PHOTO_SIZE"), { code: "PHOTO_SIZE" });
  return { buffer, mimeType, filename };
}

async function sendTicketPhoto(message, ctx, ticket, caption) {
  if (typeof ctx.sendPhoto === "function") {
    return ctx.sendPhoto({
      chatId: message.chat.id,
      photo: ticket.buffer,
      filename: ticket.filename,
      caption,
      message
    });
  }
  if (!ctx.token) return { ok: false };
  const form = new FormData();
  form.set("chat_id", String(message.chat.id));
  form.set("photo", new Blob([ticket.buffer], { type: "image/png" }), ticket.filename || "gosrasstrel-ticket.png");
  form.set("caption", String(caption || "").slice(0, 1024));
  form.set("parse_mode", "HTML");
  if (message.is_topic_message && Number.isSafeInteger(message.message_thread_id) && message.message_thread_id > 0) {
    form.set("message_thread_id", String(message.message_thread_id));
  }
  if (Number.isSafeInteger(message.message_id) && message.message_id > 0) {
    form.set("reply_parameters", JSON.stringify({ message_id: message.message_id, allow_sending_without_reply: true }));
  }
  try {
    const response = await fetch("https://api.telegram.org/bot" + ctx.token + "/sendPhoto", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60000)
    });
    return await response.json().catch(() => null) || { ok: false };
  } catch {
    return { ok: false };
  }
}

function ticketCaption(session, ticket) {
  const day = ticket && ticket.date ? ticket.date : session.day + " января 2027";
  const time = ticket && ticket.time ? ticket.time : session.time;
  const number = ticket && ticket.number ? ticket.number : "—";
  return (
    "🎟️ <b>Ваш шуточный талон готов!</b>\n" +
    "Заявитель: <b>" + escapeHtml(session.name) + "</b>\n" +
    "Номер: <code>" + escapeHtml(number) + "</code>\n" +
    "Окно: <code>" + escapeHtml(ticket && ticket.window ? ticket.window : "—") + "</code>\n" +
    "Причина: " + escapeHtml(session.reason) + "\n" +
    "Дата и время: " + escapeHtml(day + ", " + time + " МСК") + "\n\n" +
    "<i>Сатирический талон с gosrasstrel-test.web.app. Не является государственным сервисом.</i>"
  );
}

function photoErrorText(error) {
  const code = error && error.code;
  if (code === "PHOTO_SIZE") return "Фото слишком большое (максимум 5 МБ). Пришли поменьше или напиши «без фото».";
  if (code === "PHOTO_TYPE") return "Этот формат не поддерживается. Пришли JPG, PNG или WebP — или напиши «без фото».";
  if (code === "PHOTO_FETCH") return "Не удалось скачать фото из Telegram. Попробуй ещё раз или напиши «без фото».";
  return "Не получилось открыть фото. Пришли другое (JPG, PNG или WebP) или напиши «без фото».";
}

async function finishSignup(message, ctx, cache, key, session, photo) {
  await storeDelete(cache, key);
  const renderTicket = typeof ctx.renderTicket === "function"
    ? ctx.renderTicket
    : require("./gosrasstrel-render.cjs").renderTicket;
  const baseReply = replyFields(message);

  const work = async () => {
    try {
      const ticket = await renderTicket({
        name: session.name,
        reason: session.reason,
        day: session.day,
        time: session.time,
        photo
      });
      const sent = await sendTicketPhoto(message, ctx, ticket, ticketCaption(session, ticket));
      if (!sent || !sent.ok) {
        await ctx.send(Object.assign({}, baseReply, {
          text: "⚠️ Талон готов, но Telegram не принял фото. Попробуй ещё раз чуть позже или скачай его на " + SITE_URL
        })).catch(() => null);
      }
    } catch (error) {
      if (error && (error.code === "PHOTO_INVALID" || error.code === "PHOTO_TYPE" || error.code === "PHOTO_SIZE")) {
        const prompt = await ctx.send(Object.assign(forceReplyFields(message, "без фото"), {
          text: "⚠️ " + photoErrorText(error)
        })).catch(() => null);
        session.step = "photo";
        session.promptId = prompt && prompt.ok && prompt.result && Number.isSafeInteger(prompt.result.message_id)
          ? prompt.result.message_id : null;
        await storeSet(cache, key, session, SESSION_TTL);
        return;
      }
      await ctx.send(Object.assign({}, baseReply, {
        text: "⚠️ Не получилось получить талон с сайта. Попробуй ещё раз чуть позже или открой " + SITE_URL
      })).catch(() => null);
    }
  };

  if (typeof ctx.waitUntil === "function") {
    const task = work().catch(error => console.warn("gosrasstrel: ошибка оформления", error && error.message || error));
    await ctx.send(Object.assign({}, baseReply, { text: "⏳ Оформляю талон на сайте…" })).catch(() => null);
    ctx.waitUntil(task);
  } else {
    await work();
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
    const session = {
      chatId: message.chat.id,
      thread: message.is_topic_message && message.is_topic_message ? message.message_thread_id : 0,
      userId: message.from.id,
      step: "name",
      name: "",
      reasonIndex: null,
      reason: "",
      day: null,
      time: "",
      promptId: null,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    return sendPrompt(
      message,
      ctx,
      cache,
      key,
      session,
      "🎟️ <b>Запись на Госрасстрел</b>\n\n" +
        "Это шуточный сатирический талон с сайта gosrasstrel-test.web.app — не государственный сервис.\n\n" +
        "Шаг 1 из 5. Как тебя записать? Напиши имя или ник (до 28 символов).",
      "Имя или ник"
    );
  }

  const session = await storeGet(cache, key);
  if (!session || typeof session !== "object" || !session.step) return false;

  if (text.startsWith("/")) {
    await storeDelete(cache, key);
    return false;
  }
  if (!genuineRequester(message)) return false;
  if (!addressedToPrompt(message, session, ctx.token)) return false;

  if (/^(отмена|cancel)$/i.test(text)) {
    await storeDelete(cache, key);
    await ctx.send(Object.assign(replyFields(message), { text: "Запись отменена." })).catch(() => null);
    return true;
  }

  if (session.step === "name") {
    const name = text.replace(/\s+/g, " ").trim();
    if (!name) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Напиши имя текстом (до 28 символов).", "Имя или ник");
    }
    if (name.length > MAX_NAME) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Имя должно быть не длиннее 28 символов. Шаг 1 из 5. Как тебя записать?", "Имя или ник");
    }
    session.name = name;
    session.step = "reason";
    return sendPrompt(message, ctx, cache, key, session,
      "Шаг 2 из 5. Выбери причину обращения — напиши номер:\n\n" + reasonsText(),
      "Номер причины");
  }

  if (session.step === "reason") {
    const index = parseReason(text);
    if (index < 0) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Такой причины нет. Напиши номер от 1 до " + REASONS.length + ":\n\n" + reasonsText(),
        "Номер причины");
    }
    session.reasonIndex = index;
    session.reason = REASONS[index];
    session.step = "day";
    return sendPrompt(message, ctx, cache, key, session,
      "Шаг 3 из 5. Выбери дату приёма — число от 1 до 31 (январь 2027).\nНапример: <code>15</code>",
      "Число от 1 до 31");
  }

  if (session.step === "day") {
    const day = parseDay(text);
    if (!day) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Нужно число от 1 до 31. Шаг 3 из 5. Выбери дату приёма:", "Число от 1 до 31");
    }
    session.day = day;
    session.step = "time";
    return sendPrompt(message, ctx, cache, key, session,
      "Шаг 4 из 5. Выбери время (МСК) — напиши номер или время:\n\n" + timesText(),
      "Время");
  }

  if (session.step === "time") {
    const time = parseTime(text);
    if (!time) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Нет такого времени. Напиши номер от 1 до " + TIMES.length + " или время из списка:\n\n" + timesText(),
        "Время");
    }
    session.time = time;
    session.step = "photo";
    return sendPrompt(message, ctx, cache, key, session,
      "Шаг 5 из 5. Пришли фото 3×4 для талона (JPG, PNG или WebP, до 5 МБ) или напиши «без фото».",
      "без фото");
  }

  if (session.step === "photo") {
    const skip = text && /^(без фото|без|пропустить|skip|-)$/i.test(text);
    if (skip) return finishSignup(message, ctx, cache, key, session, null);
    const hasPhoto = (Array.isArray(message.photo) && message.photo.length) ||
      (message.document && String(message.document.mime_type || "").startsWith("image/"));
    if (!hasPhoto) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ Пришли фото (JPG, PNG или WebP) или напиши «без фото».",
        "без фото");
    }
    try {
      const photo = await fetchTelegramPhoto(message, ctx.token);
      if (!photo) {
        return sendPrompt(message, ctx, cache, key, session,
          "⚠️ Не удалось получить фото. Пришли другое или напиши «без фото».",
          "без фото");
      }
      return finishSignup(message, ctx, cache, key, session, photo);
    } catch (error) {
      return sendPrompt(message, ctx, cache, key, session,
        "⚠️ " + photoErrorText(error),
        "без фото");
    }
  }

  await storeDelete(cache, key);
  return false;
}

module.exports = {
  handle,
  parseCommand,
  REASONS,
  TIMES,
  SITE_URL,
  MAX_NAME,
  SESSION_TTL
};
