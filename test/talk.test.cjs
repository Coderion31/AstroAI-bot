"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const talk = require("../lib/talk.cjs");

let seq = 700000;
function peer(type = "private") {
  seq += 1;
  return type === "private"
    ? { chat: { id: seq, type: "private" }, from: { id: seq, first_name: "Аня" } }
    : { chat: { id: -(seq + 900000), type: "supergroup" }, from: { id: seq, first_name: "Иван" } };
}

function msg(p, text, extra = {}) {
  return Object.assign({ chat: p.chat, from: p.from, text, message_id: 10 }, extra);
}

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

const okReply = content => Response.json({ choices: [{ message: { role: "assistant", content } }] });

function fixture(options = {}) {
  const cache = createCache();
  const messages = [];
  const calls = [];
  const tasks = [];
  let replyBuffer = null;
  const fetcher = async (url, opts) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : null });
    if (typeof options.reply === "function") return options.reply(url, opts, calls.length);
    if (options.reply && typeof options.reply.clone === "function") {
      if (!replyBuffer) replyBuffer = options.reply.arrayBuffer();
      const buffer = await replyBuffer;
      return new Response(buffer, {
        status: options.reply.status,
        statusText: options.reply.statusText,
        headers: options.reply.headers
      });
    }
    return options.reply || okReply("Привет! Чем помочь?");
  };
  const ctx = {
    send: async data => { messages.push(data); return { ok: true, result: { message_id: 700 + messages.length } }; },
    getCache: () => cache,
    token: "987654:SYNTHETIC",
    botUsername: "AstroAI_1324bot",
    config: { url: talk.DEFAULT_API_URL, model: talk.DEFAULT_MODEL, apiKey: "test-key" },
    fetcher,
    defer: promise => tasks.push(promise)
  };
  return {
    cache, messages, calls, tasks, ctx,
    run: async message => {
      const result = await talk.handle(message, ctx);
      await Promise.all(tasks.splice(0));
      return result;
    }
  };
}

test("parseCommand распознаёт /AstroAI Talk, /talk и подкоманды, но не чужие команды", () => {
  assert.deepEqual(talk.parseCommand("/AstroAI Talk"), { action: "start" });
  assert.deepEqual(talk.parseCommand("/AstroAI Talk Привет!"), { action: "say", text: "Привет!" });
  assert.deepEqual(talk.parseCommand("/AstroAI@AstroAI_1324bot Talk напиши калькулятор на Python"),
    { action: "say", text: "напиши калькулятор на Python" });
  assert.deepEqual(talk.parseCommand("/talk стоп"), { action: "stop" });
  assert.deepEqual(talk.parseCommand("/AstroAI Talk STOP!"), { action: "stop" });
  assert.deepEqual(talk.parseCommand("/AstroAI Talk очистить"), { action: "clear" });
  assert.deepEqual(talk.parseCommand("/AstroAI Talk help"), { action: "help" });
  assert.equal(talk.parseCommand("/AstroAI@OtherBot Talk привет", "AstroAI_1324bot"), null);
  assert.equal(talk.parseCommand("/AstroAI Calculator 2+2"), null);
  assert.equal(talk.parseCommand("/AstroAI Talkative привет"), null);
  assert.equal(talk.parseCommand("/AstroAI Music Talk"), null);
  assert.equal(talk.parseCommand("просто текст"), null);
});

test("личка: /AstroAI Talk с вопросом отвечает, форматирует код и помнит контекст", async () => {
  const f = fixture({
    reply: okReply("Вот калькулятор на Python:\n```python\nprint(2 + 2)\nfor x in [1, 2]:\n    if x < 2:\n        print(x)\n```\nЗапусти его в любом редакторе.")
  });
  const p = peer();

  assert.equal(await f.run(msg(p, "/AstroAI Talk Привет! Напиши калькулятор на Python")), true);
  assert.equal(f.calls.length, 1);
  const call = f.calls[0];
  assert.equal(call.url, "https://nixoryabuse.eu.cc/v1/chat/completions");
  assert.equal(call.opts.method, "POST");
  assert.equal(call.opts.redirect, "error");
  assert.equal(call.opts.headers.Authorization, "Bearer test-key");
  assert.equal(call.opts.headers["Content-Type"], "application/json");
  assert.equal(call.body.model, "deepseek-v4.1-flash-1214:delta");
  assert.equal(call.body.private, undefined);
  assert.equal(call.body.referrer, undefined);
  assert.equal(call.body.messages[0].role, "system");
  assert.match(call.body.messages[0].content, /Аня/);
  assert.deepEqual(call.body.messages[1], { role: "user", content: "Привет! Напиши калькулятор на Python" });

  const reply = f.messages[0];
  assert.equal(reply.chat_id, undefined);
  assert.match(reply.text, /<pre><code class="language-python">/);
  assert.match(reply.text, /&lt; 2/);
  assert.ok(!reply.text.includes("if x < 2"));
  assert.deepEqual(reply.link_preview_options, { is_disabled: true });
  assert.deepEqual(reply.reply_parameters, { message_id: 10, allow_sending_without_reply: true });

  assert.equal(await f.run(msg(p, "А теперь добавь деление", { message_id: 11 })), true);
  assert.equal(f.calls.length, 2);
  const second = f.calls[1].body.messages;
  assert.equal(second.length, 4);
  assert.deepEqual(second[1], { role: "user", content: "Привет! Напиши калькулятор на Python" });
  assert.equal(second[2].role, "assistant");
  assert.match(second[2].content, /калькулятор/);
  assert.deepEqual(second[3], { role: "user", content: "А теперь добавь деление" });
});

test("личка без режима: обычный текст не перехватывается, а упоминание бота начинает разговор", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "Виктор Цой — Группа крови")), false);
  assert.equal(f.calls.length, 0);

  assert.equal(await f.run(msg(p, "@AstroAI_1324bot привет, как дела?")), true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].body.messages.at(-1), { role: "user", content: "привет, как дела?" });

  assert.equal(await f.run(msg(p, "чем занимаешься?")), true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.messages[0].text.includes("Привет! Чем помочь?"), true);
});

test("stop выключает режим и чистит контекст, clear чистит только контекст", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Talk первый вопрос"));
  await f.run(msg(p, "второй вопрос"));
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].body.messages.length, 4);

  assert.equal(await f.run(msg(p, "/AstroAI Talk clear")), true);
  assert.match(f.messages.at(-1).text, /очищен/);
  await f.run(msg(p, "третий вопрос"));
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].body.messages.length, 2);

  assert.equal(await f.run(msg(p, "/AstroAI Talk stop")), true);
  assert.match(f.messages.at(-1).text, /режима разговора/);
  assert.equal(await f.run(msg(p, "просто песня")), false);
  assert.equal(f.calls.length, 3);
});

test("/AstroAI Talk без текста включает режим, повторно — напоминает; help не включает", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Talk help")), true);
  assert.match(f.messages.at(-1).text, /AstroAI Talk/);
  assert.equal(f.calls.length, 0);
  // help не включил режим
  assert.equal(await f.run(msg(p, "как дела?")), false);
  assert.equal(f.calls.length, 0);

  assert.equal(await f.run(msg(p, "/AstroAI Talk")), true);
  assert.match(f.messages.at(-1).text, /Режим разговора включён/);
  assert.equal(f.calls.length, 0);
  assert.equal(await f.run(msg(p, "/AstroAI Talk")), true);
  assert.match(f.messages.at(-1).text, /уже включён/);
  assert.equal(f.calls.length, 0);
});

test("другая команда выключает режим разговора и не уходит в ИИ", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Talk привет"));
  assert.equal(f.calls.length, 1);
  assert.equal(await f.run(msg(p, "/AstroAI Calculator 2+2")), false);
  assert.equal(f.calls.length, 1);
  assert.equal(await f.run(msg(p, "ещё сообщение")), false);
  assert.equal(f.calls.length, 1);
});

test("группа: без режима молчит, по команде и упоминанию отвечает в тему, продолжает по реплаю", async () => {
  const f = fixture();
  const g = peer("group");
  const other = { id: 555, first_name: "Пётр" };

  assert.equal(await f.run(msg(g, "обычное сообщение в группе")), false);
  assert.equal(f.calls.length, 0);

  assert.equal(await f.run(msg(g, "/AstroAI@AstroAI_1324bot Talk Привет всем", { message_id: 21 })), true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].body.messages.at(-1), { role: "user", content: "Привет всем" });
  assert.deepEqual(f.messages[0].reply_parameters, { message_id: 21, allow_sending_without_reply: true });

  // без реплая боту и без упоминания — молчим
  assert.equal(await f.run(msg(g, "просто болтаю с друзьями")), false);
  assert.equal(f.calls.length, 1);

  // реплай на чужое сообщение — не наш
  assert.equal(await f.run(msg(g, "ответ другому", { reply_to_message: { from: other, message_id: 5 } })), false);
  assert.equal(f.calls.length, 1);

  // реплай на сообщение бота — продолжаем разговор
  assert.equal(await f.run(msg(g, "Расскажи анекдот", {
    message_id: 22,
    reply_to_message: { from: { id: 987654 }, message_id: 700 }
  })), true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].body.messages.length, 4);
  assert.deepEqual(f.messages[1].reply_parameters, { message_id: 22, allow_sending_without_reply: true });

  // в теме (топике) разговор отдельный, ответ приходит в тот же топик
  assert.equal(await f.run(msg(g, "/AstroAI Talk Привет из темы", {
    message_id: 23,
    is_topic_message: true,
    message_thread_id: 77
  })), true);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[2].body.messages.length, 2);
  assert.equal(f.messages[2].message_thread_id, 77);

  // упоминание бота перехватывает сообщение и вырезает @ник
  assert.equal(await f.run(msg(g, "@AstroAI_1324bot что ты умеешь?")), true);
  assert.equal(f.calls.length, 4);
  assert.deepEqual(f.calls[3].body.messages.at(-1), { role: "user", content: "что ты умеешь?" });

  // упоминание другого бота — не наше
  assert.equal(await f.run(msg(g, "@OtherBot привет")), false);
  assert.equal(f.calls.length, 4);
});

test("группа: чужой /AstroAI@OtherBot Talk игнорируется, пересланное и анонимное — тоже", async () => {
  const f = fixture();
  const g = peer("group");
  assert.equal(await talk.handle(msg(g, "/AstroAI@OtherBot Talk привет"), f.ctx), false);
  assert.equal(f.calls.length, 0);

  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Talk привет", { forward_origin: { type: "user" } })), true);
  assert.equal(f.calls.length, 0);
  assert.equal(f.messages.length, 0);
  assert.equal(await f.run(msg(p, "/AstroAI Talk привет", { sender_chat: { id: -100 } })), true);
  assert.equal(f.calls.length, 0);
});

test("лимит ИИ-сервиса: сообщение с паузой, без автоповторов и без сохранения контекста", async () => {
  const f = fixture({
    reply: new Response("Free limit reached: PRIVATE_TEST", { status: 402, headers: { "retry-after": "17" } })
  });
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Talk привет")), true);
  assert.equal(f.calls.length, 1);
  assert.match(f.messages.at(-1).text, /через 17 сек/);
  assert.ok(!f.messages.at(-1).text.includes("PRIVATE_TEST"));

  // во время паузы второй запрос не уходит в сеть
  assert.equal(await f.run(msg(p, "ещё вопрос")), true);
  assert.equal(f.calls.length, 1);
  assert.match(f.messages.at(-1).text, /Подожди ещё \d+ сек/);

  assert.equal(talk.retrySeconds("17"), 17);
  assert.equal(talk.retrySeconds(null), 45);
  assert.equal(talk.retrySeconds("0"), 45);
  assert.equal(talk.retrySeconds("Thu, 01 Jan 2026 00:02:00 GMT", Date.parse("2026-01-01T00:00:00Z")), 120);
  assert.equal(talk.retrySeconds("999999"), 300);
});

test("ошибки ИИ-сервиса: перебор всех моделей и вежливый отказ без утечки тела ответа", async () => {
  const bad = [
    new Response("PRIVATE_TEST".repeat(200), { status: 500 }),
    new Response("not json PRIVATE_TEST", { headers: { "content-type": "application/json" } }),
    Response.json({ choices: [] }),
    Response.json({ choices: [{ message: { content: "   " } }] }),
    new Response("x".repeat(talk.MAX_HTML * 100), { headers: { "content-length": "300000" } })
  ];
  for (const reply of bad) {
    const f = fixture({ reply });
    const p = peer();
    assert.equal(await f.run(msg(p, "/AstroAI Talk привет")), true);
    assert.equal(f.calls.length, talk.MODELS.length, "при ошибке пробуются все модели");
    assert.deepEqual(f.calls.map(call => call.body.model), talk.MODELS);
    const text = f.messages.at(-1).text;
    assert.match(text, /Не смог получить ответ/);
    assert.ok(!text.includes("PRIVATE_TEST"));
  }

  const net = fixture({ reply: () => { throw new Error("PRIVATE_TEST"); } });
  assert.equal(await net.run(msg(peer(), "/AstroAI Talk привет")), true);
  assert.equal(net.calls.length, talk.MODELS.length);
  assert.match(net.messages.at(-1).text, /Не смог получить ответ/);
  assert.ok(!net.messages.at(-1).text.includes("PRIVATE_TEST"));
});

test("слишком длинный запрос не отправляется в ИИ", async () => {
  const f = fixture();
  const p = peer();
  assert.equal(await f.run(msg(p, "/AstroAI Talk " + "а".repeat(talk.MAX_INPUT + 1))), true);
  assert.equal(f.calls.length, 0);
  assert.match(f.messages.at(-1).text, /Сократи до 1500/);
});

test("форматирование ответа: HTML экранируется, код в <pre>, длинный ответ обрезается", () => {
  assert.equal(talk.formatAnswer("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;");
  assert.equal(talk.formatAnswer("Вызови `print()` в Python"), "Вызови <code>print()</code> в Python");
  assert.equal(talk.formatAnswer("```js\nconst a = 1 < 2;\n```"), '<pre><code class="language-js">const a = 1 &lt; 2;</code></pre>');
  assert.equal(talk.formatAnswer("```\nкод без языка\n```"), "<pre>код без языка</pre>");
  // незакрытый блок кода всё равно закрывается
  assert.equal(talk.formatAnswer("```python\nprint(1)"), '<pre><code class="language-python">print(1)</code></pre>');
  assert.equal(talk.formatAnswer(""), "");

  const long = talk.fitAnswer("строка с <тегом> и `кодом`\n".repeat(600));
  assert.ok(long.length <= talk.MAX_HTML);
  assert.match(long, /\(ответ сокращён\)$/);
  assert.ok(talk.fitAnswer("короткий ответ").length <= talk.MAX_HTML);

  const f = fixture({ reply: okReply("Очень длинный ответ. ".repeat(1000)) });
  return f.run(msg(peer(), "/AstroAI Talk расскажи подробно")).then(() => {
    const sent = f.messages.at(-1).text;
    assert.ok(sent.length <= talk.MAX_HTML + 100);
    assert.match(sent, /ответ сокращён/);
  });
});

test("если Telegram не принял HTML, ответ уходит простым текстом", async () => {
  const f = fixture({ reply: okReply("```python\nprint(1 < 2)\n```") });
  const sent = [];
  f.ctx.send = async data => {
    sent.push(data);
    return { ok: sent.length > 1 };
  };
  await f.run(msg(peer(), "/AstroAI Talk покажи код"));
  assert.equal(sent.length, 2);
  assert.match(sent[0].text, /<pre>/);
  assert.equal(sent[1].parse_mode, undefined);
  assert.ok(sent[1].text.includes("print(1 < 2)"));
});

test("активные модели Nixory подключены; GPT-6 Luna и Claude Haiku отключены", () => {
  assert.deepEqual(talk.MODELS, [
    "deepseek-v4.1-flash-1017:omicron",
    "glm-5.3-flash:omicron",
    "glm-5.3-flash:pi",
    "gemini-3.8-flash:beta",
    "deepseek-v4.1-flash-1214",
    "deepseek-v4.1-flash:delta",
    "deepseek-v4.1-flash-1214:delta"
  ]);
  assert.equal(talk.MODEL_CATALOG.length, 7);
  assert.ok(!talk.MODELS.includes("gpt-6-luna:delta"));
  assert.ok(!talk.MODELS.some(id => id.startsWith("claude-haiku")));
  assert.deepEqual(talk.configFromEnv({}).models, talk.MODELS);
  for (const id of talk.MODELS) assert.ok(talk.MODEL_CATALOG.some(item => item.id === id));
});

test("автовыбор модели по типу запроса: разговор, код, расчёты, творчество, документы", () => {
  const pick = text => talk.selectModel([{ role: "user", content: text }]);
  assert.equal(pick("Привет! Как дела?"), "deepseek-v4.1-flash-1017:omicron");
  assert.equal(pick("Напиши калькулятор на Python"), "deepseek-v4.1-flash-1214:delta");
  assert.equal(pick("Исправь ошибку в JavaScript коде"), "deepseek-v4.1-flash-1214:delta");
  assert.equal(pick("Посчитай уравнение и объясни формулу"), "deepseek-v4.1-flash:delta");
  assert.equal(pick("Придумай поздравление в стихах"), "gemini-3.8-flash:beta");
  assert.equal(pick("Сделай конспект и пошаговый план документа"), "glm-5.3-flash:omicron");
  assert.equal(pick("Привет"), "deepseek-v4.1-flash-1017:omicron");

  // Короткая реплика продолжает тему предыдущего запроса.
  assert.equal(talk.selectModel([
    { role: "user", content: "Напиши калькулятор на Python" },
    { role: "assistant", content: "Вот код..." },
    { role: "user", content: "а пример?" }
  ]), "deepseek-v4.1-flash-1214:delta");

  const candidates = talk.modelCandidates([{ role: "user", content: "Привет" }], { model: talk.DEFAULT_MODEL });
  assert.deepEqual(candidates, talk.MODELS);
});

test("fallback: если первая модель не работает, отвечает следующая", async () => {
  const seen = [];
  const f = fixture({
    reply: async (url, opts) => {
      const body = JSON.parse(opts.body);
      seen.push(body.model);
      if (seen.length === 1) return new Response("PRIVATE_TEST", { status: 500 });
      return okReply("Ответ резервной модели");
    }
  });
  await f.run(msg(peer(), "/AstroAI Talk привет"));
  assert.deepEqual(seen, ["deepseek-v4.1-flash-1017:omicron", "glm-5.3-flash:omicron"]);
  assert.equal(f.messages.at(-1).text, "Ответ резервной модели");
});

test("fallback: TALK_MODEL остаётся основной моделью, но при сбое пробуются остальные", async () => {
  const seen = [];
  const cfg = talk.configFromEnv({ TALK_API_KEY: "secret-key", TALK_MODEL: "my-model" });
  const f = fixture({
    reply: async (url, opts) => {
      const body = JSON.parse(opts.body);
      seen.push(body.model);
      if (seen.length === 1) return new Response("PRIVATE_TEST", { status: 502 });
      return okReply("Резерв после my-model");
    }
  });
  f.ctx.config = cfg;
  await f.run(msg(peer(), "/AstroAI Talk привет"));
  assert.equal(seen[0], "my-model");
  assert.equal(seen[1], "deepseek-v4.1-flash-1017:omicron");
  assert.equal(f.messages.at(-1).text, "Резерв после my-model");
});

test("configFromEnv: по умолчанию Nixory, ключ и модель из env, небезопасный URL отбрасывается", async () => {
  const defaults = talk.configFromEnv({});
  assert.equal(defaults.url, "https://nixoryabuse.eu.cc/v1/chat/completions");
  assert.equal(defaults.model, "deepseek-v4.1-flash-1017:omicron");
  assert.equal(defaults.apiKey, "");

  const custom = talk.configFromEnv({
    TALK_API_URL: "https://llm.example.com/v1/chat/completions",
    TALK_API_KEY: "secret-key",
    TALK_MODEL: "my-model"
  });
  assert.equal(custom.url, "https://llm.example.com/v1/chat/completions");
  assert.equal(custom.apiKey, "secret-key");
  assert.equal(custom.model, "my-model");

  for (const url of ["http://insecure.example/v1", "https://user:pass@example.com/v1", "not a url"]) {
    assert.equal(talk.configFromEnv({ TALK_API_URL: url }).url, talk.DEFAULT_API_URL);
  }

  const f = fixture({
    reply: async (url, opts) => {
      assert.equal(opts.headers.Authorization, "Bearer secret-key");
      return okReply("Ответ модели");
    }
  });
  f.ctx.config = custom;
  await f.run(msg(peer(), "/AstroAI Talk привет"));
  assert.equal(f.messages.at(-1).text, "Ответ модели");
});

test("без TALK_API_KEY запрос к ИИ не отправляется", async () => {
  const f = fixture();
  f.ctx.config = talk.configFromEnv({});
  assert.equal(await f.run(msg(peer(), "/AstroAI Talk привет")), true);
  assert.equal(f.calls.length, 0);
  assert.match(f.messages.at(-1).text, /не настроен/);
  assert.match(f.messages.at(-1).text, /TALK_API_KEY/);

  const r = await talk.askAI([{ role: "user", content: "привет" }], { url: talk.DEFAULT_API_URL, model: talk.DEFAULT_MODEL, apiKey: "" }, () => {
    throw new Error("fetcher must not be called");
  });
  assert.deepEqual(r, { notConfigured: true });
});

test("история ограничена: после серии реплик в запрос уходит не больше MAX_HISTORY прошлых сообщений", async () => {
  const f = fixture();
  const p = peer();
  await f.run(msg(p, "/AstroAI Talk старт"));
  for (let i = 0; i < 10; i += 1) await f.run(msg(p, "реплика " + i));
  assert.equal(f.calls.length, 11);
  const sent = f.calls.at(-1).body.messages;
  assert.equal(sent.length, talk.MAX_HISTORY + 2);
  assert.equal(sent[0].role, "system");
  assert.equal(sent.at(-1).role, "user");
  assert.equal(sent.at(-1).content, "реплика 9");
});

test("реальный webhook: /AstroAI Talk уходит в ИИ и отвечает в чат", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const token = "998877:synthetic-talk";
  const settings = {
    TELEGRAM_TOKEN: token,
    BOT_WEBHOOK_SECRET: "talk-webhook-secret",
    BOT_USERNAME: "AstroAI_1324bot",
    VERCEL_ENV: "production",
    GINT_ACTIVATION: "",
    TALK_API_KEY: "synthetic-key"
  };
  const old = {};
  for (const key of ["TALK_API_URL", "TALK_API_KEY", "TALK_MODEL"]) { old[key] = process.env[key]; delete process.env[key]; }
  for (const [key, value] of Object.entries(settings)) { old[key] = process.env[key]; process.env[key] = value; }
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, body });
    if (url === "https://nixoryabuse.eu.cc/v1/chat/completions") {
      assert.equal(opts.headers.Authorization, "Bearer synthetic-key");
      return Response.json({ choices: [{ message: { content: "Привет! Я на связи." } }] });
    }
    if (url.endsWith("/sendChatAction")) return Response.json({ ok: true, result: true });
    if (url.endsWith("/sendMessage")) return Response.json({ ok: true, result: { message_id: 900 } });
    throw new Error("Unexpected synthetic endpoint: " + url);
  };
  const userId = 424242;
  async function run(message) {
    let status;
    const req = {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "talk-webhook-secret" },
      body: { update_id: 1, message }
    };
    const res = { status(code) { status = code; return this; }, json(value) { return value; }, send(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  try {
    await run({ message_id: 1, text: "/AstroAI Talk Привет", chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Тест" } });
    for (let i = 0; i < 100 && !calls.some(c => c.url.endsWith("/sendMessage")); i += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const aiCall = calls.find(c => c.url === "https://nixoryabuse.eu.cc/v1/chat/completions");
    assert.ok(aiCall);
    assert.deepEqual(aiCall.body.messages.at(-1), { role: "user", content: "Привет" });
    const sent = calls.find(c => c.url.endsWith("/sendMessage"));
    assert.ok(sent);
    assert.equal(sent.body.chat_id, userId);
    assert.match(sent.body.text, /Я на связи/);
    assert.equal(sent.body.parse_mode, "HTML");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
