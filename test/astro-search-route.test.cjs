"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

test("реальный webhook: голое /AstroAI <текст> не ищет, поиск — только по /AstroAI Search", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "554433:synthetic-search",
    BOT_WEBHOOK_SECRET: "search-webhook-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: ""
  };
  const old = {};
  for (const key of Object.keys(settings)) old[key] = process.env[key];
  for (const [key, value] of Object.entries(settings)) process.env[key] = value;

  const telegramCalls = [];
  const searchCalls = [];
  globalThis.fetch = async (url, opts) => {
    if (url.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ url, body: opts && opts.body ? JSON.parse(opts.body) : null });
      return Response.json({ ok: true, result: { message_id: 800 + telegramCalls.length } });
    }
    searchCalls.push(url);
    return new Response("", { status: 200, headers: { "content-type": "text/html" } });
  };

  const userId = 434343;
  async function run(text) {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "search-webhook-secret" },
      body: {
        update_id: 1,
        message: { message_id: 1, text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Тест" } }
      }
    };
    const res = { status(code) { status = code; return this; }, json(value) { return value; }, send(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  }

  try {
    await run("/AstroAI Почему небо голубое?");
    assert.equal(searchCalls.length, 0, "голое /AstroAI не должно запускать поиск");
    assert.equal(telegramCalls.length, 1);
    assert.match(telegramCalls[0].body.text, /\/AstroAI Search/);
    assert.match(telegramCalls[0].body.text, /Команда не распознана/);

    await run("/AstroAI Search Почему небо голубое?");
    assert.ok(searchCalls.length > 0, "поиск должен запускаться по /AstroAI Search");
    assert.match(telegramCalls.at(-1).body.text, /Ничего не нашёл|AstroAI Search/);

    const afterSearch = searchCalls.length;
    await run("/AstroAI Search");
    assert.equal(searchCalls.length, afterSearch, "пустой Search показывает справку без запроса");
    assert.match(telegramCalls.at(-1).body.text, /AstroAI Search/);

    await run("/AstroAI");
    assert.equal(searchCalls.length, afterSearch);
    assert.match(telegramCalls.at(-1).body.text, /Привет! Я AstroAI/);
    assert.match(telegramCalls.at(-1).body.text, /\/AstroAI Search/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
