"use strict";

const ENDPOINT = "https://api.audius.co/v1/tracks/search";
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_RESULTS = 5;

function safeTerm(value) {
  return typeof value === "string" && value.trim().length > 0 &&
    Array.from(value).length <= 200 && !/(?:https?:|www\.|t\.me\/|@|[\p{C}])/iu.test(value);
}

function safeLabel(value) {
  if (typeof value !== "string") return "";
  const label = value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 100);
  return /(?:https?:|www\.|t\.me\/|@)/iu.test(label) ? "" : label;
}

function readResults(payload) {
  if (!Array.isArray(payload?.data)) return [];
  const out = [], seen = new Set();
  for (const row of payload.data.slice(0, 10)) {
    if (!row || row.is_available !== true || row.is_streamable !== true ||
        row.is_stream_gated !== false || row.is_unlisted !== false ||
        row.is_delete !== false || row.is_scheduled_release !== false ||
        !Number.isSafeInteger(row.duration) || row.duration < 1 || row.duration > 86400 ||
        typeof row.id !== "string" || !/^[a-zA-Z0-9]{1,32}$/.test(row.id) || seen.has(row.id)) continue;
    const title = safeLabel(row.title), artist = safeLabel(row.user?.name), handle = row.user?.handle;
    // Accept only canonical two-component Audius artist/track paths, not media
    // URLs, redirects, externally hosted links or alternate domains.
    if (!title || !artist || typeof handle !== "string" || !/^[A-Za-z0-9_]{1,64}$/.test(handle) ||
        typeof row.permalink !== "string" || row.permalink.length > 240) continue;
    const path = row.permalink.match(/^\/([A-Za-z0-9_]{1,64})\/([A-Za-z0-9][A-Za-z0-9_-]{0,170})$/);
    if (!path || path[1].toLowerCase() !== handle.toLowerCase()) continue;
    seen.add(row.id);
    out.push({ kind: "audius", id: row.id, title, artist, artists: [handle],
      duration: row.duration, source: "https://audius.co" + row.permalink });
  }
  return out;
}

async function searchAudius(term, fetchImpl) {
  if (!safeTerm(term)) return { status: "invalid", results: [] };
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({ query: term.trim(), limit: "10", app_name: "AstroAI" });
  try {
    const response = await fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json" } });
    if (!response.ok || !response.body || !/^application\/json\b/i.test(response.headers.get("content-type") || ""))
      return { status: "unavailable", results: [] };
    const reader = response.body.getReader(), chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return { status: "unavailable", results: [] };
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(payload?.data)) return { status: "unavailable", results: [] };
    return { status: "ok", results: readResults(payload) };
  } catch { return { status: "unavailable", results: [] }; }
}

function audiusLine(row) {
  const duration = Math.floor(row.duration / 60) + ":" + String(row.duration % 60).padStart(2, "0");
  return row.artist + " — " + row.title + " · " + duration + "\n" + row.source;
}

module.exports = { safeTerm, searchAudius, readResults, audiusLine, MAX_RESULTS };
