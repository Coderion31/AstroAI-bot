"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");

const TOKEN = "778833:synthetic-showbuild";
const SECRET = "showbuild-webhook-secret";
const GROUP = -100777999;

async function withWebhook(fn) {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: TOKEN,
    BOT_WEBHOOK_SECRET: SECRET,
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: "",
    VERCEL_URL: "astroai-example.vercel.app",
    VERCEL_GIT_COMMIT_REF: "feature/show-build",
    VERCEL_GIT_COMMIT_SHA: "abc123def456",
    VERCEL_GIT_COMMIT_AUTHOR_NAME: "Synthetic Author",
    VERCEL_GIT_COMMIT_MESSAGE: "Add build info <safe>",
    VERCEL_REGION: "iad1",
    VERCEL_DEPLOYMENT_ID: "dpl_synthetic"
  };
  const old = {};
  for (const key of Object.keys(settings)) { old[key] = process.env[key]; process.env[key] = settings[key]; }
  const state = { admins: [222], telegram: [], external: [] };
  globalThis.fetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    if (url.startsWith("https://api.telegram.org/")) {
      state.telegram.push({ url, body });
      if (url.endsWith("/getChatAdministrators")) {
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
    const res = { status(code) { status = code; return this; }, json(v) { return v; }, send(v) { return v; } };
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
  return { chat: { id: GROUP, type: "supergroup" }, from: { id: 222, first_name: "Админ" }, message_id: 5, text, ...extra };
}
function sentToTelegram(state) {
  return state.telegram.filter(call => call.url.endsWith("/sendMessage"));
}

test("show_build: админ получает сведения о сборке в обычной форме и в форме /AstroAI@Бот", async () => {
  await withWebhook(async ({ state, run }) => {
    const before = Date.now();
    await run(groupMsg("/AstroAI show_build"));
    const after = Date.now();
    let sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /Текущая сборка Vercel/);
    assert.match(sent[0].body.text, /Add build info &lt;safe&gt;/);
    // В конце ответа — дата и время отправки по Москве.
    const tail = sent[0].body.text.split("\n").at(-1);
    const m = tail.match(/^🕒 <b>Дата и время ответа:<\/b> <code>(\d{2})\.(\d{2})\.(\d{4}), (\d{2}):(\d{2}):(\d{2}) \(МСК\)<\/code>$/);
    assert.ok(m, "строка даты и времени в конце: " + tail);
    const mskStamp = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]), Number(m[4]) - 3, Number(m[5]), Number(m[6]));
    assert.ok(mskStamp >= before - 3000 && mskStamp <= after + 3000, "время соответствует моменту ответа (МСК)");

    await run(groupMsg("/AstroAI@AstroAI_1324bot show_build", { from: { id: 222, first_name: "Админ" } }));
    sent = sentToTelegram(state);
    assert.equal(sent.length, 2, "стандартная для групп форма с @ИмяБота принята");
    assert.match(sent[1].body.text, /Текущая сборка Vercel/);
    assert.match(sent[1].body.text, /abc123def456/);
    assert.match(sent[1].body.text.split("\n").at(-1), /^🕒 <b>Дата и время ответа:<\/b> <code>\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}:\d{2} \(МСК\)<\/code>$/);
    assert.equal(state.external.length, 0);
  });
});

test("show_build: чужая команда /AstroAI@ДругойБот show_build игнорируется", async () => {
  await withWebhook(async ({ state, run }) => {
    await run(groupMsg("/AstroAI@OtherBot show_build", { from: { id: 222, first_name: "Админ" } }));
    const sent = sentToTelegram(state);
    assert.equal(sent.length, 0, "чужому боту не отвечаем");
    assert.equal(state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length, 0, "права даже не проверяются");
    assert.equal(state.external.length, 0);
  });
});

test("show_build и music: анонимный админ (sender_chat = группа) получает ответ", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [];
    const anon = {
      from: { id: 1087968824, is_bot: true, first_name: "Group", username: "GroupAnonymousBot" },
      sender_chat: { id: GROUP, type: "supergroup" }
    };
    await run(groupMsg("/AstroAI show_build", anon));
    let sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /Текущая сборка Vercel/);
    assert.match(sent[0].body.text, /abc123def456/);
    assert.deepEqual(sent[0].body.reply_parameters, { message_id: 5, allow_sending_without_reply: true });
    assert.equal(state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length, 0, "анонимному админу проверка прав не нужна");

    await run(groupMsg("/AstroAI music", anon));
    sent = sentToTelegram(state);
    assert.equal(sent.length, 2, "music отвечает анонимному админу");
    assert.match(sent[1].body.text, /Название Трека/);
    assert.deepEqual(sent[1].body.reply_parameters, { message_id: 5, allow_sending_without_reply: true });
    assert.equal(state.external.length, 0);
  });
});

test("show_build: не-админ в группе — отказ, а в личке команда доступна", async () => {
  await withWebhook(async ({ state, run }) => {
    state.admins = [999];
    await run(groupMsg("/AstroAI show_build", { from: { id: 111, first_name: "Юзер" } }));
    let sent = sentToTelegram(state);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /только для админов группы/);
    assert.doesNotMatch(sent[0].body.text, /Текущая сборка Vercel/);

    await run(groupMsg("/AstroAI@AstroAI_1324bot show_build", { from: { id: 111, first_name: "Юзер" } }));
    sent = sentToTelegram(state);
    assert.equal(sent.length, 2);
    assert.match(sent[1].body.text, /только для админов группы/);
    assert.doesNotMatch(sent[1].body.text, /Текущая сборка Vercel/);
    const adminCallsBeforePrivate = state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length;

    await run({ chat: { id: 555, type: "private" }, from: { id: 111, first_name: "Юзер" }, message_id: 6, text: "/AstroAI show_build" });
    sent = sentToTelegram(state);
    assert.equal(sent.length, 3, "show_build отвечает в личке обычному пользователю");
    assert.match(sent[2].body.text, /Текущая сборка Vercel/);
    assert.match(sent[2].body.text, /abc123def456/);
    assert.match(sent[2].body.text.split("\n").at(-1), /^🕒 <b>Дата и время ответа:<\/b> <code>\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}:\d{2} \(МСК\)<\/code>$/);
    assert.equal(state.telegram.filter(c => c.url.endsWith("/getChatAdministrators")).length, adminCallsBeforePrivate, "в личке права админа группы не запрашиваются");

    await run({ chat: { id: 555, type: "private" }, from: { id: 222, first_name: "Админ" }, message_id: 7, text: "/AstroAI@AstroAI_1324bot show_build" });
    sent = sentToTelegram(state);
    assert.equal(sent.length, 4, "show_build с @ИмяБота тоже работает в личке");
    assert.match(sent[3].body.text, /Текущая сборка Vercel/);
    assert.match(sent[3].body.text, /dpl_synthetic/);
    assert.equal(state.external.length, 0);
  });
});
