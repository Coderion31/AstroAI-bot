"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const gos = require("../lib/gosrasstrel.cjs");

let seq = 410000;

function createCache() {
  const map = new Map();
  return {
    map,
    async get(key) {
      const rec = map.get(key);
      if (!rec) return undefined;
      if (rec.exp && rec.exp <= Date.now()) { map.delete(key); return undefined; }
      return rec.value;
    },
    async set(key, value, options) {
      map.set(key, { value, exp: options && options.ttl ? Date.now() + options.ttl * 1000 : 0 });
    },
    async delete(key) { map.delete(key); }
  };
}

function fixture(options = {}) {
  seq += 1;
  const cache = createCache();
  const sent = [];
  const photos = [];
  const renders = [];
  const tasks = [];
  let messageId = 5000;
  const nextId = () => ++messageId;
  const ctx = {
    token: options.token || "123456:TEST",
    botUsername: "AstroAI_1324bot",
    getCache: () => cache,
    send: async data => { sent.push(data); return { ok: true, result: { message_id: nextId() } }; },
    renderTicket: async input => {
      renders.push(input);
      if (typeof options.render === "function") return options.render(input);
      return {
        buffer: Buffer.from("fake-png-buffer"),
        filename: "gosrasstrel-Х-0001.png",
        number: "Х-0001",
        window: 7,
        reason: input.reason,
        date: input.day + " января 2027",
        time: input.time
      };
    },
    sendPhoto: async data => { photos.push(data); return { ok: true, result: { message_id: nextId() } }; }
  };
  if (options.defer) {
    ctx.waitUntil = promise => { tasks.push(promise); };
  }
  let user = { id: seq, first_name: "Тест" };
  const message = (text, extra = {}) => {
    const id = extra.message_id || nextId();
    return { chat: { id: seq, type: "private" }, from: user, message_id: id, text, ...extra };
  };
  return {
    cache, sent, photos, renders, tasks, ctx,
    chatId: seq,
    message,
    setUser: u => { user = u; },
    run: msg => gos.handle(msg, ctx),
    lastId: () => messageId
  };
}

test("parseCommand: /AstroAI Запись на Госрасстрел и суффикс бота", () => {
  assert.deepEqual(gos.parseCommand("/AstroAI Запись на Госрасстрел"), { action: "start" });
  assert.deepEqual(gos.parseCommand("/astroai запись на гос расстрел"), { action: "start" });
  assert.deepEqual(gos.parseCommand("/AstroAI@AstroAI_1324bot Запись на Госрасстрел", "AstroAI_1324bot"), { action: "start" });
  assert.equal(gos.parseCommand("/AstroAI@OtherBot Запись на Госрасстрел", "AstroAI_1324bot"), null);
  assert.equal(gos.parseCommand("/AstroAI Запись на Госрасстрел сегодня"), null);
  assert.equal(gos.parseCommand("/AstroAI Talk привет"), null);
  assert.equal(gos.REASONS.length, 14);
  assert.deepEqual([...gos.TIMES], ["00:01", "06:07", "09:00", "13:37", "23:59"]);
});

test("полный сценарий в личке без фото: имя → причина → дата → время → талон", async () => {
  const f = fixture();
  assert.equal(await f.run(f.message("/AstroAI Запись на Госрасстрел", { message_id: 1 })), true);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /Запись на Госрасстрел/);
  assert.match(f.sent[0].text, /Шаг 1 из 5/);
  assert.doesNotMatch(f.sent[0].text, /шуточн|сатирич|государственн|gosrasstrel-test/i);
  assert.deepEqual(f.sent[0].reply_markup, { force_reply: true, selective: true, input_field_placeholder: "Имя или ник" });
  assert.deepEqual(f.sent[0].reply_parameters, { message_id: 1, allow_sending_without_reply: true });

  await f.run(f.message("Иван Иванов"));
  assert.match(f.sent[1].text, /Шаг 2 из 5/);
  assert.match(f.sent[1].text, /1\. Отключили мобильный интернет/);
  assert.match(f.sent[1].text, /14\. Возьми телефон, детка/);

  await f.run(f.message("2"));
  assert.match(f.sent[2].text, /Шаг 3 из 5/);
  assert.match(f.sent[2].text, /от 1 до 31/);

  await f.run(f.message("15"));
  assert.match(f.sent[3].text, /Шаг 4 из 5/);
  assert.match(f.sent[3].text, /13:37/);

  await f.run(f.message("4"));
  assert.match(f.sent[4].text, /Шаг 5 из 5/);
  assert.match(f.sent[4].text, /без фото/);

  assert.equal(await f.run(f.message("без фото")), true);
  assert.equal(f.renders.length, 1);
  assert.deepEqual(f.renders[0], {
    name: "Иван Иванов",
    reason: gos.REASONS[1],
    day: 15,
    time: "13:37",
    photo: null
  });
  assert.equal(f.photos.length, 1);
  assert.equal(f.photos[0].photo.toString(), "fake-png-buffer");
  assert.equal(f.photos[0].chatId, f.chatId);
  assert.match(f.photos[0].caption, /Ваш талон готов!/);
  assert.match(f.photos[0].caption, /Иван Иванов/);
  assert.match(f.photos[0].caption, /Х-0001/);
  assert.match(f.photos[0].caption, /Пришла квитанция за ЖКХ/);
  assert.match(f.photos[0].caption, /15 января 2027, 13:37 МСК/);
  assert.doesNotMatch(f.photos[0].caption, /шуточн|сатирич|государственн|gosrasstrel-test/i);
  assert.equal(f.cache.map.size, 0, "после получения талона сессия удалена");
});

test("валидация ответов и отмена: длинное имя, неверная причина, «отмена»", async () => {
  const f = fixture();
  await f.run(f.message("/AstroAI Запись на Госрасстрел"));
  await f.run(f.message("а".repeat(29)));
  assert.match(f.sent.at(-1).text, /не длиннее 28/);
  await f.run(f.message("Иван"));
  await f.run(f.message("99"));
  assert.match(f.sent.at(-1).text, /Такой причины нет/);
  await f.run(f.message("1"));
  await f.run(f.message("32"));
  assert.match(f.sent.at(-1).text, /Нужно число от 1 до 31/);
  await f.run(f.message("1"));
  await f.run(f.message("99:99"));
  assert.match(f.sent.at(-1).text, /Нет такого времени/);
  await f.run(f.message("1"));
  assert.match(f.sent.at(-1).text, /Шаг 5 из 5/);
  await f.run(f.message("отмена"));
  assert.equal(f.sent.at(-1).text, "Запись отменена.");
  assert.equal(f.cache.map.size, 0);
  assert.equal(await f.run(f.message("просто текст")), false);
});

test("в группе продолжение принимается только реплаем на вопрос бота", async () => {
  const f = fixture();
  const chat = { id: -100777666, type: "supergroup" };
  const user = { id: 555, first_name: "Иван" };
  const groupMsg = (text, extra = {}) => ({
    chat, from: user, message_id: extra.message_id || f.lastId() + 1, text, ...extra
  });
  await f.run(groupMsg("/AstroAI Запись на Госрасстрел"));
  const promptId = f.lastId();
  const before = f.sent.length;

  assert.equal(await f.run(groupMsg("Иван", { message_id: 100 })), false, "без реплая не отвечаем");
  assert.equal(f.sent.length, before);

  assert.equal(await f.run(groupMsg("Иван", {
    message_id: 101,
    reply_to_message: { message_id: promptId, from: { id: 123456, is_bot: true } }
  })), true);
  assert.equal(f.sent.length, before + 1);
  assert.match(f.sent.at(-1).text, /Шаг 2 из 5/);
});

test("фото: скачивается из Telegram, передаётся в рендер, sendPhoto уходит multipart-запросом", async () => {
  const f = fixture();
  f.ctx.sendPhoto = undefined;
  const originalFetch = globalThis.fetch;
  let sendPhotoBody = null;
  globalThis.fetch = async (url, opts = {}) => {
    if (url.endsWith("/getFile")) return Response.json({ ok: true, result: { file_path: "photos/file_1.jpg" } });
    if (url.includes("/file/bot123456:TEST/photos/file_1.jpg")) return new Response(Buffer.from("jpeg-bytes"));
    if (url.endsWith("/sendPhoto")) {
      sendPhotoBody = opts.body;
      return Response.json({ ok: true, result: { message_id: 999 } });
    }
    throw new Error("Unexpected fetch: " + url);
  };
  try {
    await f.run(f.message("/AstroAI Запись на Госрасстрел", { message_id: 1 }));
    await f.run(f.message("Иван", { message_id: 2 }));
    await f.run(f.message("1", { message_id: 3 }));
    await f.run(f.message("1", { message_id: 4 }));
    await f.run(f.message("1", { message_id: 5 }));
    await f.run({
      chat: { id: f.chatId, type: "private" },
      from: { id: f.chatId, first_name: "Тест" },
      message_id: 6,
      photo: [
        { file_id: "small", file_size: 100, width: 90, height: 120 },
        { file_id: "big", file_size: 1000, width: 600, height: 800 }
      ]
    });
    assert.equal(f.renders.length, 1);
    assert.equal(f.renders[0].photo.buffer.toString(), "jpeg-bytes");
    assert.equal(f.renders[0].photo.mimeType, "image/jpeg");
    assert.ok(sendPhotoBody && typeof sendPhotoBody.get === "function");
    assert.equal(sendPhotoBody.get("chat_id"), String(f.chatId));
    assert.equal(sendPhotoBody.get("parse_mode"), "HTML");
    assert.match(sendPhotoBody.get("caption"), /Иван/);
    assert.equal(sendPhotoBody.get("reply_parameters"), JSON.stringify({ message_id: 6, allow_sending_without_reply: true }));
    assert.equal(f.cache.map.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("неподдерживаемый формат фото или ошибка рендера — вежливый отказ и можно повторить", async () => {
  const f = fixture({ render: async () => { throw Object.assign(new Error("PHOTO_INVALID"), { code: "PHOTO_INVALID" }); } });
  await f.run(f.message("/AstroAI Запись на Госрасстрел", { message_id: 1 }));
  await f.run(f.message("Иван", { message_id: 2 }));
  await f.run(f.message("1", { message_id: 3 }));
  await f.run(f.message("1", { message_id: 4 }));
  await f.run(f.message("1", { message_id: 5 }));
  await f.run(f.message("без фото", { message_id: 6 }));
  assert.match(f.sent.at(-1).text, /Не получилось открыть фото/);
  assert.equal(f.photos.length, 0);
  assert.equal(f.cache.map.size, 1, "сессия сохранена для повторной попытки");

  const g = fixture();
  await g.run(g.message("/AstroAI Запись на Госрасстрел", { message_id: 1 }));
  await g.run(g.message("Иван", { message_id: 2 }));
  await g.run(g.message("1", { message_id: 3 }));
  await g.run(g.message("1", { message_id: 4 }));
  await g.run(g.message("1", { message_id: 5 }));
  await g.run(g.message("файл", { message_id: 6 }));
  assert.match(g.sent.at(-1).text, /Пришли фото/);
});

test("ожидание waitUntil: сначала «Оформляю талон», потом фото", async () => {
  const f = fixture({ defer: true });
  await f.run(f.message("/AstroAI Запись на Госрасстрел", { message_id: 1 }));
  await f.run(f.message("Иван", { message_id: 2 }));
  await f.run(f.message("1", { message_id: 3 }));
  await f.run(f.message("1", { message_id: 4 }));
  await f.run(f.message("1", { message_id: 5 }));
  assert.equal(await f.run(f.message("без фото", { message_id: 6 })), true);
  assert.match(f.sent.at(-1).text, /Оформляю талон/);
  assert.equal(f.tasks.length, 1);
  await f.tasks[0];
  assert.equal(f.photos.length, 1);
});

test("реальный webhook: команда запускает запись в личке", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "778899:synthetic-gos",
    BOT_WEBHOOK_SECRET: "gos-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const [key, value] of Object.entries(settings)) { old[key] = process.env[key]; process.env[key] = value; }
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.endsWith("/sendMessage")) return Response.json({ ok: true, result: { message_id: 700 } });
    throw new Error("Unexpected fetch: " + url);
  };
  try {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "gos-secret" },
      body: { update_id: 1, message: { message_id: 1, text: "/AstroAI Запись на Госрасстрел", chat: { id: 880001, type: "private" }, from: { id: 880001, first_name: "Тест" } } }
    };
    const res = { status(code) { status = code; return this; }, json(v) { return v; }, send(v) { return v; } };
    await handler(req, res);
    assert.equal(status, 200);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith("/sendMessage"));
    assert.match(calls[0].body.text, /Шаг 1 из 5/);
    assert.match(calls[0].body.text, /Запись на Госрасстрел/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
