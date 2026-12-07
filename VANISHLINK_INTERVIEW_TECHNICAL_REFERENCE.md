# VanishLink — Interview Technical Reference (Verified)

> **Verified Against Working Repository:** `/Users/sumitagrawal/Desktop/VanishLink` (post-remediation & cleanup from baseline `6bbc157201c668425837ab4003a295939ab4cb0c`)  
> **Companion Audit & Architecture Docs:** [`VANISHLINK_INDEPENDENT_FINAL_VERIFICATION_REPORT.md`](file:///Users/sumitagrawal/Desktop/VanishLink/VANISHLINK_INDEPENDENT_FINAL_VERIFICATION_REPORT.md) | [`VANISHLINK_RELEASE_ACCEPTANCE_CHECKLIST.md`](file:///Users/sumitagrawal/Desktop/VanishLink/VANISHLINK_RELEASE_ACCEPTANCE_CHECKLIST.md) | [`docs/BUSINESS_INVARIANTS_AND_POLICIES.md`](file:///Users/sumitagrawal/Desktop/VanishLink/docs/BUSINESS_INVARIANTS_AND_POLICIES.md) | [`docs/API_CONTRACTS.md`](file:///Users/sumitagrawal/Desktop/VanishLink/docs/API_CONTRACTS.md) | [`docs/OPERATIONAL_RECOVERY_AND_RETENTION.md`](file:///Users/sumitagrawal/Desktop/VanishLink/docs/OPERATIONAL_RECOVERY_AND_RETENTION.md)  
> **Zero-Inflation Guarantee:** Every stack item, endpoint, concurrency mechanism, security control, and limitation documented below matches directly verified code in this repository.

---

## 1. Verified Technology Stack & Honest Architectural Boundaries

### 1.1 Implemented Stack

| Layer | Packages (`package.json` / `server/package.json`) | Verified Implementation Role |
| :--- | :--- | :--- |
| **Frontend UI** | `react@^19.2.0`, `react-dom@^19.2.0`, `react-router-dom@^7.10.1`, `tailwindcss@^4.1.17`, `vite@^7.2.4` (`7.3.8`) | Lazy-loaded SPA (`React.lazy` + `Suspense`), `ProtectedRoute`/`AdminRoute`, responsive mobile drawers (`DashboardLayout`/`AdminLayout`), dark/light theme |
| **Client Networking & State** | `axios@^1.13.2`, `socket.io-client@^4.8.1`, `react-hot-toast@^2.6.0`, React Context | Bearer JWT + `withCredentials` client (`api.js`), mounted `<SocketProvider>` inside `<AuthProvider>`, Settings password-rotation token refresh, 2FA OTP UI |
| **Data Viz, QR & 3D** | `recharts@^3.5.1`, `react-qr-code@^2.0.18`, `lucide-react@^0.555.0`, `three@^0.185.1`, `@react-three/fiber`, `@react-three/drei`, `gsap` | Analytics charts, SVG/PNG QR popup (gated by `/settings/public`), lazy-loaded 3D landing canvas |
| **Backend API** | Node `v24+`, `express@^5.2.1`, `helmet@^8.3.0`, `cors@^2.8.5`, `express-rate-limit@^8.2.1` | REST API, `/r/:slug` redirect/preview/cloak engine, `/secure-view/:token`, `/api/live`/`ready`/`health`, Express 5 `req.query` `Object.defineProperty` sanitizer, dynamic limiter rebuild (`windowMs` + `max`) |
| **Database & Migrations** | MongoDB (`8.3.3` local / `mongo:7.0` CI), `mongoose@^9.0.1` | `12` schemas (`User`, `Link`, `AnalyticsEvent`, `Invitation`, `InvitationEvent`, `SecurityEvent`, `FlagReport`, `AuditLog`, `SystemSettings`, `OTP`, `OAuthCode`, `SchemaMigration`), compound & TTL indexes, atomic `findOneAndUpdate`, versioned checksum migrations (`001`–`003`) |
| **Auth, Crypto & Email** | `bcryptjs@^2.4.3`, `jsonwebtoken@^9.0.2`, `passport@^0.7.0`, `passport-google-oauth20@^2.0.0`, `nodemailer@^10.6.3`, Node `crypto` | HS256 JWT + DB `status`/`tokenVersion` checks, active Socket.IO disconnect on ban, optional `login_2fa`, 10-round bcrypt `User`/`Link` passwords, timing-safe HMAC OTPs, `HttpOnly` signed `vl_device`/`vl_unlock_*` cookies, DNS-pinned HMAC webhooks |
| **Testing & Profiling** | `jest@^30.5.2`, `supertest@^7.3.1`, `fast-check@^4.11.0`, `vitest@^5.1.2`, `@testing-library/react@^16.3.3`, `@playwright/test@^1.65.2`, `autocannon@^8.0.0` | `85` backend integration/property/migration tests (`12` suites), `17` frontend component tests (`3` files), `9` Playwright Chromium E2E specs (incl. `390x844` mobile), `explain()` & `autocannon` suites |

### 1.2 Explicitly NOT Implemented & Open Caveats (Never Inflate in Interviews)
- **Single-Node State Only (No Redis / Memcached):** `express-rate-limit` (`MemoryStore`), bounded FIFO `ipBlocker` (`10,000` blocked / `50,000` tracked IPs), and Socket.IO room adapter run in-memory per Node process (`OAuthCode` and `pendingViewTicketHash` persist in MongoDB). Multi-instance horizontal scaling requires a shared Redis store/adapter.
- **No BullMQ / RabbitMQ / Kafka:** Outbound webhooks execute via inline SSRF-pinned `http`/`https` requests with `3000ms` timeout and bounded retries (`2` prod, `0` test) rather than an external job queue.
- **No Docker / Kubernetes:** No Dockerfile or compose manifests in repository; `.github/workflows/backend-ci.yml` runs on GitHub Ubuntu runners with a `mongo:7.0` service container.
- **No Gemini AI / LLM SDKs:** URL safety (`urlSafety.js`) and similarity (`linkSimilarity.js`) use deterministic keyword, pattern, and Jaccard metadata scoring heuristics; `AIInsightsCard.jsx` computes deterministic client-side threshold insights.
- **No Synchronized Watch Parties & No MongoDB TTL on `Link.expiresAt`:** Watch rooms were removed; `Link.expiresAt` is enforced synchronously per request via `checkLinkPolicy` & `consumeLinkQuota` (`now >= expiresAt`) so link analytics stay auditable until explicit/cascade deletion. MongoDB TTL indexes purge `OTP`, `OAuthCode`, and 90-day `AuditLog` entries.
- **Known Post-Audit Open Nuances (Disclose Openly If Asked "What Would You Fix Next?"):**
  1. **Malformed `%`-Encoding `500` (`N-13`, `server/index.js:1092`):** Global error handler reads `err?.statusCode` instead of `err?.statusCode || err?.status`, returning HTTP `500` instead of `400` on invalid `%E0%A4%A` route params.
  2. **UI/Backend Control Parity:** `SystemSettings.jsx` displays `requireEmailVerification` while live backend settings (`allowAnonymousLinks`, `enableAnalytics`, `enableQRCodes`, `autoModeration`) lack toggles in the Admin Settings form; `Settings.jsx` notification checkboxes persist preferences without an automated email alert dispatcher yet; `analyticsRoutes.js` active link count uses `>` instead of `>=` and omits future `scheduleStart`/quota exhaustion.
  3. **Migration CLI CWD & Regression Guard:** `runMigrations.js` calls bare `dotenv.config()`, requiring execution from `server/` (`npm --prefix server run migrate`) or explicit `MONGO_URI`, and Jest `security.test.js` still needs an explicit `GET ?action[$ne]=...` regression assertion (`M6` mutation finding).

---

## 2. Verified Endpoints, Socket Rooms & Contracts

- **OAuth Callback Path:** `/oauth/callback` (`src/router/index.jsx` & `server/routes/authRoutes.js`) -> exchanges single-use opaque code via `POST /api/auth/oauth/exchange` (live Google OAuth consent screen requires external credentials; tested locally via `OAuthCode` fixtures).
- **Password Rotation (`Settings`):** `PATCH /api/auth/change-password` returns replacement `{ token }` -> stored immediately via `AuthContext.login(user, res.data.token)`.
- **Admin User Controls:** `POST /api/admin/users` logs `'CREATE_USER'` `AuditLog`; `PATCH /api/admin/users/:id` bumps `tokenVersion` and disconnects active sockets in `user:<id>`.
- **Admin Link Unblock & Rescan:** `PATCH /api/admin/links/:id` (`status: 'active'`) clears `moderationStatus: 'clean'`, `isFlagged: false`, and `flagReason: null`; `POST /api/admin/links/rescan-safety` preserves non-scanner admin/moderation hold flags.
- **Moderation Queue:** `POST /api/moderation/report` blocks self-reports (`400`) & duplicates (`409`); `GET /api/moderation/reports` sorts weighted priority `CRITICAL(4) > HIGH(3) > MEDIUM(2) > LOW(1)`.
- **Socket.IO Rooms:** **`user:<id>`** (owner delivery gated on `id === socket.userId || socket.userRole === 'admin'`) and **`admin`**.

---

## 3. Verified Résumé Bullets (Strictly Defensible)

1. **Concurrency & Ephemeral Redirect Engine:**  
   *Prevented Mongoose `VersionError` HTTP 500 crashes and click-quota oversubscription in Express 5 / MongoDB by enforcing multi-invariant atomic `findOneAndUpdate` updates (`status`, `moderationStatus`, `scheduleStart <= now`, `expiresAt > now`, `clicks < limit`) in [`linkConsumptionService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkConsumptionService.js), verified across concurrent bursts up to `C=100` (`1` x `200`, `99` x `410`, `0` x `500`), `fast-check` property checks, and mutation testing (`M1`).*
2. **Defense-in-Depth Auth, Zero-Trust Binding & SSRF Webhooks:**  
   *Hardened controlled link delivery with fail-fast env secrets, DB `tokenVersion` + active Socket.IO disconnection on ban (`M7`), optional `login_2fa`, bcrypt link passwords with `passwordVersion`-scoped `HttpOnly` unlock cookies (`M3`), Zero-Trust atomic OTP/password lockouts + same-IP device leak freeze/destroy (`M4`), and DNS-pinned HMAC-SHA256 webhooks.*
3. **Database Migrations, Security Verification & Full-Stack Automation:**  
   *Built checksum-verified idempotent migrations (`001`–`003`) and validated end-to-end reliability across `85` Jest tests (`12` suites), `17` Vitest tests (`3` files), `9` Playwright Chromium E2E specs (desktop + `390x844` mobile), `explain()` index profiling (`50x–100x` scanned-doc reduction), and `autocannon` load testing (`3,540.2 req/s` on `/r/:slug` at `C=25` under `NODE_ENV=test`).*

---

## 4. High-Yield Technical Interview Q&A

### Q1: How did you prevent one-time and click-limited link race conditions without distributed locks or Redis?
- **Answer:** The original read-modify-write (`findOne` -> `clicks < limit` -> `save()`) caused both TOCTOU oversubscription and Mongoose `__v` `VersionError` HTTP 500 crashes (failing up to 94% of requests at `C=50`). [`linkConsumptionService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkConsumptionService.js) executes a **single atomic `Link.findOneAndUpdate`** combining every invariant directly in the query filter: `status: 'active'`, `moderationStatus: { $ne: 'removed' }`, `$or` null/valid `expiresAt > now` & `scheduleStart <= now`, and `clicks: { $lt: limit }`, paired with `{ $inc: { clicks: 1 } }`. MongoDB's per-document write lock serializes concurrent updates so exactly $N$ requests succeed and excess callers receive HTTP `410`. Verified across 15/15 stress trials up to `C=100` (`evidence/concurrency_patched.json`) and `fast-check` concurrent property tests.

### Q2: How did you prevent Express 5 query injection and ensure `POST` vs `PUT` link policy parity?
- **Answer:** Express 5 exposes `req.query` as a computed property getter, so mutating `req.query` in-place discards edits silently. In [`server/index.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js), `stripDangerousKeys` redefines `req.query` cleanly via `Object.defineProperty(req, 'query', { value: ..., writable: true })` and route handlers enforce scalar/`ObjectId.isValid` checks (`400` on malformed IDs). Both `POST /api/links` and `PUT /api/links/:id` share centralized validators in [`linkPolicyValidator.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkPolicyValidator.js) so updates cannot bypass `maxLinkTTL`, `bannedKeywords`, URL safety checks, SSRF webhook checks, or `isOneTime -> maxClicks: 1`.

### Q3: How is Zero-Trust recipient sharing enforced end-to-end?
- **Answer:** Zero-Trust links block direct `/r/:slug` and `/api/links/:slug` access (`403` + `SecurityEvent` via `leakDetector`). Recipients must verify via [`zeroTrustController.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/controllers/zeroTrustController.js) using constant-time HMAC-hashed OTPs (`verifyOtpHash`) and/or bcrypt passwords guarded by atomic `$lt: 5` + `$inc` MongoDB lockouts (`429`), bind an `HttpOnly` signed `vl_device` cookie paired with normalized `User-Agent` + `x-device-fingerprint`, and invoke `consumeLinkQuota` *only after* all Zero-Trust checks pass. Any forward/device spoof drops `confidenceScore` by 50 (`newScore <= 50`) and immediately enforces `'freeze'` or `'destroy'` (`markLinkExpiredIfNeeded` + `'revoked'`) without consuming click quota. Viewing then consumes a 60s single-use SHA-256 `pendingViewTicketHash` on `/secure-view/:token`.

### Q4: How did you eliminate SSRF vulnerabilities in webhooks, including DNS rebinding TOCTOU?
- **Answer:** [`urlValidator.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/utils/urlValidator.js) validates `http:`/`https:`, rejects embedded creds and loopback/RFC1918/CGNAT/link-local/metadata/IPv6/hex-IPv4 targets, and resolves DNS (`dns.lookup(..., { all: true })`) before connection. [`webhookService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/webhookService.js) pins Node's TCP socket `lookup` callback to the already-validated IP (preserving `servername` for HTTPS SNI), aborts `3xx` redirects, enforces a `3000ms` timeout, bounds retries (`2` prod, `0` test), and authenticates payloads via `X-VanishLink-Signature: sha256=<hmac>` without sending plaintext secrets.

### Q5: How do you guarantee safe, repeatable database schema migrations without corrupting legacy data?
- **Answer:** [`server/migrations/migrator.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/migrations/migrator.js) tracks applied versions (`001`–`003`) and SHA-256 checksums in `schema_migrations`, supports `--dry-run`, rejects duplicate/tampered runs, blocks remote Mongo URIs unless explicitly authorized, refuses rollback on irreversible operations (`001` merge, `002` one-way bcrypt hashing), and supports reversible metadata rollback on `003` (`<=1,000` docs). Verified with synthetic legacy fixtures leaving protected private links private (`visibility: 'private'`) while keeping public links active.
