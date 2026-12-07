# VanishLink — Complete File Review Manifest (Independent Audit Verified)

> **Independent Audit Timestamp:** `2026-12-06T20:44:38.744Z` (Suites re-verified cleanly: `2026-12-07 02:26 IST`)  
> **Repository Root:** `/Users/sumitagrawal/Desktop/VanishLink`  
> **Git Branch / HEAD:** `main` (`6bbc157201c668425837ab4003a295939ab4cb0c` + remediated working tree; `0` edits made to `server/` or `src/` during this independent audit)  
> **Verification Standard:** Complete verification across first-party backend, frontend, migration, test, CI, config, documentation, and evidence files, including isolated clean checkout (`npm ci`), mutation runs (`M1`–`M7`), adversarial fuzzing, and stability monitoring.

---

## 1. Review & Verification Completeness Summary

| Metric | Value | Notes |
| :--- | :---: | :--- |
| **Git Working Tree vs Baseline Commit (`6bbc1572`)** | `M: 104, D: 44, ??: 38` | `113` tracked code/config files touched by remediation prior to audit; `0` code changes during audit |
| **Files Excluded From Line-by-Line Editing / Source Inspection** | **4** | `.env`, `server/.env` (credential protection); `package-lock.json` (`464` entries), `server/package-lock.json` (`527` entries) verified via SHA-256, install-script inspection & `npm audit --json` |
| **Lockfile SHA-256 Digests** | **Verified** | Root: `58035c0c35381c7e2315e6891e68448070a2ea44bf6efe0f92adc7440aa1b482`<br>Server: `da3d70c5d074e6fcff0d78987488e45b71868e4844344a6cd3f1380328da6609` |
| **Workspace Hygiene & Deps** | **Clean** | `0` iCloud `dataless` files; `0` `* 2.*` conflict duplicates; `0` unused dependencies; install scripts limited to `esbuild@0.28.2`, `@parcel/watcher@2.6.0`, `fsevents@2.3.3` |
| **Post-Final Automated Suite Execution** | **Executed** | Root/server ESLint (`0` errors), Vitest (`3/3`, `17/17` in `1.16s`), Vite build (`3,043` modules in `2.76s`), Jest (`12/12`, `85/85` in `8.939s`; `67.34%` Stmts), Playwright (`9/9` in `26.3s`) |

---

## 2. Independent Code Inspection, Contract & Defect Findings Registry

### Backend Core, Config, Models, Middleware & Services
- [`server/index.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/index.js):
  - **Verified Controls:** Express 5 `req.query` `Object.defineProperty` sanitizer, reserved `'oauth'` slug, centralized `linkPolicyValidator` across `POST` & `PUT`, optional auth when `allowAnonymousLinks=true`, `autoDestructRules` (`expireAfterDays`, `destroyOnFirstClick`), `privacy.showCreatorName` redaction.
  - **Independently Surfaced Medium Bug (`N-13`, line `1092`):** Global error handler uses `err?.statusCode || 500`, omitting `err?.status`; malformed percent-encoded route params (`/r/%E0%A4%A`, `/api/links/%E0%A4%A`, `/api/zero-trust/invitation/%E0%A4%A`) return HTTP `500` instead of `400` despite Express `router`'s `URIError` carrying `status: 400`.
- [`server/services/linkPolicyValidator.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkPolicyValidator.js): Shared conditional redirect, SSRF webhook normalization, TTL/schedule validation, keyword/safety evaluation, and verification-method sanitization across `POST` and `PUT`.
- [`server/services/linkConsumptionService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/linkConsumptionService.js): Exclusive `expiresAt` (`now >= expiresAt`), inclusive `scheduleStart`, atomic `clicks < limit`, live `SystemSettings.enableAnalytics`, owner `privacy.enableReferrerTracking` IP/UA/country redaction.
- [`server/services/riskScoringService.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/services/riskScoringService.js) & [`server/controllers/zeroTrustController.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/controllers/zeroTrustController.js): Fixed `newScore <= 50` (`M4` killed), atomic `$lt: 5`/`$inc` lockouts (`429`), `registerDevice` `'destroy'` calling `markLinkExpiredIfNeeded`.
- [`server/middleware/rateLimiter.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/middleware/rateLimiter.js) & [`server/middleware/ipBlocker.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/middleware/ipBlocker.js): Dynamic `windowMs`+`max` rebuild (`reloadSettings`) & bounded FIFO eviction (`MAX_BLOCKED_IPS=10000`, `MAX_SUSPICIOUS_IPS=50000`, verified in `57s` stability monitor).
- [`server/middleware/zeroTrustAuth.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/middleware/zeroTrustAuth.js) & [`server/routes/authRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/authRoutes.js): Two-factor `login_2fa`, banned `/reset-password` block (`403`), raster-only avatars, `{ returnDocument: 'after' }`. **Boundary Minor Note:** `OTP` (`authRoutes.js:543`) and `Invitation` (`zeroTrustAuth.js:21`) evaluate `now > expiresAt` (`1ms` diff vs `Link`'s `now >= expiresAt`).

### Backend Routes (With Independently Verified Nuances)
- [`analyticsRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/analyticsRoutes.js#L51) & [`adminRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/adminRoutes.js#L23): Enforce `enableAnalytics === false -> 403` and numeric `durationMinutes`, **but** `analyticsRoutes.js:51` uses `now > expiresAt` (vs `>=`) and neither endpoint filters future `scheduleStart` or exhausted clicks out of `activeLinks` (`analyticsRoutes.js` line coverage: `28.57%`, `securityRoutes.js`: `31.25%`).
- [`linkRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/linkRoutes.js#L73-L104): Enforces JWT on `/api/links/similar`, ignores `?ownerEmail=`, filters scheduled/exhausted links, and honors `privacy.allowLinkSuggestions` keyed by `ownerEmail` (legacy links lacking `ownerEmail` bypass check).
- [`adminUserRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/adminUserRoutes.js), [`adminLinkRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/adminLinkRoutes.js), [`adminAuditRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/adminAuditRoutes.js), [`moderationRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/moderationRoutes.js), [`settingsRoutes.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/routes/settingsRoutes.js): `CREATE_USER` log, socket disconnect (`M7`), clean unblock, `$switch` priority sort, scalar/`ObjectId` guards.

### Versioned Database Migrations & CLI Tooling
- [`server/migrations/001_unify_adminusers_into_users.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/migrations/001_unify_adminusers_into_users.js), [`002_hash_plaintext_link_passwords.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/migrations/002_hash_plaintext_link_passwords.js), [`003_backfill_link_defaults.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/migrations/003_backfill_link_defaults.js), [`migrator.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/migrations/migrator.js) (`89.43%` stmts coverage, verified against duplicate & interrupted fixtures).
- [`server/scripts/runMigrations.js:2`](file:///Users/sumitagrawal/Desktop/VanishLink/server/scripts/runMigrations.js#L2): Uses bare `require('dotenv').config()` (reads CWD `./.env` rather than `server/.env`), failing to load `server/.env`'s `MONGO_URI` when executed from repo root per `README.md:113`.

### Frontend Layouts, Pages & Contract Gaps
- Verified fixed: [`DashboardLayout.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/layout/DashboardLayout.jsx), [`AdminLayout.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/layout/AdminLayout.jsx) (`390x844` zero overflow), [`RedirectHandler.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Public/RedirectHandler.jsx), [`CreateLinkForm.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/links/CreateLinkForm.jsx), [`EditLinkForm.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/links/EditLinkForm.jsx), [`Login.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Auth/Login.jsx), [`AdminLogin.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Auth/AdminLogin.jsx), [`OAuthCallback.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Auth/OAuthCallback.jsx).
- **Contract / UI Parity Gaps Confirmed Independently:**
  - [`SystemSettings.jsx:123`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/SystemSettings.jsx#L123): Renders unbacked `requireEmailVerification` toggle; omits live toggles (`allowAnonymousLinks`, `enableAnalytics`, `enableQRCodes`, `autoModeration`).
  - [`Settings.jsx:476-651`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Dashboard/Settings.jsx#L476-L651): `notificationSettings` (`emailOnDestruction`, `suspiciousActivity`) & `securitySettings` (`notifyNewDevice`, `notifyFailedAttempt`) saved without backend dispatchers; lacks avatar upload controls.
  - [`AuditLogs.jsx:10-32`](file:///Users/sumitagrawal/Desktop/VanishLink/src/pages/Admin/AuditLogs.jsx#L10-L32): Filter dropdown omits `CREATE_USER`, `LOGIN_FAILED`, and `BULK_*` audit actions.
  - [`Navbar.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/layout/Navbar.jsx) & [`DashboardLayout.jsx`](file:///Users/sumitagrawal/Desktop/VanishLink/src/components/layout/DashboardLayout.jsx): Do not render `user.avatar`.

### Tests, CI & Documentation
- Suites (`85` Jest, `17` Vitest, `9` E2E): [`server/tests/security.test.js`](file:///Users/sumitagrawal/Desktop/VanishLink/server/tests/security.test.js) surfaced **`M6` mutation survival** (needs explicit `GET ?field[$ne]=...` NoSQL query-parameter assertion).
- Documentation: [`README.md`](file:///Users/sumitagrawal/Desktop/VanishLink/README.md) requires Playwright browser binary setup (`npx playwright install chromium`) and CWD-safe migration CLI note. [`docs/`](file:///Users/sumitagrawal/Desktop/VanishLink/docs/BUSINESS_INVARIANTS_AND_POLICIES.md) invariants accurately document implemented rules aside from the 1ms `>` vs `>=` note on `OTP`/`Invitation` expiry and `analyticsRoutes.js:51`.
