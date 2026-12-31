# AstroAI Music

The command only searches its reviewed historical public-domain catalog and, in the owner's private chat, their authorized supplied audio files. No public Telegram channel scraping, copying, URL-based searches, paid providers, or substitutions.

## Usage

- `/AstroAI Music` → `Название Трека?` → reply with title and artist within 180 seconds.
- `/AstroAI Music Бетховен — Лунная соната`
- `/AstroAI Music Найди, пожалуйста, песню «Траурный марш» исполнителя Шопен`
- Exact title or title + performer/composer aliases, including both dash orderings and Russian/English explicit request forms.
- If several entries match, specify their performer and source prefix: `архив:` / `личная:` (also `archive:` / `personal:`).
- Unavailable or rights-unverified music is not sent. An unlisted song is not presumed public domain.

The pending query is scoped to the requester, chat and topic. Reply directly to the prompt, especially in groups. An audio result from the reviewed archive is sent in the requesting chat/topic. A private entry is accessible and sent **only in the verified owner's private chat**. It is not discoverable from group requests.

## Reviewed public-domain catalog (2 recordings)

These are historic recordings, not contemporary performances. Each was individually matched to the metadata-only National Jukebox Data Package index; no audio was downloaded during development. The Library's [data package](https://data.labs.loc.gov/jukebox/README.html) identifies the selected recordings and their rights status; the Library explicitly describes these as recordings published 1900–1922 in its [announcement](https://blogs.loc.gov/now-see-hear/2022/10/good-times-are-here-new-to-the-national-jukebox/). Its [rights and access policy](https://www.loc.gov/collections/national-jukebox/about-this-collection/rights-and-access/) explains public-domain status of recordings published before 1923. Both original compositions are 19th-century instrumental works, and the historical recorded versions predate 1923. Do not treat recording year alone as evidence for another item.

| Recording | Record evidence | Composition / edition evidence |
|---|---|---|
| Moonlight sonata, first movement (1914), Vessella's Italian Band; Beethoven | [LoC item 130233](https://www.loc.gov/item/jukebox-130233/); [Citizen DJ item rights](https://citizen-dj.labs.loc.gov/loc-jukebox-classical/remix/?itemId=jukebox-130233&itemStart=75000) explicitly identifies this 1914 arrangement and its PD release | Beethoven, Sonatas for piano, no. 14, op. 27 no. 2 (1801; instrumental); early 20th-century arrangement identified in the item record |
| Marche funebre (1912), Vladimir de Pachmann, solo piano; Chopin | [LoC item 281010](https://www.loc.gov/item/jukebox-281010/); exact item in the published 1900–1922 LC Labs data package | Chopin, Piano Sonata no. 2, op. 35, instrumental funeral march, 19th century; [LoC 1881 published score](https://www.loc.gov/item/2023839695/) and item work title |

For these two approved IDs the server uses only the official LC Labs HTTPS data package URL and the exact indexed file size. It refuses redirects, excessive content, incorrect sizes or non-MP3 headers, and sends the source link with the recording. The remainder of the old broad metadata index is not searched or downloadable through this route. Review rights of each work, recording and edition/arrangement (including relevant local copyright jurisdiction and any other restrictions) before adding items. Do not add a recording on the basis of an age cutoff alone. If this evidence is uncertain in the deployment territory, do not enable that item.

## Personal media library

An operator may configure `MUSIC_PRIVATE_LIBRARY_JSON` as a **sensitive production-only** environment variable containing an array of records. Do not set it in Preview, commit the data, publish actual numeric IDs/file IDs, or include them in logs. Example uses synthetic placeholders only:

```json
[
  {
    "ownerId": 700001,
    "title": "Synthetic track",
    "artist": "Synthetic artist",
    "fileId": "synthetic_audio_file_id_AAAA",
    "source": "user-provided-authorized"
  }
]
```

The operator should accept an audio file supplied directly and voluntarily by that user, verify the stable numeric Telegram account ID and that the file is their authorized material, and register the same-bot Telegram audio `file_id` from that verified private upload using a secure setup method. Never obtain a file ID from public channel scraping, forwarding, or arbitrary URLs. A public bot username is not authorization. Real file IDs and owner IDs have not been provisioned; there is no automatic ingestion, public upload command or retrieval of old chat history.

The bot validates the configuration, rejects reused file IDs across different owners and duplicate title/performer entries for the same owner, checks sender ID and private chat ID, and rechecks authorization before sending. Telegram `sendAudio` uses that file ID and `protect_content`; there is no group forwarding or cross-user retrieval. Remove entries from the environment and redeploy to revoke access. Telegram may retain data that users already sent.

No additional credentials, subscriptions or paid APIs are required for use of the reviewed archive. This PR does not configure production or deploy.

## Tests

`node --test test/music.test.cjs`

All inputs, Telegram calls, IDs and MP3 byte buffers in tests are synthetic. Real music is neither fetched nor produced by the tests. The archive transport uses a dummy header/zero buffer to exercise exact size and request contract; this does not prove live availability or audio quality.

## Modern catalog: FMA and Openverse

The five Free Music Archive track pages were individually checked on 2026-12-31:
[Phonk ish](https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/phonk-ish/),
[Phonk Remix](https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/phonk-remix/),
[Pantheon](https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/pantheon/),
[ONLY HUMAN](https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/only-human/),
[Re Adusjtment](https://freemusicarchive.org/music/holiznacc0/phonk-aura-farming/re-adusjtment/).
The creator's album notice and per-track CC0 1.0 marks agree. No audio was fetched.
FMA [app-developer rules](https://freemusicarchive.org/app-developers) prohibit hotlinking
and scraping user queries; official track downloads require sign-in.
No runtime FMA requests are made. The bot returns source pages unless the operator has
lawfully downloaded and uploaded the specific reviewed CC0 recording to the bot's own
media library, checked underlying composition/recording/sample rights, and configured
production-only sensitive `MUSIC_CC0_LIBRARY_JSON` as an array of
`{slug, source:"reviewed-cc0-operator-upload", fileId}`.
No remote URL or unspecified catalog item is accepted. Do not mix with private user
file IDs; the reviewed CC0 catalog is eligible for delivery in groups.
No file IDs are currently provisioned by this change.

`/AstroAI Music фонк` and `/AstroAI Music поиск: <title or genre>` request up to ten
anonymous Openverse metadata results (category music, CC0/PDM, minimum 60 seconds,
five links maximum). The explicit search query alone is sent to Openverse, never
Telegram identity or chat data. Candidate pages use canonical Openverse IDs;
their external audio URLs are never fetched or forwarded. Verify each item's
rights at source before any future import. Queries containing URLs, mentions or
control characters are rejected. No API credentials, retries, or paid fallback.
The API returned HTTP 200 on a real metadata-only query for phonk, but no
category=music results; the five FMA links remain useful. See Openverse
[terms](https://docs.openverse.org/terms_of_service.html).

## Audius discovery
Official REST [Audius API reference](https://docs.audius.co/api/), GET
`https://api.audius.co/v1/tracks/search?query=...&limit=10&app_name=AstroAI`.
No credentials, account creation, paid plan, streaming, download or audio fetching.
A normal explicit Music request (or verified reply to the bot's Music prompt)
first resolves the reviewed local catalog and private library. On an unqualified
miss it searches Audius automatically. Explicit `личная:` / `архив:` misses
remain local. `/AstroAI Music audius: < title >` forces Audius, and the genre
`фонк` searches Audius as well as the existing sources. Explicit `поиск:` includes Audius in addition to FMA/Openverse. The API receives only title/artist query text and a
constant app name; no chat or user identifiers, history, secrets or file IDs.
Results are bounded, must be available, publicly streamable and not gated,
deleted, unlisted or scheduled. Only validated canonical audius.co page links
are returned, not stream/download URLs. Exact title/artist candidates rank above
approximate matches, which are explicitly labeled. Free listening is not a
license to copy or redistribute protected recordings.
Real metadata-only probes on 2026-12-31: phonk HTTP 200 (10 results), Weaver Beats
Ecco Phonk HTTP 200 (one exact result). No track audio requested.
