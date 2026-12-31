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

function readResults(payload, rejected = null) {
  if (!Array.isArray(payload?.data)) return [];
  const out = [], seen = new Set();
  const reject = reason => {
    if (rejected) rejected[reason] = (rejected[reason] || 0) + 1;
  };
  for (const row of payload.data.slice(0, 10)) {
    if (!row || row.is_available !== true || row.is_streamable !== true ||
        row.is_stream_gated !== false || row.is_unlisted !== false ||
        row.is_delete !== false || row.is_scheduled_release !== false) {
      reject("not_public_or_streamable");
      continue;
    }
    if (!Number.isSafeInteger(row.duration) || row.duration < 1 || row.duration > 86400 ||
        typeof row.id !== "string" || !/^[a-zA-Z0-9]{1,32}$/.test(row.id)) {
      reject("invalid_track_data");
      continue;
    }
    if (seen.has(row.id)) {
      reject("duplicate");
      continue;
    }
    const title = safeLabel(row.title), artist = safeLabel(row.user?.name), handle = row.user?.handle;
    // Accept only canonical two-component Audius artist/track paths, not media
    // URLs, redirects, externally hosted links or alternate domains.
    if (!title || !artist || typeof handle !== "string" || !/^[A-Za-z0-9_]{1,64}$/.test(handle) ||
        typeof row.permalink !== "string" || row.permalink.length > 240) {
      reject("invalid_metadata_or_link");
      continue;
    }
    const path = row.permalink.match(/^\/([A-Za-z0-9_]{1,64})\/([A-Za-z0-9][A-Za-z0-9_-]{0,170})$/);
    if (!path || path[1].toLowerCase() !== handle.toLowerCase()) {
      reject("invalid_metadata_or_link");
      continue;
    }
    seen.add(row.id);
    out.push({ kind: "audius", id: row.id, title, artist, artists: [handle],
      duration: row.duration, source: "https://audius.co" + row.permalink });
  }
  return out;
}

function unavailable(reason, logger, details = {}) {
  logger.warn("[music:audius]", { reason, ...details });
  return { status: "unavailable", results: [], reason, ...details };
}

async function searchAudius(term, fetchImpl, logger = console) {
  if (!safeTerm(term)) return { status: "invalid", results: [] };
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({ query: term.trim(), limit: "10", app_name: "AstroAI" });
  try {
    const response = await fetchImpl(url.href, { redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json" } });
    if (!response.ok) return unavailable("http_error", logger, { httpStatus: response.status });
    if (!response.body) return unavailable("missing_body", logger);
    if (!/^application\/json\b/i.test(response.headers.get("content-type") || ""))
      return unavailable("unexpected_content_type", logger);
    const reader = response.body.getReader(), chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return unavailable("response_too_large", logger, { maxBytes: MAX_RESPONSE_BYTES });
        }
        chunks.push(Buffer.from(value));
      }
    } finally { reader.releaseLock(); }
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return unavailable("invalid_json", logger);
    }
    if (!Array.isArray(payload?.data)) return unavailable("invalid_payload", logger);
    const rejected = {};
    const results = readResults(payload, rejected);
    if (!results.length) {
      const reason = payload.data.length ? "all_candidates_rejected" : "no_api_matches";
      logger.warn("[music:audius]", { reason, received: payload.data.length, rejected });
      return { status: "ok", results, reason, received: payload.data.length, rejected };
    }
    return { status: "ok", results };
  } catch (error) {
    const timeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    const networkCode = typeof error?.cause?.code === "string" &&
      /^E[A-Z0-9_]{1,20}$/.test(error.cause.code) ? error.cause.code : undefined;
    return unavailable(timeout ? "timeout" : "request_failed", logger,
      { ...(networkCode ? { networkCode } : {}) });
  }
}

function audiusLine(row) {
  const duration = Math.floor(row.duration / 60) + ":" + String(row.duration % 60).padStart(2, "0");
  return row.artist + " — " + row.title + " · " + duration + "\n" + row.source;
}

module.exports = { safeTerm, searchAudius, readResults, audiusLine, MAX_RESULTS };
