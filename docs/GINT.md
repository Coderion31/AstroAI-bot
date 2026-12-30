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

Generate the HMAC secret with a local cryptographically secure random
generator. Do not share the secret in a public log or chat.
The dedicated GINT_KV_REST_API_URL and GINT_KV_REST_API_TOKEN names match a GINT_KV integration prefix. Generic KV_REST_API_*, UPSTASH_REDIS_REST_* or legacy GINT_REDIS_REST_* variables are intentionally not used as a fallback. Missing/invalid configuration disables both recording and reports. The activation timestamp is a lower bound for stored and reported service/message dates; older queued or edited messages are excluded. When adding a group, set the timestamp to the current time after its notice (coverage for earlier groups will also restart).
Use the same HMAC key throughout the retention window; rotating it
starts a new namespace.

## Usage

In a **private** conversation with the bot, send
`/AstroAI GINT ID_ГРУППЫ`.
If there is exactly one configured group, `/AstroAI GINT` also works.
For observed actions of a participant whose numeric ID is already known,
send `/AstroAI GINT ID_ГРУППЫ ID_УЧАСТНИКА`.
There is no participant directory, bulk export or risk score.
Requests are checked against the three verified IDs, enrolled
group IDs, and current group administrator status. No group reply
or fallback to group delivery is sent. Malformed GINT-prefixed commands are consumed as well and cannot enter generic search or legacy forwarding. The report is protected
from ordinary Telegram forwarding/saving (screenshots remain possible).

## Data and limits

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
