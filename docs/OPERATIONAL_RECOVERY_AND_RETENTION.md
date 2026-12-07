# VanishLink Operational Recovery, Migrations & Data Retention

This runbook covers schema migrations, server lifecycle and failure recovery, webhook/event resilience, and privacy/retention enforcement.

---

## 1. Versioned Database Migrations & Rollback Policy

Migrations live under `server/migrations/` and are tracked in MongoDB collection `schema_migrations` (`SchemaMigration` model) by unique `version` and SHA-256 source checksum.

| Version | Script | Purpose | Idempotent? | Reversible? & Rollback Limitation |
| :--- | :--- | :--- | :--- | :--- |
| `001` | `001_unify_adminusers_into_users.js` | Merges legacy `adminusers` roles, ban statuses, and preferences into unified `users` (increments `tokenVersion` on newly locked banned users). Preserves `adminusers` backup collection untouched. | Yes (ledger + safe field merge) | **No:** Destructive user-merge reversal risks deleting/overwriting post-migration changes; restore a pre-migration MongoDB snapshot instead. |
| `002` | `002_hash_plaintext_link_passwords.js` | Hashes remaining non-bcrypt `Link.password` values via bcrypt (cost 10) and bumps `passwordVersion`. Never logs plaintext passwords or exposes private links. | Yes (skips `$2a$`/`$2b$`/`$2y$`) | **No:** Bcrypt hashing is one-way; restore pre-migration DB snapshot if plaintext rollback were ever required. |
| `003` | `003_backfill_link_defaults.js` | Normalizes lowercase/trimmed `ownerEmail`, backfills missing `createdBy` from matching `users.email`, normalizes `isOneTime -> maxClicks >= 1`, backfills missing default status/counts without changing `visibility` of protected links. | Yes (no-ops if fields clean) | **Yes (bounded <= 1000 docs):** Stores prior non-secret metadata ops in ledger `stats.rollbackOps`. Exceeding 1000 ops refuses partial rollback. |

### Commands & Safety Guardrails
Run commands from either the repository root or `server/` (`runMigrations.js` resolves `server/.env` automatically relative to `__dirname` while preserving explicit `MONGO_URI=...` overrides, and redacts any URI credentials in failure logs):
```bash
# Inspect pending, applied, and checksum integrity
node server/scripts/runMigrations.js --status

# Dry-run without mutating any collection
node server/scripts/runMigrations.js --dry-run

# Apply pending migrations against configured MONGO_URI
node server/scripts/runMigrations.js

# Roll back reversible migration (e.g. 003); non-reversible (001/002) are rejected safely
node server/scripts/runMigrations.js --rollback 003
```
- **Remote Database Guard:** Running mutating migrations against any non-localhost Mongo URI (`mongodb+srv://` or remote hosts) is rejected unless BOTH `--allow-remote` AND `VANISHLINK_ALLOW_REMOTE_MIGRATION=YES` are set explicitly.
- **Tamper / Drift Guard:** If an already-applied migration's source file checksum no longer matches `schema_migrations.checksum`, execution halts immediately with an integrity error.
- **Failure Recovery During Interrupted Runs:** Because migrations execute per-document updates (`updateOne`) and write `SchemaMigration` upon completion of a version:
  1. Legacy `migrateAdminUsersToUsers.js` / `migrateLinkPasswords.js` delegate directly to `migrator.js`.
  2. If a crash interrupts `001` or `002` mid-batch before ledger insertion, re-running cleanly picks up unmigrated docs (already-hashed bcrypt passwords and normalized users are skipped idempotently).

---

## 2. Failure Recovery & Process Lifecycle

| Failure Mode | System Behavior | Recovery Procedure |
| :--- | :--- | :--- |
| **Clean Server Shutdown / Restart** | `SIGTERM` / `SIGINT` closes Socket.IO (`io.close()`), drains HTTP server (`server.close()`), disconnects MongoDB, and exits `0` (10s forced fail-safe timeout). `SystemSettings` & persisted IP blocks/limits live in MongoDB; in-memory sliding-window request rate counters & ephemeral `ipBlocker` auto-blocks reset cleanly on restart with bounded capacity (`MAX_BLOCKED_IPS=10000`, `MAX_SUSPICIOUS_IPS=50000` FIFO eviction). | Restart Node process; `loadSettings()` / `loadAnalyticsSettings()` hydrate `SystemSettings` automatically on first check and via `/api/admin/settings` updates. |
| **MongoDB Disconnect / Outage** | `/api/health` returns `503 { status: 'degraded', db: 'disconnected' }`; `/api/ready` returns `503 { status: 'not_ready' }`. Redirect/auth routes reject cleanly without minting unbacked tokens or inflating quotas. | Restore MongoDB service; Mongoose auto-reconnects or orchestrator restarts process upon `503` readiness probe failure. |
| **Slow / Failing Outbound Webhooks** | `dispatchWebhook` uses a `3000ms` socket timeout (`options.timeoutMs`), blocks `3xx` redirects (`redirect_blocked`), rejects private/loopback/metadata DNS targets (`ssrf_blocked`), and retries `5xx`/network failures up to `maxRetries=2` (`0` in test env) with exponential backoff (`500ms * 2^attempt`). Failures return `{ sent: false, reason }` and never block or throw into redirect responses. | Inspect target webhook endpoint logs; retry logic is isolated and non-blocking so core redirects stay healthy even when external receivers time out. |
| **Duplicate Concurrent Consumption / Reports** | Click quotas are atomic on `clicks < limit`; duplicate custom slugs hit unique index (`11000 -> 409`); duplicate moderation reports hit open-report check (`409`); duplicate invitation OTPs upsert per `(email, purpose)` and consume atomically via `findOneAndUpdate`. | No manual database cleanup needed. |
| **Partial Write / Account Deletion** | `cleanupService` removes user + owned links + `AnalyticsEvent`, `FlagReport`, `Invitation`, `InvitationEvent`, `SecurityEvent`, `OTP`, `OAuthCode` via `Promise.all`. If an operation aborted mid-flight before user deletion finished, re-invoking account reset/deletion completes remaining orphan removal cleanly by `createdBy`/`ownerEmail` and `userId`. | Re-trigger `POST /api/settings/reset-data` or `DELETE /api/auth/delete-account`. |

---

## 3. Privacy, Redaction & Data Retention Matrix

| Data Collection / Artifact | Sensitivity | Retention & Deletion Rule | Redaction / Exposure Guards |
| :--- | :--- | :--- | :--- |
| **`OTP`** (`expiresAt`) | Ephemeral Auth Token | MongoDB TTL `expireAfterSeconds: 0` (10m default) + deleted immediately on consumption or 5 failed attempts. | Stored solely as HMAC-SHA256 digest (`hashOtp`); never returned in API lists; `devCode` suppressed whenever `allowDevOtpResponse` is `false`. |
| **`OAuthCode`** (`expiresAt`) | Ephemeral Exchange Code | MongoDB TTL `expireAfterSeconds: 0` (60s) + atomic `findOneAndDelete` replay prevention. | Stored solely as SHA-256 hash (`codeHash`). |
| **`AuditLog`** (`timestamp`) | Admin & Security Audit | MongoDB TTL `expireAfterSeconds: 7776000` (**90 days**). | `auditLogger` & `/api/admin/audit-logs` sanitize/redact `password`, `secret`, `token`, `otp`, `adminSecurityKey`, `authorization`, and `cookie` fields recursively. |
| **`Link`** | Link & Config Metadata | Retained until owner/admin deletion (`deleteLinkCascade`) or user deletion; expiry changes `status` to `'expired'`. | `toJSON`/`toObject` delete `password` & `webhookConfig.secret`, exposing only `hasPassword` and `webhookConfig.hasSecret`. Public directory masks `creatorName` as `'Anonymous'` if owner `privacy.showCreatorName === false`. |
| **`AnalyticsEvent`** | Click Telemetry | Deleted atomically when parent `Link` or `User` is deleted. | Recording skips completely if `SystemSettings.enableAnalytics === false`. When link owner sets `privacy.enableReferrerTracking === false`, stores `ip: 'redacted'`, `userAgent: 'redacted'`, `country: 'Private'`. |
| **`Invitation` / `InvitationEvent` / `SecurityEvent`** | Zero-Trust Audit | Deleted atomically on parent `Link` cascade delete (`deleteLinkCascade`). | Public `/invitation/:token` metadata omits `currentOtp`, `otpExpiresAt`, `trustedDevice`, and `pendingViewTicketHash`. |
| **`FlagReport`** | Moderation Queue | Deleted when parent `Link` (`deleteLinkCascade`) or reporter `User` (`deleteUserAccount`) is deleted. | Reporter cannot self-report; duplicate open reports blocked; public endpoints never expose reporter details. |
| **`GET /api/settings/export`** | User GDPR Export | Synchronous on-demand download (`application/json`). | Strips user `password` and strips link `password` & `webhookConfig.secret`. |
