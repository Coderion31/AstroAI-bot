"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createGint } = require("../lib/gint.cjs");

const DAY = 86400;
const GROUP_A = -1001234567890;
const GROUP_B = -1001234567891;
const VIEWER = 1234567890;
const SUBJECT = 876543210;
const FIXED = 20000 * DAY + 3600;
const CONFIG = {
  VERCEL_ENV: "production",
  GINT_ACTIVATION: "notified-private-v1",
  GINT_ACTIVATED_AT: String(FIXED - 60),
  GINT_ALLOWED_USER_IDS: [VIEWER, 1234567891, 1234567892].join(","),
  GINT_ENABLED_CHAT_IDS: [GROUP_A, GROUP_B].join(","),
  GINT_KV_REST_API_TOKEN: "synthetic-token",
  GINT_KV_REST_API_URL: "https://synthetic.upstash.io",
  GINT_HMAC_KEY: "0123456789abcdef".repeat(4)
};
const fakeNotice = "fixture-secret-text"; // synthetic, never from a chat

function fixture(overrides = {}) {
  let seconds = FIXED;
  let admin = true;
  let broken = false;
  const calls = [], sends = [], checks = [], errors = [];
  const buckets = new Map();
  const env = { ...CONFIG, ...overrides };
  const fetchImpl = async (url, opts) => {
    const command = JSON.parse(opts.body);
    assert.equal(url, "https://synthetic.upstash.io/");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer synthetic-token");
    calls.push(command);
    if (broken) return { ok: false };
    for (const [k, item] of buckets) if (item.expire <= seconds) buckets.delete(k);
    let result;
    assert.equal(command[0], "EVAL");
    const [, script, keyCount, ...rest] = command;
    const keys = rest.slice(0, keyCount);
    const args = rest.slice(keyCount);
    if (script.includes("HEXISTS")) {
      assert.equal(keyCount, 1);
      const [reference, record, maxPerDay, expire] = args;
      assert.match(reference, /^[a-f0-9]{64}$/);
      const k = keys[0];
      const item = buckets.get(k) || { records: new Map(), expire };
      if (item.records.has(reference)) result = 0;
      else if (item.records.size >= maxPerDay) {
        item.records.set("_overflow", "!");
        result = 2;
      } else {
        item.records.set(reference, record);
        result = 1;
      }
      item.expire = expire;
      assert.equal(expire / DAY, Number(k.split(":").at(-1)) + 30);
      buckets.set(k, item);
    } else {
      assert.match(script, /HVALS/);
      assert.equal(keyCount, 30);
      result = keys.flatMap(k => [...(buckets.get(k)?.records.values() || [])]);
    }
    return { ok: true, json: async () => ({ result }) };
  };
  const gint = createGint({ env, fetchImpl, now: () => seconds * 1000,
    isChatAdmin: async (chatId, userId) => {
      checks.push([chatId, userId]);
      if (admin instanceof Error) throw admin;
      if (typeof admin === "function") return admin();
      return admin;
    },
    sendPrivate: async (id, text) => sends.push([id, text]),
    onError: message => errors.push(message)
  });
  return { gint, calls, sends, checks, errors, buckets,
    setTime: value => { seconds = value; }, setAdmin: value => { admin = value; },
    setBroken: value => { broken = value; } };
}

function dm(text, extra = {}) {
  return { text, date: FIXED, chat: { id: VIEWER, type: "private" },
    from: { id: VIEWER, username: "renamed", first_name: fakeNotice }, ...extra };
}

function group(extra = {}) {
  return { chat: { id: GROUP_A, type: "supergroup", title: fakeNotice },
    text: fakeNotice, caption: fakeNotice,
    from: { id: SUBJECT, first_name: fakeNotice, username: fakeNotice },
    date: FIXED, message_id: 1001, ...extra };
}

test("GINT disabled on absent/malformed config and non-production environments", async () => {
  for (const bad of [
    { GINT_ACTIVATION: "" }, { VERCEL_ENV: "preview" }, { VERCEL_ENV: "" },
    { GINT_ACTIVATED_AT: "" }, { GINT_ACTIVATED_AT: String(FIXED + 3600) },
    { GINT_ALLOWED_USER_IDS: "123,123,456" },
    { GINT_ALLOWED_USER_IDS: "123,1e3,456" },
    { GINT_ALLOWED_USER_IDS: "123,1234,@name" },
    { GINT_ALLOWED_USER_IDS: "123,1234" },
    { GINT_ENABLED_CHAT_IDS: "1234" },
    { GINT_KV_REST_API_TOKEN: "" }, { GINT_KV_REST_API_URL: "https://example.com" },
    { GINT_KV_REST_API_URL: "", GINT_KV_REST_API_TOKEN: "",
      KV_REST_API_URL: "https://synthetic.upstash.io", KV_REST_API_TOKEN: "synthetic-token",
      UPSTASH_REDIS_REST_URL: "https://synthetic.upstash.io", UPSTASH_REDIS_REST_TOKEN: "synthetic-token",
      GINT_REDIS_REST_URL: "https://synthetic.upstash.io", GINT_REDIS_REST_TOKEN: "synthetic-token" },
    { GINT_KV_REST_API_URL: "https://synthetic.upstash.io?token=bad" },
    { GINT_HMAC_KEY: "" }
  ]) {
    const f = fixture(bad);
    assert.equal(await f.gint.handle(dm("/AstroAI GINT " + GROUP_A)), true);
    assert.equal(await f.gint.recordAction(group(), "ad_removed"), false);
    await f.gint.observeJoins(group({ new_chat_members: [{ id: SUBJECT }] }));
    assert.equal(f.calls.length, 0);
    assert.equal(f.sends.length, 0);
    assert.equal(f.checks.length, 0);
  }
});

test("consume unauthorized, forwarded, edited, group and malformed commands silently", async () => {
  const f = fixture();
  for (const msg of [
    group({ text: "/AstroAI GINT " + GROUP_A, from: { id: VIEWER } }),
    dm("/AstroAI GINT " + GROUP_A, { from: { id: 987, username: "renamed" } }),
    dm("/AstroAI GINT " + GROUP_A, { chat: { id: 987, type: "private" } }),
    dm("/AstroAI GINT " + GROUP_A, { forward_origin: { type: "user" } }),
    dm("/AstroAI GINT " + GROUP_A, { sender_chat: { id: GROUP_B } }),
    dm("/AstroAI@anotherbot GINT " + GROUP_A),
    dm("/AstroAI GINT!"),
    dm("/AstroAI GINTfoo " + GROUP_A),
    dm(" /AstroAI GINTfoo " + GROUP_A),
    dm("  /AstroAI GINT " + GROUP_A, { from: { id: 987 } })
  ]) assert.equal(await f.gint.handle(msg), true);
  assert.equal(await f.gint.handle(dm("/AstroAI GINT " + GROUP_A), { edited: true }), true);
  assert.equal(await f.gint.handle(dm("/AstroAI Calculator 1+1")), false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(f.checks.length, 0);
});

test("enrolled chat and current administrator required before storage and again before send", async () => {
  const f = fixture();
  await f.gint.handle(dm("/AstroAI GINT -1009999999999"));
  assert.equal(f.calls.length, 0);
  assert.equal(f.checks.length, 0);
  for (const membership of [false, null, new Error("synthetic"), "true"]) {
    f.setAdmin(membership);
    await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  }
  assert.equal(f.calls.length, 0);
  f.sends.length = 0;
  let count = 0;
  f.setAdmin(() => ++count === 1);
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  assert.equal(f.calls.length, 1);
  assert.equal(f.sends.length, 0);
});

test("join and confirmed action events are deduplicated and pseudonymous, report group scoped", async () => {
  const f = fixture();
  const join = group({ new_chat_members: [{ id: SUBJECT, first_name: fakeNotice },
    { id: 777, is_bot: true }] });
  await f.gint.observeJoins(join);
  await f.gint.observeJoins(join);
  await f.gint.observeJoins(group()); // ordinary message
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), true);
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), false);
  assert.equal(await f.gint.recordAction(group(), "ad_warning"), true);
  assert.equal(await f.gint.recordAction(group(), "prediction"), false);
  assert.equal(await f.gint.recordAction(group({ date: 1 }), "ad_removed"), false);
  assert.equal(await f.gint.recordAction(group({ date: FIXED - 61 }), "ad_removed"), false);
  assert.equal(await f.gint.recordAction(group({ date: FIXED + 3600 }), "ad_removed"), false);
  assert.equal(await f.gint.recordAction(group({ chat: { id: -99, type: "group" } }), "ad_removed"), false);
  await f.gint.handle(dm("/ASTROAI gInT " + GROUP_A + " " + SUBJECT));
  assert.equal(f.sends[0][0], VIEWER);
  assert.match(f.sends[0][1], /Зафиксированные вступления: 1/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.match(f.sends[0][1], /Отправленные предупреждения о рекламе: 1/);
  assert.match(f.sends[0][1], /Последнее наблюдаемое вступление: 20/);
  assert.doesNotMatch(JSON.stringify(f.calls), new RegExp(fakeNotice + "|" + SUBJECT + "|" + Math.abs(GROUP_A)));
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_B + " " + SUBJECT));
  assert.match(f.sends[1][1], /Зафиксированные вступления: 0/);
  assert.match(f.sends[1][1], /не зафиксировано/);
  assert.doesNotMatch(f.sends.map(v => v[1]).join("\n"), new RegExp(fakeNotice));
});

test("album actions only once; same IDs in distinct groups stay isolated", async () => {
  const f = fixture();
  const message = group({ media_group_id: "8765023459" });
  assert.equal(await f.gint.recordAction(message, "ad_removed"), true);
  assert.equal(await f.gint.recordAction({ ...message, message_id: 1003 }, "ad_removed"), false);
  assert.equal(await f.gint.recordAction({
    ...message, chat: { id: GROUP_B, type: "supergroup" }
  }, "ad_removed"), true);
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_B));
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.match(f.sends[1][1], /Удалённые рекламные публикации: 1/);
});

test("daily cap and non-sliding expiry", async () => {
  const f = fixture();
  for (let i = 1; i <= 201; i++) {
    await f.gint.recordAction(group({ message_id: i }), "ad_removed");
  }
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 200/);
  assert.match(f.sends[0][1], /дневной лимит/);
  f.setTime((20000 + 30) * DAY);
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  assert.match(f.sends[1][1], /Удалённые рекламные публикации: 0/);
  assert.equal(f.buckets.size, 0);
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), false);
});

test("storage errors are generic and not misleading zero reports", async () => {
  const f = fixture();
  f.setBroken(true);
  await f.gint.recordAction(group(), "ad_warning");
  assert.deepEqual(f.errors, ["GINT event storage unavailable"]);
  await f.gint.handle(dm("/AstroAI GINT " + GROUP_A));
  assert.equal(f.sends[0][0], VIEWER);
  assert.match(f.sends[0][1], /временно недоступна/);
  assert.doesNotMatch(f.sends[0][1], /: 0/);
});

test("webhook routes GINT attempts before moderation, forwarding or Wikipedia", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const originalEnv = {};
  const data = { ...CONFIG, TELEGRAM_TOKEN: "test-token", BOT_WEBHOOK_SECRET: "test-secret", VERCEL_ENV: "production" };
  for (const [key, val] of Object.entries(data)) {
    originalEnv[key] = process.env[key];
    process.env[key] = val;
  }
  const fetchCalls = [];
  let telegramActionOk = true;
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    fetchCalls.push([url, body]);
    if (url.endsWith("/getChatAdministrators")) {
      return { ok: true, json: async () => ({ ok: true, result: [{ user: { id: VIEWER } }] }) };
    }
    if (url === "https://synthetic.upstash.io/") {
      return { ok: true, json: async () => ({ result: body[1].includes("HEXISTS") ? 1 : [] }) };
    }
    if (url.includes("/contents/state.json")) {
      return { ok: true, json: async () => ({ sha: "fake-sha", content: "e30=" }) };
    }
    if (url.endsWith("/sendMessage") || url.endsWith("/deleteMessage")) {
      return { ok: telegramActionOk, json: async () => ({ ok: telegramActionOk, result: true }) };
    }
    throw new Error("Unexpected synthetic endpoint");
  };
  const run = async (message, edited = false) => {
    const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" },
      body: { update_id: 1, [edited ? "edited_message" : "message"]: message } };
    let status;
    const res = { status(code) { status = code; return this; }, json(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  };
  try {
    await run(group({ text: "/AstroAI GINT " + GROUP_A, from: { id: VIEWER } }));
    await run(dm("/AstroAI GINT " + GROUP_A, { from: { id: 1123 } }));
    await run(dm("/AstroAI GINT " + GROUP_A), true);
    await run(dm(" \u200b/AstroAI GINT " + GROUP_A, { from: { id: 1123 } }));
    await run(dm(" /AstroAI GINTfoo " + GROUP_A));
    await run(dm("/AstroAI GINTfoo " + GROUP_A));
    assert.equal(fetchCalls.length, 0);
    await run(dm("/AstroAI GINT " + GROUP_A));
    assert.deepEqual(fetchCalls.map(([url]) => url.split("/").at(-1)),
      ["getChatAdministrators", "", "getChatAdministrators", "sendMessage"]);
    const sent = fetchCalls.at(-1)[1];
    assert.equal(sent.chat_id, VIEWER);
    assert.equal(sent.protect_content, true);
    assert.equal(sent.message_thread_id, undefined);
    assert.equal(sent.reply_parameters, undefined);
    assert.match(sent.text, /GINT/);
    const currentDate = Math.floor(Date.now() / 1000);
    const redisWrites = () => fetchCalls.filter(([url, body]) =>
      url === "https://synthetic.upstash.io/" && body[1].includes("HEXISTS"));
    fetchCalls.length = 0;
    await run(group({ text: "Хорошо, спасибо", date: currentDate }), true);
    assert.equal(redisWrites().length, 0);
    await run(group({ text: "/AstroAI GINT продаю велосипед 1000 руб", date: currentDate }));
    assert.deepEqual(redisWrites().map(([, body]) => JSON.parse(body[5]).kind),
      ["ad_removed", "ad_warning"]);
    assert.doesNotMatch(JSON.stringify(redisWrites()), /велосипед|fixture-secret-text/);
    fetchCalls.length = 0;
    telegramActionOk = false;
    await run(group({ text: "Продаю велосипед 1000 руб", date: currentDate }));
    assert.equal(redisWrites().length, 0);
    await run(group({ text: undefined, date: currentDate, new_chat_members: [{ id: SUBJECT }] }));
    assert.deepEqual(redisWrites().map(([, body]) => JSON.parse(body[5]).kind), ["join"]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key]; else process.env[key] = val;
    }
  }
});
