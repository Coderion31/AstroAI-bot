"use strict";

// Анонимный администратор пишет в группе «от лица группы»: Telegram присылает
// from = GroupAnonymousBot (is_bot: true), а sender_chat — сам этот чат.
// Такое сообщение считаем запросом от админа, но по-прежнему отсекаем
// пересланные, автоматические и отправленные через другого бота сообщения.
function isAnonymousGroupAdmin(message) {
  if (!message || !message.chat || !message.sender_chat || !message.from) return false;
  const type = message.chat.type;
  if (type !== "group" && type !== "supergroup") return false;
  if (String(message.sender_chat.id) !== String(message.chat.id)) return false;
  return !message.forward_origin && !message.forward_date &&
    !message.forward_from && !message.forward_from_chat &&
    !message.is_automatic_forward && !message.via_bot;
}

module.exports = { isAnonymousGroupAdmin };
