# VanishLink — Independent Final Verification & Anti-False-Pass Audit Report

> **Independent Verification Snapshot:** `2026-12-06T20:44:38.744Z` (Suites re-verified cleanly after final edits: `2026-12-07 02:26 IST`)  
> **Repository Path:** `/Users/sumitagrawal/Desktop/VanishLink`  
> **Git Branch / Baseline Commit:** `main` (`origin/main`) @ `6bbc157201c668425837ab4003a295939ab4cb0c` + remediated working tree (`0` code edits made during this independent audit)  
> **Preceding Intermediate Verdict:** `FAIL` (exposed `N-01`–`N-12` regressions/gaps after initial `F-01`–`F-22` audit)  
> **Final Release Acceptance Verdict:** **`CONDITIONAL PASS (Approved for Local Portfolio/Engineering Scope; Medium Bug `N-13`, Test/UI/Doc Gaps, and Unverified External/Staging/Prod Gates Disclosed)`**  
> **Calibrated Engineering Quality Rating:** **`8.8 / 10`** *(Strong single-node security controls and automated testing within documented boundaries; downgraded from optimistic self-ratings due to independently surfaced Medium defect `N-13`, `req.query` mutation test blind spot `M6`, CLI/README discrepancy, Admin/Settings UI parity gaps, and absence of live SaaS/staging/production testing)*

---

## 1. Executive Summary & Strict Verification Scope Separation

Following the prior remediation pass against `F-01`–`F-22` and `N-01`–`N-12`, an independent read-only verification and anti-false-pass audit (`Req 1`–`Req 14`) was conducted without altering any `server/` or `src/` implementation file.

- **What Holds Under Independent Adversarial & Mutation Testing:** Critical security fixes remain intact across atomic `findOneAndUpdate` click quota limits (`C=100`, `M1` killed), fail-fast secrets, authenticated settings isolation (`M2` killed), pre-unlock `targetUrl` withholding (`M3` killed), Zero-Trust first-mismatch freeze/destroy (`newScore <= 50`, `M4` killed) and atomic OTP/password lockouts, blocked/removed link enforcement across access paths (`M5` killed), live Socket.IO session kick on ban/role demotion (`M7` failed waiting on disconnect when disabled), DNS-pinned SSRF-safe HMAC webhooks, encrypted-in-flight / bcrypt-at-rest link & account migration safety across interrupted/duplicate legacy fixtures, and zero horizontal mobile overflow at `390x844`.
- **What Independent Verification Surfaced That Previous Reporting Missed:**
  1. **`N-13` (Confirmed Medium Bug — [`server/index.js:1092`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js#L1092)):** Express 5 `router` throws `URIError: Failed to decode param` with `{ status: 400 }` on malformed percent-encoded URLs (`%E0%A4%A`). Because the global error handler reads only `err?.statusCode || 500` (ignoring `err?.status`), `GET /r/%E0%A4%A`, `GET /api/links/%E0%A4%A`, and `GET /api/zero-trust/invitation/%E0%A4%A` all return **HTTP `500`**.
  2. **`M6` Mutation Survivor (Confirmed Test Blind Spot — `server/tests/security.test.js`):** Temporarily mutating the Express 5 `req.query` `Object.defineProperty` sanitizer in an isolated scratch copy into a no-op allowed `security.test.js`, `admin_moderation_ip.test.js`, and `privacy_settings.test.js` to **pass (`exit=0`)**, proving existing Jest suites lack an explicit `?action[$ne]=...` GET query NoSQL-injection regression assertion (`stripDangerousKeys` still runs in production code).
  3. **Clean-Checkout CLI & Setup Discrepancy (`README.md:113` & [`runMigrations.js:2`](file:///Users/sumitagrawal/Desktop/VanishLink/server/scripts/runMigrations.js#L2)):** `README.md` tells users to run `node server/scripts/runMigrations.js --dry-run` from the repo root, while `runMigrations.js` calls bare `require('dotenv').config()`, which reads root `./.env` instead of `server/.env` and silently falls back to local `127.0.0.1:27017` unless run inside `server/` or with `MONGO_URI=...`. Additionally, `npx playwright install chromium` is omitted from `README.md` prerequisites.
  4. **UI/Backend Control & Analytics Parity Gaps:**
     - [`SystemSettings.jsx:123`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/SystemSettings.jsx#L123) renders `requireEmailVerification` (zero backend consumers), while live backend toggles (`allowAnonymousLinks`, `enableAnalytics`, `enableQRCodes`, `autoModeration`) have no Admin UI switches.
     - [`Settings.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Dashboard/Settings.jsx#L476-L651) persists `notificationSettings` (`emailOnDestruction`, `suspiciousActivity`) and `securitySettings` (`notifyNewDevice`, `notifyFailedAttempt`) to MongoDB without any backend email/alert consumers reading them.
     - [`AuditLogs.jsx:10-32`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/AuditLogs.jsx#L10-L32) omits `CREATE_USER`, `LOGIN_FAILED`, and `BULK_*` action filter options supported by [`AuditLog.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/models/AuditLog.js).
     - `PATCH /api/auth/update-avatar` & `DELETE /api/auth/remove-avatar` lack UI upload controls in `Settings.jsx` and rendering in `Navbar.jsx` / `DashboardLayout.jsx`.
     - [`analyticsRoutes.js:51`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/analyticsRoutes.js#L51) uses strict `now > expiresAt` (1ms drift vs `>=`) and neither `analyticsRoutes.js` nor `adminRoutes.js:23` excludes future `scheduleStart` or click-exhausted links from `activeLinks`.

### Strict Verification Scope Matrix (`Req 14`)

| Verification Tier | Status | Explicit Scope & Conditions |
| :--- | :---: | :--- |
| **Source-Inspected** | **VERIFIED** | Full static review across first-party frontend, backend, models, routes, services, middleware, scripts, migrations, CI, and docs. |
| **Automated-Test Verified** | **PASS (With Gaps Disclosed)** | Re-run cleanly in-session (`exit 0`): ESLint root + server (`0` errors), Vitest (`3/3` files, `17/17`), Vite build (`3,043` modules in `2.76s`), Jest (`12/12` suites, `85/85` in `8.939s`; `67.34%` Stmts). Blind spot `M6` + lower branch coverage on `analyticsRoutes.js` (`27.27%`), `securityRoutes.js` (`31.25%`), `config/passport.js` (`23.07%`) disclosed. |
| **Real-App Browser E2E Verified** | **PASS** | `npm run test:e2e` (`9/9` Chromium specs in `26.3s`, desktop + `390x844` mobile) executed cleanly against live local Express + Vite + isolated MongoDB. |
| **External-Integration Verified** | **BLOCKED** | Real Gmail/SMTP relay and live Google OAuth 2.0 consent screen cannot be exercised without production/user SaaS secrets (`emailService` tested in console/skip mode; OAuth exchange tested via synthetic `OAuthCode` fixtures). |
| **Local Environment Verified** | **CONDITIONAL PASS** | Clean-checkout `npm ci` + migrations + health/readiness + stability check (`57s`, `420` reqs, `0` errors) pass locally; non-blocking Medium defects (`N-13`, `M6`, UI/doc gaps) remain open for remediation. |
| **Staging Environment Verified** | **NOT VERIFIED** | No shared staging cluster, remote MongoDB Atlas Replica Set, TLS terminator, or DNS target provisioned in workspace. |
| **Production Verified** | **NOT VERIFIED** | No production deployment executed or observed (per non-deployment constraint). |

---

## 2. Exact Release Snapshot Identity (`Req 1`)

- **Snapshot Capture UTC:** `2026-12-06T20:44:38.744Z` (Verification suites re-executed without code edits at `2026-12-07 02:25–02:26 IST`)
- **Git Branch & Baseline Commit:** `main` @ `6bbc157201c668425837ab4003a295939ab4cb0c` (`33` commits in repo history)
- **Working Tree State:** `M: 104, D: 44, ??: 38` (`git diff --stat -- server/ src/` shows `113` tracked code/config files modified/deleted relative to baseline commit; `0` modifications to `server/` or `src/` during this independent audit)
- **Workspace Hygiene:** `0` iCloud `dataless` files, `0` macOS `* 2.*` duplicate conflict files
- **Host & Runtimes:** macOS `Darwin 25.6.0` (`arm64`), Node `v24.12.0`, npm `11.6.2`, MongoDB `/opt/homebrew/bin/mongod` `v8.3.3` (isolated local daemon `127.0.0.1:27017`)
- **Lockfile Digests & Counts:**
  - `package-lock.json` (`lockfileVersion: 3`, `464` entries): SHA-256 `58035c0c35381c7e2315e6891e68448070a2ea44bf6efe0f92adc7440aa1b482`
  - `server/package-lock.json` (`lockfileVersion: 3`, `527` entries): SHA-256 `da3d70c5d074e6fcff0d78987488e45b71868e4844344a6cd3f1380328da6609`

---

## 3. Clean Checkout Reproduction & Configuration Findings (`Req 2`)

Reproduced in an isolated scratch clone (`indep_clean_checkout`) copying tracked/untracked project files *without* `node_modules`, `.env`, `dist`, or `coverage`, populated purely from `.env.example` and `server/.env.example`:

1. **Fresh Install & Build/Test Checks:**
   - `npm ci` + `npm --prefix server ci` completed cleanly.
   - Isolated verification passes: `npm run lint` (`0`), `npx eslint server/` (`0`), `npm test` (`3/3`, `17/17`), `npm run build` (`3,043` modules in `3.10s`; `three-vendor` `1,080.08 kB` > `500 kB` chunk notice), `jest` (`12/12` suites, `85/85` in `8.271s`).
2. **Fail-Fast Secret Enforcement & Startup Probes:**
   - Booting with `NODE_ENV=production` and empty `JWT_SECRET` fails fast in [`server/config/env.js:32`](file:///Users/sumitagrawal/Desktop/VanishLink/server/config/env.js#L32) without binding a port.
   - Booting with development defaults returns `200` on `GET /api/health` (`{"status":"ok","db":"connected"}`) and `GET /api/ready` (`{"status":"ready","db":"connected"}`).
3. **Documented Undocumented / Misleading Setup Requirements (`Req 2`):**
   - **Migration CWD Bug:** Running `node server/scripts/runMigrations.js --dry-run` from the repo root (per `README.md:113`) reads `./.env` rather than [`server/.env`](file:///Users/sumitagrawal/Desktop/VanishLink/server/scripts/runMigrations.js#L2), silently ignoring `server/.env`'s `MONGO_URI`. Workaround: run from `server/` (`npm --prefix server run migrate`) or pass explicit `MONGO_URI=...`.
   - **Playwright Browser Binary:** `README.md` Prerequisites omit `npx playwright install chromium`, required on a clean host before `npm run test:e2e`.

---

## 4. Migration Safety & Synthetic Legacy Verification (`Req 3`)

Executed `runMigrations` against synthetic legacy collections in isolated database `vanishlink_indep_mig`:

- **Duplicate Account Deduplication (`001`):** Seeded duplicate legacy records across whitespace/case (`dup@legacy.org` + `  DUP@legacy.org `) -> merged safely into `1` unified `User` retaining elevated `role: 'admin'` and enforcing `status: 'banned'` (`dupUserCount: 1`).
- **Interrupted Migration Simulation (`002` & `003`):** Seeded a mid-migration crash state (one link already bcrypt-hashed, one plaintext private link, one legacy public link, one future scheduled link) *without* prior `SchemaMigration` ledger completion:
  - Run #1 applied `001`–`003`; Run #2 skipped all as `already_applied` (zero duplicate modifications).
  - Legacy plaintext private link hashed cleanly (`bcrypt.compare === true`), remained `visibility: 'private'` (`intPlainStayedPrivate: true`), already-hashed link kept `passwordVersion === 1`, and legacy public link remained usable (`legPubUsablePublic: true`).
- **Rollback Scope Verified:** `003` supports bounded rollback (`<= 1,000` ops via `stats.rollbackOps`); `001` (user merge) and `002` (one-way bcrypt hashing) fail safely against rollback per `OPERATIONAL_RECOVERY_AND_RETENTION.md` (require pre-migration snapshot restoration).

---

## 5. Business Invariants, Adversarial Fuzzing, Time Boundaries & Interface Contracts (`Req 4`–`Req 7`, `Req 10`)

### 5.1 Adversarial Fuzzing & Boundary Probes (`adversarial_anti_false_pass.cjs` against `vanishlink_indep_adv_*`)

| Probe | Input / Scenario | Observed Result | Assessment |
| :--- | :--- | :--- | :--- |
| **Malformed URI Encoding (`N-13`)** | `GET /r/%E0%A4%A`, `GET /api/links/%E0%A4%A`, `GET /api/zero-trust/invitation/%E0%A4%A` | `[500, 500, 500]` | **FAIL (Medium Bug):** [`server/index.js:1092`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js#L1092) checks `err?.statusCode`, missing Express `router`'s `err.status = 400` on `URIError`. |
| **Duplicate Query Parameters** | `?action=LOGIN&action=DELETE`, `?id=a&id=b` across `audit-logs`, `users`, `links`, `moderation/reports`, `similar` | `audit-logs` returns `400 "Invalid adminId format"`; others return `200`, `0` `500`s | **PASS** (type-safe scalar handling). |
| **Express 5 NoSQL Query Operator** | `GET /api/admin/audit-logs?action[$ne]=LOGIN_ADMIN` | `200`, `$ne` key stripped (`returnedLogs: 2`, treated as `{}` filter) | **PASS** (NoSQL injection neutralized, though silent ignore vs `400` noted). |
| **Null Bytes / Oversized / Malformed JSON** | `targetUrl` containing `\0`, `>2MB` body, invalid JSON body | `400` (`nullByteLinkStatus: 400`), `413` (`oversizedPayloadStatus: 413`), `400` (`noStack: true`) | **PASS** |
| **Policy Conflicts** | `scheduleStart > expiresAt`, `isOneTime: true` with `maxClicks: 5` | `400` (`scheduleAfterExpiryStatus: 400`); `isOneTime` clamps `maxClicks: 1` | **PASS** |
| **Timezone & Expiry Normalization (`Req 6`)** | `+05:30` ISO timestamp (`2026-12-10T15:30:00+05:30`), expired OTP, expired ZT invitation | UTC `'2026-12-10T10:00:00.000Z'` (`tzMatchesExpectedUtc: true`); expired OTP `401`; expired invitation `403` | **PASS (Minor Boundary Drift):** `Link` uses `now >= expiresAt`, whereas `OTP` (`authRoutes.js:543`) and `Invitation` (`zeroTrustAuth.js:21`) use `now > expiresAt` (1ms diff at exact millisecond). |
| **Privacy & Retention Indexes (`Req 10`)** | Mongo TTL indexes + `auditLogger` secret stripping | `otpHasTtl: true`, `oauthHasTtl: true`, `auditHas90dTtl: true`; explicit audit whitelist omits raw secrets | **PASS** (`allowLinkSuggestions` keyed by `ownerEmail`, documented assumption for legacy `createdBy`-only links). |

### 5.2 Confirmed Frontend-Backend Contract & Parity Discrepancies (`Req 7`)

Inspected all `67` `api.*` client calls + `io()` hooks across `src/`:
1. **Analytics & Admin Overview `activeLinks` Mismatch:** [`analyticsRoutes.js:51`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/analyticsRoutes.js#L51) uses strict `now > expiresAt` (`1ms` mismatch vs `checkLinkPolicy`'s `>=`), and neither `analyticsRoutes.js` nor [`adminRoutes.js:23`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/adminRoutes.js#L23) excludes future `scheduleStart` or exhausted click links from `activeLinks`.
2. **`SystemSettings.jsx` Parity Gap:** UI displays [`requireEmailVerification`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/SystemSettings.jsx#L123) (dead flag with zero backend consumers), while live backend toggles (`allowAnonymousLinks`, `enableAnalytics`, `enableQRCodes`, `autoModeration`) lack toggles in the Admin Settings form.
3. **`Settings.jsx` Display-Only Alert Preferences:** Persists `notificationSettings` (`emailOnDestruction`, `suspiciousActivity`) and `securitySettings` (`notifyNewDevice`, `notifyFailedAttempt`) in `User.js`, but zero backend handlers dispatch alerts for these 4 flags.
4. **`AuditLogs.jsx` Dropdown Omission:** [`AuditLogs.jsx:10-32`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/AuditLogs.jsx#L10-L32) omits `CREATE_USER`, `LOGIN_FAILED`, `BULK_DELETE`, `BULK_BLOCK`, `BULK_FLAG_LINKS`, and `BULK_REMOVE_LINKS` enum options.
5. **Avatar UI Gap:** Backend `PATCH /api/auth/update-avatar` & `DELETE /api/auth/remove-avatar` exist and `AdminLayout.jsx` renders `user.avatar`, yet `Settings.jsx` offers no upload/remove UI and `Navbar.jsx`/`DashboardLayout.jsx` do not display avatars.

---

## 6. Controlled Stability & Resource-Leak Verification (`Req 8`)

Executed bounded stability monitor (`indep_stability.cjs` with `node --expose-gc`, `12` cycles over `~57s` wall-clock runtime, `indep_stability_report.json`):
- **Throughput & Error Rate:** `420` HTTP requests + `12` authenticated Socket.IO connect/disconnect cycles; **`totalErrors: 0`**.
- **Bounded In-Memory Maps (`ipBlocker` FIFO):** `blockedCount` peaked and capped cleanly at `10,000` (`maxBlocked: 10000`) under 10,200 test insertions; cleared to `0` (`fifoPostClear.blockedCount: 0`).
- **Heap, Handles & Sockets:**
  - `initialHeapUsed: 29.35 MB` -> `finalHeapUsed: 33.72 MB` (`heapDelta: +4.37 MB`); `initialRss: 147.61 MB` -> `finalRss: 144.11 MB` (`-3.50 MB`).
  - `activeHandles` stabilized flat at `66` across cycles `3`–`12` (`activeRequests: 0`, `ioClientsAfterBurst: 0`, `ioRoomsCount: 0`, `dbReadyState: 1`).
  - Post-shutdown handles dropped cleanly to `2`, exit `0`.
- **Limitation Disclosed:** `57s` bounded run rules out rapid handle/listener leaks and unbounded `Map` growth under `420` local requests; it does **not** prove multi-day endurance or multi-node memory convergence.

---

## 7. Supply-Chain Security & Git History Secret Audit (`Req 9`)

- **Vulnerability Audits:**
  - Root `package.json` (`463` deps: `144` prod, `308` dev, `76` opt, `24` peer): **`0` vulnerabilities**.
  - Server production `--omit=dev` (`137` prod deps): **`0` vulnerabilities**.
  - Server full dev+prod tree: **`22` advisories** (`0` critical, `1` high, `21` moderate — transitive dev/testing tree including `jest`/`autocannon`).
- **Install Scripts & Unused Dependencies:** Only native build/watcher scripts on `esbuild@0.28.2`, `@parcel/watcher@2.6.0`, and `fsevents@2.3.3`. Static import/require scan found **`0` unused dependencies** (`unusedRootDeps: []`, `unusedSrvDeps: []`).
- **Full 33-Commit Git History Scan:** `0` committed `.env` files (`envCommits: []`), `0` high-entropy cloud/DB/private-key patterns (`GOCSPX-`, `mongodb+srv://`, `PRIVATE KEY`, `AKIA`). All `33` commits (`6bbc157` back to `2a1c095`) contained historical hardcoded fallback strings for JWT secrets in `server/routes/authRoutes.js` prior to `server/config/env.js`; rotation is recommended if those legacy literals were ever used in a shared environment.

---

## 8. Isolated Mutation Testing Matrix (`Req 11`)

Every mutant ran cleanly in an isolated scratch clone (`--experimental-vm-modules`) and was destroyed afterward (zero modifications to canonical `server/` or `src/`):

| Mutant ID | Fault Injected (Isolated Scratch Only) | Target Suite(s) | Outcome | Exact Observed Proof |
| :--- | :--- | :--- | :---: | :--- |
| **`M1_non_atomic_quota`** | Replaced atomic `$lt` check with read-then-write | `concurrency.test.js` | **KILLED** | Failed assertion: `Expected: 1, Received: 2` |
| **`M2_unauth_settings`** | Removed JWT middleware guard on `/api/settings` | `settings_security.test.js` | **KILLED** | Failed status check: `Expected: 401, Received: 403` |
| **`M3_pre_unlock_targetUrl_leak`** | Returned `targetUrl` before link password unlock | `api_links.test.js` | **KILLED** | Failed redaction check: `Received: "https://example.com/pw-protected-secret"` |
| **`M4_zt_score_lt_50_bug`** | Reverted `newScore <= 50` back to `< 50` in `riskScoringService.js` | `zero_trust.test.js` | **KILLED** | Failed freeze action check: `Expected: "frozen", Received: "verified"` |
| **`M5_ignore_blocked_link`** | Skipped `status === 'blocked'` rejection | `api_links.test.js` | **KILLED** | Failed status check: `Expected: 403, Received: 200` |
| **`M6a/b/c_noop_req_query_sanitizer`** | Made Express 5 `req.query` `Object.defineProperty` sanitizer a no-op | `security.test.js`, `admin_moderation_ip.test.js`, `privacy_settings.test.js` | **SURVIVED (`exit 0`)** | All 3 suites passed without calling `?action[$ne]=...` over HTTP! **Confirmed test gap.** |
| **`M7_ban_keeps_socket_connected`** | Removed `io.in('user:'+id).disconnectSockets(true)` on ban | `privacy_settings.test.js` | **KILLED (Timed Out)** | Timed out (`exit 1`, `10.778s`) waiting on `disconnectPromise` in `privacy_settings.test.js:338`. |

---

## 9. Freshly Executed Verification Battery (Post-Final Edit)

Re-executed directly against clean canonical workspace (`2026-12-07 02:25–02:26 IST`, `task-1950`, exit `0`):
- `npm run lint`: **PASS** (`0` errors, `0` warnings)
- `npx eslint server/`: **PASS** (`0` errors, `0` warnings)
- `npm test` (Vitest `v5.1.2`): **PASS** (`3/3` files, `17/17` tests, `1.16s`)
- `npm run build` (Vite `v7.3.8`): **PASS** (`3,043` modules in `2.76s`; `three-vendor-CRYoXJGo.js`: `1,080.08 kB`)
- `npm --prefix server test -- --coverage` (Jest `v30.5.2`): **PASS** (`12/12` suites, `85/85` tests, `8.939s`; `67.34% Stmts` / `53.75% Branch` / `77.02% Funcs` / `69.24% Lines`)
- `npm run test:e2e` (Playwright Chromium): **PASS** (`9/9` specs in `26.3s`, desktop + `390x844` mobile)

---

## 10. Blind-Spot Registry (`Req 12`)

| Blind Spot | Why Unverified | Static Evidence | Impact If Broken | Env / Setup Needed | Recommended Next Check | Blocks Release? |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`BS-01` Malformed `%`-Encoding `500` (`N-13`)** | Verified defect; error handler checks `err?.statusCode` instead of `err?.statusCode \|\| err?.status` | [`server/index.js:1092`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js#L1092) | Invalid `%` slugs trigger HTTP `500` telemetry noise & poor client UX | Local Express | Update handler to `err?.statusCode \|\| err?.status \|\| 500` + add Jest test for `/r/%E0%A4%A` | **Yes for Clean Production** (Local Conditional) |
| **`BS-02` `req.query` Sanitizer Jest Coverage (`M6`)** | Verified survivor in mutation run; Jest does not hit `?field[$ne]=...` | `server/tests/security.test.js` | Future Express/middleware upgrade could reintroduce NoSQL query injection silently | Local Jest + Supertest | Add `GET /api/admin/audit-logs?action[$ne]=...` assertion in `security.test.js` | **No** (Control works; guard missing) |
| **`BS-03` Live Gmail SMTP & Google OAuth Consent** | External SaaS credentials intentionally absent locally | `server/config/passport.js` (`23.07%` stmts), `server/utils/emailService.js` | Production OTP delivery / Google Sign-In misconfiguration undetectable locally | Valid Google OAuth Client + SMTP App Password + callback URI | Smoke test real OAuth login + Gmail OTP roundtrip in staging | **Yes for Production Go-Live** |
| **`BS-04` Low Coverage Routes (`analytics` / `security` / `SystemSettings` methods)** | Unit/integration tests cover core analytics via E2E, leaving branch edges lower (`analyticsRoutes.js`: `27.27%`, `securityRoutes.js`: `31.25%`) | Jest coverage output + [`analyticsRoutes.js:51`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/analyticsRoutes.js#L51) | Subtle `activeLinks` count drift (schedule/quota/`>` edge) & uncovered security route error branches | Local Jest + Supertest | Add Jest tests for `GET /api/analytics` & `GET /api/security/events` + align `>=` filter | **No** |
| **`BS-05` Inert Preference & Admin UI Toggles** | Backend & DB persist flags cleanly, UI/consumer mismatch exists | [`SystemSettings.jsx:123`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/SystemSettings.jsx#L123), [`Settings.jsx:476-651`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Dashboard/Settings.jsx#L476-L651), [`AuditLogs.jsx:10-32`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/AuditLogs.jsx#L10-L32) | Admins cannot toggle live flags in UI; users believe alert emails exist; new audit types hidden from filter dropdown | Frontend + Backend | Wire UI toggles for `allowAnonymousLinks`/`enableAnalytics`/`enableQRCodes`/`autoModeration`, hook email alerts or remove dead checkboxes | **No (UI Parity Debt)** |
| **`BS-06` Multi-Node & Replica-Set Endurance** | Local test runner uses standalone single-node `mongod` and `MemoryStore` rate-limiter/`ipBlocker` | [`ipBlocker.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/middleware/ipBlocker.js), [`rateLimiter.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/middleware/rateLimiter.js) | Horizontal scaling splits rate limits & Socket.IO rooms without Redis; standalone `57s` check doesn't cover multi-day leaks | Multi-node cluster + Redis + Mongo Replica Set | Provision Redis adapters + 24h staging soak | **Only If Scaling Horizontally** |

---

## 11. Full Requirements-to-Evidence Traceability Matrix (`Req 13`)

| Requirement / Control / Invariant | Code Location | Positive Evidence | Negative Evidence | Concur. / Boundary | Doc Alignment | Final Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **`R-01` Release Snapshot & Clean Reproduction** | Repo root + `server/config/env.js` | `indep_clean_checkout` (`npm ci`, boot, builds, tests `exit 0`) | Empty `JWT_SECRET` in `prod` throws on boot | Re-run post-edits `0` diffs (`85/85`, `17/17`, `9/9`) | `README.md` missing CWD migration note & Playwright bin | **PARTIAL (Doc Fix Needed)** |
| **`R-02` Atomic Click Quota (`F-01`, Invariant 1)** | [`linkConsumptionService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkConsumptionService.js) | Single `findOneAndUpdate`; E2E #3 burn; `M1` killed | Exhausted links return `410`; blocked `403` | `C=100` bursts (`1`x`200`, `99`x`410`, `0`x`500`) | Matches `BUSINESS_INVARIANTS` §1.1 | **PASS** |
| **`R-03` Cross-Path Block/Remove Consistency (`F-04`, `N-04`, Invariant 2)** | `server/index.js`, `linkRoutes.js`, `adminLinkRoutes.js`, `zeroTrustController.js` | Admin reactivate clears `moderationStatus: 'clean'` (E2E #8) | `M5` killed; blocked/removed `403` across all paths & ZT | Malformed `%E0%A4%A` slug triggers `500` (`N-13`) | Matches `BUSINESS_INVARIANTS` §1.2 except `N-13` | **CONDITIONAL (`N-13` Med)** |
| **`R-04` Pre-Unlock Secret Withholding (`F-03`, Invariant 3)** | `linkRoutes.js`, `server/index.js`, `Link.js` | Unlock sets signed `HttpOnly` cookie (E2E #3) | `M3` killed; metadata omits `targetUrl` before unlock | Password update increments `passwordVersion` invalidating cookies | Matches `API_CONTRACTS.md` §3 | **PASS** |
| **`R-05` RBAC, Ownership & Live Token Revocation (`F-02`, `N-02`, `N-10`, Invariant 4 & 6)** | `auth.js`, `authRoutes.js`, `adminUserRoutes.js`, `Settings.jsx` | Password rotation keeps session (E2E #7); `CREATE_USER` logged | `M2` killed; cross-user `/settings` -> `403`; banned `/reset-password` -> `403` | Ban disconnects live sockets (`M7` killed by timeout) | Matches `API_CONTRACTS.md`; avatar UI gap disclosed | **PASS (UI Gap Noted)** |
| **`R-06` Zero-Trust Invitation, Device Binding & Lockout (`F-06`, `N-06`, Invariant 5)** | `zeroTrustController.js`, `zeroTrustAuth.js`, `riskScoringService.js` | Verified E2E #5 (`/secure-view` ticket single-use) | 5 bad OTP/pwd -> atomic `429`; `M4` killed (`newScore <= 50`) | `'destroy'` triggers `markLinkExpiredIfNeeded`; concurrent OTP safe | Matches `BUSINESS_INVARIANTS` §1.5 (`> expiresAt` 1ms drift noted) | **PASS** |
| **`R-07` Express 5 Sanitization & Type Validation (`N-01`, `N-08`)** | [`server/index.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js), `adminAuditRoutes.js`, `adminRoutes.js` | `$ne` query stripped live in adversarial harness (`200`, all logs) | Invalid `adminId` / negative `durationMinutes` -> `400` | Duplicate query params safe (`0` `500`s) | **`M6` SURVIVED** Jest suites (test gap) | **CONDITIONAL (`M6` Test Gap)** |
| **`R-08` SSRF-Safe Webhooks & Prefetch (`F-07`)** | `webhookService.js`, `urlValidator.js` | Valid external HTTPS receives HMAC `X-VanishLink-Signature` | `127.0.0.1` / `3xx` / metadata IPs blocked (`webhooks_ssrf.test.js` `5/5`) | `3000ms` timeout & non-blocking catch keep redirects fast | `API_CONTRACTS.md` updated to `X-VanishLink-Signature` | **PASS** |
| **`R-09` Live Policy Parity, Similar Isolation & Moderation (`N-03`, `N-05`, `N-07`, `N-09`, Invariant 7)** | `linkPolicyValidator.js`, `linkRoutes.js`, `moderationRoutes.js`, `SystemSettings.js` | `POST` & `PUT` share `linkPolicyValidator`; priority sort `$switch` verified | Self-report `400`; duplicate `409`; `?ownerEmail=` ignored | `scheduleStart` <= `expiresAt` validated; `isOneTime` clamps `1` | `SystemSettings.jsx` lacks live toggles; `analytics` filter drift | **CONDITIONAL (UI Parity Gap)** |
| **`R-10` Analytics Non-Inflation (`F-08`, Invariant 8)** | `linkConsumptionService.js`, `analyticsRoutes.js` | `recordClickAnalyticsAndSocket` wrapped post-consume | Analytics disabled (`403`) or write fail doesn't retry click | Owner `enableReferrerTracking: false` writes `'redacted'` | `analyticsRoutes.js:51` `>` vs `>=` & active filter mismatch | **CONDITIONAL (`activeLinks` Drift)** |
| **`R-11` Safe Schema Migrations (`Req 3`)** | `server/migrations/{001,002,003,migrator}.js`, `runMigrations.js` | Synthetic duplicate email merge + interrupted run verified (`89.43%` stmts) | Non-local host blocked without explicit `--allow-remote` | Run #2 skips cleanly; `003` bounded rollback tested | `runMigrations.js:2` dotenv CWD fails from repo root per `README` | **CONDITIONAL (CLI CWD Bug)** |
| **`R-12` Bounded Memory, Stability & Supply Chain (`Req 8`, `Req 9`)** | `ipBlocker.js`, `package-lock.json`, `server/package-lock.json` | `57s` stability (`420` reqs, `0` errors, `10k` FIFO cap, `+4.37 MB` heap) | `0` root / `server --omit=dev` vulns; `0` `.env` commits | `activeHandles` flat at `66`; `22` dev-only server advisories | Matches single-node limits in `OPERATIONAL_RECOVERY` | **PASS (Local Single-Node)** |
