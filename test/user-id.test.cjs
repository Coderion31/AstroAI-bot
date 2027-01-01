"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const uid = require("../lib/user-id.cjs");

let seq = 910000;
function peer(type = "private", extra = {}) {
  seq += 1;
  const user = Object.assign({ id: seq, username: "peer_" + seq, first_name: "Аня" }, extra.from || {});
  return type === "private"
    ? { chat: { id: seq, type: "private" }, from: user }
    : { chat: { id: -(seq + 700000), type: "supergroup" }, from: user };
}

function msg(p, text, extra = {}) {
  return Object.assign({ chat: p.chat, from: p.from, text, message_id: 10 }, extra);
}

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
  const cache = createCache();
  const messages = [];
  const fetches = [];
  const fetcher = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    fetches.push({ url, body });
    if (typeof options.reply === "function") return options.reply(url, opts, fetches.length);
    throw new Error("Unexpected fetch: " + url);
  };
  const ctx = {
    send: async data => { messages.push(data); return { ok: true, result: { message_id: 700 + messages.length } }; },
    getCache: () => cache,
    token: "665544:SYNTHETIC",
    botUsername: "AstroAI_1324bot",
    fetcher
  };
  return {
    cache, messages, fetches, ctx,
    run: message => uid.handle(message, ctx),
    observe: message => uid.observe(message, ctx)
  };
}

test("parseCommand: /AstroAI User ID, /id и варианты написания", () => {
  assert.deepEqual(uid.parseCommand("/AstroAI User ID @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/AstroAI User ID"), { arg: "" });
  assert.deepEqual(uid.parseCommand("/AstroAI user id @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/AstroAI userid @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/AstroAI user_id @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/AstroAI id @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/id @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/id"), { arg: "" });
  assert.deepEqual(uid.parseCommand("/id@AstroAI_1324bot @foo"), { arg: "@foo" });
  assert.deepEqual(uid.parseCommand("/AstroAI@AstroAI_1324bot User ID @foo"), { arg: "@foo" });
  assert.equal(uid.parseCommand("/AstroAI@OtherBot User ID @foo", "AstroAI_1324bot"), null);
  assert.equal(uid.parseCommand("/id@OtherBot @foo", "AstroAI_1324bot"), null);
  assert.equal(uid.parseCommand("/AstroAI Games random"), null);
  assert.equal(uid.parseCommand("/AstroAI Talk привет"), null);
  assert.equal(uid.parseCommand("/AstroAI identity hello"), null);
  assert.equal(uid.parseCommand("/idcard @foo"), null);
  assert.equal(uid.parseCommand("просто текст"), null);
});

test("без аргумента: свой профиль (ID, имя, юзернейм), без сетевых запросов", async () => {
  const f = fixture();
  const p = peer("private", { from: { id: 700777, username: "My_Profile", first_name: "Аня", last_name: "Тестова" } });
  assert.equal(await f.run(msg(p, "/AstroAI User ID")), true);
  const text = f.messages[0].text;
  assert.match(text, /Твой профиль/);
  assert.match(text, /ID:<\/b> <code>700777<\/code>/);
  assert.match(text, /Аня Тестова/);
  assert.match(text, /@My_Profile/);
  assert.equal(f.fetches.length, 0);
});

test("ответом на сообщение: показывает ID автора этого сообщения", async () => {
  const f = fixture();
  const g = peer("group");
  assert.equal(await f.run(msg(g, "/AstroAI User ID", {
    message_id: 44,
    is_topic_message: true,
    message_thread_id: 55,
    reply_to_message: { from: { id: 700888, username: "Target_User", first_name: "Пётр" }, message_id: 5 }
  })), true);
  const reply = f.messages[0];
  assert.match(reply.text, /Автор сообщения/);
  assert.match(reply.text, /<code>700888<\/code>/);
  assert.match(reply.text, /@Target_User/);
  assert.match(reply.text, /Пётр/);
  assert.deepEqual(reply.reply_parameters, { message_id: 44, allow_sending_without_reply: true });
  assert.equal(reply.message_thread_id, 55);
  assert.equal(f.fetches.length, 0);
});

test("справочник: observe запоминает username → ID, поиск по @username без учёта регистра", async () => {
  const f = fixture();
  const owner = { chat: { id: 555111, type: "private" }, from: { id: 555111, username: "Alice_Obs", first_name: "Алиса", last_name: "П" } };
  await f.observe({ chat: owner.chat, from: owner.from, text: "привет", message_id: 1 });
  assert.ok(f.cache.map.size >= 1);

  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @alice_obs")), true);
  const text = f.messages[0].text;
  assert.match(text, /ID:<\/b> <code>555111<\/code>/);
  assert.match(text, /@Alice_Obs/);
  assert.match(text, /Алиса П/);
  assert.equal(f.fetches.length, 0, "ответ из справочника, без запроса к Telegram");

  // Без ведущей @ тоже работает.
  await f.run(msg(p, "/id alice_obs"));
  assert.match(f.messages[1].text, /<code>555111<\/code>/);
  assert.equal(f.fetches.length, 0);
});

test("справочник: новые участники чата запоминаются, боты — нет", async () => {
  const f = fixture();
  await f.observe({
    chat: { id: -100500, type: "supergroup" },
    from: { id: 1, is_bot: true, username: "Some_Bot" },
    new_chat_members: [{ id: 555222, username: "Member_One", first_name: "Миша" }],
    message_id: 2
  });
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @member_one")), true);
  assert.match(f.messages[0].text, /<code>555222<\/code>/);
  assert.match(f.messages[0].text, /Миша/);
  assert.equal(f.fetches.length, 0);

  // Бота в справочник не записали — идёт запрос getChat и честный отказ.
  const f2 = fixture({ reply: async () => Response.json({ ok: false, error_code: 400, description: "Bad Request: chat not found" }) });
  await f2.observe({ chat: p.chat, from: { id: 1, is_bot: true, username: "Some_Bot" }, text: "x", message_id: 1, username: undefined });
  assert.equal(await f2.run(msg(p, "/AstroAI User ID @some_bot")), true);
  assert.equal(f2.fetches.length, 1);
  assert.match(f2.messages[0].text, /Не удалось найти ID/);
});

test("Telegram getChat: пользователь находится, результат кэшируется", async () => {
  const f = fixture({
    reply: async () => Response.json({
      ok: true,
      result: { id: 424242, type: "private", username: "Found_User", first_name: "Иван", last_name: "Иванов" }
    })
  });
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @found_user")), true);
  assert.equal(f.fetches.length, 1);
  assert.match(f.fetches[0].url, /\/getChat$/);
  assert.deepEqual(f.fetches[0].body, { chat_id: "@found_user" });
  const text = f.messages[0].text;
  assert.match(text, /ID:<\/b> <code>424242<\/code>/);
  assert.match(text, /Иван Иванов/);
  assert.match(text, /@Found_User/);
  assert.match(text, /Тип:<\/b> пользователь/);

  // Повторный запрос берётся из справочника — getChat больше не вызывается.
  assert.equal(await f.run(msg(p, "/AstroAI User ID @FOUND_USER")), true);
  assert.equal(f.fetches.length, 1);
  assert.match(f.messages[1].text, /<code>424242<\/code>/);
});

test("Telegram getChat: канал/группа — возвращает ID, название, тип и юзернейм (HTML экранируется)", async () => {
  const f = fixture({
    reply: async () => Response.json({
      ok: true,
      result: { id: -1001234567890, type: "channel", title: "Новости <test> & Co", username: "news_channel" }
    })
  });
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @news_channel")), true);
  const text = f.messages[0].text;
  assert.match(text, /<code>-1001234567890<\/code>/);
  assert.match(text, /Название:<\/b> Новости &lt;test&gt; &amp; Co/);
  assert.match(text, /Тип:<\/b> канал/);
  assert.match(text, /@news_channel/);
  assert.ok(!text.includes("<test>"));

  // Каналы не кэшируются как пользователи — повторный getChat допустим.
  await f.run(msg(p, "/AstroAI User ID @news_channel"));
  assert.equal(f.fetches.length, 2);
});

test("не найдено: честная подсказка, без утечки описания ошибки Telegram", async () => {
  for (const reply of [
    async () => Response.json({ ok: false, error_code: 400, description: "Bad Request: chat not found" }),
    async () => { throw new Error("network PRIVATE_TEST"); }
  ]) {
    const f = fixture({ reply });
    const p = peer();
    assert.equal(await f.run(msg(p, "/AstroAI User ID @nobody_known_77")), true);
    assert.equal(f.fetches.length, 1);
    const text = f.messages[0].text;
    assert.match(text, /Не удалось найти ID для @nobody_known_77/);
    assert.match(text, /\/AstroAI User ID/);
    assert.match(text, /ответь этой командой на сообщение/);
    assert.ok(!text.includes("Bad Request"));
    assert.ok(!text.includes("PRIVATE_TEST"));
  }
});

test("валидация ввода: неверный ник и лишние слова не уходят в сеть", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @ab")), true);
  assert.match(f.messages[0].text, /Неверный юзернейм/);
  await f.run(msg(p, "/AstroAI User ID @bad-name"));
  assert.match(f.messages[1].text, /Неверный юзернейм/);
  await f.run(msg(p, "/AstroAI User ID @first @second"));
  assert.match(f.messages[2].text, /Укажи один юзернейм или ID/);
  assert.equal(f.fetches.length, 0);
});

test("числовой ID: getChat по ID, при ошибке — просто показывает ID", async () => {
  const ok = fixture({
    reply: async () => Response.json({ ok: true, result: { id: 123456789, type: "private", username: "num_user", first_name: "Нумер" } })
  });
  const p = peer();
  assert.equal(await ok.run(msg(p, "/AstroAI User ID 123456789")), true);
  assert.deepEqual(ok.fetches[0].body, { chat_id: "123456789" });
  assert.match(ok.messages[0].text, /<code>123456789<\/code>/);
  assert.match(ok.messages[0].text, /Нумер/);

  const err = fixture({ reply: async () => Response.json({ ok: false, error_code: 400, description: "Bad Request" }) });
  assert.equal(await err.run(msg(p, "/AstroAI User ID 987654321")), true);
  assert.match(err.messages[0].text, /ID:<\/b> <code>987654321<\/code>/);
});

test("пересланные и анонимные сообщения команду не выполняют", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI User ID @someone", { forward_origin: { type: "user" } })), true);
  assert.equal(await f.run(msg(p, "/AstroAI User ID @someone", { sender_chat: { id: -100 } })), true);
  assert.equal(f.messages.length, 0);
  assert.equal(f.fetches.length, 0);
});

test("реальный webhook: /AstroAI User ID находит ID пользователя, которого видел бот (через /start)", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "665544:synthetic-userid",
    BOT_WEBHOOK_SECRET: "userid-webhook-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const k of Object.keys(settings)) old[k] = process.env[k];
  for (const [k, v] of Object.entries(settings)) process.env[k] = v;
  const telegramCalls = [];
  let externalCalls = 0;
  globalThis.fetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ url, body });
      if (url.endsWith("/getChat")) {
        return Response.json({ ok: false, error_code: 400, description: "Bad Request: chat not found" });
      }
      return Response.json({ ok: true, result: { message_id: 800 + telegramCalls.length } });
    }
    externalCalls += 1;
    throw new Error("Unexpected external call: " + url);
  };
  async function run(message) {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "userid-webhook-secret" },
      body: { update_id: 1, message }
    };
    const res = { status(code) { status = code; return this; }, json(value) { return value; }, send(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  const targetId = 858585;
  const requesterId = 858586;
  try {
    // Пользователь написал боту /start → бот его увидел и запомнил username → ID.
    await run({
      message_id: 1, text: "/start",
      chat: { id: targetId, type: "private" },
      from: { id: targetId, username: "target_user", first_name: "Цель" }
    });
    const afterStart = telegramCalls.length;
    assert.ok(afterStart >= 1);

    await run({
      message_id: 2, text: "/AstroAI User ID @target_user",
      chat: { id: requesterId, type: "private" },
      from: { id: requesterId, first_name: "Спрашивающий" }
    });
    const reply = telegramCalls.slice(afterStart).find(c => c.url.endsWith("/sendMessage"));
    assert.ok(reply, "отправлен ответ");
    assert.equal(reply.body.chat_id, requesterId);
    assert.match(reply.body.text, /<code>858585<\/code>/);
    assert.match(reply.body.text, /@target_user/);
    assert.ok(!telegramCalls.slice(afterStart).some(c => c.url.endsWith("/getChat")), "нашлось в справочнике без getChat");

    // Неизвестный ник: пробуем getChat и честно отвечаем, что не нашли.
    const beforeUnknown = telegramCalls.length;
    await run({
      message_id: 3, text: "/AstroAI User ID @unknown_person_77",
      chat: { id: requesterId, type: "private" },
      from: { id: requesterId, first_name: "Спрашивающий" }
    });
    const tail = telegramCalls.slice(beforeUnknown);
    assert.ok(tail.some(c => c.url.endsWith("/getChat") && c.body.chat_id === "@unknown_person_77"));
    const unknownReply = tail.find(c => c.url.endsWith("/sendMessage"));
    assert.match(unknownReply.body.text, /Не удалось найти ID для @unknown_person_77/);
    assert.equal(externalCalls, 0, "никаких запросов кроме Telegram API");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
