"use strict";

const { FMA, fmaFileId, fmaLine, searchOpenverse } = require("./music-open.cjs");
const { safeTerm, searchAudius, audiusLine, MAX_RESULTS } = require("./music-audius.cjs");

const PROMPT = "Название Трека?";
const NO_MATCH = "В проверенном каталоге и доступной личной медиатеке точной записи не нашёл. Укажи название и исполнителя. Для поиска по Openverse: /AstroAI Music поиск: название. Для своей записи потребуется добавить разрешённый аудиофайл в личную медиатеку.";
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

// Item-specific metadata and rights reviewed; no generic catalog search.
// 1914 published historic arrangement, explicitly PD in Citizen DJ:
// https://citizen-dj.labs.loc.gov/loc-jukebox-classical/remix/?itemId=jukebox-130233&itemStart=75000
// 1912 solo piano recording, historical Chopin work; see docs/MUSIC.md.
const ARCHIVE = Object.freeze([
  Object.freeze({
    kind: "archive", id: 130233, size: 4081418, year: 1914,
    title: "Moonlight sonata : First movement", artist: "Vessella's Italian Band",
    titles: ["Moonlight sonata first movement", "Moonlight sonata", "Лунная соната", "Лунная соната первая часть"],
    artists: ["Beethoven", "Ludwig van Beethoven", "Бетховен", "Бетховена", "Людвиг ван Бетховен"],
    source: "https://www.loc.gov/item/jukebox-130233/"
  }),
  Object.freeze({
    kind: "archive", id: 281010, size: 4789026, year: 1912,
    title: "Marche funebre", artist: "Vladimir de Pachmann",
    titles: ["Funeral march", "Chopin's funeral march", "Траурный марш"],
    artists: ["Chopin", "Frédéric Chopin", "Fryderyk Chopin", "Шопен", "Шопена", "Фредерик Шопен"],
    source: "https://www.loc.gov/item/jukebox-281010/"
  })
]);

function normalized(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/ё/g, "е")
    .replace(/\p{Script=Latin}/gu, letter => letter.normalize("NFD").replace(/\p{M}/gu, ""))
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function clean(value) {
  return value.trim().replace(/^[«“„"'‘]+|[»”"'’]+$/gu, "").trim();
}

function naturalQuery(raw) {
  if (typeof raw !== "string" || raw.length > 200) return null;
  let input = raw.trim();
  if (!input || input.startsWith("@")) return null;

  // Strip only explicit request framing with a music noun; keep literal titles.
  input = input.replace(/^(?:(?:пожалуйста|please)[,\s]+)?(?:(?:найди|поищи|включи|пришли|скинь|отправь|поставь|дай)(?:[,\s]+пожалуйста)?[,\s]+(?:мне\s+)?(?:песню|трек|композицию|запись)|(?:find|play|send|give)(?:\s+me)?(?:\s+the)?\s+(?:song|track|recording))[\s:,-]+/iu, "");
  input = input.replace(/(?:,\s*(?:пожалуйста|please))$/iu, "").trim();
  let source = null;
  const selector = input.match(/^(личная|личное|personal|архив|archive)\s*:\s*/iu);
  if (selector) {
    source = /^(личная|личное|personal)$/iu.test(selector[1]) ? "personal" : "archive";
    input = input.slice(selector[0].length).trim();
  }
  if (!normalized(input)) return null;

  // A fully quoted title remains a title, including internal separators.
  if (/^(?:«[^»]+»|“[^”]+”|"[^"]+")$/u.test(input)) {
    return { source, title: normalized(clean(input)), artist: null, pairs: [] };
  }

  const by = input.match(/^(.+?)\s+(?:от|исполнителя|исполнитель\s*:|by|artist\s*:)\s+(.+)$/iu);
  const split = !by && input.match(/^(.+?)(?:\s+-\s+|\s*[–—]\s*)(.+)$/u);
  const pairs = by
    ? [[normalized(clean(by[1])), normalized(clean(by[2]))]]
    : split
      ? [[normalized(clean(split[2])), normalized(clean(split[1]))],
         [normalized(clean(split[1])), normalized(clean(split[2]))]]
      : [];
  if (pairs.length && pairs.some(pair => !pair[0] || !pair[1])) return null;
  return { source, title: pairs.length ? null : normalized(clean(input)), pairs };
}

function aliases(track, field, alternate) {
  return new Set([track[field], ...(track[alternate] || [])].map(normalized).filter(Boolean));
}

function matchingTracks(query, tracks) {
  if (!query) return [];
  return tracks.filter(track => {
    if (query.source && query.source !== track.kind) return false;
    const titles = aliases(track, "title", "titles");
    const artists = aliases(track, "artist", "artists");
    if (query.pairs.length) return query.pairs.some(([title, artist]) => titles.has(title) && artists.has(artist));
    if (titles.has(query.title)) return true;
    for (const title of titles) {
      for (const artist of artists) {
        if (query.title === artist + " " + title || query.title === title + " " + artist) return true;
      }
    }
    return false;
  });
}

function genuineRequester(message) {
  const id = message?.from?.id;
  return Number.isSafeInteger(id) && id > 0 && !message.from.is_bot &&
    !message.sender_chat && !message.forward_origin && !message.forward_date &&
    !message.forward_from && !message.forward_from_chat && !message.is_automatic_forward &&
    !message.via_bot;
}

function ownPrivateChat(message) {
  return genuineRequester(message) && message.chat?.type === "private" &&
    message.chat.id === message.from.id;
}

function privateTracks(message, env) {
  // Real file IDs and owner IDs are never published or written to bot state.
  // Never even parse this setting in a group, or outside production.
  if (!ownPrivateChat(message) || env.VERCEL_ENV !== "production") return [];
  const raw = env.MUSIC_PRIVATE_LIBRARY_JSON;
  if (typeof raw !== "string" || raw.length > 65536) return [];
  let entries;
  try { entries = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(entries) || entries.length > 200) return [];
  const out = [];
  const claimed = new Map();
  for (const entry of entries) {
    if (!entry || !Number.isSafeInteger(entry.ownerId) || entry.ownerId <= 0 ||
        entry.source !== "user-provided-authorized" ||
        typeof entry.title !== "string" || !normalized(entry.title) || entry.title.length > 100 ||
        typeof entry.artist !== "string" || !normalized(entry.artist) || entry.artist.length > 100 ||
        typeof entry.fileId !== "string" || !/^[A-Za-z0-9_-]{20,512}$/.test(entry.fileId)) return [];
    // Prevent accidental assignment of the same stored object to several owners.
    if (claimed.has(entry.fileId) && claimed.get(entry.fileId) !== entry.ownerId) return [];
    claimed.set(entry.fileId, entry.ownerId);
    if (entry.ownerId === message.from.id) out.push({
      kind: "personal", title: entry.title, artist: entry.artist, fileId: entry.fileId
    });
  }
  const unique = new Set();
  for (const track of out) {
    const key = normalized(track.title) + "\u0000" + normalized(track.artist);
    if (unique.has(key)) return []; // operator must distinguish versions in title
    unique.add(key);
  }
  return out;
}

function fieldsFor(message) {
  return {
    chat_id: message.chat.id,
    message_thread_id: message.is_topic_message ? message.message_thread_id : undefined,
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true }
  };
}

function createMusic({ botToken, sendText, getPromptCache, fetchImpl = globalThis.fetch,
  env = process.env, logger = console }) {
  const botId = String(botToken).split(":")[0];
  const say = (fields, text, extra = {}) => sendText({
    ...fields, text, parse_mode: undefined, link_preview_options: { is_disabled: true }, ...extra
  });

  async function sendPrivateFile(track, message) {
    // Recheck identity and owner-specific configuration at the delivery boundary.
    if (!ownPrivateChat(message) || !privateTracks(message, env).some(item =>
      item.fileId === track.fileId && item.title === track.title && item.artist === track.artist)) return false;
    const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/sendAudio", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...fieldsFor(message), audio: track.fileId, title: track.title, performer: track.artist,
        caption: "Личная медиатека", protect_content: true
      })
    });
    return response.ok && (await response.json()).ok === true;
  }

  async function sendArchive(track, message) {
    // Only the reviewed, immutable allowlist may reach the external archive.
    if (!ARCHIVE.includes(track) || track.size > MAX_AUDIO_BYTES) return false;
    const filename = "jukebox-" + track.id + "_1.mp3";
    const source = await fetchImpl("https://data.labs.loc.gov/jukebox/audio/" + filename, {
      redirect: "error", signal: AbortSignal.timeout(10000)
    });
    const length = source.headers?.get("content-length");
    if (source.status !== 200 || !source.body ||
        (length !== null && length !== undefined && Number(length) !== track.size)) {
      await source.body?.cancel();
      return false;
    }
    const bytes = new Uint8Array(track.size);
    const reader = source.body.getReader();
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > bytes.length) {
          await reader.cancel();
          return false;
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally { reader.releaseLock(); }
    const mp3 = (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) ||
      (bytes[0] === 255 && (bytes[1] & 224) === 224);
    if (offset !== bytes.length || !mp3) return false;
    const fields = fieldsFor(message);
    const form = new FormData();
    form.set("chat_id", String(fields.chat_id));
    if (fields.message_thread_id !== undefined) form.set("message_thread_id", String(fields.message_thread_id));
    form.set("reply_parameters", JSON.stringify(fields.reply_parameters));
    form.set("title", track.title);
    form.set("performer", track.artist);
    form.set("caption", "Историческая запись " + track.year + " · Library of Congress, National Jukebox\n" + track.source);
    form.set("audio", new Blob([bytes], { type: "audio/mpeg" }), filename);
    const sent = await fetchImpl("https://api.telegram.org/bot" + botToken + "/sendAudio", {
      method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(20000)
    });
    return sent.ok && (await sent.json()).ok === true;
  }

  async function sendFma(track, message) {
    const fields = fieldsFor(message);
    const fileId = fmaFileId(track, env);
    if (!fileId) return say(fields, "Запись CC0 найдена. Аудиофайл пока не загружен в медиатеку бота.\n" + fmaLine(track));
    try {
      const response = await fetchImpl("https://api.telegram.org/bot" + botToken + "/sendAudio", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, audio: fileId, title: track.title, performer: track.artist,
          caption: fmaLine(track) })
      });
      if (response.ok && (await response.json()).ok === true) return;
    } catch {}
    return say(fields, "Не удалось отправить сохранённую запись.\n" + fmaLine(track));
  }

  async function discover(term, fields, includeAudius = false) {
    const n = normalized(term);
    const phonk = /^(?:фонк|фонки|phonk|современный фонк|modern phonk)$/.test(n);
    const curated = phonk ? FMA : matchingTracks(naturalQuery(term), FMA);
    const [external, audius] = await Promise.all([
      searchOpenverse(phonk ? "phonk" : term, fetchImpl),
      includeAudius ? searchAudius(phonk ? "phonk" : term, fetchImpl, logger) : null
    ]);
    const parts = [];
    if (audius) parts.push(audiusText(audius, null, 3));
    if (curated.length) parts.push("Проверенные страницы Free Music Archive (CC0):\n" + curated.map(fmaLine).join("\n"));
    if (external.results.length) parts.push("Openverse — кандидаты, лицензия требует проверки у первоисточника:\n" +
      external.results.map(row => row.creator + " — " + row.title + " (" + row.license + ")\n" + row.source).join("\n"));
    else parts.push(external.status === "ok" ? "Openverse: подходящих полноразмерных музыкальных записей в выдаче не найдено."
      : external.status === "invalid" ? "Openverse: укажи короткое название без ссылок и @." : "Openverse сейчас недоступен.");
    parts.push("Поиск с помощью Openverse. AstroAI не одобрен и не сертифицирован Openverse; лицензии необходимо проверять у первоисточника.");
    return say(fields, parts.join("\n\n"));
  }

  function audiusText(result, query, limit = MAX_RESULTS) {
    if (result.status === "invalid") return "Audius: укажи короткое название без ссылок и @.";
    if (result.status !== "ok")
      return "Audius временно недоступен. Диагностика: " + audiusDiagnostic(result) + ". Попробуй позже.";
    if (!result.results.length)
      return "Audius: подходящих открытых для прослушивания записей не нашёл. Диагностика: " +
        audiusDiagnostic(result) + ".";
    const exact = query ? matchingTracks(query, result.results) : [];
    const rows = (exact.length ? exact : result.results).slice(0, limit);
    const heading = exact.length ? "Audius — точные совпадения запроса:"
      : query ? "Audius — похожие варианты, точное совпадение не подтверждено:"
      : "Audius — результаты поиска:";
    return heading + "\n" + rows.map(audiusLine).join("\n\n") +
      "\nОткрой страницу трека для прослушивания. Здесь только ссылки, не MP3.";
  }

  function audiusDiagnostic(result) {
    if (result.reason === "http_error") return "API ответил HTTP " + result.httpStatus;
    if (result.reason === "missing_body") return "API вернул ответ без тела";
    if (result.reason === "unexpected_content_type") return "API вернул не JSON";
    if (result.reason === "response_too_large") return "ответ превысил лимит размера";
    if (result.reason === "invalid_json") return "ответ содержит некорректный JSON";
    if (result.reason === "invalid_payload") return "в JSON отсутствует массив data";
    if (result.reason === "timeout") return "превышено время ожидания запроса";
    if (result.reason === "request_failed")
      return "ошибка сетевого запроса" + (result.networkCode ? " (" + result.networkCode + ")" : "");
    if (result.reason === "no_api_matches") return "API вернул 0 треков";
    if (result.reason === "all_candidates_rejected") {
      const labels = {
        not_public_or_streamable: "недоступны/не публичны",
        invalid_track_data: "некорректные данные трека",
        invalid_metadata_or_link: "некорректные метаданные или ссылка",
        duplicate: "дубликаты"
      };
      const breakdown = Object.entries(result.rejected || {})
        .map(([key, count]) => (labels[key] || key) + ": " + count).join(", ");
      return "API вернул " + result.received + " трек(ов), фильтр отклонил все" +
        (breakdown ? " (" + breakdown + ")" : "");
    }
    return "неизвестная причина";
  }

  async function audiusLookup(input, query, fields) {
    if (!safeTerm(input)) return say(fields, "Укажи название без ссылок, @ и управляющих символов.");
    // Send only the explicitly requested song/artist text, not user or chat data.
    const term = query?.pairs.length ? query.pairs[0][1] + " " + query.pairs[0][0] : query?.title || input;
    const result = await searchAudius(term, fetchImpl, logger);
    return say(fields, audiusText(result, query));
  }

  async function search(input, message, externalAllowed) {
    const fields = fieldsFor(message);
    const discovery = input.match(/^(?:поиск|search)\s*:\s*(.+)$/iu);
    const audius = input.match(/^audius\s*:\s*(.+)$/iu);
    if (discovery || audius || /^(?:фонк|фонки|phonk|современный фонк|modern phonk)$/iu.test(input.trim())) {
      if (!externalAllowed) return say(fields, "Для поиска в интернете ответь на вопрос бота или введи /AstroAI Music название.");
      if (audius) {
        const term = audius[1].trim();
        if (/^(?:фонк|фонки|phonk|современный фонк|modern phonk)$/iu.test(term))
          return audiusLookup("phonk", null, fields);
        const q = naturalQuery(term);
        if (!q || q.source) return say(fields, "Укажи название трека и исполнителя для Audius.");
        return audiusLookup(term, q, fields);
      }
      if (discovery) return discover(discovery[1].trim(), fields, true);
      return discover(input.trim(), fields, true);
    }
    const query = naturalQuery(input);
    if (!query) return say(fields, "Укажи название трека и исполнителя (до 200 символов). Например: Исполнитель — Название.");
    // The private library is not exposed even by metadata outside its owner's private chat.
    const matches = matchingTracks(query, [...privateTracks(message, env), ...ARCHIVE, ...FMA]);
    if (!matches.length) {
      const suffix = ownPrivateChat(message) ? "" : "\nЛичная медиатека доступна только в личном чате с ботом.";
      if (!query.source && externalAllowed) return audiusLookup(input, query, fields);
      return say(fields, NO_MATCH + suffix);
    }
    if (matches.length > 1) {
      const selectors = matches.slice(0, 5).map(track =>
        (track.kind === "personal" ? "личная: " : track.kind === "archive" ? "архив: " : "") + track.artist + " — " + track.title);
      return say(fields, "Найдено несколько точных совпадений. Укажи исполнителя и вариант:\n" + selectors.join("\n"));
    }
    const track = matches[0];
    if (track.kind === "fma") return sendFma(track, message);
    const sent = await (track.kind === "personal" ? sendPrivateFile(track, message) : sendArchive(track, message))
      .catch(() => false);
    if (!sent) return say(fields, track.kind === "archive"
      ? "Запись найдена, но сейчас аудиофайл недоступен. Источник: " + track.source
      : "Личная запись найдена, но отправить её сейчас не удалось. Проверь файл в своей медиатеке.");
  }

  async function handle(message) {
    if (typeof message?.text !== "string" || !message.chat) return false;
    const input = message.text.trim();
    const command = input.match(/^\/astroai(?:@([a-z0-9_]+))?\s+music(?:\s+([\s\S]+))?$/i);
    if (command?.[1] && command[1].toLowerCase() !== "astroai_1324bot") return true;
    if (!command && (!input || input.startsWith("/"))) return false;
    const prompt = message.reply_to_message;
    const isPrompt = String(prompt?.from?.id) === botId && prompt.text?.toLowerCase() === PROMPT.toLowerCase();
    const valid = genuineRequester(message);
    if (!valid) return Boolean(command || isPrompt);
    const thread = message.is_topic_message ? message.message_thread_id : 0;
    const key = "pending:" + message.chat.id + ":" + (thread ?? 0) + ":" + message.from.id;
    let cache;
    try { cache = getPromptCache(); } catch { cache = null; }
    const name = (command?.[2] ?? (command ? "" : input)).trim();
    if (!command) {
      if (prompt && !isPrompt) return false;
      const session = await cache?.get(key).catch(() => null);
      if (!session || (prompt && prompt.message_id !== session.promptId)) return isPrompt;
    } else if (!name) {
      const fields = fieldsFor(message);
      if (!cache) {
        await say(fields, "Запрос недоступен. Укажи название сразу после /AstroAI Music.");
        return true;
      }
      const sent = await say(fields, PROMPT, {
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: "Исполнитель и название трека" }
      });
      if (sent?.ok && Number.isSafeInteger(sent.result?.message_id)) {
        await cache.set(key, { promptId: sent.result.message_id }, { ttl: 180 })
          .catch(() => say(fields, "Не удалось открыть запрос. Укажи название после /AstroAI Music."));
      }
      return true;
    }
    await cache?.delete(key).catch(() => {});
    const externalAllowed = Boolean(command || isPrompt) &&
      (message.chat.type !== "private" || ownPrivateChat(message));
    await search(name, message, externalAllowed);
    return true;
  }
  return { handle };
}

module.exports = { createMusic, naturalQuery, matchingTracks, privateTracks, ARCHIVE };
