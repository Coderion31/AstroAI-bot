'use strict';

// /AstroAI New Year's Greetings — таймер до Нового года по Москве (МСК, UTC+3)
// и поздравительное сообщение.

const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

function plural(n, one, few, many) {
  const abs = Math.abs(Math.trunc(n));
  const n10 = abs % 10;
  const n100 = abs % 100;
  if (n10 === 1 && n100 !== 11) return one;
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
  return many;
}

// Момент Нового года по МСК: 1 января 00:00 МСК = 31 декабря 21:00 UTC.
function nextNewYearMsk(nowMs = Date.now()) {
  const utcYear = new Date(nowMs).getUTCFullYear();
  let targetMs = Date.UTC(utcYear, 11, 31, 21, 0, 0);
  if (nowMs >= targetMs) targetMs = Date.UTC(utcYear + 1, 11, 31, 21, 0, 0);
  const newYear = new Date(targetMs + MSK_OFFSET_MS).getUTCFullYear();
  return { targetMs, newYear };
}

function formatCountdown(remainingMs) {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const parts = [];
  if (days > 0) parts.push(days + ' ' + plural(days, 'день', 'дня', 'дней'));
  parts.push(hours + ' ' + plural(hours, 'час', 'часа', 'часов'));
  parts.push(minutes + ' ' + plural(minutes, 'минута', 'минуты', 'минут'));
  parts.push(seconds + ' ' + plural(seconds, 'секунда', 'секунды', 'секунд'));
  const clock = String(days).padStart(2, '0') + ':' + String(hours).padStart(2, '0') + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
  return { days, hours, minutes, seconds, clock, text: parts.join(' ') };
}

function buildNewYearGreeting(nowMs = Date.now()) {
  const { targetMs, newYear } = nextNewYearMsk(nowMs);
  const remaining = Math.max(0, targetMs - nowMs);
  const cd = formatCountdown(remaining);
  const mskNow = new Date(nowMs + MSK_OFFSET_MS);
  const mskNowText = String(mskNow.getUTCHours()).padStart(2, '0') + ':' + String(mskNow.getUTCMinutes()).padStart(2, '0');

  const lines = [];
  lines.push('🎄 <b>С наступающим Новым ' + newYear + ' годом!</b> 🎄');
  lines.push('');
  lines.push('⏳ <b>Таймер до Нового года по Москве (МСК):</b>');
  lines.push('<b>' + cd.text + '</b>');
  lines.push('<code>' + cd.clock + '</code> <i>(дни:часы:минуты:секунды)</i>');
  lines.push('Праздник наступит 1 января ' + newYear + ' года в 00:00 МСК. Сейчас в Москве: ' + mskNowText + ' МСК.');
  lines.push('');
  lines.push('🎁 <b>Поздравление от команды AstroAI:</b>');
  lines.push('Дорогие друзья! Вот и подходит к концу ещё один год — время подвести итоги, обнять близких и загадать самое заветное желание. Пусть в Новом ' + newYear + ' году сбудутся все добрые мечты, в доме будет тепло и уютно, а рядом всегда будут надёжные люди.');
  lines.push('Желаем крепкого здоровья, удачи в делах, вдохновения и поводов для радости каждый день. Спасибо, что вы с нами: мы всегда рядом, чтобы найти любимую музыку, ответить на вопрос или просто поднять настроение.');
  lines.push('Счастья, мира, любви и благополучия вам и вашим близким! С Новым ' + newYear + ' годом! 🎉✨');
  lines.push('');
  lines.push('<i>— команда AstroAI и администрация группы В 1324 любят</i>');
  return lines.join('\n');
}

module.exports = { nextNewYearMsk, formatCountdown, buildNewYearGreeting };
