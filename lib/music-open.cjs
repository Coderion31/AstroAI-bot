"use strict";

// Explicitly reviewed source pages, not scraped at runtime. FMA's app policy
// forbids forwarding searches and hotlinking audio. Only operator-ingested
// copies of these catalog items can be dispatched as Telegram file IDs.
const BASE = "https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/";
const FMA = Object.freeze([
  ["phonk-ish", "Phonk ish"], ["phonk-remix", "Phonk Remix"],
  ["pantheon", "Pantheon"], ["only-human", "ONLY HUMAN"],
  ["re-adusjtment", "Re Adusjtment"]
].map(([slug, title]) => Object.freeze({
  kind: "fma", slug, title, artist: "HoliznaCC0", year: 2026,
  source: BASE + slug + "/", license: "CC0 1.0"
})));

function fmaFileId(track, env) {
  if (!FMA.includes(track) || env.VERCEL_ENV !== "production") return null;
  const raw = env.MUSIC_CC0_LIBRARY_JSON;
  if (typeof raw !== "string" || raw.length > 4096) return null;
  let records;
  try { records = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(records) || records.length > FMA.length) return null;
  const seen = new Set(), ids = new Set();
  let selected = null;
  for (const record of records) {
    if (!record || record.source !== "reviewed-cc0-operator-upload" ||
        !FMA.some(item => item.slug === record.slug) || seen.has(record.slug) ||
        typeof record.fileId !== "string" || !/^[A-Za-z0-9_-]{20,512}$/.test(record.fileId) ||
        ids.has(record.fileId)) return null;
    seen.add(record.slug);
    ids.add(record.fileId);
    if (record.slug === track.slug) selected = record.fileId;
  }
  return selected;
}

function safeField(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 100);
}

function resultsFrom(body) {
  if (!Array.isArray(body?.results)) return [];
  const out = [], seen = new Set();
  for (const row of body.results.slice(0, 10)) {
    if (!row || row.category !== "music" || !["cc0", "pdm"].includes(row.license) ||
        row.mature !== false || !Number.isFinite(row.duration) || row.duration < 60000 ||
        typeof row.id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.id) ||
        seen.has(row.id)) continue;
    const title = safeField(row.title), creator = safeField(row.creator);
    if (!title || !creator || /https?:|www\.|t\.me\//i.test(title + " " + creator)) continue;
    seen.add(row.id);
    out.push({ title, creator, license: row.license.toUpperCase(), source: "https://openverse.org/audio/" + row.id });
    if (out.length === 5) break;
  }
  return out;
}

async function searchOpenverse(query, fetchImpl) {
  // No Telegram identity, group metadata, URLs, credentials, history, file
  // fetching, paid fallback, pagination or retry. This is discovery only.
  if (typeof query !== "string" || !query.trim() || Array.from(query).length > 150 ||
      /https?:|www\.|t\.me\/|@|[\p{C}]/u.test(query)) return { status: "invalid", results: [] };
  const url = new URL("https://api.openverse.org/v1/audio/");
  url.search = new URLSearchParams({ q: query.trim(), license: "cc0,pdm", category: "music", page_size: "10" });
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
        if (total > 256000) { await reader.cancel(); return { status: "unavailable", results: [] }; }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return { status: "ok", results: resultsFrom(body) };
  } catch { return { status: "unavailable", results: [] }; }
}

function fmaLine(track) {
  return track.artist + " — " + track.title + " · " + track.license + "\n" + track.source;
}

module.exports = { FMA, fmaFileId, fmaLine, searchOpenverse, resultsFrom };
