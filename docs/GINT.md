# AstroAI Group Intelligence (GINT)

GINT is an opt-in moderation activity report, not surveillance.
It does not retrieve old group messages, store message/caption text,
infer personality, rank people by risk, or predict future conduct.
It is not a group-member database. It records only service notifications
of joins that Telegram actually delivers and successful automated
moderation actions (confirmation from Telegram, not proof of intent or guilt).
Ordinary chat messages generate no GINT data.

## Activation prerequisites

GINT is disabled by default, including in Vercel Preview deployments.
Before activating:

1. Obtain the group's administrator's approval and post a visible notice
   explaining the events collected, private recipients, retention, and
   how to request a deletion. Example:

   > В этой группе включена аналитика модерации GINT. Бот сохраняет только
   > факты вступлений, которые получил от Telegram, и успешных автоматических
   > удалений, предупреждений и ограничений за рекламу или правила группы.
   > Тексты сообщений не сохраняются. Сведения доступны только назначенным
   > администраторам лично, до 30 дней. Для удаления обратитесь к администратору.

2. Independently verify the three intended recipients' stable, numeric
   Telegram user IDs. Do not rely on usernames because they can change.
   Each recipient must start the bot privately and must currently be an
   administrator of a configured group when a report is requested.
3. Provision a separate, access-controlled Upstash Redis database (do not
   use GitHub Contents or the existing state repository for GINT). Check
   that only the bot's operator can access it, verify retention/backups
   and cost limits, and use dedicated restricted-access credentials.
   Existing moderation storage is separate and is not changed by this
   patch; review its privacy separately before activation.
4. Configure the following only in the production secret environment.
   Do not commit credentials or real user/chat IDs to the repository.

| Variable | Required value |
|---|---|
| GINT_ACTIVATION | notified-private-v1, only after step 1 for every configured group |
| GINT_ACTIVATED_AT | Unix timestamp in seconds, set no earlier than the notice to every configured group |
| GINT_ALLOWED_USER_IDS | exactly three distinct positive numeric Telegram IDs, comma-separated |
| GINT_ENABLED_CHAT_IDS | between one and ten distinct negative group IDs, comma-separated |
| GINT_KV_REST_API_URL | dedicated Upstash HTTPS REST endpoint |
| GINT_KV_REST_API_TOKEN | dedicated authenticated Redis REST token |
| GINT_HMAC_KEY | 32 random bytes, hex-encoded (64 hex characters) |
| GINT_PASSWORD_VERIFIER | secondary-auth verifier, `v1:<64-lowerhex salt>:<64-lowerhex HMAC-SHA256>` |

Generate the HMAC secret with a local cryptographically secure random
generator. Do not share the secret in a public log or chat.
The dedicated GINT_KV_REST_API_URL and GINT_KV_REST_API_TOKEN names match a GINT_KV integration prefix. Generic KV_REST_API_*, UPSTASH_REDIS_REST_* or legacy GINT_REDIS_REST_* variables are intentionally not used as a fallback. Missing/invalid base configuration disables both recording and reports. Missing or invalid password verifier disables reports without changing existing event recording. The activation timestamp is a lower bound for stored and reported service/message dates; older queued or edited messages are excluded. When adding a group, set the timestamp to the current time after its notice (coverage for earlier groups will also restart).
Use the same HMAC key throughout the retention window; rotating it
starts a new namespace.

Generate a **new random password** (do not reuse a PIN, exposed secret, or
any password used elsewhere) and its verifier in a trusted, local process:

```js
const { randomBytes, createHmac } = require("node:crypto");
const password = randomBytes(24).toString("base64url");
const salt = randomBytes(32);
const verifier = "v1:" + salt.toString("hex") + ":" +
  createHmac("sha256", salt).update("gint-password-v1\0").update(password, "utf8").digest("hex");
```

Store only `verifier` in the sensitive production GINT_PASSWORD_VERIFIER
environment variable. Securely give the newly generated 32-character
`password` only to the independently verified authorized recipients.
Do not print secrets to a public console, log, issue, or repository.
The verifier is independent of GINT_HMAC_KEY; rotating the password and
verifier does not change event pseudonyms. The password is a second
factor in addition to the allowlist and current group-admin status.

## Usage

In a **private** conversation with the bot, send the whole command once:
`/AstroAI GINT ID_ГРУППЫ ПАРОЛЬ`.
If there is exactly one configured group, `/AstroAI GINT ПАРОЛЬ` also works.
For observed actions of a participant whose numeric ID is already known,
send `/AstroAI GINT ID_ГРУППЫ ID_УЧАСТНИКА ПАРОЛЬ`.
Never send the password alone or in a group. There is no separate reply
prompt, session, or password-only access. The bot checks the verifier
using a constant-time comparison and the dedicated store’s rate limit
before reading any report records. It makes a best-effort attempt to
delete the initiating allowlisted user’s own credential-bearing private
command without echoing the password. Telegram bot DMs are not
end-to-end encrypted and deletion is not guaranteed; rotate a password
if it may have been exposed.
There is no participant directory, bulk export or risk score.
Requests are checked against the three verified IDs, enrolled
group IDs, and current group administrator status. No group reply
or fallback to group delivery is sent. Malformed GINT-prefixed commands are consumed as well and cannot enter generic search or legacy forwarding. The report is protected
from ordinary Telegram forwarding/saving (screenshots remain possible).

## Data and limits

- Five failed password verifications per allowlisted caller, across all
  enrolled groups, lock reports for that caller until a fixed 15-minute
  window expires. A successful verification before lockout clears the
  counter. The separate atomic Redis auth key contains a pseudonymous
  caller digest and failure count only, with a non-sliding 900-second TTL.
  A rate-limiter error denies report access. Neither password nor verifier
  is stored in this key or sent to Redis/Telegram by the bot.
- No retrospective API or import is used; joins before activation or not
  received as Telegram's service-message update remain unknown.
- The report counts successful moderation actions as separate metrics,
  not verified offenses. One action case can include deletion and
  warning/restriction. Automatic recognition can be wrong.
- Each daily Redis key is pseudonymous; participant and event references
  are keyed hashes, scoped to the group. Records contain only the hashed
  participant, allowed action type, and service/original message timestamp (not the time of editing).
  Raw IDs, message IDs, names, usernames, message text, and links are
  not persisted in GINT. Report IDs come from the requesting admin.
- Atomic HSET/EXPIREAT scripts deduplicate repeated delivery of the
  same action (albums treated as one publication). Each daily key
  expires at the UTC start of that day plus 30 days, regardless of
  subsequent activity. There is a limit of 200 events per group/day;
  any known truncation is identified in the report.
- Reports cover the current UTC day and the preceding 29 calendar
  days (at most 30 days and sometimes less). No stored event means
  no recorded evidence, not proof of absence. Storage failures are
  reported as unavailable; no fallback to another data source occurs.
- For deletion, the operator can first remove the group's ID from
  GINT_ENABLED_CHAT_IDS to stop new collection immediately on next
  deployment, then remove the affected pseudonymous Redis keys via
  the dedicated store's authenticated administration (or allow the
  bounded TTL to expire). For an individual recorded subject, an operator
  can calculate the same HMAC-SHA256 with the dedicated key over the
  JSON array ["subject", numeric group ID, numeric participant ID],
  inspect only that group’s daily hashes in the private database and
  HDEL fields whose parsed record.subject equals that exact digest.
  Do not export the records or log IDs. Whole-store deletion is possible because
  this database is dedicated to GINT. Do not delete other bot data.
- Redis costs and operational availability are not verified by the
  synthetic tests. Keep disabled until the private store is verified
  and all group notices and numeric ID bindings are complete.

## Test

After dependency installation: `node --test test/gint.test.cjs`.

The fixtures use synthetic IDs, timestamps, state, Redis and Telegram
responses. No real group data or moderation actions are needed.
The Redis emulator checks the logic and request contract; it is not
a live Redis or deployment test. A dedicated disposable private Redis
database is needed for real-service validation before activation.
