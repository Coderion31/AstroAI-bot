"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const EXPECTED_HEADINGS = [
  "🎵 <b>Поиск музыки</b>",
  "💬 <b>Разговор с ИИ</b>",
  "🎮 <b>Игры</b>",
  "🆔 <b>Узнать ID</b>",
  "🧮 <b>Калькулятор</b>",
  "🔎 <b>Поиск в интернете</b>",
  "🎟️ <b>Запись на Госрасстрел</b>",
  "🛡️ <b>Группа и админы</b>"
];

test("приветствие /start и /AstroAI: у каждого заголовка функции есть эмодзи", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "778822:synthetic-welcome",
    BOT_WEBHOOK_SECRET: "welcome-webhook-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const key of Object.keys(settings)) { old[key] = process.env[key]; process.env[key] = settings[key]; }
  const messages = [];
  globalThis.fetch = async (url, opts) => {
    if (!url.startsWith("https://api.telegram.org/")) throw new Error("Unexpected external call: " + url);
    if (url.endsWith("/sendMessage")) messages.push(JSON.parse(opts.body));
    return Response.json({ ok: true, result: { message_id: 600 + messages.length } });
  };
  async function run(text) {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "welcome-webhook-secret" },
      body: {
        update_id: 1,
        message: { message_id: 1, text, chat: { id: 909, type: "private" }, from: { id: 909, first_name: "Тест" } }
      }
    };
    const res = { status(code) { status = code; return this; }, json(v) { return v; }, send(v) { return v; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  try {
    for (const command of ["/start", "/AstroAI"]) {
      await run(command);
      const text = messages.at(-1).text;
      assert.match(text, /👋 <b>Привет! Я AstroAI\.<\/b>/);
      for (const heading of EXPECTED_HEADINGS) {
        assert.ok(text.includes(heading), command + ": нет заголовка " + heading);
      }
      // В примере команды «Узнать ID» не должно быть @username.
      assert.match(text, /<code>\/AstroAI User ID<\/code>/);
      assert.ok(!text.includes("User ID @username"), "лишний @username в примере команды");
      // Служебная show_build не должна упоминаться в приветствии.
      assert.ok(!text.includes("show_build"), "show_build не должна быть в приветствии");
      // Любой заголовок <b>…</b> в начале строки (кроме приветствия) начинается с эмодзи.
      const headings = text.split("\n").filter(line => /^(?:<b>|[^\w\s<])/.test(line) && /^.*?<b>[^<]+<\/b>/.test(line) && line.trim().endsWith("</b>"));
      for (const heading of headings) {
        assert.match(heading, /^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})(?:\uFE0F|\u200D\p{Extended_Pictographic})*\s*<b>/u, "заголовок без эмодзи: " + heading);
      }
      // Пункты без функции (команды-подсказки) не считаются заголовками — их не проверяем.
      assert.ok(headings.length >= EXPECTED_HEADINGS.length);
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
