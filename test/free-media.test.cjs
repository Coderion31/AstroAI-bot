"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const media = require("../lib/free-media.cjs");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nr7sAAAAASUVORK5CYII=", "base64");
const msg = (text, extra = {}) => ({ text, chat: { id: -1001 }, message_id: 7, is_topic_message: true, message_thread_id: 9, ...extra });

function fixture(reply) {
  const calls = [], messages = [];
  let sent;
  const fetcher = async (url, opts) => {
    calls.push({url, opts});
    if (url.startsWith("https://image.pollinations.ai/prompt/")) {
      assert.equal(opts.redirect, "error");
      assert.equal(opts.method, "GET");
      assert.ok(opts.signal instanceof AbortSignal);
      assert.equal(opts.headers.Authorization, undefined);
      const parsed = new URL(url);
      assert.deepEqual([...parsed.searchParams], [["width","768"],["height","768"]]);
      if (typeof reply === "function") return reply();
      return reply || new Response(png, { headers: { "content-type": "image/png" } });
    }
    assert.equal(url, "https://api.telegram.org/botSYNTHETIC/sendPhoto");
    sent = opts.body;
    assert.equal(opts.redirect, "error");
    return new Response(JSON.stringify({ok:true}), {headers: {"content-type":"application/json"}});
  };
  return { calls, messages, get sent() { return sent; },
    run: message => media.handleMedia(message, { send: async data => {messages.push(data);}, token: "SYNTHETIC", fetcher }) };
}

test("actual Pictures handler uses one free request and delivers PNG in same topic", async () => {
  const f = fixture();
  assert.equal(await f.run(msg("/AstroAI@AstroAI_1324bot Pictures кот & лес")), true);
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[0].url, /%D0%BA%D0%BE%D1%82%20%26%20/);
  assert.equal(f.sent.get("photo").type, "image/png");
  assert.equal(f.sent.get("photo").name, "image.png");
  assert.equal(f.sent.get("chat_id"), "-1001");
  assert.equal(f.sent.get("message_thread_id"), "9");
  assert.deepEqual(JSON.parse(f.sent.get("reply_parameters")), {message_id:7,allow_sending_without_reply:true});
  assert.equal(f.messages[0].message_thread_id,9);
});
test("paid providers never called, unsupported media never fetches attached files", async () => {
  const f = fixture();
  assert.equal(await f.run(msg("/AstroAI Video test")),true);
  assert.equal(await f.run(msg(undefined, {caption:"/AstroAI Edit test",photo:[{file_id:"PRIVATE_TEST"}]})),true);
  assert.equal(f.calls.length,0);
  assert.match(f.messages[0].text,/не подключён/);
  assert.match(f.messages[1].text,/Фото не скачивается/);
});
test("unrelated or other-bot addressed commands not handled", async () => {
  const f = fixture();
  assert.equal(await f.run(msg("/AstroAI@Different_bot Pictures test")),false);
  assert.equal(await f.run(msg("/AstroAI Music example")),false);
  assert.equal(f.calls.length,0);
});
test("help and oversized prompts use no generation", async () => {
  const f=fixture();
  await f.run(msg("/AstroAI Pictures"));
  await f.run(msg("/AstroAI Pictures "+"a".repeat(501)));
  assert.equal(f.calls.length,0);
  assert.match(f.messages[0].text,/45 секунд/);
  assert.match(f.messages[1].text,/500 символов/);
});
test("rate limit obeys Retry-After with no retry", async () => {
  const f=fixture(new Response("rate limit",{status:429,headers:{"retry-after":"123"}}));
  await f.run(msg("/AstroAI Pictures example"));
  assert.equal(f.calls.length,1);
  assert.match(f.messages.at(-1).text,/123 сек/);
  assert.equal(media.retrySeconds(null),45);
  assert.equal(media.retrySeconds("1"),45);
  const now=Date.parse("2026-01-01T00:00:00Z");
  assert.equal(media.retrySeconds("Thu, 01 Jan 2026 00:02:00 GMT",now),120);
});
test("non-OK and JSON body not sent as photo; no provider error leak", async () => {
  for(const response of [
    new Response("PRIVATE_TEST",{status:402}),
    new Response("PRIVATE_TEST".repeat(1000),{headers:{"content-type":"application/json"}}),
    new Response("PRIVATE_TEST".repeat(1000),{headers:{"content-type":"image/png"}}),
    new Response(png,{headers:{"content-type":"image/jpeg"}}),
    new Response(png.subarray(0,20),{headers:{"content-type":"image/png"}})
  ]) {
    const f=fixture(response);
    await f.run(msg("/AstroAI Pictures example"));
    assert.equal(f.calls.length,1);
    assert.ok(!f.messages.at(-1).text.includes("PRIVATE_TEST"));
    assert.equal(f.sent,undefined);
  }
});
test("bounded image response size declared and streaming", async () => {
  for (const response of [
    new Response(png,{headers:{"content-type":"image/png","content-length":"10485761"}}),
    new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(10485761));controller.close();}}),{headers:{"content-type":"image/png"}})
  ]) {
    const f=fixture(response);
    await f.run(msg("/AstroAI Pictures example"));
    assert.equal(f.calls.length,1);
    assert.equal(f.sent,undefined);
  }
});
test("network/redirect/timeout error ends attempt safely", async () => {
  const f=fixture(()=>{throw Error("PRIVATE_TEST");});
  await f.run(msg("/AstroAI Pictures example"));
  assert.equal(f.calls.length,1);
  assert.match(f.messages.at(-1).text,/автоматических повторов нет/);
  assert.ok(!f.messages.at(-1).text.includes("PRIVATE_TEST"));
});
test("caption bounded in UTF16; direct message has no topic field", async () => {
  const f=fixture();
  await f.run(msg("/AstroAI Pictures "+"😀".repeat(500),{chat:{id:123},is_topic_message:false}));
  assert.ok(f.sent.get("caption").length <= 1024);
  assert.equal(f.sent.get("message_thread_id"),null);
});
