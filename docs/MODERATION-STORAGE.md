# Private moderation storage

Ordinary moderation uses a dedicated **private** Vercel Blob store in Frankfurt
on the existing Hobby project; no GINT Redis changes. Production-only `BLOB_READ_WRITE_TOKEN`
(sensitive) and `MOD_STATE_BLOB_STORE_ID` must refer to the same dedicated store.
Reads bypass the CDN; every update uses the ETag from its own read so simultaneous
requests cannot silently overwrite one another. A conflict is returned as 409 to
existing retry logic or the admin. Storage failure is fail-closed; no empty-state
fallback and no public GitHub writes. State is bounded to 512 KiB. Existing admin
access, warning and ad rules remain unchanged. Vercel Hobby's Blob caps are shared
across the team (1 GB storage, 2,000 advanced operations/month; see pricing); no
paid plan or auto-upgrade was requested. See https://vercel.com/docs/vercel-blob/usage-and-pricing.

## Migration

On first production state read, if the private object does not yet exist,
`MOD_STATE_LEGACY_SNAPSHOT` provides the verified `commitSha:blobSha` of the
previous state file. The bot makes one anonymous read of the pinned, user-owned
legacy repository and checks the Git blob SHA-1 against the expected SHA before
parsing. Only moderation settings and existing warning counters/recent deduplication
references are imported; stale Music requests and any other data are discarded.
The private object is created without overwrite; a competing initializer must read
and use the winning object. No credential, ID, message text, or state content is logged.
The source is untouched; previous public history is not erased by this move.

Once the deployment is ready, an existing group admin can invoke `/AstroAI admin list`
without changing settings. Confirm the sanitized `Moderation state migrated successfully`
log and verify nonzero object count via the private storage dashboard. Then change
`MOD_STATE_LEGACY_SNAPSHOT` to `disabled` in production and redeploy to disallow
any recovery from the old snapshot. Do not delete the original repository or history
without separate authorization. If a rollback is necessary, prefer a fix-forward:
older builds still reference the inaccessible legacy GitHub store.

## Verification

`node --test test/*.test.cjs` covers hash verification, no fallback on unavailable
or wrong store, CAS conflicts, migration once, and the actual webhook admin route
with simulated Telegram/private Blob endpoints. Tests use synthetic records only.
