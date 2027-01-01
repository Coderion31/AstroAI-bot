"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const TOKEN = "778811:synthetic-fwdinfo";
const SECRET = "fwdinfo-webhook-secret";
const GROUP = -100777888;

async function withWebhook(fn) {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: TOKEN,
    BOT_WEBHOOK_SECRET: SECRET,
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const key of Object.keys(settings)) { old[key] = process.env[key]; process.env[key] = settings[key]; }
  const state = { admins: [], adminOk: true, telegram: [], external: [] };
  globalThis.fetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith("https://api.telegram.org/")) {
      state.telegram.push({ url, body });
      if (url.endsWith("/getChatAdministrators")) {
        if (!state.adminOk) {
          return new Response(JSON.stringify({ ok: false, error_code: 500, description: "Internal" }), {
            status: 500, headers: { "content-type": "application/json" }
          });
        }
        return Response.json({ ok: true, result: state.admins.map(id => ({ user: { id } })) });
      }
      return Response.json({ ok: true, result: { message_id: 500 + state.telegram.length } });
    }
    state.external.push(url);
    throw new Error("Unexpected external call: " + url);
  };
  const run = async message => {
    let status;
    const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": SECRET }, body: { update_id: 1, message } };
    const res = { status(code) { status = code; return this; }, json(value) { return value; }, send(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  };
  try { await fn({ state, run }); }
  finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

function groupMsg(text, extra = {}) {
  return { chat: { id: GROUP, type: "supergroup" }, from: { id: 111, first_name: "Юзер" }, message_id: 5, text, ...extra };
}
function directMsg(text, extra = {}) {
  return { chat: { id: 555, type: "private" }, from: { id: 555, first_name: "Личка" }, message_id: 6, text, ...extra };
}
function sentToTelegram(state) {
  return state.telegram.filter(call => call.url.endsWith("/sendMessage"));
}

test("/forward_info: обычный участник получает отказ, ID чата не раскрывается", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [999];
    await run(groupMsg("/forward_info", { from: { id: 111, first_name: "НеАдмин" } }));
    const sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.chat_id, GROUP);
    assert.match(sent[0].body.text, /только для админов группы/);
    assert.ok(!sent[0].body.text.includes(String(GROUP)), "ID чата не показывается не-админу");
    assert.ok(state.telegram.some(c => c.url.endsWith("/getChatAdministrators")));
    assert.equal(state.external.length, 0);
  });
});

test("/forward_info: админ группы получает ID чата, ответ в тот же топик", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [222];
    await run(groupMsg("/forward_info", {
      from: { id: 222, first_name: "Админ" },
      message_id: 15,
      is_topic_message: true,
      message_thread_id: 77
    }));
    const sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.chat_id, GROUP);
    assert.match(sent[0].body.text, /ID этого чата: <code>-100777888<\/code>/);
    assert.match(sent[0].body.text, /FORWARD_TO_CHAT_ID/);
    assert.equal(sent[0].body.message_thread_id, 77);
    assert.deepEqual(sent[0].body.reply_parameters, { message_id: 15, allow_sending_without_reply: true });
    assert.equal(state.external.length, 0);
  });
});

test("/forward_info@Bot: свой суффикс работает, чужой бот игнорируется", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [222];
    await run(groupMsg("/forward_info@AstroAI_1324bot", { from: { id: 222, first_name: "Админ" } }));
    let sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /<code>-100777888<\/code>/);

    await run(groupMsg("/forward_info@OtherBot", { from: { id: 222, first_name: "Админ" } }));
    sent = sentToTelegram(state);
    assert.equal(sent.length, 1, "команда для другого бота молчит");
  });
});

test("/forward_info: в личке и канале недоступна — только группы и админы", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [555];
    await run(directMsg("/forward_info"));
    let sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /работает только в группах и доступна их администраторам/);
    assert.equal(state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length, 0);

    await run({ chat: { id: -100555, type: "channel" }, from: { id: 333, first_name: "Канал" }, message_id: 7, text: "/forward_info" });
    sent = sentToTelegram(state);
    assert.equal(sent.length, 2);
    assert.match(sent[1].body.text, /работает только в группах и доступна их администраторам/);
    assert.equal(state.external.length, 0);
  });
});

test("/forward_info: анонимный админ (sender_chat = группа) получает ID без лишней проверки", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [999]; // GroupAnonymousBot в списке админов может отсутствовать
    await run(groupMsg("/forward_info", {
      from: { id: 1087968824, is_bot: true, first_name: "Group" },
      sender_chat: { id: GROUP, type: "supergroup" }
    }));
    const sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /<code>-100777888<\/code>/);
    assert.equal(state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length, 0);
  });
});

test("/forward_info: ошибка проверки прав — вежливый отказ, ID не раскрывается", async () => {
  await withWebhook(async ({ state, run }) => {
    state.adminOk = false;
    await run(groupMsg("/forward_info", { from: { id: 111, first_name: "Юзер" } }));
    const sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /Не удалось проверить права администратора/);
    assert.ok(!sent[0].body.text.includes(String(GROUP)));
  });
});

test("справка: /forward_info видна как функция и помечена «только для админов группы»", async () => {
  await withWebhook(async ({ state, run }) => {
    await run(directMsg("/start"));
    let sent = sentToTelegram(state);
    assert.match(sent.at(-1).body.text, /<code>\/forward_info<\/code>/);
    assert.match(sent.at(-1).body.text, /только для админов группы/);

    await run(directMsg("/AstroAI"));
    sent = sentToTelegram(state);
    assert.match(sent.at(-1).body.text, /<code>\/forward_info<\/code>/);
    assert.match(sent.at(-1).body.text, /только для админов группы/);
    assert.equal(state.external.length, 0);
  });
});
