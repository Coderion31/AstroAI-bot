"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const punish = require("../lib/admin-punish.cjs");

let seq = 610000;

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
  const chatId = -100000000 - seq;
  const cache = createCache();
  const userCache = createCache();
  const sent = [];
  const actions = [];
  const pardonActions = [];
  const admins = new Set(["222"]);
  let messageId = 9000;
  let adminCheck = options.adminCheck || (async (cid, uid) => admins.has(String(uid)));
  const ctx = {
    token: options.token || "123456:TEST",
    botUsername: "AstroAI_1324bot",
    getCache: () => cache,
    getUserIdCache: () => userCache,
    isChatAdmin: (cid, uid) => adminCheck(cid, uid),
    restrict: async (cid, uid, until) => {
      actions.push({ type: "mute", chatId: cid, userId: uid, until });
      if (typeof options.action === "function") return options.action("mute");
      return Response.json({ ok: true, result: true });
    },
    ban: async (cid, uid, until) => {
      actions.push({ type: "ban", chatId: cid, userId: uid, until });
      if (typeof options.action === "function") return options.action("ban");
      return Response.json({ ok: true, result: true });
    },
    unmute: async (cid, uid) => {
      pardonActions.push({ type: "unmute", chatId: cid, userId: uid });
      return Response.json({ ok: true, result: true });
    },
    unban: async (cid, uid) => {
      pardonActions.push({ type: "unban", chatId: cid, userId: uid });
      return Response.json({ ok: true, result: true });
    },
    resetWarnings: async (cid, uid) => {
      pardonActions.push({ type: "resetWarnings", chatId: cid, userId: uid });
      return options.resetWarnings === undefined ? true : options.resetWarnings;
    },
    send: async data => { sent.push(data); return { ok: true, result: { message_id: ++messageId } }; }
  };
  const chat = { id: chatId, type: options.chatType || "supergroup" };
  const admin = { id: 222, first_name: "Админ", username: "admin_user" };
  const target = { id: 555, first_name: "Нарушитель", last_name: "Петров", username: "bad_user" };
  const nextId = () => ++messageId;
  const groupMessage = (text, extra = {}) => ({
    chat, from: admin, message_id: extra.message_id || nextId(), text, ...extra
  });
  const reply = (text, extra = {}) => groupMessage(text, {
    reply_to_message: { message_id: messageId, from: { id: 123456, is_bot: true, first_name: "AstroAI" } },
    ...extra
  });
  const startReply = (targetMsgId = 42) => groupMessage("/AstroAI admin ban", {
    reply_to_message: { message_id: targetMsgId, from: target, text: "спам" }
  });
  return {
    chatId, cache, userCache, sent, actions, pardonActions, admins, ctx, admin, target, chat,
    groupMessage, reply, startReply,
    lastId: () => messageId,
    run: msg => punish.handle(msg, ctx)
  };
}

test("parseCommand: admin ban/mute/punish, суффикс бота и аргументы", () => {
  assert.deepEqual(punish.parseCommand("/AstroAI admin ban"), { action: "start", command: "ban", arg: "" });
  assert.deepEqual(punish.parseCommand("/astroai admin BAN 12345"), { action: "start", command: "ban", arg: "12345" });
  assert.deepEqual(punish.parseCommand("/AstroAI admin mute @bad_user"), { action: "start", command: "mute", arg: "@bad_user" });
  assert.deepEqual(punish.parseCommand("/AstroAI admin punish 555"), { action: "start", command: "punish", arg: "555" });
  assert.deepEqual(punish.parseCommand("/AstroAI@AstroAI_1324bot admin ban 555", "AstroAI_1324bot"), { action: "start", command: "ban", arg: "555" });
  assert.equal(punish.parseCommand("/AstroAI@OtherBot admin ban 555", "AstroAI_1324bot"), null);
  assert.equal(punish.parseCommand("/AstroAI admin unban 555"), null);
  assert.equal(punish.parseCommand("/AstroAI admin list"), null);
});

test("parseDuration/formatDuration: минуты, часы, дни, недели и границы", () => {
  assert.equal(punish.parseDuration("30м"), 30 * 60);
  assert.equal(punish.parseDuration("30 минут"), 30 * 60);
  assert.equal(punish.parseDuration("2ч"), 2 * 3600);
  assert.equal(punish.parseDuration("12 часов"), 12 * 3600);
  assert.equal(punish.parseDuration("5д"), 5 * 86400);
  assert.equal(punish.parseDuration("5 дней"), 5 * 86400);
  assert.equal(punish.parseDuration("2 недели"), 14 * 86400);
  assert.equal(punish.parseDuration("59с"), null);
  assert.equal(punish.parseDuration("367д"), null);
  assert.equal(punish.parseDuration("0д"), null);
  assert.equal(punish.parseDuration("abc"), null);
  assert.equal(punish.formatDuration(2 * 3600), "2 часа");
  assert.equal(punish.formatDuration(12 * 3600), "12 часов");
  assert.equal(punish.formatDuration(86400), "1 день");
  assert.equal(punish.formatDuration(5 * 86400), "5 дней");
  assert.equal(punish.formatDuration(30 * 60), "30 минут");
});

test("реплай: админ выбирает бан на 1 день, указывает причину — участник забанен и уведомлён", async () => {
  const f = fixture();
  const before = Math.floor(Date.now() / 1000);
  assert.equal(await f.run(f.startReply(77)), true);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /Ручное наказание/);
  assert.match(f.sent[0].text, /Нарушитель Петров/);
  assert.match(f.sent[0].text, /ID.*555/);
  assert.match(f.sent[0].text, /1\. Мут на 3 часа/);
  assert.match(f.sent[0].text, /7\. Бан на свой срок/);
  assert.match(f.sent[0].text, /0\. Отмена/);
  assert.deepEqual(f.sent[0].reply_markup, { force_reply: true, selective: true, input_field_placeholder: "Номер меры" });

  assert.equal(await f.run(f.reply("2")), true);
  assert.match(f.sent[1].text, /Напиши причину наказания/);
  assert.match(f.sent[1].text, /Нарушитель Петров/);

  assert.equal(await f.run(f.reply("Спам и реклама")), true);
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].type, "ban");
  assert.equal(f.actions[0].chatId, String(f.chatId));
  assert.equal(f.actions[0].userId, 555);
  const after = Math.floor(Date.now() / 1000);
  assert.ok(f.actions[0].until >= before + 86400 && f.actions[0].until <= after + 86400 + 2);
  assert.equal(f.sent.length, 3);
  assert.match(f.sent[2].text, /администратор назначил: <b>бан на 1 день<\/b>/);
  assert.match(f.sent[2].text, /Нарушитель Петров/);
  assert.match(f.sent[2].text, /Причина: Спам и реклама/);
  assert.equal(f.sent[2].reply_parameters.message_id, 77);
  assert.equal(f.cache.map.size, 0);
});

test("свой срок: мут на 2 часа и бан на 5 дней; вечный бан — until_date = 0", async () => {
  const f = fixture();
  await f.run(f.startReply());
  await f.run(f.reply("6"));
  assert.match(f.sent.at(-1).text, /Мут на свой срок/);
  await f.run(f.reply("2ч"));
  assert.match(f.sent.at(-1).text, /Напиши причину/);
  await f.run(f.reply("без причины"));
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].type, "mute");
  const muteUntil = f.actions[0].until;
  assert.ok(muteUntil >= Math.floor(Date.now() / 1000) + 7200 - 2);
  assert.match(f.sent.at(-1).text, /мут на 2 часа/);
  assert.doesNotMatch(f.sent.at(-1).text, /Причина:/);

  const g = fixture();
  await g.run(g.startReply());
  await g.run(g.reply("7"));
  await g.run(g.reply("5д"));
  await g.run(g.reply("реклама"));
  assert.equal(g.actions.length, 1);
  assert.equal(g.actions[0].type, "ban");
  assert.ok(g.actions[0].until >= Math.floor(Date.now() / 1000) + 5 * 86400 - 2);
  assert.match(g.sent.at(-1).text, /бан на 5 дней/);

  const h = fixture();
  await h.run(h.startReply());
  await h.run(h.reply("5"));
  await h.run(h.reply("без причины"));
  assert.equal(h.actions[0].type, "ban");
  assert.equal(h.actions[0].until, 0);
  assert.match(h.sent.at(-1).text, /вечный бан/);
});

test("выбор по ID и @username, запрос цели без реплая", async () => {
  const f = fixture();
  assert.equal(await f.run(f.groupMessage("/AstroAI admin ban 555", { message_id: 10 })), true);
  assert.match(f.sent.at(-1).text, /Ручное наказание/);
  assert.match(f.sent.at(-1).text, /ID.*555/);
  assert.equal(f.cache.map.size, 1);

  const f2 = fixture();
  f2.userCache.map.set("user:bad_user", { value: { id: 555, username: "bad_user", firstName: "Нарушитель", lastName: "Петров" }, exp: Date.now() + 60000 });
  assert.equal(await f2.run(f2.groupMessage("/AstroAI admin ban @bad_user", { message_id: 10 })), true);
  assert.match(f2.sent.at(-1).text, /Нарушитель Петров/);
  assert.match(f2.sent.at(-1).text, /@bad_user/);

  const g = fixture();
  assert.equal(await g.run(g.groupMessage("/AstroAI admin ban", { message_id: 10 })), true);
  assert.match(g.sent.at(-1).text, /Кого наказать/);
  assert.equal(await g.run(g.reply("555")), true);
  assert.match(g.sent.at(-1).text, /Ручное наказание/);
  assert.match(g.sent.at(-1).text, /ID.*555/);
});

test("проверки: не-админ, личка, наказание админа/себя, ошибка проверки прав", async () => {
  const f = fixture();
  const notAdmin = { id: 333, first_name: "НеАдмин" };
  await f.run(f.groupMessage("/AstroAI admin ban 555", { from: notAdmin, message_id: 10 }));
  assert.match(f.sent.at(-1).text, /только для админов группы/);
  assert.equal(f.actions.length, 0);

  await f.run({ chat: { id: 555, type: "private" }, from: f.admin, message_id: 11, text: "/AstroAI admin ban 555" });
  assert.match(f.sent.at(-1).text, /работает только в группах/);

  f.admins.add("777");
  await f.run(f.groupMessage("/AstroAI admin ban 777", { message_id: 12 }));
  assert.match(f.sent.at(-1).text, /Нельзя наказать администратора/);

  await f.run(f.groupMessage("/AstroAI admin ban 222", { from: { id: 222, first_name: "Админ" }, message_id: 13 }));
  assert.match(f.sent.at(-1).text, /Нельзя наказать самого себя/);

  const e = fixture({ adminCheck: async () => null });
  await e.run(e.groupMessage("/AstroAI admin ban 555", { message_id: 10 }));
  assert.match(e.sent.at(-1).text, /Не удалось проверить права/);
  assert.equal(e.actions.length, 0);
});

test("валидация меры, срока и причины; отмена; мут только в супергруппе", async () => {
  const f = fixture();
  await f.run(f.startReply());
  await f.run(f.reply("99"));
  assert.match(f.sent.at(-1).text, /Нет такой меры/);
  await f.run(f.reply("0"));
  assert.equal(f.sent.at(-1).text, "Наказание отменено.");
  assert.equal(f.cache.map.size, 0);

  const g = fixture();
  await g.run(g.startReply());
  await g.run(g.reply("6"));
  await g.run(g.reply("999д"));
  assert.match(g.sent.at(-1).text, /Не понял срок/);
  await g.run(g.reply("5д"));
  const longReason = "а".repeat(201);
  await g.run(g.reply(longReason));
  assert.match(g.sent.at(-1).text, /Причина слишком длинная/);
  assert.equal(g.actions.length, 0);
  await g.run(g.reply("причина"));
  assert.equal(g.actions.length, 1);

  const m = fixture({ chatType: "group" });
  await m.run(m.startReply());
  await m.run(m.reply("1"));
  assert.match(m.sent.at(-1).text, /Мут доступен только в супергруппах/);
  assert.equal(m.actions.length, 0);
  await m.run(m.reply("2"));
  await m.run(m.reply("спам"));
  assert.equal(m.actions.length, 1);
  assert.equal(m.actions[0].type, "ban");
});

test("меню содержит стандартные расстрелы и казни, каждая — вечный бан с тематическим уведомлением", async () => {
  const expected = [
    ["8", "Расстрел", "🔫", "выбранный пользователь умер от того, что был расстрелян"],
    ["9", "Расстрел в упор", "🔫", "выбранный пользователь умер от того, что был расстрелян в упор"],
    ["10", "Расстрел из пулемёта", "🔫", "выбранный пользователь умер от того, что был расстрелян из пулемёта"],
    ["11", "Казнь: Электрический стул", "⚡", "выбранный пользователь умер от удара током на электрическом стуле"],
    ["12", "Казнь: Виселица", "🪢", "выбранный пользователь умер от того, что был повешен"],
    ["13", "Казнь: Гильотина", "🪓", "выбранный пользователь умер от того, что был обезглавлен на гильотине"],
    ["14", "Казнь: Газовая камера", "☠️", "выбранный пользователь умер от того, что задохнулся газом"],
    ["15", "Казнь: Смертельная инъекция", "💉", "выбранный пользователь умер от смертельной инъекции"]
  ];
  for (const [choice, label, icon, flavor] of expected) {
    const f = fixture();
    await f.run(f.startReply());
    assert.match(f.sent[0].text, new RegExp(choice + "\\. " + label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(f.sent[0].text, /16\. Помилование с того света/);
    assert.doesNotMatch(f.sent[0].text, /бан навсегда|разбан \+ снятие/);
    await f.run(f.reply(choice));
    await f.run(f.reply("приговор"));
    assert.equal(f.actions.length, 1);
    assert.equal(f.actions[0].type, "ban");
    assert.equal(f.actions[0].until, 0, "особое наказание — бан навсегда");
    assert.match(f.sent.at(-1).text, new RegExp(icon));
    assert.ok(f.sent.at(-1).text.includes("<b>" + label + "</b>"));
    assert.ok(f.sent.at(-1).text.includes("— " + flavor + "."));
    assert.doesNotMatch(f.sent.at(-1).text, /бан навсегда/);
    assert.match(f.sent.at(-1).text, /Причина: приговор/);
  }
});

test("помилование с того света: снимает бан и мут, обнуляет предупреждения и уведомляет чат", async () => {
  const f = fixture();
  await f.run(f.startReply(88));
  await f.run(f.reply("16"));
  assert.equal(f.actions.length, 0);
  assert.deepEqual(f.pardonActions.map(a => a.type), ["unmute", "unban", "resetWarnings"]);
  assert.ok(f.pardonActions.every(a => String(a.chatId) === String(f.chatId) && a.userId === 555));
  assert.equal(f.sent.length, 2);
  assert.match(f.sent[1].text, /помилование с того света/);
  assert.match(f.sent[1].text, /бан снят/);
  assert.match(f.sent[1].text, /мут снят/);
  assert.match(f.sent[1].text, /предупреждения обнулены/);
  assert.match(f.sent[1].text, /Нарушитель Петров/);
  assert.equal(f.sent[1].reply_parameters.message_id, 88);
  assert.equal(f.cache.map.size, 0);
});

test("помилование с того света: если Telegram не разрешил бан/мут — ошибка админу", async () => {
  const f = fixture();
  f.ctx.unban = async () => Response.json({ ok: false, description: "Bad Request" });
  f.ctx.unmute = async () => Response.json({ ok: false, description: "Bad Request" });
  await f.run(f.startReply());
  await f.run(f.reply("16"));
  assert.match(f.sent.at(-1).text, /Не удалось применить помилование/);
  assert.equal(f.cache.map.size, 0);
});

test("ошибка Telegram API показывается админу, сессия закрывается", async () => {
  const f = fixture({
    action: () => Response.json({ ok: false, description: "Bad Request: not enough rights" })
  });
  await f.run(f.startReply());
  await f.run(f.reply("2"));
  await f.run(f.reply("спам"));
  assert.equal(f.actions.length, 1);
  assert.match(f.sent.at(-1).text, /Не удалось применить наказание/);
  assert.match(f.sent.at(-1).text, /not enough rights/);
  assert.equal(f.cache.map.size, 0);
});

test("реальный webhook: /AstroAI admin ban ответом на сообщение банит после выбора меры и причины", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "778899:synthetic-punish",
    BOT_WEBHOOK_SECRET: "punish-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const [key, value] of Object.entries(settings)) { old[key] = process.env[key]; process.env[key] = value; }
  const calls = [];
  let nextMessageId = 700;
  const GROUP = -100888111;
  const ADMIN = { id: 222, first_name: "Админ" };
  const TARGET = { id: 555, first_name: "Нарушитель" };
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? (() => { try { return JSON.parse(opts.body); } catch { return opts.body; } })() : null;
    calls.push({ url, body });
    if (url.endsWith("/getChatAdministrators")) return Response.json({ ok: true, result: [{ user: { id: ADMIN.id } }] });
    if (url.endsWith("/sendMessage")) return Response.json({ ok: true, result: { message_id: ++nextMessageId } });
    if (url.endsWith("/banChatMember")) return Response.json({ ok: true, result: true });
    throw new Error("Unexpected fetch: " + url);
  };
  async function run(message) {
    let status;
    const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "punish-secret" }, body: { update_id: 1, message } };
    const res = { status(code) { status = code; return this; }, json(v) { return v; }, send(v) { return v; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  try {
    await run({ chat: { id: GROUP, type: "supergroup" }, from: ADMIN, message_id: 1, text: "/AstroAI admin ban", reply_to_message: { message_id: 99, from: TARGET, text: "спам" } });
    const prompt = calls.filter(c => c.url.endsWith("/sendMessage")).at(-1);
    assert.match(prompt.body.text, /Ручное наказание/);
    const promptId = nextMessageId;
    await run({ chat: { id: GROUP, type: "supergroup" }, from: ADMIN, message_id: 2, text: "2", reply_to_message: { message_id: promptId, from: { id: 123456, is_bot: true } } });
    await run({ chat: { id: GROUP, type: "supergroup" }, from: ADMIN, message_id: 3, text: "реклама", reply_to_message: { message_id: nextMessageId, from: { id: 123456, is_bot: true } } });
    const ban = calls.find(c => c.url.endsWith("/banChatMember"));
    assert.ok(ban);
    assert.equal(String(ban.body.chat_id), String(GROUP));
    assert.equal(ban.body.user_id, 555);
    assert.ok(ban.body.until_date > Math.floor(Date.now() / 1000));
    const notify = calls.filter(c => c.url.endsWith("/sendMessage")).at(-1);
    assert.match(notify.body.text, /бан на 1 день/);
    assert.match(notify.body.text, /Причина: реклама/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
