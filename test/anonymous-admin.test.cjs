"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const games = require("../lib/games.cjs");
const talk = require("../lib/talk.cjs");
const uid = require("../lib/user-id.cjs");

function createCache() {
  const map = new Map();
  return {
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

function anonAdminMessage(chat, text, extra = {}) {
  return {
    chat,
    from: { id: 1087968824, is_bot: true, first_name: "Group", username: "GroupAnonymousBot" },
    sender_chat: { id: chat.id, type: chat.type },
    text,
    message_id: 42,
    ...extra
  };
}

test("игры: анонимный админ (sender_chat = группа) запускает игру, ответ — реплай на его сообщение", async () => {
  const chat = { id: -100999111, type: "supergroup" };
  const sent = [];
  const ctx = {
    send: async data => { sent.push(data); return { ok: true, result: { message_id: 900 } }; },
    getCache: () => createCache(),
    token: "987654:SYNTHETIC",
    botUsername: "AstroAI_1324bot",
    rng: () => 0.1
  };
  assert.equal(await games.handle(anonAdminMessage(chat, "/AstroAI Games random 3"), ctx), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Случайные слова/);
  assert.deepEqual(sent[0].reply_parameters, { message_id: 42, allow_sending_without_reply: true });
});

test("Talk: анонимный админ получает ответ ИИ, ответ — реплай на его сообщение", async () => {
  const chat = { id: -100999222, type: "supergroup" };
  const sent = [];
  const tasks = [];
  let calls = 0;
  const ctx = {
    send: async data => { sent.push(data); return { ok: true, result: { message_id: 901 } }; },
    getCache: () => createCache(),
    token: "987654:SYNTHETIC",
    botUsername: "AstroAI_1324bot",
    config: { url: talk.DEFAULT_API_URL, model: talk.DEFAULT_MODEL, apiKey: "test-key" },
    fetcher: async () => {
      calls++;
      return Response.json({ choices: [{ message: { role: "assistant", content: "Привет! Чем помочь?" } }] });
    },
    defer: promise => tasks.push(promise)
  };
  assert.equal(await talk.handle(anonAdminMessage(chat, "/AstroAI Talk привет"), ctx), true);
  await Promise.all(tasks);
  assert.equal(calls, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /Привет! Чем помочь\?/);
  assert.deepEqual(sent[0].reply_parameters, { message_id: 42, allow_sending_without_reply: true });
});

test("User ID: анонимный админ получает ID автора сообщения, на которое ответил", async () => {
  const chat = { id: -100999333, type: "supergroup" };
  const sent = [];
  const ctx = {
    send: async data => { sent.push(data); return { ok: true, result: { message_id: 902 } }; },
    getCache: () => createCache(),
    token: "665544:SYNTHETIC",
    botUsername: "AstroAI_1324bot"
  };
  const msg = anonAdminMessage(chat, "/AstroAI User ID", {
    reply_to_message: { message_id: 41, from: { id: 4242, first_name: "Иван", username: "ivan_user" } }
  });
  assert.equal(await uid.handle(msg, ctx), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /<code>4242<\/code>/);
  assert.match(sent[0].text, /Иван/);
  assert.deepEqual(sent[0].reply_parameters, { message_id: 42, allow_sending_without_reply: true });
});
