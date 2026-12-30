"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHmac } = require("node:crypto");
const { createGint, maskGroupPassword } = require("../lib/gint.cjs");
const { contextualSignals } = require("../lib/gint-signals.cjs");

const DAY = 86400;
const GROUP_A = -1001234567890;
const GROUP_B = -1001234567891;
const VIEWER = 1234567890;
const SUBJECT = 876543210;
const FIXED = 20000 * DAY + 3600;
const PASSWORD = "Synthet1c-" + "x".repeat(22);
const WRONG_PASSWORD = "WrongOnly_" + "Z".repeat(22);
const FIXTURE_SALT = Buffer.from("deadbeef".repeat(8), "hex");
const FIXTURE_VERIFIER = "v1:" + FIXTURE_SALT.toString("hex") + ":" +
  createHmac("sha256", FIXTURE_SALT).update("gint-password-v1\0").update(PASSWORD, "utf8").digest("hex");
function command(chatId, subjectId, password = PASSWORD) {
  return ["/AstroAI GINT", chatId, subjectId, password]
    .filter(value => value !== undefined && value !== null).join(" ");
}
const CONFIG = {
  VERCEL_ENV: "production",
  GINT_ACTIVATION: "notified-private-v1",
  GINT_ACTIVATED_AT: String(FIXED - 60),
  GINT_ALLOWED_USER_IDS: [VIEWER, 1234567891, 1234567892].join(","),
  GINT_ENABLED_CHAT_IDS: [GROUP_A, GROUP_B].join(","),
  GINT_GROUP_NOTICES: JSON.stringify({ [GROUP_A]: { moderation: FIXED - 60, label: "Alpha" },
    [GROUP_B]: { moderation: FIXED - 60, label: "Beta" } }),
  GINT_KV_REST_API_TOKEN: "synthetic-token",
  GINT_KV_REST_API_URL: "https://synthetic.upstash.io",
  GINT_HMAC_KEY: "0123456789abcdef".repeat(4),
  GINT_PASSWORD_VERIFIER: FIXTURE_VERIFIER
};
const fakeNotice = "fixture-secret-text"; // synthetic, never from a chat

function fixture(overrides = {}, { navigation = false } = {}) {
  let seconds = FIXED;
  let admin = true;
  let broken = false;
  const calls = [], sends = [], checks = [], errors = [], deletions = [], edits = [], answers = [];
  const buckets = new Map(), authAttempts = new Map(), sessions = new Map();
  const env = { ...CONFIG, ...overrides };
  if ((Object.hasOwn(overrides, "GINT_ENABLED_CHAT_IDS") || Object.hasOwn(overrides, "GINT_ACTIVATED_AT")) &&
      !Object.hasOwn(overrides, "GINT_GROUP_NOTICES")) delete env.GINT_GROUP_NOTICES;
  const fetchImpl = async (url, opts) => {
    const command = JSON.parse(opts.body);
    assert.equal(url, "https://synthetic.upstash.io/");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer synthetic-token");
    calls.push(command);
    if (broken === true || (typeof broken === "function" && broken(command))) return { ok: false };
    for (const [k, item] of buckets) if (item.expire <= seconds) buckets.delete(k);
    let result;
    if (command[0] === "SET") {
      const [, key, raw, ex, ttl, nx] = command;
      assert.match(key, /^gint:nav:v1:[a-f0-9]{64}$/);
      assert.equal(ex, "EX"); assert.equal(ttl, 300); assert.equal(nx, "NX");
      if (sessions.get(key)?.expire <= seconds) sessions.delete(key);
      if (sessions.has(key)) return { ok: true, json: async () => ({ result: null }) };
      sessions.set(key, { value: JSON.parse(raw), expire: seconds + ttl });
      return { ok: true, json: async () => ({ result: "OK" }) };
    }
    assert.equal(command[0], "EVAL");
    const [, script, keyCount, ...rest] = command;
    const keys = rest.slice(0, keyCount);
    const args = rest.slice(keyCount);
    if (script.includes("KEEPTTL")) {
      assert.equal(keyCount, 1);
      const [owner, message, max] = args;
      assert.equal(max, 20);
      const key = keys[0];
      if (sessions.get(key)?.expire <= seconds) sessions.delete(key);
      const item = sessions.get(key);
      if (!item || item.value.owner !== owner || item.value.message !== message || item.value.refreshes >= max) result = null;
      else { item.value.refreshes++; result = JSON.stringify(item.value); }
    } else if (script.includes("INCR")) {
      assert.equal(keyCount, 1);
      const [valid, limit, ttl] = args;
      assert.match(keys[0], /^gint:auth:v1:[a-f0-9]{64}$/);
      assert.ok(["0", "1"].includes(valid));
      assert.equal(limit, 5);
      assert.equal(ttl, 900);
      const key = keys[0];
      if (authAttempts.get(key)?.expire <= seconds) authAttempts.delete(key);
      const before = authAttempts.get(key);
      if ((before?.attempts || 0) >= limit) result = 0;
      else if (valid === "1") {
        authAttempts.delete(key);
        result = 1;
      } else {
        authAttempts.set(key, { attempts: (before?.attempts || 0) + 1,
          expire: before?.expire || seconds + ttl });
        result = 0;
      }
    } else if (script.includes("HEXISTS")) {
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
      if (typeof admin === "function") return admin(chatId, userId);
      return admin;
    },
    sendPrivate: async (id, text) => { sends.push([id, text]); return navigation ? 7000 + sends.length : null; },
    editPrivate: async (id, messageId, text, markup) => edits.push([id, messageId, text, markup]),
    answerCallback: async (id, text) => answers.push([id, text]),
    deletePrivateCommand: async (id, messageId) => deletions.push([id, messageId]),
    onError: message => errors.push(message)
  });
  return { gint, calls, sends, checks, errors, deletions, edits, answers, buckets, authAttempts, sessions,
    setTime: value => { seconds = value; }, setAdmin: value => { admin = value; },
    setBroken: value => { broken = value; } };
}

function dm(text, extra = {}) {
  return { text, date: FIXED, message_id: 555, chat: { id: VIEWER, type: "private" },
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
    assert.equal(await f.gint.handle(dm(command(GROUP_A))), true);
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
    group({ text: command(GROUP_A), from: { id: VIEWER } }),
    dm(command(GROUP_A), { from: { id: 987, username: "renamed" } }),
    dm(command(GROUP_A), { chat: { id: 987, type: "private" } }),
    dm(command(GROUP_A), { forward_origin: { type: "user" } }),
    dm(command(GROUP_A), { sender_chat: { id: GROUP_B } }),
    dm(undefined, { caption: command(GROUP_A) }),
    dm("/AstroAI@anotherbot GINT " + GROUP_A),
    dm("/AstroAI GINT!"),
    dm("/AstroAI GINTfoo " + GROUP_A),
    dm(" /AstroAI GINTfoo " + GROUP_A),
    dm("  /AstroAI GINT " + GROUP_A, { from: { id: 987 } })
  ]) assert.equal(await f.gint.handle(msg), true);
  assert.equal(await f.gint.handle(dm(command(GROUP_A)), { edited: true }), true);
  assert.equal(await f.gint.handle(dm("/AstroAI Calculator 1+1")), false);
  assert.equal(f.calls.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(f.checks.length, 0);
  assert.equal(f.deletions.length, 0);
});

test("enrolled chat and current administrator required before storage and again before send", async () => {
  const f = fixture();
  await f.gint.handle(dm(command(-1009999999999)));
  assert.equal(f.calls.length, 0);
  assert.equal(f.checks.length, 0);
  for (const membership of [false, null, new Error("synthetic"), "true"]) {
    f.setAdmin(membership);
    await f.gint.handle(dm(command(GROUP_A)));
  }
  assert.equal(f.calls.length, 0);
  f.sends.length = 0;
  let count = 0;
  f.setAdmin(() => ++count === 1);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[0][1], /INCR/);
  assert.match(f.calls[1][1], /HVALS/);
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
  await f.gint.handle(dm(command(GROUP_A, SUBJECT).replace("AstroAI GINT", "ASTROAI gInT")));
  assert.equal(f.sends[0][0], VIEWER);
  assert.match(f.sends[0][1], /Зафиксированные вступления: 1/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.match(f.sends[0][1], /Отправленные предупреждения о рекламе: 1/);
  assert.match(f.sends[0][1], /Последнее наблюдаемое вступление: 20/);
  assert.doesNotMatch(JSON.stringify(f.calls), new RegExp(fakeNotice + "|" + SUBJECT + "|" + Math.abs(GROUP_A)));
  await f.gint.handle(dm(command(GROUP_B, SUBJECT)));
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
  await f.gint.handle(dm(command(GROUP_A)));
  await f.gint.handle(dm(command(GROUP_B)));
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.match(f.sends[1][1], /Удалённые рекламные публикации: 1/);
});

test("daily cap and non-sliding expiry", async () => {
  const f = fixture();
  for (let i = 1; i <= 201; i++) {
    await f.gint.recordAction(group({ message_id: i }), "ad_removed");
  }
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 200/);
  assert.match(f.sends[0][1], /дневной лимит/);
  f.setTime((20000 + 30) * DAY);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[1][1], /Удалённые рекламные публикации: 0/);
  assert.equal(f.buckets.size, 0);
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), false);
});

test("storage errors are generic and not misleading zero reports", async () => {
  const f = fixture();
  f.setBroken(true);
  await f.gint.recordAction(group(), "ad_warning");
  assert.deepEqual(f.errors, ["GINT event storage unavailable"]);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.equal(f.sends[0][0], VIEWER);
  assert.match(f.sends[0][1], /не подтверждён/);
  assert.doesNotMatch(f.sends[0][1], /: 0/);
  assert.deepEqual(f.errors, ["GINT event storage unavailable", "GINT auth storage unavailable"]);
  f.setBroken(command => command[1].includes("HVALS"));
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[1][1], /временно недоступна/);
  assert.doesNotMatch(f.sends[1][1], /: 0/);
});

test("missing or malformed report verifier fails closed without stopping event storage", async () => {
  for (const bad of [undefined, "", "v1:bad:bad", "v2:" + FIXTURE_VERIFIER.slice(3)]) {
    const f = fixture({ GINT_PASSWORD_VERIFIER: bad });
    assert.equal(await f.gint.handle(dm(command(GROUP_A))), true);
    assert.equal(f.calls.length, 0);
    assert.equal(f.checks.length, 0);
    assert.deepEqual(f.sends, [[VIEWER, "Отчёты GINT временно недоступны."]]);
    assert.deepEqual(f.deletions, [[VIEWER, 555]]);
    assert.equal(await f.gint.recordAction(group(), "ad_removed"), true);
    assert.equal(f.calls.length, 1);
    assert.match(f.calls[0][1], /HEXISTS/);
  }
});

test("one-group password-only syntax, explicit multi-group syntax, no password prompt", async () => {
  const single = fixture({ GINT_ENABLED_CHAT_IDS: String(GROUP_A) });
  await single.gint.handle(dm("/AstroAI GINT"));
  assert.match(single.sends[0][1], /одной команде/);
  assert.equal(single.calls.length, 0);
  assert.equal(single.deletions.length, 0);
  await single.gint.handle(dm(command()));
  assert.match(single.sends[1][1], /Группа: -1001234567890/);
  assert.deepEqual(single.deletions, [[VIEWER, 555]]);
  assert.match(single.calls[0][1], /INCR/);
  assert.match(single.calls[1][1], /HVALS/);
  const multi = fixture();
  await multi.gint.handle(dm(command()));
  assert.match(multi.sends[0][1], /Суммарная статистика доступных групп: 2/);
  assert.equal(multi.calls.length, 3);
  await multi.gint.handle(dm(command(GROUP_B, SUBJECT)));
  assert.match(multi.sends[1][1], /События участника/);
});

test("wrong password never reads report; fixed TTL per caller, group-independent lockout", async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) {
    f.setTime(FIXED + i * 10);
    await f.gint.handle(dm(command(i % 2 ? GROUP_A : GROUP_B, null, WRONG_PASSWORD)));
  }
  assert.equal(f.calls.length, 5);
  assert.ok(f.calls.every(command => command[1].includes("INCR")));
  assert.ok(f.sends.every(([, message]) => message.includes("не подтверждён")));
  assert.equal(f.authAttempts.size, 1);
  assert.equal([...f.authAttempts.values()][0].expire, FIXED + 900);
  f.setTime(FIXED + 899);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.equal(f.calls.length, 6);
  assert.match(f.sends.at(-1)[1], /не подтверждён/);
  assert.ok(f.calls.every(command => !command[1].includes("HVALS")));
  const secondId = 1234567891;
  await f.gint.handle(dm(command(GROUP_A), {
    from: { id: secondId }, chat: { id: secondId, type: "private" }
  }));
  assert.equal(f.sends.at(-1)[0], secondId);
  assert.match(f.sends.at(-1)[1], /GINT · Group Intelligence/);
  f.setTime(FIXED + 900);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends.at(-1)[1], /GINT · Group Intelligence/);
  assert.equal(f.authAttempts.size, 0);
  const serialized = JSON.stringify([f.calls, f.sends, f.errors]);
  assert.ok(!serialized.includes(PASSWORD) && !serialized.includes(WRONG_PASSWORD) &&
    !serialized.includes(FIXTURE_VERIFIER));
  assert.ok(f.deletions.every(([id, messageId]) => [VIEWER, secondId].includes(id) && messageId === 555));
});

test("redact only password-shaped tokens and overlapping entities in malformed group commands", () => {
  const text = "/AstroAI GINT " + PASSWORD + " продаю велосипед 1000 руб";
  const offset = text.indexOf(PASSWORD);
  const source = group({ text, entities: [{ type: "url", offset, length: PASSWORD.length },
    { type: "bold", offset: text.indexOf("продаю"), length: 6 }] });
  const result = maskGroupPassword(source);
  assert.equal(source.text, text);
  assert.equal(result.text.length, source.text.length);
  assert.ok(!result.text.includes(PASSWORD));
  assert.match(result.text, /продаю велосипед/);
  assert.equal(result.entities.length, 1);
  assert.equal(result.entities[0].type, "bold");
  const captionResult = maskGroupPassword({ ...source, text: undefined, caption: text, caption_entities: source.entities });
  assert.ok(!captionResult.caption.includes(PASSWORD));
  assert.equal(captionResult.caption_entities.length, 1);
});

test("contextual rules recognize only concrete message-level evidence", () => {
  const cases = [
    ["Продаю велосипед 1000 руб", ["ad_signal"]],
    ["Подписывайтесь на наш канал https://t.me/example", ["ad_signal"]],
    ["Подписывайтесь на наш канал https://t.me/example https://t.me/example https://t.me/example", ["ad_signal", "spam_signal"]],
    ["Введи пароль на сайте https://example.test/", ["url_credential_signal"]],
    ["Проверь https://user@example.test/", ["url_userinfo_signal"]],
    ["Я тебя убью завтра", ["threat_signal"]],
    ["Ударю тебя", ["threat_signal"]],
    ["Ты полный идиот!", ["insult_signal"]]
  ];
  for (const [text, expected] of cases) assert.deepEqual(contextualSignals({ text }), expected);
  const text = "Введи пароль здесь";
  assert.deepEqual(contextualSignals({ text, entities: [
    { type: "text_link", offset: text.indexOf("здесь"), length: 5, url: "https://example.test/" }
  ] }), ["url_credential_signal"]);
});

test("contextual rules skip ordinary profanity, quoted speech, negation, questions and bare URLs", () => {
  for (const text of [
    "Спасибо", "Блять, как же всё трудно", "Идиот", "Ты не идиот", "Ты идиот?",
    "Я тебя не убью", "Он сказал: «Я тебя убью»", '"Я тебя убью"', "Я тебя убью в игре",
    "Я тебя убью — это шутка", "Я не буду тебя бить", "В фильме я тебя убью",
    "Кто знает где купить велосипед за 1000 руб?", "Не продаю велосипед за 1000 руб",
    "Это пример рекламы: продаю велосипед за 1000 руб", "Не переходите https://user@example.test/",
    "Не вводите пароль на https://example.test/", "Никому не сообщайте код из смс https://example.test/",
    "Ниже три ссылки https://example.test/ https://example.test/ https://example.test/",
    "Обычная ссылка https://unverified-domain.test/", "/start ты идиот",
    "> Я тебя убью", "Пример: " + String.fromCharCode(96) + "ты идиот" + String.fromCharCode(96)
  ]) assert.deepEqual(contextualSignals({ text }), [], text);
  const quote = "🙂ты идиот";
  assert.deepEqual(contextualSignals({ text: quote, entities: [
    { type: "blockquote", offset: 2, length: quote.length - 2 }
  ] }), []);
  assert.deepEqual(contextualSignals({ text: "Ты идиот", entities: [{ type: "code", offset: 0, length: 8 }] }), []);
  assert.deepEqual(contextualSignals({ text: "Ты идиот", entities: [{ type: "blockquote", offset: -1, length: 9 }] }), []);
});

test("contextual observer is disabled without the new explicit single-group notice timestamp", async () => {
  for (const config of [
    {},
    { GINT_ENABLED_CHAT_IDS: String(GROUP_A) },
    { GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: "" },
    { GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED - 61) },
    { GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED + 3600) },
    { GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED) }
  ]) {
    const f = fixture(config);
    assert.equal(await f.gint.observeContextSignals(group({ text: "Ты идиот" })), 0);
    assert.equal(f.calls.length, 0);
    assert.equal(await f.gint.recordAction(group(), "ad_removed"), true);
    await f.gint.handle(dm(command(GROUP_A)));
    assert.doesNotMatch(f.sends[0][1], /Возможные сигналы для ручной проверки/);
    assert.ok(f.calls.every(command => !JSON.stringify(command).includes("gint:signals:v1:")));
  }
});

test("no DM, early-date, edited, forwarded, bot, caption or unenrolled message is observed", async () => {
  const f = fixture({ GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED) });
  const privateMessage = { chat: { id: VIEWER, type: "private" }, get text() { throw new Error("DM text accessed"); } };
  assert.equal(await f.gint.observeContextSignals(privateMessage), 0);
  for (const extra of [
    { date: FIXED - 1 }, { date: FIXED + 3600 }, { edit_date: FIXED },
    { forward_origin: { type: "user" } }, { forward_date: FIXED },
    { from: { id: SUBJECT, is_bot: true } }, { via_bot: { id: 777 } },
    { sender_chat: { id: GROUP_A } }, { is_automatic_forward: true },
    { chat: { id: GROUP_B, type: "supergroup" } },
    { text: undefined, caption: "Ты идиот" }, { new_chat_members: [{ id: 42 }] },
    { text: "/AstroAI GINT ты идиот" }, { text: "Блять" }
  ]) assert.equal(await f.gint.observeContextSignals(group({ text: "Ты идиот", ...extra })), 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.sends.length, 0);
  assert.equal(f.checks.length, 0);
  assert.equal(f.deletions.length, 0);
});

test("signals deduplicate per original message/category, only aggregate or known-ID reporting, no sanctions", async () => {
  const f = fixture({ GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED) });
  const ad = group({ message_id: 501, text: "Подписывайтесь на наш канал https://example.test/ https://example.test/ https://example.test/" });
  assert.equal(await f.gint.observeContextSignals(ad), 2);
  assert.equal(await f.gint.observeContextSignals(ad), 0);
  assert.equal(await f.gint.observeContextSignals({ ...ad, from: { id: 999 } }), 0);
  assert.equal(await f.gint.observeContextSignals(group({ message_id: 502, text: "Ты идиот" })), 1);
  assert.equal(await f.gint.observeContextSignals(group({ message_id: 503, text: "Я тебя убью", from: { id: 999 } })), 1);
  assert.equal(await f.gint.recordAction(group(), "insult_signal"), false);
  assert.equal(f.sends.length, 0);
  assert.equal(f.checks.length, 0);
  assert.equal(f.deletions.length, 0);
  const stored = JSON.stringify(f.calls);
  for (const secret of ["example.test", "Подписывайтесь", "Ты идиот", "Я тебя убью", fakeNotice, String(SUBJECT)]) {
    assert.ok(!stored.includes(secret));
  }
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[0][1], /Возможные рекламные предложения с явным призывом или ценой: 1/);
  assert.match(f.sends[0][1], /Возможный спам: повтор ссылки или призыва в одном сообщении: 1/);
  assert.match(f.sends[0][1], /Возможные прямые угрозы физического вреда: 1/);
  assert.match(f.sends[0][1], /Возможные адресные оскорбления: 1/);
  assert.match(f.sends[0][1], /Автоматические наказания по этим сигналам не назначаются/);
  await f.gint.handle(dm(command(GROUP_A, SUBJECT)));
  assert.match(f.sends[1][1], /Возможные прямые угрозы физического вреда: 0/);
  assert.match(f.sends[1][1], /Возможные адресные оскорбления: 1/);
  assert.doesNotMatch(JSON.stringify(f.sends), /example\.test|Ты идиот|Я тебя убью|fixture-secret-text/);
});

test("contextual signal cap and fixed expiry are separate from factual moderation events", async () => {
  const f = fixture({ GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(FIXED) });
  for (let i = 1; i <= 201; i++) await f.gint.observeContextSignals(group({ message_id: i, text: "Ты идиот" }));
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), true);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[0][1], /Возможные адресные оскорбления: 200/);
  assert.match(f.sends[0][1], /отдельный дневной лимит/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  f.setBroken(cmd => cmd[1].includes("HVALS") && cmd[3].startsWith("gint:signals:v1:"));
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[1][1], /Данные сигналов временно недоступны/);
  assert.match(f.sends[1][1], /Удалённые рекламные публикации: 1/);
  f.setBroken(false);
  f.setTime((20000 + 30) * DAY);
  await f.gint.handle(dm(command(GROUP_A)));
  assert.match(f.sends[2][1], /Возможные адресные оскорбления: 0/);
  assert.equal(f.buckets.size, 0);
});

function callback(data, messageId = 7001, userId = VIEWER, chat = { id: userId, type: "private" }) {
  return { id: "synthetic-callback", data, from: { id: userId }, message: { message_id: messageId, chat } };
}
function readCommands(f) { return f.calls.filter(cmd => cmd[0] === "EVAL" && cmd[1].includes("HVALS")); }
function button(edit, label) {
  return edit[3].inline_keyboard.flat().find(item => item.text.includes(label));
}

test("explicit per-group notices: mapping required for multiple groups, each source timestamp independent", async () => {
  for (const raw of [undefined, "", "{}", "[]", "not-json",
    JSON.stringify({ [GROUP_A]: { moderation: FIXED - 60 } }),
    JSON.stringify({ [GROUP_A]: { moderation: FIXED - 60 }, [GROUP_B]: { moderation: FIXED + 1 } }),
    JSON.stringify({ [GROUP_A]: { moderation: FIXED - 60, signals: FIXED - 61 }, [GROUP_B]: { moderation: FIXED - 60 } }),
    JSON.stringify({ [GROUP_A]: { moderation: FIXED - 60 }, "-999": { moderation: FIXED - 60 } })]) {
    const invalid = fixture({ GINT_GROUP_NOTICES: raw });
    assert.equal(await invalid.gint.recordAction(group(), "ad_removed"), false);
    await invalid.gint.handle(dm(command()));
    assert.equal(invalid.calls.length, 0);
    assert.equal(invalid.sends.length, 0);
  }
  const f = fixture({ GINT_GROUP_NOTICES: JSON.stringify({
    [GROUP_A]: { moderation: FIXED - 60, signals: FIXED - 30, label: "Alpha" },
    [GROUP_B]: { moderation: FIXED - 10, signals: FIXED - 5, label: "Beta" }
  }) });
  assert.equal(await f.gint.recordAction(group({ date: FIXED - 20 }), "ad_removed"), true);
  assert.equal(await f.gint.recordAction(group({ date: FIXED - 20, chat: { id: GROUP_B, type: "supergroup" } }), "ad_removed"), false);
  assert.equal(await f.gint.observeContextSignals(group({ date: FIXED - 15, text: "Ты идиот" })), 1);
  assert.equal(await f.gint.observeContextSignals(group({ date: FIXED - 7, text: "Ты идиот",
    chat: { id: GROUP_B, type: "supergroup" } })), 0);
  assert.equal(await f.gint.observeContextSignals(group({ date: FIXED, text: "Ты идиот",
    chat: { id: GROUP_B, type: "supergroup" } })), 1);
  await f.gint.handle(dm(command()));
  assert.match(f.sends[0][1], /Суммарная статистика доступных групп: 2/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.match(f.sends[0][1], /Групп с отдельным согласием на учёт сигналов: 2 из 2/);
  assert.match(f.sends[0][1], /Возможные адресные оскорбления: 2/);
});

test("aggregate excludes unenrolled and non-admin groups before data reads, no individual cross-group menu", async () => {
  const f = fixture({}, { navigation: true });
  assert.equal(await f.gint.recordAction(group(), "ad_removed"), true);
  assert.equal(await f.gint.recordAction(group({ chat: { id: GROUP_B, type: "supergroup" } }), "ad_removed"), true);
  f.setAdmin(chatId => chatId === GROUP_A);
  f.calls.length = 0;
  await f.gint.handle(dm(command()));
  assert.match(f.sends[0][1], /Суммарная статистика доступных групп: 1/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 1/);
  assert.equal(readCommands(f).length, 1);
  const betaDigest = createHmac("sha256", Buffer.from(CONFIG.GINT_HMAC_KEY, "hex"))
    .update(JSON.stringify(["chat", GROUP_B])).digest("hex");
  assert.doesNotMatch(JSON.stringify(readCommands(f)), new RegExp(betaDigest));
  assert.equal(f.edits.length, 0);
  assert.doesNotMatch(f.sends[0][1], /Beta/);
  f.setAdmin(true);
  await f.gint.handle(dm(command(GROUP_A, SUBJECT)));
  assert.match(f.sends[1][1], /События участника/);
  assert.equal(f.edits.length, 0);
  assert.equal(f.sessions.size, 0);
  f.setAdmin(false);
  f.calls.length = 0;
  await f.gint.handle(dm(command()));
  assert.equal(f.sends.length, 2);
  assert.equal(f.calls.length, 0);
});

test("private inline keyboard switches the same bound report and computes all-group totals", async () => {
  const f = fixture({}, { navigation: true });
  await f.gint.recordAction(group(), "ad_removed");
  await f.gint.recordAction(group({ chat: { id: GROUP_B, type: "supergroup" } }), "ad_removed");
  await f.gint.recordAction(group({ chat: { id: GROUP_B, type: "supergroup" }, message_id: 1002 }), "ad_removed");
  await f.gint.handle(dm(command()));
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0][1], /Суммарная статистика доступных групп: 2/);
  assert.match(f.sends[0][1], /Удалённые рекламные публикации: 3/);
  assert.equal(f.edits.length, 1);
  assert.deepEqual(f.edits[0].slice(0, 3), [VIEWER, 7001, f.sends[0][1]]);
  const alpha = button(f.edits[0], "Alpha"), beta = button(f.edits[0], "Beta"), all = button(f.edits[0], "Все доступные группы");
  assert.ok(alpha && beta && all);
  for (const item of [alpha, beta, all]) {
    assert.ok(Buffer.byteLength(item.callback_data) <= 64);
    assert.doesNotMatch(item.callback_data, new RegExp(PASSWORD + "|" + Math.abs(GROUP_A) + "|" + Math.abs(GROUP_B)));
  }
  const stored = JSON.stringify([...f.sessions.entries()]);
  assert.doesNotMatch(stored, new RegExp(PASSWORD + "|" + Math.abs(GROUP_A) + "|" + Math.abs(GROUP_B) + "|" + VIEWER));
  assert.equal(await f.gint.handleCallback(callback(beta.callback_data)), true);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(f.edits[1].slice(0, 2), [VIEWER, 7001]);
  assert.match(f.edits[1][2], /Группа: -1001234567891/);
  assert.match(f.edits[1][2], /Удалённые рекламные публикации: 2/);
  assert.equal(f.answers.length, 1);
  assert.equal(await f.gint.handleCallback(callback(all.callback_data)), true);
  assert.match(f.edits[2][2], /Суммарная статистика доступных групп: 2/);
  assert.match(f.edits[2][2], /Удалённые рекламные публикации: 3/);
  assert.ok(f.edits.every(item => item[2].length <= 4096));
  assert.equal([...f.sessions.values()][0].expire, FIXED + 300);
});

test("callbacks fail closed across viewer, message, group, forged selection and expiration", async () => {
  const f = fixture({}, { navigation: true });
  await f.gint.handle(dm(command(GROUP_A)));
  const beta = button(f.edits[0], "Beta");
  const token = beta.callback_data.split(":")[1];
  const forged = "gint:" + token + ":" + "f".repeat(24);
  f.calls.length = 0;
  for (const attempt of [
    callback(beta.callback_data, 7001, 1234567891),
    callback(beta.callback_data, 7002),
    callback(beta.callback_data, 7001, VIEWER, { id: GROUP_A, type: "supergroup" }),
    callback(forged),
    callback("gint:invalid")
  ]) assert.equal(await f.gint.handleCallback(attempt), true);
  assert.equal(readCommands(f).length, 0);
  assert.equal(f.edits.length, 1);
  assert.equal(f.sends.length, 1);
  assert.ok(f.answers.every(([, message]) => message.length > 0));
  f.setTime(FIXED + 300);
  f.calls.length = 0;
  await f.gint.handleCallback(callback(beta.callback_data));
  assert.equal(readCommands(f).length, 0);
  assert.equal(f.edits.length, 1);
  assert.match(f.answers.at(-1)[1], /истёк/);
});

test("callbacks recheck live group administration before and after each read", async () => {
  const f = fixture({}, { navigation: true });
  await f.gint.recordAction(group(), "ad_removed");
  await f.gint.recordAction(group({ chat: { id: GROUP_B, type: "supergroup" } }), "ad_removed");
  await f.gint.handle(dm(command()));
  const beta = button(f.edits[0], "Beta"), all = button(f.edits[0], "Все доступные группы");
  f.setAdmin(id => id === GROUP_A);
  f.calls.length = 0;
  await f.gint.handleCallback(callback(beta.callback_data));
  assert.equal(readCommands(f).length, 0);
  assert.match(f.edits[1][2], /Доступ к выбранной группе недоступен/);
  assert.equal(button(f.edits[1], "Beta"), undefined);
  const counts = new Map();
  f.setAdmin(id => {
    counts.set(id, (counts.get(id) || 0) + 1);
    return id === GROUP_A || counts.get(id) === 1;
  });
  f.calls.length = 0;
  await f.gint.handleCallback(callback(all.callback_data));
  assert.equal(readCommands(f).length, 2); // B was admin at read, revoked before delivery.
  assert.match(f.edits[2][2], /Суммарная статистика доступных групп: 1/);
  assert.match(f.edits[2][2], /Удалённые рекламные публикации: 1/);
  assert.equal(button(f.edits[2], "Beta"), undefined);
});

test("navigation refresh quota is atomic and never extends session TTL", async () => {
  const f = fixture({}, { navigation: true });
  await f.gint.handle(dm(command(GROUP_A)));
  const alpha = button(f.edits[0], "Alpha");
  for (let i = 0; i < 20; i++) {
    f.setTime(FIXED + i);
    await f.gint.handleCallback(callback(alpha.callback_data));
  }
  assert.equal(f.edits.length, 21);
  assert.equal([...f.sessions.values()][0].expire, FIXED + 300);
  f.calls.length = 0;
  await f.gint.handleCallback(callback(alpha.callback_data));
  assert.equal(readCommands(f).length, 0);
  assert.equal(f.edits.length, 21);
  assert.match(f.answers.at(-1)[1], /истёк/);
});

test("webhook routes GINT attempts before moderation, forwarding or Wikipedia", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const originalEnv = {};
  const data = { ...CONFIG, TELEGRAM_TOKEN: "test-token", BOT_WEBHOOK_SECRET: "test-secret", VERCEL_ENV: "production",
    GINT_ENABLED_CHAT_IDS: String(GROUP_A), GINT_GROUP_NOTICES: "",
    GINT_CONTEXT_SIGNALS_ACTIVATED_AT: String(Math.floor(Date.now() / 1000) - 60) };
  for (const [key, val] of Object.entries(data)) {
    originalEnv[key] = process.env[key];
    process.env[key] = val;
  }
  const fetchCalls = [];
  let telegramActionOk = true;
  let navStored = null;
  globalThis.fetch = async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    fetchCalls.push([url, body]);
    if (url.endsWith("/getChatAdministrators")) {
      return { ok: true, json: async () => ({ ok: true, result: [{ user: { id: VIEWER } }] }) };
    }
    if (url === "https://synthetic.upstash.io/") {
      if (body[0] === "SET") {
        navStored = JSON.parse(body[2]);
        return { ok: true, json: async () => ({ result: "OK" }) };
      }
      if (body[1].includes("KEEPTTL")) {
        const valid = navStored && navStored.owner === body[4] && navStored.message === body[5];
        if (valid) navStored.refreshes++;
        return { ok: true, json: async () => ({ result: valid ? JSON.stringify(navStored) : null }) };
      }
      return { ok: true, json: async () => ({ result: body[1].includes("INCR") ? Number(body[4]) : body[1].includes("HEXISTS") ? 1 : [] }) };
    }
    if (url.includes("/contents/state.json")) {
      return { ok: true, json: async () => ({ sha: "fake-sha", content: "e30=" }) };
    }
    if (url.endsWith("/editMessageText") || url.endsWith("/answerCallbackQuery")) {
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.endsWith("/sendMessage") || url.endsWith("/deleteMessage")) {
      return { ok: telegramActionOk, json: async () => ({ ok: telegramActionOk,
        result: url.endsWith("/sendMessage") ? { message_id: 7001 } : true }) };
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
  const runCallback = async (query) => {
    const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" },
      body: { update_id: 2, callback_query: query } };
    let status;
    const res = { status(code) { status = code; return this; }, json(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  };
  try {
    await run(group({ text: command(GROUP_A), from: { id: VIEWER } }));
    await run(group({ text: undefined, caption: command(GROUP_A), from: { id: VIEWER } }));
    await run(dm(undefined, { caption: command(GROUP_A) }));
    await run(dm(command(GROUP_A), { from: { id: 1123 } }));
    await run(dm(command(GROUP_A)), true);
    await run(dm(" \u200b/AstroAI GINT " + GROUP_A, { from: { id: 1123 } }));
    await run(dm(" /AstroAI GINTfoo " + GROUP_A));
    await run(dm("/AstroAI GINTfoo " + GROUP_A));
    assert.equal(fetchCalls.length, 0);
    await run(dm(command(GROUP_A, null, WRONG_PASSWORD)));
    assert.deepEqual(fetchCalls.map(([url]) => url.split("/").at(-1)),
      ["deleteMessage", "getChatAdministrators", "", "sendMessage"]);
    assert.match(fetchCalls.at(-1)[1].text, /не подтверждён/);
    assert.doesNotMatch(JSON.stringify(fetchCalls), new RegExp(WRONG_PASSWORD));
    fetchCalls.length = 0;
    await run(dm(command(GROUP_A)));
    assert.deepEqual(fetchCalls.map(([url]) => url.split("/").at(-1)),
      ["deleteMessage", "getChatAdministrators", "", "", "", "getChatAdministrators", "sendMessage"]);
    assert.deepEqual(fetchCalls[0][1], { chat_id: VIEWER, message_id: 555 });
    assert.match(fetchCalls[2][1][1], /INCR/);
    assert.match(fetchCalls[3][1][1], /HVALS/);
    assert.doesNotMatch(JSON.stringify(fetchCalls), new RegExp(PASSWORD));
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
    await run(group({ text: "/AstroAI GINT " + PASSWORD + " продаю велосипед 1000 руб", date: currentDate }));
    assert.deepEqual(redisWrites().map(([, body]) => JSON.parse(body[5]).kind),
      ["ad_removed", "ad_warning"]);
    assert.doesNotMatch(JSON.stringify(redisWrites()), /велосипед|fixture-secret-text/);
    assert.doesNotMatch(JSON.stringify(fetchCalls), new RegExp(PASSWORD));
    fetchCalls.length = 0;
    telegramActionOk = false;
    await run(group({ text: "Продаю велосипед 1000 руб", date: currentDate }));
    assert.deepEqual(redisWrites().map(([, body]) => JSON.parse(body[5]).kind), ["ad_signal"]);
    assert.equal(fetchCalls.filter(([url]) => url.endsWith("/deleteMessage")).length, 1);
    assert.equal(fetchCalls.filter(([url]) => url.endsWith("/sendMessage")).length, 1);
    fetchCalls.length = 0;
    await run(group({ text: undefined, date: currentDate, new_chat_members: [{ id: SUBJECT }] }));
    assert.deepEqual(redisWrites().map(([, body]) => JSON.parse(body[5]).kind), ["join"]);
    // Real webhook route, multi-group synthetic configuration; no external calls.
    process.env.GINT_ENABLED_CHAT_IDS = CONFIG.GINT_ENABLED_CHAT_IDS;
    process.env.GINT_GROUP_NOTICES = CONFIG.GINT_GROUP_NOTICES;
    telegramActionOk = true;
    fetchCalls.length = 0;
    await run(dm(command()));
    const initial = fetchCalls.find(([url]) => url.endsWith("/sendMessage"))[1];
    const attached = fetchCalls.find(([url]) => url.endsWith("/editMessageText"))[1];
    assert.equal(initial.chat_id, VIEWER);
    assert.equal(initial.protect_content, true);
    assert.equal(attached.chat_id, VIEWER);
    assert.equal(attached.message_id, 7001);
    assert.match(attached.text, /Суммарная статистика доступных групп: 2/);
    const beta = attached.reply_markup.inline_keyboard.flat().find(x => x.text.includes("Beta"));
    assert.ok(beta && Buffer.byteLength(beta.callback_data) <= 64);
    fetchCalls.length = 0;
    await runCallback(callback(beta.callback_data));
    const edited = fetchCalls.find(([url]) => url.endsWith("/editMessageText"))[1];
    assert.equal(edited.chat_id, VIEWER);
    assert.equal(edited.message_id, 7001);
    assert.match(edited.text, /Группа: -1001234567891/);
    assert.ok(fetchCalls.some(([url]) => url.endsWith("/answerCallbackQuery")));
    assert.ok(!fetchCalls.some(([url]) => url.endsWith("/sendMessage")));
    fetchCalls.length = 0;
    await runCallback(callback(beta.callback_data, 7001, VIEWER, { id: GROUP_A, type: "group" }));
    assert.deepEqual(fetchCalls.map(([url]) => url.split("/").at(-1)), ["answerCallbackQuery"]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key]; else process.env[key] = val;
    }
  }
});
