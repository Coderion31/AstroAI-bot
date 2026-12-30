# AstroAI Group Intelligence (GINT)

GINT is an opt-in moderation activity report, not surveillance.
It does not retrieve old group messages, store message/caption text,
infer personality, rank people by risk, or predict future conduct.
It is not a group-member database. The base report records only service
notifications of joins that Telegram actually delivers and successful
automated moderation actions (confirmation from Telegram, not proof of
intent or guilt). Ordinary messages generate no base GINT data. An optional,
separately noticed contextual-signal counter is described below; it is off by default.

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
| GINT_ACTIVATED_AT | Legacy single-group Unix notice timestamp, used only when GINT_GROUP_NOTICES is unset |
| GINT_ALLOWED_USER_IDS | exactly three distinct positive numeric Telegram IDs, comma-separated |
| GINT_ENABLED_CHAT_IDS | between one and ten distinct negative group IDs, comma-separated; never automatically enrolled |
| GINT_GROUP_NOTICES | required for multiple groups: JSON object keyed by exactly the same group IDs, each with numeric moderation timestamp, optional signals timestamp and optional short label |
| GINT_KV_REST_API_URL | dedicated Upstash HTTPS REST endpoint |
| GINT_KV_REST_API_TOKEN | dedicated authenticated Redis REST token |
| GINT_HMAC_KEY | 32 random bytes, hex-encoded (64 hex characters) |
| GINT_PASSWORD_VERIFIER | secondary-auth verifier, `v1:<64-lowerhex salt>:<64-lowerhex HMAC-SHA256>` |
| GINT_CONTEXT_SIGNALS_ACTIVATED_AT | optional legacy single-group signals notice timestamp; for mapped groups use each group’s signals field |

Generate the HMAC secret with a local cryptographically secure random
generator. Do not share the secret in a public log or chat.
The dedicated GINT_KV_REST_API_URL and GINT_KV_REST_API_TOKEN names match a GINT_KV integration prefix. Generic KV_REST_API_*, UPSTASH_REDIS_REST_* or legacy GINT_REDIS_REST_* variables are intentionally not used as a fallback. Missing/invalid base configuration disables both recording and reports. Missing or invalid password verifier disables reports without changing existing event recording. Each group’s activation timestamp is a lower bound for its stored and reported service/message dates; older queued or edited messages are excluded. Do not backdate notice timestamps.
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

## Enrolling more than one group

The existing single-group configuration remains valid without a mapping.
To add any other group, first obtain that group's administrator's approval
and post the visible factual moderation notice. For optional contextual
signals, obtain a separate notice in that group as described below.
Being present as a Telegram bot does **not** enroll a group.

1. Copy the already configured group's actual existing notice timestamps
   (do not reset or backdate them).
2. Add the new group's verified negative numeric Telegram chat ID to
   the production GINT_ENABLED_CHAT_IDS comma-separated list.
3. Set the production-sensitive GINT_GROUP_NOTICES JSON object with
   exactly one entry per ID in that list. Each key is the numeric ID as
   a JSON string. Each value has a required positive Unix-seconds
   `moderation` timestamp at or after its factual notice, optional
   `signals` timestamp at or after its separate signals notice (omit
   or null to disable contextual signals in that group), and an optional
   `label` short operator-selected alias (1–40 characters, no control
   characters). All timestamps must be at or before the current time.
   For illustration only, using synthetic IDs/timestamps:

   `{"-1000000000001":{"moderation":1700000000,"signals":1700000100,"label":"Group A"},"-1000000000002":{"moderation":1700000200,"label":"Group B"}}`

   Replace demonstration values only in the sensitive production
   environment with the actual verified IDs and notice times. Never
   put real IDs or credentials in a public commit or issue.

The mapping is authoritative when present. Its keys must exactly match
GINT_ENABLED_CHAT_IDS. Missing mapping with multiple groups, malformed
JSON, missing/extra group, future/invalid timestamp or invalid alias
fails closed; no fallback to another group or notice. The legacy
GINT_ACTIVATED_AT and GINT_CONTEXT_SIGNALS_ACTIVATED_AT are used only
when there is exactly one enrolled group and no mapping. Adding or
removing a group requires explicitly updating both the list and mapping.
When a group is removed, its new collection and report access stop.
The previous bounded TTL and deletion procedure still apply.

## Usage

In a **private** conversation with the bot, send the whole command once:
`/AstroAI GINT ID_ГРУППЫ ПАРОЛЬ`.
`/AstroAI GINT ПАРОЛЬ` works for both one group (as before) and multiple groups (a sum of only currently authorized groups).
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
group IDs, and current group administrator status. A known-participant
query always stays in its explicitly selected group; neither cross-group
person totals nor lists/rankings are generated. No group reply
or fallback to group delivery is sent. Malformed GINT-prefixed commands are consumed as well and cannot enter generic search or legacy forwarding. The report is protected
from ordinary Telegram forwarding/saving (screenshots remain possible).

When more than one group is currently available to the password-verified
viewer, the private group-level report has an inline **Все доступные группы**
(all available groups) button and one button for each currently available
group. Selecting a button edits that same protected private report. No
button/list is sent before password authentication and live membership
checks. A button can never grant access to a group that was not authorized
when its menu was created, or to a group in which the viewer has lost
administrator status. Each requested group is checked before reading,
and all contributing/keyboard groups are checked again before delivery.
Totals do not include groups that fail either check. Unavailable factual
data prevents a misleading total; unavailable contextual data prevents a
misleading signal sum. Group switches never create a cross-group individual
report.

The menu is an opaque Redis session, bound to the selected viewer, current
password verifier, the original private report message and the authorized
groups. It expires at 5 minutes or after 20 refreshes, whichever comes first,
without extending TTL. The callback data is a random token and opaque group
reference (under Telegram’s 64-byte limit), not a password or raw group ID.
An expired/invalid menu requires a new complete password-bearing command.
A group callback, forwarded callback, different user/message or arbitrary
group selection cannot read reports. At most ten configured groups and
eleven buttons fit into six rows; report text is capped below Telegram’s
message limit. The current report is not sent again to any other chat.

## Optional contextual signals (off by default)

This is separate from completed moderation actions. Before enabling it,
obtain the group's administrator's approval and post a **new visible
notice** describing the additional collection. Example:

> В этой группе появится дополнительная статистика возможных сигналов
> для ручной проверки: конкретные рекламные предложения, повторяющиеся
> призывы/ссылки в одном сообщении, ссылки с явным запросом пароля/кода
> или реквизитами до @ в адресе, прямые угрозы и адресные оскорбления.
> Это ограниченные правила для отдельных сообщений, не оценка людей
> и не доказательство нарушений. Тексты и ссылки не сохраняются.
> Доступ к счётчикам только у трёх назначенных администраторов лично;
> хранение до 30 дней. Сигналы не запускают автоматические наказания.
> Для удаления обратитесь к администратору.

Only after that notice, configure the corresponding Unix timestamp in seconds
for that group in the **production** secret environment. In legacy single-group
configuration, use OPTIONAL GINT_CONTEXT_SIGNALS_ACTIVATED_AT. In mapped
configuration, use that group’s optional signals field in GINT_GROUP_NOTICES.
It must not precede the group’s factual moderation notice or be in the future.
Omitting the optional timestamp disables signal recording and reporting in
that group without changing base GINT, password protection or moderation.

- Only new original plain-text group message updates after both activation
  timestamps are examined. No direct/private messages, past history, edits,
  forwards, bot/anonymous/service messages, commands or media captions.
- Rules look for observable evidence in a single message: direct
  commercial offer with price/contact or explicit channel promotion;
  a repeated promotional call/link in that same message; an explicit
  request to enter/send a password/code combined with a link; HTTP(S)
  URL userinfo (characters before @ in the address); narrow direct
  first-person threats of physical harm and direct second-person insults.
- No ordinary profanity count, psychological profile, style matching,
  identity inference, ranking, threat score or future-behavior prediction.
  Common quotations, Telegram code/quote entities, obvious reported speech,
  negations, safety warnings, fictional/game discussion and questions
  are conservatively excluded. The limited rules miss variants, context,
  languages and subtle behavior, and can be wrong.
- URL structure is evaluated locally; no external domain lookup, link
  opening or reputation judgment. The URL indicators are possible
  observations for review, not proof that a domain is malicious.
- Each original message contributes at most one event per category.
  The categories may overlap and must not be summed into a person score.
  The new daily key namespace is separate from factual moderation events
  and has its own 200-event/day cap and fixed UTC 30-day expiry. The
  stored values are category, original timestamp, chat-scoped HMAC
  participant digest and HMAC message/category reference only.
  No original text, matched phrase, link, username, raw participant ID,
  message ID or conversational history is stored or included in reports.
- The existing password+verified-ID+current-admin gate applies before
  reading either namespace. Reports contain aggregate category counts
  (or the same counts for a numeric participant ID the authorized requester
  already knows). No directory, rankings or raw event exports.
- The new observer never sends a warning, deletes a message, mutes or bans
  anyone. Existing independently configured moderation behavior is
  unchanged. If signal storage fails, the signal section is explicitly
  unavailable rather than showing invented zeroes.

## Data and limits

- A navigation session persists only pseudonymous viewer/message/group bindings,
  expiration and refresh count, in its separate 5-minute fixed-TTL key. No raw
  group IDs, user IDs, message IDs, passwords or reports are stored in that key.
  The password-verifier binding invalidates old navigation on password rotation.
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
  GINT_ENABLED_CHAT_IDS (and its entry in GINT_GROUP_NOTICES when mapped) to stop new collection on next
  deployment, then remove the affected pseudonymous Redis keys via
  the dedicated store's authenticated administration (or allow the
  bounded TTL to expire). For an individual recorded subject, an operator
  can calculate the same HMAC-SHA256 with the dedicated key over the
  JSON array ["subject", numeric group ID, numeric participant ID],
  inspect only that group’s daily hashes (both factual and optional signal
  namespaces, if enabled) in the private database and
  HDEL fields whose parsed record.subject equals that exact digest.
  Do not export the records or log IDs. Whole-store deletion is possible because
  this database is dedicated to GINT. Do not delete other bot data.
- Redis costs and operational availability are not verified by the
  synthetic tests. Keep disabled until the private store is verified
  and all group notices and numeric ID bindings are complete.

## Test

After dependency installation: `node --test test/gint.test.cjs`.

The fixtures use synthetic IDs, timestamps, state, Redis and Telegram
responses. No real group data or moderation actions are needed. Positive and negative
contextual-signal fixtures test the limited rules, optional notice gate,
source date, deduplication, separate quota, private report and exclusions.
The Redis emulator checks the logic and request contract; it is not
a live Redis or deployment test. A dedicated disposable private Redis
database is needed for real-service validation before activation.
