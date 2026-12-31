"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMusic, naturalQuery, matchingTracks, privateTracks, ARCHIVE } = require("../lib/music.cjs");

const OWNER = 700001;
const OTHER = 700002;
const GROUP = -100700003;
const F1 = "synthetic_audio_file_id_AAAA";
const F2 = "synthetic_audio_file_id_BBBB";
const F3 = "synthetic_audio_file_id_CCCC";
const fakeLibrary = [
  { ownerId: OWNER, title: "Blue Window", artist: "Synthetic Artist", fileId: F1, source: "user-provided-authorized" },
  { ownerId: OWNER, title: "Blue Window", artist: "Second Artist", fileId: F2, source: "user-provided-authorized" },
  { ownerId: OTHER, title: "Hidden Orchard", artist: "Other Artist", fileId: F3, source: "user-provided-authorized" }
];
const env = { VERCEL_ENV: "production", MUSIC_PRIVATE_LIBRARY_JSON: JSON.stringify(fakeLibrary) };
function dm(text, extra = {}) {
  return { chat: { id: OWNER, type: "private" }, from: { id: OWNER }, message_id: 1, text, ...extra };
}
function group(text, extra = {}) {
  return { chat: { id: GROUP, type: "supergroup" }, from: { id: OWNER }, message_id: 2,
    is_topic_message: true, message_thread_id: 7, text, ...extra };
}

function fixture(overrides = {}) {
  const calls = [], messages = [], pending = new Map();
  let nextId = 100;
  const music = createMusic({
    botToken: "987654:synthetic",
    sendText: async fields => {
      messages.push(fields);
      return { ok: true, result: { message_id: ++nextId } };
    },
    getPromptCache: () => ({
      get: async key => pending.get(key),
      set: async (key, value, options) => { assert.equal(options.ttl, 180); pending.set(key, value); },
      delete: async key => pending.delete(key)
    }),
    fetchImpl: async (url, opts) => {
      calls.push([url, opts]);
      if (url.startsWith("https://data.labs.loc.gov/jukebox/audio/")) {
        const track = ARCHIVE.find(t => url.endsWith("jukebox-" + t.id + "_1.mp3"));
        assert.ok(track, "only allowlisted archive IDs");
        const fake = new Uint8Array(track.size);
        fake.set([73, 68, 51]); // synthetic marker, not actual audio
        return new Response(fake, { status: 200, headers: { "content-length": String(track.size) } });
      }
      assert.equal(url, "https://api.telegram.org/bot987654:synthetic/sendAudio");
      return { ok: true, json: async () => ({ ok: true }) };
    },
    env,
    ...overrides
  });
  return { music, calls, messages, pending };
}

test("natural Russian and English exact title/performer recognition", () => {
  const forms = [
    "Synthetic Artist — Blue Window",
    "Blue Window — Synthetic Artist",
    "Найди, пожалуйста, песню «Blue Window» исполнителя Synthetic Artist",
    'Please find the song "Blue Window" by Synthetic Artist',
    "Synthetic Artist Blue Window"
  ];
  for (const text of forms) {
    const matches = matchingTracks(naturalQuery(text), privateTracks(dm(""), env));
    assert.deepEqual(matches.map(t => t.fileId), [F1], text);
  }
  assert.equal(matchingTracks(naturalQuery("Wrong Artist — Blue Window"), privateTracks(dm(""), env)).length, 0);
  assert.equal(matchingTracks(naturalQuery("Blue Window remix"), privateTracks(dm(""), env)).length, 0);
  assert.equal(matchingTracks(naturalQuery("Blue Window"), privateTracks(dm(""), env)).length, 2);
  assert.equal(naturalQuery("@unknown track"), null);
  const title = { title: "Find Me", artist: "Synthetic Artist", kind: "personal" };
  assert.deepEqual(matchingTracks(naturalQuery("Find Me"), [title]), [title]);
  const hyphen = { title: "One — Two", artist: "Synthetic", kind: "personal" };
  assert.deepEqual(matchingTracks(naturalQuery("«One — Two»"), [hyphen]), [hyphen]);
});

test("authorized private track only goes to its same numeric owner through file ID", async () => {
  const f = fixture();
  await f.music.handle(dm("/AstroAI Music Synthetic Artist — Blue Window"));
  assert.equal(f.calls.length, 1);
  const request = JSON.parse(f.calls[0][1].body);
  assert.equal(request.chat_id, OWNER);
  assert.equal(request.audio, F1);
  assert.equal(request.protect_content, true);
  assert.equal(f.messages.length, 0);
});

test("group and other owner never retrieve or reveal personal track", async () => {
  for (const message of [
    group("/AstroAI Music личная: Synthetic Artist — Blue Window"),
    dm("/AstroAI Music Synthetic Artist — Blue Window", { from: { id: OTHER }, chat: { id: OTHER, type: "private" } }),
    dm("/AstroAI Music Synthetic Artist — Blue Window", { from: { id: OTHER } })
  ]) {
    const f = fixture();
    await f.music.handle(message);
    assert.equal(f.calls.length, 0);
    assert.ok(!JSON.stringify(f.messages).includes(F1));
    assert.ok(!JSON.stringify(f.messages).includes("Synthetic Artist"));
  }
  assert.deepEqual(privateTracks(dm(""), { ...env, VERCEL_ENV: "preview" }), []);
  assert.deepEqual(privateTracks(dm(""), { ...env, VERCEL_ENV: undefined }), []);
  assert.deepEqual(privateTracks(dm(""), { ...env, MUSIC_PRIVATE_LIBRARY_JSON: "bad json" }), []);
  assert.deepEqual(privateTracks(dm(""), { ...env, MUSIC_PRIVATE_LIBRARY_JSON: JSON.stringify([
    fakeLibrary[0], { ...fakeLibrary[0], ownerId: OTHER }
  ]) }), []);
  assert.deepEqual(privateTracks(dm(""), { ...env, MUSIC_PRIVATE_LIBRARY_JSON: JSON.stringify([
    { ...fakeLibrary[0], fileId: "https://example.test/anything.mp3" }
  ]) }), []);
});

test("ambiguity, wrong artist, unknown title never initiate any audio/network requests", async () => {
  for (const text of ["Blue Window", "Wrong Artist — Blue Window", "Unknown synthetic song", "@channel Some track"]) {
    const f = fixture();
    await f.music.handle(dm("/AstroAI Music " + text));
    assert.equal(f.calls.length, 0);
    assert.equal(f.messages.length, 1);
    assert.ok(!f.messages[0].text.includes("Hidden Orchard"));
  }
});

test("reviewed archive sends the exact allowlisted item in the same topic using a dummy MP3 header", async () => {
  const f = fixture();
  assert.equal(await f.music.handle(group("/AstroAI@AstroAI_1324bot Music Бетховен — Лунная соната")), true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0][0], "https://data.labs.loc.gov/jukebox/audio/jukebox-130233_1.mp3");
  const form = f.calls[1][1].body;
  assert.equal(form.get("chat_id"), String(GROUP));
  assert.equal(form.get("message_thread_id"), "7");
  assert.equal(form.get("audio").size, ARCHIVE[0].size);
  assert.match(form.get("caption"), /130233/);
  const f2 = fixture();
  await f2.music.handle(group("/AstroAI Music Шопен — Траурный марш"));
  assert.equal(f2.calls[0][0], "https://data.labs.loc.gov/jukebox/audio/jukebox-281010_1.mp3");
});

test("archive fetch failures do not substitute a different recording or source", async () => {
  let calls = 0;
  const f = fixture({ fetchImpl: async () => {
    calls++;
    return new Response(new Uint8Array([0, 0, 0]), { status: 200, headers: { "content-length": "3" } });
  } });
  await f.music.handle(group("/AstroAI Music Лунная соната"));
  assert.equal(calls, 1);
  assert.match(f.messages[0].text, /130233/);
});

test("two-turn cache isolates initiator, thread and chat, then consumes request", async () => {
  const f = fixture();
  assert.equal(await f.music.handle(group("/AstroAI Music")), true);
  assert.equal(f.messages[0].text, "Название Трека?");
  const prompt = { from: { id: 987654 }, text: "Название Трека?", message_id: 101 };
  const query = "Шопен — Траурный марш";
  await f.music.handle(group(query, { from: { id: OTHER }, reply_to_message: prompt }));
  await f.music.handle(group(query, { message_thread_id: 8, reply_to_message: prompt }));
  await f.music.handle(group(query, { chat: { id: GROUP - 1, type: "supergroup" }, reply_to_message: prompt }));
  await f.music.handle(group(query, { reply_to_message: { ...prompt, message_id: 999 } }));
  assert.equal(f.calls.length, 0);
  assert.equal(f.pending.size, 1);
  await f.music.handle(group(query, { reply_to_message: prompt }));
  assert.equal(f.calls.length, 2);
  assert.equal(f.pending.size, 0);
  await f.music.handle(group(query, { reply_to_message: prompt }));
  assert.equal(f.calls.length, 2);
});

test("wrong bot suffix, anonymous and forwarded origin do not dispatch", async () => {
  const f = fixture();
  for (const message of [
    group("/AstroAI@AnotherBot Music Лунная соната"),
    group("/AstroAI Music Лунная соната", { sender_chat: { id: GROUP } }),
    dm("/AstroAI Music Blue Window", { forward_origin: { type: "user" } })
  ]) assert.equal(await f.music.handle(message), true);
  assert.equal(f.calls.length, 0);
  assert.equal(f.messages.length, 0);
});

test("no paid provider or unauthorized Telegram channel paths exist in the webhook route", () => {
  const fs = require("node:fs");
  const source = fs.readFileSync(require.resolve("../api/webhook.js"), "utf8");
  assert.match(source, /await music\.handle\(update\.message\)/);
  assert.doesNotMatch(source, /searchPublicTelegram|sendApprovedTelegramAudio|MUSIC_AUDIO_CHANNELS|MUSIC_TELEGRAM_CHANNELS/);
});

test("real webhook routes direct Music request before private forwarding and other handlers", async () => {
  const { default: handler } = await import("../api/webhook.js");
  const originalFetch = globalThis.fetch;
  const settings = { TELEGRAM_TOKEN: "987654:synthetic", BOT_WEBHOOK_SECRET: "synthetic-webhook",
    VERCEL_ENV: "production", MUSIC_PRIVATE_LIBRARY_JSON: JSON.stringify(fakeLibrary), GINT_ACTIVATION: "",
    FORWARD_TO_CHAT_ID: "-100999999" };
  const old = {};
  for (const [k,v] of Object.entries(settings)) { old[k] = process.env[k]; process.env[k] = v; }
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push([url, body]);
    if (url.endsWith("/sendAudio") || url.endsWith("/sendMessage")) {
      return { ok: true, json: async () => ({ ok: true, result: { message_id: 555 } }) };
    }
    throw new Error("Unexpected synthetic endpoint: " + url);
  };
  async function run(message) {
    let status;
    const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "synthetic-webhook" },
      body: { update_id: 1, message } };
    const res = { status(code) { status = code; return this; }, json(value) { return value; } };
    await handler(req, res);
    assert.equal(status, 200);
  }
  try {
    await run(dm("/AstroAI Music Synthetic Artist — Blue Window"));
    assert.deepEqual(calls.map(x => x[0]), ["https://api.telegram.org/bot987654:synthetic/sendAudio"]);
    assert.equal(calls[0][1].audio, F1);
    assert.equal(calls[0][1].chat_id, OWNER);
    await run(dm("/AstroAI Music Unknown synthetic record"));
    assert.equal(calls.length, 2);
    assert.equal(calls[1][1].chat_id, OWNER);
    assert.match(calls[1][1].text, /не нашёл/);
    await run(dm("/AstroAI Music HoliznaCC0 — Phonk ish"));
    assert.equal(calls.length, 3);
    assert.match(calls[2][1].text,/freemusicarchive\.org/);
    assert.match(calls[2][1].text,/CC0/);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key,value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("FMA reviewed five titles are found and source links are returned without hotlinking", async () => {
  const { FMA } = require("../lib/music-open.cjs");
  assert.equal(FMA.length, 5);
  for (const track of FMA) {
    const f = fixture();
    await f.music.handle(dm("/AstroAI Music " + track.artist + " — " + track.title));
    assert.equal(f.calls.length, 0);
    assert.ok(f.messages[0].text.includes(track.source));
    assert.match(f.messages[0].text, /CC0/);
  }
});

test("only operator-ingested FMA file ID is sent, never a remote URL", async () => {
  const f = fixture({env: {...env, MUSIC_CC0_LIBRARY_JSON: JSON.stringify([
    {slug: "phonk-ish", source: "reviewed-cc0-operator-upload", fileId: F1}
  ])}});
  await f.music.handle(group("/AstroAI Music Phonk ish"));
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0][0], /sendAudio$/);
  const fields = JSON.parse(f.calls[0][1].body);
  assert.equal(fields.audio, F1);
  assert.equal(fields.message_thread_id, 7);
  assert.match(fields.caption, /CC0 1.0/);
});

test("FMA fails closed with wrong entry, duplicate ID, remote URL, or preview", async () => {
  const { FMA, fmaFileId } = require("../lib/music-open.cjs");
  const valid = {slug: "phonk-ish", source: "reviewed-cc0-operator-upload", fileId: F1};
  for (const records of [[{...valid, slug:"unknown"}],[{...valid,fileId:"https://example.test/a.mp3"}],
    [valid,{...valid,slug:"pantheon"}],[{...valid,source:"unverified"}]]) {
    assert.equal(fmaFileId(FMA[0], {...env,MUSIC_CC0_LIBRARY_JSON:JSON.stringify(records)}), null);
  }
  assert.equal(fmaFileId(FMA[0], {...env,VERCEL_ENV:"preview",MUSIC_CC0_LIBRARY_JSON:JSON.stringify([valid])}), null);
});

test("explicit discovery combines FMA and Openverse metadata; no external audio or IDs forwarded", async () => {
  const calls = [];
  const valid = {id:"12345678-1234-1234-1234-123456789abc", title:"Synthetic Phonk",creator:"Synthetic",
    license:"cc0",duration:90000,category:"music",mature:false,url:"https://evil.example/track.mp3"};
  const f = fixture({fetchImpl:async(url,opts) => {
    calls.push(url);
    assert.equal(opts.redirect,"error");
    const u = new URL(url);
    assert.equal(u.origin,"https://api.openverse.org");
    assert.equal(u.pathname,"/v1/audio/");
    assert.equal(u.searchParams.get("q"),"phonk");
    assert.equal(u.searchParams.get("license"),"cc0,pdm");
    assert.equal(u.searchParams.get("category"),"music");
    return Response.json({results:[valid,{...valid,id:"22345678-1234-1234-1234-123456789abc",license:"by"},
      {...valid,id:"32345678-1234-1234-1234-123456789abc",duration:1000},
      {...valid,id:"42345678-1234-1234-1234-123456789abc",mature:true}]});
  }});
  await f.music.handle(group("/AstroAI Music поиск: фонк"));
  assert.equal(calls.length, 1);
  const reply = f.messages[0].text;
  assert.match(reply,/Free Music Archive/);
  assert.match(reply,/Openverse/);
  assert.match(reply,/https:\/\/openverse\.org\/audio\/12345678/);
  assert.doesNotMatch(reply,/evil\.example|22345678|32345678|42345678/);
});

test("Openverse outage and empty results preserve FMA; invalid search does not call provider", async () => {
  for (const response of [new Response("",{status:429}),Response.json({results:[]})]) {
    const f = fixture({fetchImpl:async()=>response});
    await f.music.handle(dm("/AstroAI Music фонк"));
    assert.match(f.messages[0].text,/Phonk ish/);
    assert.match(f.messages[0].text,/Openverse/);
  }
  const f = fixture();
  await f.music.handle(dm("/AstroAI Music поиск: https://untrusted.test/secret"));
  assert.equal(f.calls.length,0);
  assert.match(f.messages[0].text,/без ссылок/);
});
