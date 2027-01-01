"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const games = require("../lib/games.cjs");
const CITIES = require("../data/cities.json");
const WORDS = require("../data/words.json");

let seq = 810000;
function peer(type = "private") {
  seq += 1;
  return type === "private"
    ? { chat: { id: seq, type: "private" }, from: { id: seq, first_name: "Аня" } }
    : { chat: { id: -(seq + 800000), type: "supergroup" }, from: { id: seq, first_name: "Иван" } };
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
  const stopped = [];
  let r = options.rng || (() => 0);
  const ctx = {
    send: async data => { messages.push(data); return { ok: true, result: { message_id: 900 + messages.length } }; },
    getCache: () => cache,
    token: "987654:SYNTHETIC",
    botUsername: "AstroAI_1324bot",
    rng: () => r(),
    stopTalk: async message => { stopped.push(message); }
  };
  return {
    cache, messages, stopped, ctx,
    setRng: fn => { r = fn; },
    run: message => games.handle(message, ctx),
    session: () => {
      const keys = Array.from(cache.map.keys());
      assert.ok(keys.length <= 1, "не больше одной сессии на чат");
      return keys.length ? cache.map.get(keys[0]).value : null;
    }
  };
}

test("parseCommand: команды Games, алиасы /games, подкоманды и чужие команды", () => {
  assert.deepEqual(games.parseCommand("/AstroAI Games"), { action: "menu" });
  assert.deepEqual(games.parseCommand("/AstroAI Games help"), { action: "menu" });
  assert.deepEqual(games.parseCommand("/AstroAI Games random"), { action: "random", arg: "" });
  assert.deepEqual(games.parseCommand("/AstroAI Games random 10"), { action: "random", arg: "10" });
  assert.deepEqual(games.parseCommand("/AstroAI Games cities"), { action: "cities", arg: "" });
  assert.deepEqual(games.parseCommand("/AstroAI Games cities Москва"), { action: "cities", arg: "Москва" });
  assert.deepEqual(games.parseCommand("/AstroAI Games chain"), { action: "chain", arg: "" });
  assert.deepEqual(games.parseCommand("/AstroAI Games chain кот"), { action: "chain", arg: "кот" });
  assert.deepEqual(games.parseCommand("/AstroAI Games stop"), { action: "stop" });
  assert.deepEqual(games.parseCommand("/games города"), { action: "cities", arg: "" });
  assert.deepEqual(games.parseCommand("/games@AstroAI_1324bot цепочка кот"), { action: "chain", arg: "кот" });
  assert.deepEqual(games.parseCommand("/AstroAI@AstroAI_1324bot Games random 3"), { action: "random", arg: "3" });
  assert.deepEqual(games.parseCommand("/AstroAI Games quiz"), { action: "unknown", text: "quiz" });
  assert.equal(games.parseCommand("/AstroAI@OtherBot Games random", "AstroAI_1324bot"), null);
  assert.equal(games.parseCommand("/AstroAI Talk привет"), null);
  assert.equal(games.parseCommand("/AstroAI Gamesome"), null);
  assert.equal(games.parseCommand("просто текст"), null);
});

test("parseRandomCount и nextLetter: границы и правило последней буквы", () => {
  assert.equal(games.parseRandomCount(""), 5);
  assert.equal(games.parseRandomCount("10"), 10);
  assert.equal(games.parseRandomCount("0"), 1);
  assert.equal(games.parseRandomCount("999"), 20);
  assert.equal(games.parseRandomCount("abc"), 5);

  assert.equal(games.nextLetter("Москва"), "а");
  assert.equal(games.nextLetter("Пермь"), "м");
  assert.equal(games.nextLetter("Чебоксары"), "р");
  assert.equal(games.nextLetter("Орёл"), "л");
  assert.equal(games.nextLetter("Йошкар-Ола"), "а");
  assert.equal(games.nextLetter("дождь"), "д");
  assert.equal(games.nextLetter("музей"), "й");
  assert.equal(games.nextLetter("час"), "с");
});

test("справочники: города и слова покрывают буквы для игры, дублей нет", () => {
  assert.ok(CITIES.length >= 100);
  assert.ok(WORDS.length >= 200);
  for (const [label, entries, pattern] of [
    ["город", CITIES, /^[А-ЯЁа-яё]+(?:[ -][А-ЯЁа-яё]+)*$/u],
    ["слово", WORDS, /^[А-ЯЁа-яё-]+$/u]
  ]) {
    entries.forEach((entry, index) => {
      assert.equal(typeof entry, "string", `${label} ${index + 1} — строка`);
      assert.match(entry, pattern, `${label} ${index + 1} содержит только допустимые символы`);
    });
  }
  const cityKeys = new Set(CITIES.map(c => games.norm(c)));
  assert.equal(cityKeys.size, CITIES.length, "города без дублей");
  const wordKeys = new Set(WORDS.map(w => games.norm(w)));
  assert.equal(wordKeys.size, WORDS.length, "слова без дублей");
  // Для каждой буквы, с которой может начаться ход, есть хотя бы один город и слово.
  for (const letter of "абвгдежзийклмнопрстуфхцчшщэюя".split("")) {
    assert.ok(games.CITY_ENTRIES.some(e => e.first === letter), "нет города на " + letter);
    assert.ok(games.WORD_ENTRIES.some(e => e.first === letter), "нет слова на " + letter);
  }
});

test("/AstroAI Games: меню со списком игр, выключает режим Talk", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games")), true);
  const text = f.messages[0].text;
  assert.match(text, /AstroAI Games/);
  assert.match(text, /random/);
  assert.match(text, /cities/);
  assert.match(text, /chain/);
  assert.match(text, /Games stop/);
  assert.equal(f.stopped.length, 1, "команда Games выключает Talk");
  assert.equal(f.session(), null, "меню не создаёт игровую сессию");
});

test("неизвестная игра отвечает подсказкой со списком", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games quiz")), true);
  assert.match(f.messages[0].text, /Такой игры пока нет/);
  assert.match(f.messages[0].text, /cities/);
  assert.equal(f.session(), null);
});

test("random: генерирует N случайных слов, количество ограничено 1..20, сессию не создаёт", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games random")), true);
  const defaultText = f.messages[0].text;
  assert.match(defaultText, /Случайные слова<\/b> \(5\)/);
  assert.match(defaultText, /1\. арбуз/);
  assert.equal((defaultText.match(/^\d+\. /gm) || []).length, 5);

  await f.run(msg(p, "/AstroAI Games random 3"));
  assert.match(f.messages[1].text, /\(3\)/);
  assert.equal((f.messages[1].text.match(/^\d+\. /gm) || []).length, 3);

  await f.run(msg(p, "/AstroAI Games random 100"));
  assert.match(f.messages[2].text, /\(20\)/, "не больше 20 слов за раз");

  await f.run(msg(p, "/AstroAI Games random 0"));
  assert.match(f.messages[3].text, /\(1\)/, "не меньше одного слова");

  assert.equal(await f.run(msg(p, "просто текст")), false, "после random обычный текст не перехватывается");
  assert.equal(f.session(), null);
});

test("города: бот начинает партию, игрок отвечает городом на нужную букву", async () => {
  const f = fixture(); // rng=0 → детерминированный выбор
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games cities")), true);
  const start = f.messages[0].text;
  assert.match(start, /Игра «Города»/);
  assert.match(start, /Я начинаю: <b>Абакан<\/b>/);
  assert.match(start, /город на букву «Н»/);
  assert.deepEqual(f.session(), { game: "cities", used: ["абакан"], nextLetter: "н" });

  assert.equal(await f.run(msg(p, "Новосибирск")), true);
  const reply = f.messages[1].text;
  assert.match(reply, /Новосибирск<\/b> принят/);
  assert.match(reply, /Мой ответ: <b>Казань<\/b>/);
  assert.match(reply, /город на букву «Н»/);
  const state = f.session();
  assert.equal(state.game, "cities");
  assert.ok(state.used.includes("новосибирск") && state.used.includes("казань"));
  assert.equal(state.nextLetter, "н");

  // Неверная буква, незнакомый город и повтор города — сессия остаётся, ход не засчитан.
  assert.equal(await f.run(msg(p, "Москва")), true);
  assert.match(f.messages[2].text, /Нужен город на букву «Н»/);
  assert.equal(await f.run(msg(p, "Атлантида")), true);
  assert.match(f.messages[3].text, /Не знаю город/);
  assert.equal(await f.run(msg(p, "новосибирск")), true);
  assert.match(f.messages[4].text, /уже был/);
  assert.ok(f.session(), "после ошибок сессия жива");
});

test("города: свой первый город, незнакомый город и сдача", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games cities Неведомск")), true);
  assert.match(f.messages[0].text, /Не знаю город/);
  assert.equal(f.session(), null, "игра не начата с незнакомым городом");

  assert.equal(await f.run(msg(p, "/AstroAI Games cities Москва")), true);
  assert.match(f.messages[1].text, /Ты назвал: <b>Москва<\/b>/);
  assert.match(f.messages[1].text, /Мой ответ: <b>Абакан<\/b>/);
  assert.match(f.messages[1].text, /город на букву «Н»/);

  // Повтор уже использованного города (своя буква совпадает: «Новосибирск» использовал бот)
  assert.equal(await f.run(msg(p, "сдаюсь")), true);
  assert.match(f.messages[2].text, /сдался — я победил/);
  assert.equal(f.session(), null, "после сдачи сессия удалена");
  assert.equal(await f.run(msg(p, "Новосибирск")), false, "вне игры обычный текст не перехватывается");
});

test("города: повтор города, который уже называли, не принимается", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games cities Новосибирск")), true);
  assert.match(f.messages[0].text, /Мой ответ: <b>Казань<\/b>/);
  assert.equal(f.session().nextLetter, "н");
  assert.equal(await f.run(msg(p, "Новосибирск")), true);
  assert.match(f.messages[1].text, /уже был/);
});

test("города: если у бота кончились города на букву — игрок побеждает", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Games cities"));
  const key = Array.from(f.cache.map.keys())[0];
  // Игрок называет «Новосибирск» (на «к»), а все города на «К» уже «использованы» ботом.
  const kCities = games.CITY_ENTRIES.filter(e => e.first === "к").map(e => e.key);
  const session = f.cache.map.get(key).value;
  session.used = ["абакан", ...kCities.filter(k => k !== "новосибирск")];
  session.nextLetter = "н";
  f.cache.map.set(key, { value: session, exp: 0 });
  assert.equal(await f.run(msg(p, "Новосибирск")), true);
  assert.match(f.messages[1].text, /Новосибирск<\/b> принят/);
  assert.match(f.messages[1].text, /ты победил/);
  assert.equal(f.session(), null, "после победы сессия закрыта");
});

test("цепочка слов: бот начинает, игрок продолжает, ошибки не засчитываются", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games chain")), true);
  const start = f.messages[0].text;
  assert.match(start, /Игра «Цепочка слов»/);
  assert.match(start, /Я начинаю: <b>арбуз<\/b>/);
  assert.match(start, /словом на букву «З»/);
  assert.deepEqual(f.session(), { game: "chain", used: ["арбуз"], nextLetter: "з" });

  assert.equal(await f.run(msg(p, "кот")), true);
  assert.match(f.messages[1].text, /Нужно слово на букву «З»/);

  assert.equal(await f.run(msg(p, "забор 123")), true);
  assert.match(f.messages[2].text, /Нужно одно слово русскими буквами/);

  assert.equal(await f.run(msg(p, "Забор")), true);
  assert.match(f.messages[3].text, /Забор<\/b> — принято/);
  assert.match(f.messages[3].text, /Мой ответ: <b>радуга<\/b>/);
  assert.match(f.messages[3].text, /Твоя буква — «А»/);
  assert.equal(f.session().nextLetter, "а");

  assert.equal(await f.run(msg(p, "арбуз")), true);
  assert.match(f.messages[4].text, /уже было/);

  assert.equal(await f.run(msg(p, "автобус")), true);
  assert.match(f.messages[5].text, /автобус<\/b> — принято/);
  assert.match(f.messages[5].text, /Мой ответ: <b>сад<\/b>/);
});

test("цепочка слов: старт со своего слова, неверный ввод и выход командой", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games chain 123")), true);
  assert.match(f.messages[0].text, /Нужно одно слово русскими буквами/);
  assert.equal(f.session(), null);

  assert.equal(await f.run(msg(p, "/AstroAI Games chain кот")), true);
  assert.match(f.messages[1].text, /Ты назвал: <b>кот<\/b>/);
  assert.match(f.messages[1].text, /Мой ответ: <b>таблетка<\/b>/);
  assert.match(f.messages[1].text, /словом на букву «А»/);

  assert.equal(await f.run(msg(p, "/AstroAI Games stop")), true);
  assert.match(f.messages[2].text, /Игра завершена/);
  assert.equal(f.session(), null);
  assert.equal(await f.run(msg(p, "автобус")), false);

  assert.equal(await f.run(msg(p, "/AstroAI Games stop")), true);
  assert.match(f.messages[3].text, /активной игры нет/);
});

test("цепочка слов: если боту нечем продолжить — победа игрока", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Games chain"));
  const key = Array.from(f.cache.map.keys())[0];
  const session = f.cache.map.get(key).value;
  // Все слова на «Г» уже использованы, игрок называет «юг» → боту нужен ответ на «Г».
  session.used = games.WORD_ENTRIES.filter(e => e.first === "г").map(e => e.key);
  session.nextLetter = "ю";
  f.cache.map.set(key, { value: session, exp: 0 });
  assert.equal(await f.run(msg(p, "юг")), true);
  assert.match(f.messages[1].text, /юг<\/b> — принято/);
  assert.match(f.messages[1].text, /ты победил/);
  assert.equal(f.session(), null);
});

test("другая команда заканчивает активную игру и обрабатывается дальше", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Games cities"));
  assert.ok(f.session());
  assert.equal(await f.run(msg(p, "/AstroAI Calculator 2+2")), false);
  assert.equal(f.session(), null, "команда вне Games сбрасывает игру");
  assert.equal(await f.run(msg(p, "Новосибирск")), false);
});

test("группа: команда работает, ход принимается только реплаем на сообщение бота", async () => {
  const f = fixture();
  const g = peer("group");
  assert.equal(await f.run(msg(g, "/AstroAI@AstroAI_1324bot Games cities", {
    message_id: 21, is_topic_message: true, message_thread_id: 77
  })), true);
  assert.match(f.messages[0].text, /Я начинаю: <b>Абакан<\/b>/);
  assert.deepEqual(f.messages[0].reply_parameters, { message_id: 21, allow_sending_without_reply: true });
  assert.equal(f.messages[0].message_thread_id, 77);

  // Без реплая и не командой — не наше сообщение.
  assert.equal(await f.run(msg(g, "Новосибирск")), false);
  // Реплай на чужое сообщение — тоже не наше.
  assert.equal(await f.run(msg(g, "Новосибирск", { reply_to_message: { from: { id: 555 }, message_id: 8 } })), false);
  assert.equal(f.messages.length, 1);

  // Реплай на сообщение бота — ход принят.
  assert.equal(await f.run(msg(g, "Новосибирск", {
    message_id: 22, is_topic_message: true, message_thread_id: 77,
    reply_to_message: { from: { id: 987654 }, message_id: 900 }
  })), true);
  assert.match(f.messages[1].text, /Новосибирск<\/b> принят/);
  assert.deepEqual(f.messages[1].reply_parameters, { message_id: 22, allow_sending_without_reply: true });
  assert.equal(f.messages[1].message_thread_id, 77);
});

test("пересланные и анонимные сообщения не запускают игру и не двигают её", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Games random", { forward_origin: { type: "user" } })), true);
  assert.equal(f.messages.length, 0);
  assert.equal(await f.run(msg(p, "/AstroAI Games cities", { sender_chat: { id: -100 } })), true);
  assert.equal(f.messages.length, 0);
  assert.equal(f.session(), null);

  // В активной игре пересланное сообщение не считается ходом.
  await f.run(msg(p, "/AstroAI Games cities"));
  assert.equal(await f.run(msg(p, "Новосибирск", { forward_origin: { type: "user" } })), false);
  assert.equal(f.messages.length, 1);
});

test("реальный webhook: /AstroAI Games random и партия в города без походов в интернет", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = {
    TELEGRAM_TOKEN: "776655:synthetic-games",
    BOT_WEBHOOK_SECRET: "games-webhook-secret",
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
    if (url.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ url, body: JSON.parse(opts.body) });
      return Response.json({ ok: true, result: { message_id: 700 + telegramCalls.length } });
    }
    externalCalls += 1;
    throw new Error("Unexpected external call: " + url);
  };
  const userId = 838383;
  async function run(text) {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "games-webhook-secret" },
      body: { update_id: 1, message: { message_id: 1, text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Тест" } } }
    };
    const res = { status(code) { status = code; return this; }, json(value) { return value; }, send(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  try {
    await run("/AstroAI Games random 3");
    assert.equal(externalCalls, 0, "игры не делают запросов в интернет");
    assert.equal(telegramCalls.length, 1);
    assert.match(telegramCalls[0].url, /\/sendMessage$/);
    assert.equal(telegramCalls[0].body.chat_id, userId);
    assert.match(telegramCalls[0].body.text, /Случайные слова<\/b> \(3\)/);

    await run("/AstroAI Games cities");
    assert.equal(externalCalls, 0);
    const startText = telegramCalls.at(-1).body.text;
    assert.match(startText, /Игра «Города»/);
    const m = startText.match(/<b>([^<]+)<\/b>\.\nТвой ход — назови город на букву «([А-ЯЁ])»/);
    assert.ok(m, "в стартовом сообщении есть город и буква");
    const starter = games.norm(m[1]);
    const letter = m[2].toLowerCase();
    const candidate = games.CITY_ENTRIES.find(e => e.first === letter && e.key !== starter);
    assert.ok(candidate, "в словаре есть город на нужную букву");

    await run(candidate.name);
    assert.equal(externalCalls, 0);
    const moveText = telegramCalls.at(-1).body.text;
    assert.match(moveText, new RegExp(candidate.name.replace(/[-]/g, "\\-") + "</b> принят|ты победил"));
    assert.equal(telegramCalls.at(-1).body.chat_id, userId);

    await run("/AstroAI Games stop");
    assert.match(telegramCalls.at(-1).body.text, /Игра завершена|активной игры нет/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
