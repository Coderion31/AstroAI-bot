"use strict";

const SIGNALS = Object.freeze({
  ad_signal: "Возможные рекламные предложения с явным призывом или ценой",
  spam_signal: "Возможный спам: повтор ссылки или призыва в одном сообщении",
  url_credential_signal: "Ссылки вместе с явным запросом пароля или кода",
  url_userinfo_signal: "HTTP(S)-ссылки с реквизитами до @ в адресе",
  threat_signal: "Возможные прямые угрозы физического вреда",
  insult_signal: "Возможные адресные оскорбления"
});

const HIDDEN_ENTITIES = new Set([
  "code", "pre", "blockquote", "expandable_blockquote", "bot_command",
  "mention", "text_mention", "email", "hashtag", "cashtag", "phone_number"
]);

function validEntity(entity, length) {
  return Number.isSafeInteger(entity?.offset) && Number.isSafeInteger(entity?.length) &&
    entity.offset >= 0 && entity.length > 0 && entity.offset + entity.length <= length;
}

function visibleMessage(text, entities) {
  const hidden = text.split("");
  const excluded = [];
  const mask = (start, end) => { hidden.fill(" ", start, end); excluded.push([start, end]); };
  const entryList = Array.isArray(entities) ? entities : [];
  for (const entity of entryList) {
    if ((HIDDEN_ENTITIES.has(entity?.type) || entity?.type === "text_link") && !validEntity(entity, text.length)) {
      return { visible: "", links: [] };
    }
    if (validEntity(entity, text.length) && HIDDEN_ENTITIES.has(entity.type)) {
      mask(entity.offset, entity.offset + entity.length);
    }
  }

  // Telegram quote entities and common plain-text quote/code notation.
  // Unclosed quote markers are treated conservatively as quoted text.
  for (const match of hidden.join("").matchAll(/«[^»]*(?:»|$)|“[^”]*(?:”|$)|„[^“]*(?:“|$)|"[^"\n]*(?:"|$)|\x60[^\x60\n]*(?:\x60|$)|^\s*>[^\n]*/gmu)) {
    mask(match.index, match.index + match[0].length);
  }

  const links = [];
  function add(raw) {
    if (typeof raw !== "string" || raw.length > 2048) return;
    const value = raw.replace(/[)\]};,.!?]+$/, "");
    if (!/^(?:https?:\/\/|tg:\/\/|www\.|(?:t\.me|telegram\.me)\/)/i.test(value)) return;
    try {
      const explicit = /^(?:https?:\/\/|tg:\/\/)/i.test(value) ? value : "https://" + value;
      const parsed = new URL(explicit);
      if (!["http:", "https:", "tg:"].includes(parsed.protocol)) return;
      links.push({
        // Kept only in memory to compare links within this one message.
        value,
        userinfo: ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.username || parsed.password)
      });
    } catch { }
  }

  for (const entity of entryList) {
    if (entity?.type !== "text_link" || !validEntity(entity, text.length) ||
        excluded.some(([a, b]) => entity.offset < b && entity.offset + entity.length > a)) continue;
    add(entity.url);
    mask(entity.offset, entity.offset + entity.length);
  }

  for (const match of hidden.join("").matchAll(/(?:https?:\/\/|tg:\/\/|www\.|(?:t\.me|telegram\.me)\/)[^\s<>"«»]+/giu)) {
    add(match[0]);
    mask(match.index, match.index + match[0].length);
  }

  const visible = hidden.join("").replace(/[@#][\p{L}\p{M}\p{N}_]+/gu, " ")
    .normalize("NFC").toLowerCase().replace(/ё/g, "е");
  return { visible, links };
}

function words(text) {
  return text.replace(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim();
}

function contextualSignals(message) {
  const text = message?.text;
  if (typeof text !== "string" || !text.trim() || text.length > 4096 ||
      /^[\s\p{Cf}]*\//u.test(text)) return [];
  const { visible, links } = visibleMessage(text, message.entities);
  const flat = " " + words(visible) + " ";
  const kinds = [];

  // A direct offer plus price/contact, or an explicit promotion plus a link.
  const offer = / (?:продам|продаю|сдам|сдаю|принимаю заказы|принимаем заказы|предлагаю услуги|предлагаем услуги|оказываю услуги|оказываем услуги) /.test(flat);
  const price = /\d[\d., \u00a0]{0,12}\s*(?:₽|€|\$|руб(?:\.|л[а-я]*)?(?!\p{L})|usd\b|eur\b)/iu.test(visible);
  const callPattern = /(?<![\p{L}\p{N}_])(?:пишите в лс|пиши в лс|пишите в личку|заказывайте|закажи|купите|купи|подписывайтесь|подпишись|вступайте|вступай|регистрируйтесь|регистрируйся|переходите по ссылке)(?![\p{L}\p{N}_])/gu;
  const calls = [...visible.matchAll(callPattern)].length;
  const contact = links.length > 0 || / (?:пишите в лс|пиши в лс|пишите в личку|заказать в личку) /.test(flat);
  const promotion = / (?:подписывайтесь|подпишись|вступайте|вступай|регистрируйтесь|регистрируйся) /.test(flat);
  const destination = / (?:наш канал|мой канал|наша группа|моя группа|наш магазин|мой магазин|наш бот|мой бот|на канал|в группу) /.test(flat);
  const adDiscussion = / (?:не продаю|не продам|не сдаю|не реклама|пример рекламы|это реклама|жалоба на рекламу|как купить|где купить|кто продает|осторожно мошенники|не переходите|не подписывайтесь) /.test(flat) ||
    /^(?:если|когда|может быть|возможно|думаю) /.test(words(visible));
  if (!adDiscussion && ((offer && (price || (calls > 0 && contact))) ||
      (promotion && destination && links.length > 0))) kinds.push("ad_signal");

  // No cross-message tracking: repeated links/calls within one message only.
  const repetitions = new Map();
  for (const link of links) repetitions.set(link.value, (repetitions.get(link.value) || 0) + 1);
  if (!adDiscussion && calls > 0 && ([...repetitions.values()].some(count => count >= 3) ||
      (calls >= 3 && contact))) kinds.push("spam_signal");

  // Observable URL structure and explicit request text; no domain reputation or network lookup.
  const credentialRequest = / (?:введи|введите|укажи|укажите|пришли|пришлите|отправь|отправьте|сообщи|сообщите|напиши|напишите) (?:(?:свой|свои|ваш|ваши|мне|нам|здесь|на сайте) )?(?:пароль|код из смс|смс код|одноразовый код|код подтверждения) /.test(flat);
  const credentialWarning = / (?:не вводи|не вводите|не отправляй|не отправляйте|не сообщай|не сообщайте|не присылай|не присылайте|никому|осторожно|мошенники|не переходи|не переходите|предупреждение|опасайтесь|пример|цитата|фраза) /.test(flat);
  if (links.length && credentialRequest && !credentialWarning) kinds.push("url_credential_signal");
  if (!credentialWarning && links.some(link => link.userinfo)) kinds.push("url_userinfo_signal");

  // Reject reported speech, fiction/game discussion, obvious negation and examples.
  // Narrow, first-person/direct-second-person sentences only.
  const reported = / (?:он сказал|она сказала|он написал|она написала|ты сказал|ты сказала|вы сказали|цитата|пример|фраза|в игре|в фильме|в книге|персонаж|шучу|в шутку|это шутка|не всерьез|не буквально|не серьезно|в кавычках|не буду|не угрожаю|не обзываю|не говори) /.test(flat);
  if (!reported) {
    const sentences = visible.match(/[^.!?;\n]+[.!?;]?/g) || [];
    const threat = /^(?:я )?(?:(?:тебя|вас) (?:убью|изобью|ударю|зарежу|застрелю|искалечу)|(?:убью|изобью|ударю|зарежу|застрелю|искалечу) (?:тебя|вас)|(?:тебе|вам) сломаю (?:челюсть|руку|ногу))(?:$| )/;
    const insult = /^(?:ну )?(?:ты|вы) (?:(?:просто|полный|полная|настоящий|настоящая|такой|такая) )?(?:идиот|идиотка|дебил|дебилка|долбоеб|мудак|тупица|дурак|дура)(?:$| )/;
    if (sentences.some(sentence => !sentence.trimEnd().endsWith("?") && threat.test(words(sentence)))) kinds.push("threat_signal");
    if (sentences.some(sentence => !sentence.trimEnd().endsWith("?") && insult.test(words(sentence)))) kinds.push("insult_signal");
  }

  return kinds;
}

module.exports = { SIGNALS, contextualSignals };
