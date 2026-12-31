'use strict';
const { createHash } = require('node:crypto');
const { get, put, BlobPreconditionFailedError } = require('@vercel/blob');

const PATH = 'moderation/state-v1.json';
const MAX_BYTES = 512 * 1024;
const LEGACY = 'https://api.github.com/repos/Coderion31/AstroAI-bot-state/contents/state.json';
const validId = (id, negative = false) => (negative ? /^-[1-9]\d{0,15}$/ : /^[1-9]\d{0,15}$/).test(id) && Number.isSafeInteger(Number(id));
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = () => { throw new Error('Invalid moderation data'); };

// Only the existing moderation data belongs in this store. Old music requests,
// message contents, names, profiles and GINT records are not imported.
function checkedState(raw) {
  if (!record(raw) || !record(raw.mod)) fail();
  const mod = Object.create(null);
  for (const [chatId, cs] of Object.entries(raw.mod)) {
    if (!validId(chatId, true) || !record(cs) || typeof cs.enabled !== 'boolean' ||
        (cs.adsEnabled !== undefined && typeof cs.adsEnabled !== 'boolean') ||
        !Array.isArray(cs.words) || cs.words.length > 2000 ||
        !cs.words.every(w => typeof w === 'string' && w.length <= 4096) || !record(cs.users)) fail();
    const users = Object.create(null);
    for (const [uid, user] of Object.entries(cs.users)) {
      if (!validId(uid) || !record(user)) fail();
      const out = {};
      for (const k of ['warn', 'ads']) if (user[k] !== undefined) {
        if (!Number.isSafeInteger(user[k]) || user[k] < 0 || user[k] > 1000000) fail();
        out[k] = user[k];
      }
      for (const k of ['recentAds', 'recentWords']) if (user[k] !== undefined) {
        if (!Array.isArray(user[k]) || user[k].length > 30 ||
            !user[k].every(x => typeof x === 'string' && /^(?:msg|album):\d{1,32}$/.test(x))) fail();
        out[k] = user[k].slice();
      }
      users[uid] = out;
    }
    mod[chatId] = { enabled: cs.enabled, words: cs.words.slice(), users };
    if (cs.adsEnabled !== undefined) mod[chatId].adsEnabled = cs.adsEnabled;
  }
  return { mod };
}

class BotStateError extends Error {
  constructor(operation, status) {
    super('Cannot ' + operation + ' private moderation state' + (status ? ': HTTP ' + status : ''));
    this.status = status;
  }
}

async function boundedJson(stream, max = MAX_BYTES) {
  if (!stream) fail();
  const reader = stream.getReader(), chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); fail(); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function legacySnapshot(env, fetchImpl) {
  const pin = /^([a-f0-9]{40}):([a-f0-9]{40})$/.exec(env.MOD_STATE_LEGACY_SNAPSHOT || '');
  if (!pin) throw new BotStateError('read');
  const response = await fetchImpl(LEGACY + '?ref=' + pin[1], { redirect: 'error', signal: AbortSignal.timeout(6000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AstroAI-moderation-migration' } });
  if (!response.ok) throw new BotStateError('migrate', response.status);
  const file = await boundedJson(response.body, MAX_BYTES * 2);
  if (file.sha !== pin[2] || file.encoding !== 'base64' || typeof file.content !== 'string') fail();
  const bytes = Buffer.from(file.content, 'base64');
  const digest = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  if (bytes.length > MAX_BYTES || digest !== pin[2]) fail();
  return checkedState(JSON.parse(bytes.toString('utf8')));
}

function createModerationStore({ env = process.env, fetchImpl = globalThis.fetch,
  blobGet = get, blobPut = put, logger = console.info } = {}) {
  const versions = new WeakMap();
  function auth() {
    // Fail closed on previews, missing or wrong-store credentials; no fallback to
    // public GitHub writes and never use GINT credentials.
    const token = env.BLOB_READ_WRITE_TOKEN;
    const expected = /^store_([A-Za-z0-9]+)$/.exec(env.MOD_STATE_BLOB_STORE_ID || '');
    if (env.VERCEL_ENV !== 'production' || !expected || typeof token !== 'string' ||
        !token.startsWith('vercel_blob_rw_') || token.split('_')[3]?.toLowerCase() !== expected[1].toLowerCase())
      throw new BotStateError('connect');
    return { access:'private', token, abortSignal:AbortSignal.timeout(6000) };
  }
  async function readExisting() {
    const r = await blobGet(PATH, { ...auth(), useCache:false });
    if (r === null) return null;
    if (r.statusCode !== 200 || !r.blob?.etag || r.blob.size > MAX_BYTES) fail();
    const value = checkedState(await boundedJson(r.stream));
    versions.set(value, r.blob.etag);
    return value;
  }
  async function read() {
    try {
      const current = await readExisting();
      if (current) return current;
      const seed = await legacySnapshot(env, fetchImpl);
      try {
        await blobPut(PATH, JSON.stringify(seed), { ...auth(), contentType:'application/json',
          addRandomSuffix:false, allowOverwrite:false });
        logger('Moderation state migrated successfully');
      } catch {
        // Another invocation may have won initialization. Never overwrite it.
      }
      const imported = await readExisting();
      if (!imported) throw new BotStateError('migrate');
      return imported;
    } catch (error) {
      if (error instanceof BotStateError) throw error;
      throw new BotStateError('read');
    }
  }
  async function write(state) {
    try {
      const etag = versions.get(state);
      if (!etag) fail();
      const body = JSON.stringify(checkedState(state));
      if (Buffer.byteLength(body) > MAX_BYTES) fail();
      const saved = await blobPut(PATH, body, { ...auth(), contentType:'application/json', addRandomSuffix:false, ifMatch:etag });
      if (!saved?.etag) fail();
      versions.set(state, saved.etag);
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) throw new BotStateError('save',409);
      if (error instanceof BotStateError) throw error;
      throw new BotStateError('save');
    }
  }
  return { read, write };
}

module.exports = { createModerationStore, BotStateError };
