# VanishLink — Complete Project Audit & Deep Technical Review

> **Audit Target:** `/Users/sumitagrawal/Desktop/VanishLink`  
> **Git Branch / Commit:** `main` @ `6bbc157201c668425837ab4003a295939ab4cb0c`  
> **Audit Date:** 2026-12-06  
> **Verdict:** **FAIL** (Blocked locally by environment/filesystem issues; fails production security, functional integration, and documentation-fidelity gates)

---

## 1. Executive Summary

VanishLink is a full-stack MERN (MongoDB, Express 5, React 19, Node.js) ephemeral URL-shortening and controlled link-sharing platform featuring click/time self-destruction, client-side previews, conditional routing rules, heuristic URL safety scanning, abuse moderation, zero-trust recipient invitations, administrative consoles, and Socket.IO telemetry.

This audit inspected every source file, configuration, Mongoose schema, Express route/middleware, controller, service, utility, script, test file, and documentation artifact in the repository, alongside non-destructive verification attempts (`npm run lint`, `npm run build`, `npm test`, `node index.js`, and `npm audit`).

### Key Conclusions

1. **Current Workspace Execution is Blocked (`Is everything working properly?` -> No):**
   - **31,029 iCloud Drive `dataless` (evicted) files** exist inside the workspace (`20,434` in `node_modules/`, `10,504` in `server/node_modules/`, plus `OTP_AUTH_GUIDE.md` and `dist/`). Whenever Node.js, ESLint, Vite, or Jest attempts to `require()` or read an evicted file, the macOS kernel blocks synchronously waiting on iCloud hydration (`fileproviderd`). Consequently, `npm run lint`, `npm run build`, `npm test`, and `node server/index.js` all timed out after 8 seconds (5 seconds for `server/index.js`) with zero progress.
   - **Local MongoDB (`mongodb-community@8.0`) is stopped (`error 62`)** on port `27017`. While `server/.env` points to a MongoDB Atlas cluster, the backend Jest suite targets `mongodb://127.0.0.1:27017/vanishlink_test`.
   - **19 macOS/iCloud duplicate conflict files (`* 2.*`)** are committed into `HEAD` (`6bbc157`), including duplicate test suites (`server/tests/* 2.js`), duplicate scripts, and duplicate evidence JSONs.

2. **Critical Security & Access-Control Failures:**
   - **Unauthenticated Settings Takeover & Mass Deletion:** `server/index.js:103` mounts `server/routes/settingsRoutes.js` at `/api/settings` with **zero authentication**. Any unauthenticated caller can read/export any user's links (including private links and plaintext passwords), reset all links/analytics, or delete any user's `AdminUser` record (`GET /api/settings/export`, `POST /api/settings/reset-data`, `DELETE /api/settings/delete-account`).
   - **Unauthenticated Zero-Trust Invitation Management:** `server/index.js:117` mounts `server/routes/invitationRoutes.js` at `/api/links/:linkId/invitations` with **zero authentication or ownership verification**, allowing anyone to enumerate secret invitation tokens, issue new invitations, revoke/re-activate invitations, and read `SecurityEvent` IP logs.
   - **Hardcoded OTP Backdoor (`123456`):** `server/index.js:115` still mounts the "old fallback" `server/routes/invitations.js` at `/api/invitations`. `POST /api/invitations/:token/verify` (`server/routes/invitations.js:128`) accepts `otp === '123456'` for any `email_otp`-protected invitation and bypasses click/expiry checks in `GET /api/invitations/:token/access`.
   - **Client-Side Only Link Passwords (Stored & Leaked in Plaintext):** `Link.password` is stored in plaintext in MongoDB, returned in plaintext by `GET /api/links/:slug` (`server/index.js:218`), checked solely in browser JS (`src/pages/Public/RedirectHandler.jsx:92`), and **never verified** by `GET /r/:slug`.
   - **Admin Link Blocking Ignored on Redirect:** Blocking a link sets `status: 'blocked'` and `moderationStatus: 'removed'`, yet neither `GET /api/links/:slug` nor `GET /r/:slug` checks `status === 'blocked'` or `moderationStatus === 'removed'`. Blocked links still redirect.
   - **Split-Brain `User` vs `AdminUser` Collections:** Login/RBAC authenticates against `User` (which lacks a `status` field), while Admin User Controls (`server/routes/adminUserRoutes.js`) reads/writes a separate `AdminUser` collection. Banning or changing roles in `/admin/users` has zero effect on actual user login or permissions.
   - **Unprotected `sendWebhook` SSRF & Process Crash:** `server/index.js:528-564` fires HTTP/HTTPS requests to user-supplied `webhookConfig.url` without private-IP/SSRF filtering and without an `error` event handler on `http.request`, allowing an unreachable webhook host to crash the Node process via an unhandled `'error'` event.

3. **Broken Core Flows & Dead Wiring:**
   - **Zero-Trust Final Access Always Crashes (`500`):** `server/controllers/zeroTrustController.js:140` references an undefined variable `token` (`ReferenceError: token is not defined`), causing `GET /api/zero-trust/access/:token` (and `InvitationGate.jsx`) to fail with HTTP 500 on every access attempt.
   - **Zero-Trust Risk Scoring Bug:** `server/services/riskScoringService.js:20` checks `invitation.trustedDevice.fingerprintHash`, whereas `server/models/Invitation.js:12` stores `trustedDevice.fingerprint`. As a result, device mismatch penalties (`+50`) never trigger.
   - **Socket.IO User Telemetry Unwired:** `src/context/SocketContext.jsx` is never mounted in `src/App.jsx`, connects to `VITE_API_URL` (`http://localhost:5050/api`, interpreted as namespace `/api` instead of `/`), and `POST /api/links` never populates `Link.createdBy`, so `user_new_click` never reaches dashboard users.
   - **UI/API Mismatches:** `Dashboard/Settings.jsx:209` calls nonexistent `PUT /api/settings/notifications` (404); `Admin/Security.jsx:159-169` expects `{ ip, reason, blockedAt }` objects whereas `GET /api/admin/security/blocked-ips` returns string IPs; `Admin/Moderation.jsx:349` reads `originalUrl` instead of `targetUrl`; `Admin/AuditLogs.jsx` filters for non-enum action names (`UPDATE_CONFIG`, `LOGIN`, `LOGOUT`); `RedirectHandler.jsx` + `/r/:slug` double-trigger preview mode and burn one-time links before final redirect.

4. **Severe Documentation-to-Code Drift:**
   - `report.md` describes an entirely different/inflated SaaS application (16 Mongoose models, Redis/ioredis, Helmet, Gemini AI, Biolinks, Geo-Fencing, A/B Rotator, API Keys, Link TTL index) that does not exist in code.
   - `README.md`, `PROJECT_OVERVIEW.md`, `PROJECT_DESCRIPTION.md`, and `MODERATION_SYSTEM.md` also contain false claims (Watch Parties already deleted; banned-keyword auto-blocking unimplemented; link password hashing unimplemented; `Link.expiresAt` TTL index absent).
   - `docs/BACKEND_ENGINEERING_VALIDATION.md` accurately documents the `findOneAndUpdate` atomic concurrency fix and index optimization in `/r/:slug`, though its claim that Zero-Trust `/api/zero-trust` and `user_new_click` are "Fully Implemented" overlooks the `token` `ReferenceError`, `fingerprintHash` mismatch, and unpopulated `createdBy`.

5. **Genuine Engineering Strengths:**
   - The `/r/:slug` concurrency fix (`Link.findOneAndUpdate({ _id: link._id, clicks: { $lt: limit } }, { $inc: { clicks: 1 } })`) is genuinely sound atomic MongoDB design.
   - Compound MongoDB indexes on `Link` and `AnalyticsEvent`, paired with `explain('executionStats')` profiling scripts, demonstrate solid database engineering.
   - Automated backend Jest/Supertest suites (44 test cases across 5 suites) and `.github/workflows/backend-ci.yml` provide a meaningful regression foundation.

---

## 2. Repository Revision and Audit Scope

| Attribute | Value |
| :--- | :--- |
| **Repository Path** | `/Users/sumitagrawal/Desktop/VanishLink` |
| **Current Branch** | `main` (`origin/main`) |
| **HEAD Commit** | `6bbc157201c668425837ab4003a295939ab4cb0c` (`feat: add project documentation, backend validation, benchmark evidence, and test suites`) |
| **Git Working Tree** | Clean (`nothing to commit, working tree clean`; untracked ignored files `.env`, `server/.env`, `dist/`, `node_modules/`, `server/node_modules/`, `.DS_Store`) |
| **Static Audit Coverage** | 100% of application source files across `src/`, `server/`, root configs, `.github/`, `docs/`, `evidence/`, `scratch/`, and Markdown guides |
| **Runtime Verification Status** | **BLOCKED** for `npm run lint`, `npm run build`, `npm test`, and `node server/index.js` due to 31,029 iCloud `dataless` files and stopped local `mongod`. `npm audit --json` **EXECUTED** (read `package-lock.json` cleanly). |

### Notable Git & Filesystem Artifacts
- Commit `6bbc157` added **19 duplicate conflict files** containing `" 2"` in their filenames (`PROJECT_DESCRIPTION 2.md`, `docs/BACKEND_ENGINEERING_VALIDATION 2.md`, `evidence/* 2.json`, `scratch/stray_test_file 2`, `server/scripts/* 2.js`, `server/tests/* 2.js`), plus an empty `.github/workflows 2/` directory on disk.
- `server/tests/* 2.js` files are exact byte-for-byte duplicates of their non-`2` counterparts (`diff -q` returned 0 differences). Because Jest's default `testMatch` matches `*.test.js`, `* .test 2.js` files do not end in `.test.js` and are ignored by default, but they pollute the repository.
- `.env` and `server/.env` are properly ignored via `.gitignore` and are not tracked in git.

---

## 3. Repository Inventory

### 3.1 Meaningful Directory Structure

```text
VanishLink/
├── .github/
│   ├── workflows/backend-ci.yml          # GitHub Actions backend CI (Mongo 7 + Node 20)
│   └── workflows 2/                      # Empty duplicate Finder/iCloud folder
├── .vscode/settings.json                 # CSS unknownAtRules ignore
├── docs/
│   ├── BACKEND_ENGINEERING_VALIDATION.md # Concurrency/index/benchmark validation report
│   └── BACKEND_ENGINEERING_VALIDATION 2.md
├── evidence/                             # Captured JSON benchmark & concurrency outputs (+ * 2.json duplicates)
├── scratch/                              # One-off theme migration & stray files
├── tests/                                # Empty root tests directory
├── server/                               # Node.js / Express 5 backend
│   ├── index.js                          # Backend entry point, routes, /r/:slug, /secure-view/:token, Socket.IO
│   ├── package.json                      # Backend manifest & Jest test script
│   ├── config/passport.js                # Passport Google OAuth 2.0 strategy
│   ├── controllers/                      # invitationController, securityEventController, zeroTrustController
│   ├── middleware/                       # auditLogger, ipBlocker, leakDetector, rateLimiter, zeroTrustAuth
│   ├── models/                           # 12 Mongoose schemas + nested models/controllers/ (dead/legacy)
│   ├── routes/                           # 14 Express route modules
│   ├── security/leakDetection.js         # Legacy class-based LeakDetectionEngine (used only by invitations.js)
│   ├── services/                         # fingerprintService, riskScoringService
│   ├── scripts/                          # urlSafety, safetyScanner, auditLogger, seed/migration/benchmark scripts
│   ├── tests/                            # 5 Jest test suites + 1 concurrency experiment (+ * 2.js duplicates)
│   ├── utils/                            # emailService (Nodemailer), linkSimilarity (Jaccard/domain scoring)
│   ├── demo-secure-flow.cjs              # Stale broken demo script
│   ├── testSafety.js                     # Manual safetyScanner test script
│   └── verify_scratch.js                 # Stale broken verification script
├── src/                                  # React 19 / Vite 7 frontend
│   ├── main.jsx                          # ReactDOM entry point
│   ├── App.jsx                           # BrowserRouter, ThemeProvider, AuthProvider, Toaster, AppRouter
│   ├── index.css                         # Tailwind v4 import & custom dark variant
│   ├── config/appUrl.js                  # Resolves APP_BASE_URL from VITE_APP_URL / VITE_DEV_LAN_IP / origin
│   ├── context/                          # AuthContext, SocketContext (unmounted), ThemeContext
│   ├── hooks/                            # useAuth, useClipboard, useDebounce, useFetch
│   ├── router/index.jsx                  # React Router v7 routes + ProtectedRoute & AdminRoute guards
│   ├── services/                         # api.js (Axios), adminSocket.js (Socket.IO singleton)
│   ├── utils/                            # cn.js, date.js, validators.js
│   ├── components/
│   │   ├── Scene.jsx                     # Three.js / React Three Fiber 3D background for LandingPage
│   │   ├── analytics/                    # AIInsightsCard, ClickChart, GeoMap, StatsCard
│   │   ├── layout/                       # AdminLayout, DashboardLayout, Navbar, Sidebar (unused)
│   │   ├── links/                        # CreateLinkForm, EditLinkForm, LinkActionMenu, QRPopup, Report* etc.
│   │   └── ui/                           # Badge, Button, Card, Input, Loader, Modal, Table, ThemeToggle
│   └── pages/
│       ├── LandingPage.jsx               # GSAP + Three.js marketing page
│       ├── InvitationGate.jsx            # Zero-trust recipient OTP/password + device registration page
│       ├── NotFound.jsx                  # 404 fallback
│       ├── Auth/                         # Login, LoginModern (unused), Register, ForgotPassword, OAuthCallback, Admin*
│       ├── Dashboard/                    # Home, MyLinks, Browse, MyReports, Analytics, Settings, RecipientManager
│       ├── Admin/                        # AdminDashboard, LinkManagement, UserControls, Moderation, AuditLogs, Security, SystemSettings
│       └── Public/                       # RedirectHandler, Blocked (unused route), Expired (unused route)
├── index.html, package.json, vite.config.js, eslint.config.js, tailwind.config.js, postcss.config.js, vercel.json
└── README.md, PROJECT_OVERVIEW.md, PROJECT_DESCRIPTION.md, MODERATION_SYSTEM.md, MODERATION_TESTING_GUIDE.md, OTP_AUTH_GUIDE.md (0B dataless), report.md
```

### 3.2 Entry Points, Scripts, and Environment Requirements

- **Frontend Entry Point:** `index.html` -> `src/main.jsx` -> `src/App.jsx` -> `src/router/index.jsx`
  - Scripts (`package.json`): `dev` (`vite`), `build` (`vite build`), `lint` (`eslint .`), `preview` (`vite preview`).
  - Frontend Env (`.env`): `VITE_API_URL` (`http://localhost:5050/api`), `VITE_APP_URL` (`http://localhost:5173`), `VITE_DEV_LAN_IP` (configured in `.env`).
- **Backend Entry Point:** `server/index.js`
  - Scripts (`server/package.json`): `start` (`node index.js`), `dev` (`nodemon index.js`), `test` (`jest --runInBand --detectOpenHandles --forceExit`).
  - Backend Env (`server/.env`): `MONGO_URI`, `JWT_SECRET`, `EMAIL_USER`, `EMAIL_PASS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`, `FRONTEND_URL`, `ADMIN_SECURITY_KEY` (all configured; `PORT` defaults to `5050` when omitted).
- **Runtime Observed:** Node.js `v26.13.1`, npm `11.20.0`, macOS (`arm64`), Homebrew `mongod` installed at `/opt/homebrew/bin/mongod` (currently stopped with `mongodb-community@8.0 error 62`).
- **Deployment Config:** `vercel.json` configures SPA catch-all rewrites (`/(.*) -> /index.html`) for Vite static hosting only; there is no `Dockerfile`, `docker-compose.yml`, Render/Railway/Fly config, or Vercel serverless API adapter for `server/`.

### 3.3 Module Responsibilities

| Module / Directory | Actual Responsibility in Code |
| :--- | :--- |
| `server/index.js` | Boots Express 5 + HTTP + Socket.IO server, connects to MongoDB, applies CORS/IP blocker/rate limiters, mounts routers, implements Link CRUD (`/api/links`), `/r/:slug` redirect engine, `/secure-view/:token` viewer, and `join-user-room` socket auth. |
| `server/routes/authRoutes.js` & `config/passport.js` | User/admin registration (OTP for users; `ADMIN_SECURITY_KEY` bypass for admins), login, password reset, JWT `authenticate` middleware, Google OAuth 2.0 (with unconfigured mock fallback), profile/avatar/password/account deletion. |
| `server/routes/analyticsRoutes.js` | Computes per-user total clicks, active link count, mobile percentage, top country, 7-day timeline, and geo breakdown. |
| `server/routes/admin*.js` | Admin overview, audit log querying (`adminAuditRoutes.js` is shadowed by `adminRoutes.js`), link search/flag/block/delete/rescan, `AdminUser` role/ban management, IP firewall controls, and `SystemSettings` CRUD. |
| `server/routes/moderationRoutes.js` | Abuse report submission (`FlagReport`), reporter's `my-reports`, admin queue/stats/review/bulk actions. |
| `server/routes/zeroTrustRoutes.js` & `controllers/zeroTrustController.js` | Recipient-bound OTP request, OTP/password identity verification, SHA-256 device fingerprint registration, and gated `/access/:token` (currently broken by `ReferenceError`). |
| `server/routes/invitationRoutes.js` & `controllers/invitationController.js` | Creator management endpoints (`/api/links/:linkId/invitations`) — missing auth and ownership checks. |
| `server/routes/invitations.js` & `security/leakDetection.js` | Legacy fallback invitation flow (`/api/invitations/*`) containing hardcoded `'123456'` OTP bypass and cookie-based `LeakDetectionEngine`. |
| `server/routes/settingsRoutes.js` | Unauthenticated user preference/export/reset/delete endpoints operating on `AdminUser`, `Link`, and `AnalyticsEvent`. |
| `server/routes/linkRoutes.js` & `utils/linkSimilarity.js` | Public `GET /api/links/similar` scoring against public non-removed links via domain/path/slug/YouTube/Twitter ID and Jaccard keyword overlap. |
| `server/routes/securityRoutes.js` & `scripts/urlSafety.js` | `POST /api/security/scan-url` running heuristic URL risk scoring (HTTP, IP host, risky TLD, punycode, phishing keywords, `@`, length). |
| `server/middleware/*` | `ipBlocker` (in-memory Set/Map firewall), `rateLimiter` (in-memory `express-rate-limit` fed by `SystemSettings`), `auditLogger` (wraps `res.json` to write `AuditLog`), `leakDetector` (blocks direct access to `isRecipientBound` links), `zeroTrustAuth` (verifies invitation status and device fingerprint). |
| `src/context/*` & `src/services/*` | `AuthContext` (localStorage user/token state), `ThemeContext` (dark/light class toggle), `SocketContext` (unmounted & misconfigured), `api.js` (Axios), `adminSocket.js` (Socket.IO singleton). |
| `src/pages/*` & `src/components/*` | React 19 UI for Landing, Auth, User Dashboard, Zero-Trust Gate, Public Redirect Handler, and Admin Console. |

---

## 4. Verified Technology Stack

### 4.1 Frontend (`package.json`)

| Dependency | Version Range | Purpose | Actually Used? |
| :--- | :--- | :--- | :--- |
| `react` / `react-dom` | `^19.2.0` | UI runtime | Yes |
| `react-router-dom` | `^7.10.1` | Client-side routing | Yes |
| `axios` | `^1.13.2` | HTTP client (`src/services/api.js`) | Yes |
| `socket.io-client` | `^4.8.1` | WebSocket client | Partially (`adminSocket.js` used; `SocketContext.jsx` unmounted) |
| `recharts` | `^3.5.1` | Analytics charts (`ClickChart.jsx`) | Yes |
| `lucide-react` | `^0.555.0` | Icons | Yes |
| `react-hot-toast` | `^2.6.0` | Toast notifications | Yes |
| `react-qr-code` | `^2.0.18` | QR SVG generation (`QRPopup.jsx`) | Yes |
| `gsap` / `@gsap/react` | `^3.15.0` / `^2.1.2` | Landing page scroll/hero animations | Yes (`LandingPage.jsx`) |
| `three` / `@react-three/fiber` / `@react-three/drei` | `^0.185.1` / `^9.6.1` / `^10.7.7` | 3D background spheres/stars | Yes (`Scene.jsx`) |
| `clsx` / `tailwind-merge` | `^2.1.1` / `^3.4.0` | Class merging (`src/utils/cn.js`) | Yes |
| `tailwindcss` / `@tailwindcss/postcss` / `vite` | `^4.1.17` / `^4.1.17` / `^7.2.4` | CSS & build toolchain | Yes |
| `eslint` | `^9.39.1` | Linting | Configured (`eslint.config.js`) |
| `react-youtube` | `^10.1.0` | YouTube player | **Unused** (legacy Watch Room remnant) |
| `@react-three/postprocessing` | `^3.0.4` | 3D postprocessing | **Unused** |
| `classnames` | `^2.5.1` | Class utility | **Unused** (`clsx` used instead) |
| `babel-plugin-react-compiler` | `^1.0.0` | React compiler Babel plugin | **Unused** (not in `vite.config.js`) |

### 4.2 Backend (`server/package.json`)

| Dependency | Version Range | Purpose | Actually Used? |
| :--- | :--- | :--- | :--- |
| `express` | `^5.2.1` | Web framework | Yes |
| `mongoose` | `^9.0.1` | MongoDB ODM | Yes |
| `socket.io` | `^4.8.1` | WebSocket server | Yes |
| `jsonwebtoken` | `^9.0.2` | JWT signing & verification | Yes |
| `bcryptjs` | `^2.4.3` | Password hashing | Yes |
| `passport` / `passport-google-oauth20` | `^0.7.0` / `^2.0.0` | Google OAuth 2.0 | Yes |
| `nodemailer` | `^6.9.15` | Gmail SMTP OTP delivery (console fallback) | Yes |
| `express-rate-limit` | `^8.2.1` | In-memory HTTP rate limiting | Yes |
| `cors` | `^2.8.5` | CORS headers | Yes |
| `dotenv` | `^17.2.3` | `.env` loader | Yes |
| `jest` / `supertest` / `autocannon` | `^30.5.2` / `^7.3.1` / `^8.0.0` | Testing & load benchmarking | Yes |
| `geoip-lite` | `^1.4.10` | Offline IP geolocation | **Unused** (only headers `cf-ipcountry`/`x-vercel-ip-country` read) |
| `ua-parser-js` | `^2.0.10` | User-Agent parsing | **Unused** (4-line regex in `getDeviceType`) |

### 4.3 Claimed in Docs (`report.md` / `README.md`) but Absent in Codebase
The following do **not** exist anywhere in the repository: Redis / `ioredis`, `helmet`, `isbot`, `nanoid`, `csv-stringify`, `sanitize-html`, BullMQ / `WebhookQueue`, Google Gemini AI integration, Biolink (`Biolink.js`), Multi-tenant Workspaces (`Workspace.js`), Developer API Keys (`ApiKey.js`), Geo-Fencing (`blockedCountries`/`allowedCountries`), A/B Test Link Rotator, Mobile Deep Linking (`iosUrl`/`androidUrl`), Watch Room backend routes/sockets, and Dockerfiles.

---

## 5. Complete Feature Inventory

> **Verification Note:** Because local `npm run lint`, `npm run build`, and `npm test` are **BLOCKED** in this environment by 31,029 iCloud `dataless` files and stopped local `mongod`, no implemented runtime feature could be independently executed and verified in this session. Classifications below reflect static code inspection paired with existing test definitions and explicitly note runtime non-verification.

| Feature | Frontend implementation | Backend implementation | Database involvement | Verification evidence | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **User Registration (Email + OTP)** | `Register.jsx` calls `/auth/register/initiate` & `/verify` | `authRoutes.js:32-182` generates 6-digit OTP, 5-attempt lockout, bcrypt hash | `OTP` (TTL index), `User` | `api_auth_security.test.js`, `security.test.js` (NOT RUN here) | Implemented but not independently verified |
| **Admin Registration (`ADMIN_SECURITY_KEY`)** | `AdminRegister.jsx` submits `role:'admin'` + key | `authRoutes.js:48-81` checks `ADMIN_SECURITY_KEY`, skips OTP | `User` | Code inspection (`authRoutes.js:49` unsafe if env unset) | Partially implemented |
| **Login & JWT Auth** | `Login.jsx`, `AdminLogin.jsx`, `AuthContext.jsx` | `authRoutes.js:185-277`, `authenticate` middleware (`7d` JWT) | `User`, `AuditLog` | `api_auth_security.test.js` (NOT RUN; `User.status` ban field missing) | Partially implemented |
| **Google OAuth 2.0** | `Login.jsx`, `Register.jsx`, `OAuthCallback.jsx` | `authRoutes.js:448-521`, `config/passport.js` (with mock fallback if unconfigured) | `User` | Code inspection; leaks JWT in URL query | Implemented but not independently verified |
| **Password Reset (Email OTP)** | `ForgotPassword.jsx`, `AdminForgotPassword.jsx` | `authRoutes.js:280-380` (user enumeration + logs OTP to stdout) | `OTP`, `User` | Code inspection | Implemented but not independently verified |
| **Account Profile, Avatar, Delete** | `Settings.jsx` (calls `/settings/delete-account`!), no avatar UI | `authRoutes.js:524-701` (`delete-account` queries wrong fields `user`/`linkId`) | `User`, `Link`, `AnalyticsEvent` | Code inspection | Partially implemented |
| **Short Link Creation & Custom Slugs** | `CreateLinkForm.jsx` -> `POST /api/links` | `server/index.js:229-349` (accepts arbitrary `ownerEmail`, omits `createdBy`) | `Link` | `api_links.test.js`, `security.test.js` (NOT RUN) | Implemented but not independently verified |
| **Self-Destruction (One-Time & `maxClicks`)** | `CreateLinkForm.jsx`, `EditLinkForm.jsx`, `MyLinks.jsx` | `server/index.js:593-635` atomic `findOneAndUpdate` (`$lt` + `$inc`) | `Link` | `concurrency.test.js`, `api_links.test.js`, `evidence/concurrency_patched.json` (NOT RUN here) | Implemented but not independently verified |
| **Time Expiration (`expiresAt`) & TTL** | `CreateLinkForm.jsx`, `EditLinkForm.jsx` (UTC slice bug) | `server/index.js:171,578` checks `now > link.expiresAt`; **no TTL index** | `Link` (no auto-purge) | `api_links.test.js`, `concurrency.test.js` (NOT RUN) | Partially implemented |
| **Scheduled Activation (`scheduleStart`)** | `CreateLinkForm.jsx` (claims 404, server returns 403) | `server/index.js:208,589` checks `now < link.scheduleStart` | `Link` | `api_links.test.js`, `concurrency.test.js` (NOT RUN) | Implemented but not independently verified |
| **Link Password Protection** | `RedirectHandler.jsx:92` compares plaintext `linkData.password` | `server/index.js:218` leaks plaintext `link.password`; `/r/:slug` **skips check** | `Link.password` (plaintext) | Code inspection (`security.test.js` only checks `/public`, not `/:slug` or `/r/:slug`) | Broken |
| **Safe Preview Mode (`showPreview`)** | `RedirectHandler.jsx:226-275` navigates to `/r/:slug` | `server/index.js:670-718` double-prompts, broken `\${finalTarget}`, burns 1-time click | `Link` | Code inspection | Broken |
| **Cloaked iFrame Redirect** | N/A (served by backend) | `server/index.js:720-763` embeds URL/YouTube/Drive in `<iframe>` (unescaped XSS) | `Link` | Code inspection | Partially implemented |
| **Conditional Redirects (Device/Time/Day/Click)** | `CreateLinkForm.jsx:833-1107` (unavailable in `EditLinkForm`) | `server/index.js:482-525` `chooseConditionalTarget` (local server time) | `Link.conditionalRedirect` | Code inspection | Implemented but not independently verified |
| **Webhooks** | `CreateLinkForm.jsx:1110-1234` (shows secret & trigger toggles) | `server/index.js:528-564` ignores `secret` header & trigger flags; no `error` handler; SSRF | `Link.webhookConfig` | Code inspection | Partially implemented |
| **Heuristic URL Safety Scanner** | `CreateLinkForm.jsx` "Scan link safety" -> `/api/security/scan-url` | `urlSafety.js` called on scan & creation (second unused `safetyScanner.js` exists) | `Link.safetyScore/Verdict` | Code inspection | Implemented but not independently verified |
| **Similar Links Suggestions** | `CreateLinkForm.jsx` queries `/api/links/similar` | `linkRoutes.js` + `linkSimilarity.js` | `Link`, `AdminUser.privacy` | Code inspection | Implemented but not independently verified |
| **Zero-Trust Recipient-Bound Sharing** | `RecipientManager.jsx`, `InvitationGate.jsx` | `invitationRoutes.js` (no auth!), `zeroTrustController.js` (`token` ReferenceError!), `riskScoringService.js` (`fingerprintHash` typo!), fallback `invitations.js` (`123456` backdoor!) | `Invitation`, `SecurityEvent`, `InvitationEvent` | Code inspection | Broken |
| **Analytics Dashboard & AI Insights** | `Analytics.jsx`, `ClickChart.jsx`, `GeoMap.jsx`, `AIInsightsCard.jsx` (broken `\${isSuccess}`) | `analyticsRoutes.js` aggregates `Link` & `AnalyticsEvent` (`country` relies on proxy headers) | `Link`, `AnalyticsEvent` | Code inspection | Partially implemented |
| **Real-Time Socket.IO Analytics** | `SocketContext.jsx` (unmounted, wrong `/api` namespace), `adminSocket.js` (works for UserControls only) | `server/index.js:656-660, 838-883` (`createdBy` never set on creation; `admin_new_click` unauthenticated broadcast) | `Link.createdBy` (`null`) | `socketio.test.js` (NOT RUN; test seeds `createdBy` manually) | Broken |
| **Community Browse & Abuse Moderation** | `Browse.jsx`, `MyReports.jsx`, `Moderation.jsx` (reads `originalUrl`), `ReportLinkButton.jsx`, `ReportOverlay.jsx` | `moderationRoutes.js`, `adminLinkRoutes.js` (`/r/:slug` ignores `status:'blocked'`) | `FlagReport`, `Link`, `AuditLog` | Code inspection | Partially implemented |
| **Admin User Controls & Banning** | `UserControls.jsx` (JSX literal `\n`/`\"`) | `adminUserRoutes.js` reads/writes `AdminUser` (not `User`) | `AdminUser` (disconnected from `User`) | Code inspection | Broken |
| **Admin IP Firewall & Rate Limiting** | `Security.jsx` (expects objects, gets strings), `SystemSettings.jsx` | `ipBlocker.js` & `rateLimiter.js` (process-local RAM; localhost whitelisted) | `SystemSettings` | Code inspection | Broken |
| **Banned Keywords Auto-Moderation** | `SystemSettings.jsx:193-268` edits `bannedKeywords` | Saved in `SystemSettings`, **never enforced** on link creation/update | `SystemSettings` | Code inspection | Partially implemented |
| **Data Retention Policies (90d/7d/24h)** | `SystemSettings.jsx:271-293` static cards | None (no TTL indexes or purge jobs on `AuditLog`, `Link`, or guests) | None | Code inspection | Documented but missing |
| **Notification Bell & User Settings** | `Navbar.jsx` hardcoded items; `Settings.jsx` calls missing `PUT /settings/notifications` | `settingsRoutes.js` unauthenticated; most user toggles unused | `AdminUser` | Code inspection | Broken |
| **Synchronized Watch Parties** | Removed (`react-youtube` unused) | Removed (`WatchRoom.js` model & `SystemSettings.enableWatchParty` orphaned) | `WatchRoom` (unused) | Code inspection & git commit `e927c5c` | Documented but missing |
| **Redis, Helmet, Gemini AI, Biolinks, API Keys, Geo-Fencing, A/B Rotator** | None | None | None | Code inspection (`report.md` hallucinations) | Documented but missing |

---

## 6. Architecture and Diagrams

### 6.1 Architectural Overview & Trust Boundaries

VanishLink follows a decoupled client-server architecture:
- **Frontend SPA (`src/`):** React 19 + Vite 7 + React Router v7 + Tailwind CSS v4. State is local component state plus three React Contexts (`AuthContext`, `ThemeContext`; `SocketContext` is defined but omitted from `App.jsx`). HTTP communication uses a single Axios instance (`src/services/api.js`) with `withCredentials: true` and global `Authorization` header assignment in `AuthContext`. Admin User Controls opens an independent `adminSocket` WebSocket (`src/services/adminSocket.js`).
- **Backend Monolith (`server/`):** Express 5 + HTTP server + Socket.IO attached to the same port (`5050`), connected to MongoDB via a single Mongoose default connection. It blends inline route handlers (`server/index.js` contains auth-protected Link CRUD, `/r/:slug`, `/secure-view/:token`, and Socket.IO setup) with 14 modular route files under `server/routes/`.
- **Middleware Pipeline Order (`server/index.js:42-117`):**
  1. `cors({ origin: FRONTEND_URL, credentials: true })`
  2. `express.json({ limit: '10mb' })` & `express.urlencoded({ limit: '10mb', extended: true })`
  3. `passport.initialize()`
  4. `ipBlocker` (global — **whitelists localhost**, checks in-memory `blockedIPs` Set & `suspiciousIPs` Map)
  5. `generalLimiter` on `/api/` (**skips localhost**, in-memory window)
  6. Route-specific middleware: `authLimiter` on `/api/auth`, `authenticate` on `/api/analytics` & `/api/links` CRUD, `authenticate + requireAdmin` on `/api/admin/*`, `detectDirectAccessAttempt` on `GET /api/links/:slug` and `GET /r/:slug`, `redirectLimiter` on `/r/:slug`, `requireZeroTrust` on `/api/zero-trust/access/:token` and `/secure-view/:token`.
  7. **Missing Global Error Middleware:** There is **no** `(err, req, res, next)` Express error handler at the end of `server/index.js`. Unhandled rejections or `next(err)` calls (such as `leakDetector.js:37` `next(error)`) fall through to Express's default error handler (which leaks stack traces outside `NODE_ENV=production`).
- **Trust Boundaries:**
  - **Browser <-> Express API:** Untrusted client input; `AuthContext` trusts `localStorage` without server re-validation, and `RedirectHandler` performs link password checks on the client.
  - **Express <-> Unauthenticated Endpoints:** Critical trust boundary violations exist at `/api/settings/*`, `/api/links/:linkId/invitations/*`, `/api/invitations/*`, `/api/security/scan-url`, and `/api/links/similar`.
  - **Express <-> External Targets (`sendWebhook` / `<iframe>`):** Outbound webhook HTTP requests cross into internal/external network space without SSRF validation.
  - **Express <-> MongoDB:** Mongoose queries lack global `sanitizeFilter` protection, and `AdminUser` vs `User` splits identity state across two collections.

### 6.2 Architecture & Lifecycle Diagrams

#### 1. High-Level System Architecture

```mermaid
flowchart TD
    Browser["Browser SPA (React 19 + Vite 7)"] -->|HTTPS/REST Axios| Express["Express 5 Server (server/index.js)"]
    Browser -->|WebSocket adminSocket.js| SocketIO["Socket.IO Server (Namespace /)"]
    Browser -.->|"SocketContext.jsx (Unmounted + Broken /api NS)"| SocketIO

    subgraph Middleware["Express Middleware Pipeline"]
        CORS["cors() + 10MB JSON Parser + Passport"] --> IPB["ipBlocker (In-Memory Set/Map, Localhost Skip)"]
        IPB --> RL["generalLimiter / authLimiter / linkCreationLimiter / redirectLimiter"]
    end

    Express --> Middleware
    Middleware --> PublicAPI["Public Routes: /api/auth/*, /api/links/:slug, /api/links/similar, /api/security/scan-url, /r/:slug"]
    Middleware --> UnauthDanger["Unauthenticated Sensitive Routes: /api/settings/*, /api/links/:linkId/invitations/*, /api/invitations/*"]
    Middleware --> AuthRoutes["JWT Protected: /api/links (CRUD), /api/analytics, /api/moderation/report"]
    Middleware --> AdminRoutes["RBAC Protected (requireAdmin): /api/admin/*, /api/moderation/reports*"]
    Middleware --> ZTRoutes["Zero-Trust: /api/zero-trust/*, /secure-view/:token"]

    PublicAPI --> Mongo[("MongoDB (Mongoose 9)")]
    UnauthDanger --> Mongo
    AuthRoutes --> Mongo
    AdminRoutes --> Mongo
    ZTRoutes --> Mongo

    AuthRoutes -->|Nodemailer| Gmail["Gmail SMTP / Console Fallback"]
    AuthRoutes -->|Passport OAuth2| Google["Google OAuth 2.0"]
    PublicAPI -->|http/https POST (No SSRF Guard)| Webhooks["External Webhook Targets"]
```

#### 2. Main Request Lifecycle (`/r/:slug` & `/api/*`)

```mermaid
sequenceDiagram
    participant C as Client Browser
    participant IP as ipBlocker & RateLimiter
    participant R as Express Route (/r/:slug)
    participant LD as detectDirectAccessAttempt
    participant DB as MongoDB (Link & AnalyticsEvent)
    participant IO as Socket.IO (global._io)
    participant WH as External Webhook

    C->>IP: GET /r/:slug
    alt IP in blockedIPs or exceeds threshold
        IP-->>C: 403 Forbidden (JSON)
    else Rate limit exceeded
        IP-->>C: 429 Too Many Requests
    end
    IP->>LD: Next middleware
    LD->>DB: Link.findOne({ slug })
    alt isRecipientBound === true
        LD->>DB: SecurityEvent.create(unauthorized_access)
        LD-->>C: 403 Forbidden
    end
    LD->>R: Next handler
    R->>DB: Link.findOne({ slug })
    Note over R: Checks expiresAt & scheduleStart (Does NOT check status==='blocked' or password)
    R->>DB: Link.findOneAndUpdate({_id, clicks:{$lt:limit}}, {$inc:{clicks:1}})
    alt limit reached concurrently
        R-->>C: 410 Click limit reached
    end
    R->>DB: AnalyticsEvent.create(...)
    R->>IO: emit('admin_new_click') globally; emit('user_new_click') if createdBy set
    opt nextClicks === 1 or limit reached
        R->>WH: http/https POST (no error listener)
    end
    alt showPreview && confirm !== '1'
        R-->>C: 200 HTML Preview (literal ${finalTarget} bug)
    else
        R-->>C: 200 HTML Fullscreen iframe(cloakUrl)
    end
```

#### 3. Authentication and Authorization

```mermaid
flowchart TD
    Start["Incoming Request"] --> AuthType{"Auth Flow?"}
    AuthType -->|User Register| RegInit["POST /api/auth/register/initiate"]
    RegInit --> CreateOTP["Store OTP (6-digit, 10m TTL, bcrypt passwordHash)"]
    CreateOTP --> RegVer["POST /api/auth/register/verify"]
    RegVer -->|5 wrong attempts| Lockout["Delete OTP -> 429"]
    RegVer -->|Match| CreateUser["User.create(role:'user') + Issue 7d JWT"]

    AuthType -->|Admin Register| AdminInit["POST /api/auth/register/initiate (role:'admin')"]
    AdminInit --> KeyCheck{"adminSecurityKey === process.env.ADMIN_SECURITY_KEY"}
    KeyCheck -->|Match or both undefined| CreateAdmin["User.create(role:'admin') + Bypass OTP + Issue JWT"]
    KeyCheck -->|Mismatch| Deny403["403 Invalid Master Security Key"]

    AuthType -->|Password Login| Login["POST /api/auth/login -> User.findOne({ email })"]
    Login -->|Note: User schema lacks status field| Bcrypt["bcrypt.compare"]
    Bcrypt -->|Valid| IssueJWT["jwt.sign({ sub, email, role }, JWT_SECRET, 7d)"]

    AuthType -->|Protected API| AuthMW["authenticate(): Verify Bearer JWT"]
    AuthMW -->|Admin API| AdminMW["requireAdmin / requireRole('admin'): req.user.role === 'admin'"]
    AuthMW -->|Link Edit/Delete| OwnerCheck["link.ownerEmail === req.user.email"]
    AdminRoutesNote["Note: /api/settings/* and /api/links/:linkId/invitations/* bypass authenticate()"]
```

#### 4. Link Creation and Consumption (Current Actual Path)

```mermaid
sequenceDiagram
    participant U as Creator (React)
    participant API as Express (/api/links)
    participant DB as MongoDB
    participant V as Visitor Browser
    participant RH as RedirectHandler (React /:slug)

    U->>API: POST /api/links (Bearer JWT, body incl. ownerEmail, password)
    API->>API: Check http/https protocol + basicUrlSafetyCheck()
    API->>DB: Link.findOne({ slug }) -> Link.create (createdBy NOT set; password plaintext)
    API-->>U: 201 Created (full Link JSON)

    V->>RH: Opens /{APP_BASE_URL}/{slug}
    RH->>API: GET /api/links/{slug}
    API->>DB: Link.findOne({ slug })
    API-->>RH: 200 { status:'active', link } (includes plaintext password & targetUrl!)
    opt link.password present
        RH->>V: Render Password Form
        V->>RH: Submit password -> compared in browser JS (passwordInput === linkData.password)
    end
    alt link.showPreview is true
        RH->>V: Show Preview Card -> Click Proceed
        RH->>API: Navigate to /r/{slug} (without ?confirm=1!)
        API-->>V: Backend serves second HTML preview (already consumed 1 click!)
    else
        RH->>API: window.location = /r/{slug}
        API-->>V: 200 iframe(targetUrl)
    end
```

#### 5. Real-Time Event Lifecycle

```mermaid
flowchart LR
    Click["GET /r/:slug"] -->|"global._io.emit('admin_new_click')"| AllClients["ALL Connected Clients (Unauthenticated Broadcast)"]
    Click -->|"if (link.createdBy) -> .to('user:' + createdBy)"| UserRoom["Room user:userId (Never fires for POST /api/links; createdBy is null)"]

    AdminUserMod["POST / PATCH /api/admin/users"] -->|"io.emit('admin:user-added' / 'admin:user-updated')"| AdminSocket["adminSocket.js (UserControls.jsx)"]
    AdminSettingsMod["PATCH /api/admin/settings"] -->|"io.emit('settings:reload')"| NoListeners["No Frontend Listeners"]

    SocketClient["User Socket Join"] -->|"join-user-room { userId, token }"| RoomAuth{"jwt.verify(token, fallbackSecret)"}
    RoomAuth -->|"sub===targetUserId or admin"| JoinOK["socket.join('user:' + targetUserId)"]
    RoomAuth -->|Missing/Invalid| AuthErr["socket.emit('auth_error')"]
```

#### 6. Resource Expiration and Deletion

```mermaid
flowchart TD
    OTP["OTP Document"] -->|"MongoDB TTL Index { expiresAt: 1, expireAfterSeconds: 0 }"| AutoPurge["Auto-purged by MongoDB TTL monitor"]

    LinkDoc["Link Document"] -->|"No TTL Index on expiresAt"| LazyCheck{"Checked Lazily on GET /api/links/:slug or /r/:slug"}
    LazyCheck -->|"now > expiresAt"| MarkExpired1["Update status='expired' + Return 410 (Document remains in DB)"]
    LazyCheck -->|"clicks >= limit"| MarkExpired2["Atomic $lt check -> Update status='expired' + Return 410 (Document remains in DB)"]

    UserDelete["Account Deletion"] -->|"Settings.jsx -> DELETE /api/settings/delete-account"| DelAdminUser["Deletes AdminUser + Link + AnalyticsEvent (Leaves User active!)"]
    AuthDelete["DELETE /api/auth/delete-account (Unused by UI)"] --> DelUser["Deletes User; Link.deleteMany({user}) & AnalyticsEvent.deleteMany({linkId}) fail due to wrong field names"]
```

#### 7. Database Relationships (Actual Collections & Cross-References)

```mermaid
erDiagram
    User ||--o{ FlagReport : "reportedBy / reviewedBy"
    User ||--o{ AuditLog : "adminId"
    User ||--o{ SystemSettings : "updatedBy"
    User ||--o{ Link : "createdBy (nullable, unpopulated on POST)"

    Link ||--o{ AnalyticsEvent : "link (ObjectId) & slug"
    Link ||--o{ FlagReport : "linkId"
    Link ||--o{ Invitation : "linkId"
    Link ||--o{ InvitationEvent : "linkId"
    Link ||--o{ SecurityEvent : "linkId"

    Invitation ||--o{ InvitationEvent : "invitationId"
    Invitation ||--o{ SecurityEvent : "invitationId"

    AdminUser {
        string email UK
        string role "regular|premium|admin"
        string status "active|banned"
    }
    OTP {
        string email
        string code
        string purpose "register|reset"
        date expiresAt "TTL Index"
    }
    WatchRoom {
        string roomCode UK
        string title
        string videoUrl
    }
```

---

## 7. Backend and API Analysis

### 7.1 Complete Endpoint Inventory

#### A. Core, Health, Redirect & Link Routes (`server/index.js` & `server/routes/linkRoutes.js` & `server/routes/redirectRoutes.js`)

| Method & Route | Auth / AuthZ | Params / Body & Validation | Handler / DB Ops | Success / Error Responses | Side Effects, Rate Limit & Concurrency | Tests |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /api/health` | Public / None | None | Inline (`server/index.js:74`) / None | `200 {status:'ok'}` | `generalLimiter` (skip localhost); no DB health check | Benchmarked in `evidence/` |
| `GET /api/links/similar` | **Public / None** | Query `url\|targetUrl\|link`, `title`, `metaDescription`, `ownerEmail` | `linkRoutes.js:17` -> `Link.find` (limit 500), `AdminUser.find`, `scoreSimilarity()` | `200 [...]` or `[]`, `500` | `generalLimiter`; exposes matching public links | None |
| `GET /api/links/public` | JWT (`authenticate`) | None | `server/index.js:122` -> `Link.find({visibility:'public', status:{$ne:'blocked'}}).limit(500).select(...)` | `200 [...]`, `401`, `500` | `generalLimiter`; excludes `password` | `security.test.js` |
| `GET /api/links` | JWT (`authenticate`) | None | `server/index.js:138` -> `Link.find({ownerEmail: req.user.email}).sort({createdAt:-1})` | `200 [...]` (includes plaintext `password`), `401`, `500` | `generalLimiter` | None |
| `GET /api/links/:slug` | Public (via `detectDirectAccessAttempt`) | Param `slug` | `server/index.js:152` -> `Link.findOne({slug})`, lazy expiry/click-limit save | `200 {status:'active', link}` (**leaks plaintext `password` & `targetUrl`**), `200 {status:'expired'\|'scheduled'}`, `403`, `404`, `500` | Logs `SecurityEvent` if `isRecipientBound`; triggers webhook on lazy expiry; **ignores `status:'blocked'`** | `api_links.test.js` (partial) |
| `POST /api/links` | JWT (`authenticate`) | Body `url\|targetUrl`, `slug`, `title`, `password`, `ownerEmail`, `isOneTime`, `maxClicks`, `expiresAt`, `showPreview`, `collection`, `scheduleStart`, `conditionalRedirect`, `webhookConfig`, `visibility`, `isRecipientBound`, `allowedVerificationMethods`. Validates URL non-empty & `http:/https:`; **does not bind `ownerEmail` to `req.user.email` or set `createdBy`** | `server/index.js:229` -> `basicUrlSafetyCheck()`, `Link.findOne({slug})`, `Link.create(...)` | `201 Link`, `400`, `401`, `409 Slug already taken`, `429`, `500` | `generalLimiter` + `linkCreationLimiter`; **slug race yields 500 `E11000`** | `api_links.test.js`, `security.test.js` |
| `PUT /api/links/:id` | JWT + Owner (`link.ownerEmail === req.user.email`) | Param `id`, body fields (`targetUrl` **NOT protocol-validated**) | `server/index.js:352` -> `Link.findById`, `link.save()` | `200 Link`, `401`, `403`, `404`, `500` (cast error on bad ObjectId) | `generalLimiter`; **allows `javascript:` injection on update** | `api_links.test.js`, `api_auth_security.test.js` |
| `PATCH /api/links/:id/favorite` | JWT + Owner | Param `id` | `server/index.js:424` -> toggles `isFavorite` | `200 Link`, `401`, `403`, `404`, `500` | Non-atomic toggle | `api_auth_security.test.js` |
| `DELETE /api/links/:id` | JWT + Owner | Param `id` | `server/index.js:447` -> `Link.findByIdAndDelete` | `200`, `401`, `403`, `404`, `500` | Leaves orphaned `AnalyticsEvent`, `FlagReport`, `Invitation`, `SecurityEvent` | `api_links.test.js`, `api_auth_security.test.js` |
| `GET /r/:slug` | Public (`redirectLimiter`, `detectDirectAccessAttempt`) | Param `slug`, Query `confirm` | `server/index.js:567` -> `findOne`, atomic `findOneAndUpdate({clicks:{$lt:limit}}, {$inc:{clicks:1}})`, `AnalyticsEvent.create` | `200` HTML preview/iframe, `403`, `404`, `410`, `429`, `500` | Emits `admin_new_click` globally, `user_new_click` (if `createdBy`), calls `sendWebhook`; **ignores `status:'blocked'` & `password`** | `concurrency.test.js`, `api_links.test.js`, `socketio.test.js` |
| `GET /secure-view/:token` | `requireZeroTrust` (param `token` + device fingerprint) | Param `token`, Query `fp` / header | `server/index.js:767` -> serves HTML iframe with fallback link | `200` HTML, `403`, `404`, `500` | Does **not** check `link.expiresAt`, `maxClicks`, or `status:'blocked'` | None |
| `GET /:slug` (`redirectRoutes.js`) | **UNMOUNTED DEAD CODE** | Param `slug` | Uses nonexistent `link.clickCount` | `302` / `404` / `410` / `500` | Non-atomic `save()`, raw `res.redirect` | None |

#### B. Authentication & Account Routes (`/api/auth/*` — `server/routes/authRoutes.js`, all subject to `generalLimiter` + `authLimiter`)

| Method & Route | Auth / AuthZ | Body / Validation | DB Ops | Responses | Side Effects & Concurrency | Tests |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `POST /api/auth/register/initiate` | Public (Admin key for `role:'admin'`) | `name`, `email`, `password` (>=6), `role?`, `adminSecurityKey?` | `User.findOne`, `OTP.deleteMany`, `OTP.create` (or `User.create` for admin) | `200` (`token+user` for admin, `devCode` in non-prod), `400`, `403`, `409`, `500` | `sendOTP`; non-atomic `deleteMany+create`; **bypassable if `ADMIN_SECURITY_KEY` env unset** | `api_auth_security.test.js` |
| `POST /api/auth/register/verify` | Public | `email`, `code` | `OTP.findOne`, `User.create`, `OTP.deleteOne` | `200 {token,user}`, `400`, `401`, `409`, `429`, `500` | Non-atomic `otpRecord.attempts++` race | `api_auth_security.test.js`, `security.test.js` |
| `POST /api/auth/login` | Public | `email`, `password` | `User.findOne`, `AuditLog.create` (failed/admin), `user.save()` | `200 {token,user}`, `400`, `401`, `403` (unreachable ban check!), `500` | Logs failed logins with dummy `adminId` | `api_auth_security.test.js` |
| `POST /api/auth/forgot-password` | Public | `email` | `User.findOne`, `OTP.deleteMany`, `OTP.create` | `200` (with `devCode` if console), `400`, `404` (email enumeration), `500` | `sendOTP` | None |
| `POST /api/auth/reset-password` | Public | `email`, `code`, `newPassword` (>=6) | `OTP.find`, `OTP.findOne`, `User.save()`, `OTP.deleteOne` | `200`, `400`, `401`, `404`, `429`, `500` | Logs **plaintext OTPs to stdout**; non-atomic `attempts` race | None |
| `GET /api/auth/me` | JWT (`authenticate`) | None | `User.findById(req.user.sub)` | `200 {user}`, `401`, `404`, `500` | Read-only | `api_auth_security.test.js` |
| `GET /api/auth/google/login` & `/register` & `/callback` | Public (Passport Google) | Query `state`, OAuth code | `User.findOne`, `User.create` | `302` redirect to `FRONTEND_URL/oauth/callback?token=...` or `/login?error=...` | **Creates mock users automatically if Google creds missing**; leaks JWT in URL | None |
| `PATCH /api/auth/update-profile` | JWT (`authenticate`) | `name` (non-empty) | `User.findById`, `user.save()` | `200`, `400`, `401`, `404`, `500` | Updates `User.name` | None |
| `PATCH /api/auth/change-password` | JWT (`authenticate`) | `currentPassword`, `newPassword` (>=6) | `User.findById`, `bcrypt.compare`, `user.save()` | `200`, `400`, `401`, `404`, `500` | Crashes if OAuth user has `password: null` | None |
| `PATCH /api/auth/update-avatar` & `DELETE /remove-avatar` | JWT (`authenticate`) | `avatar` (`data:image/` prefix, <=5MB base64 estimate) | `User.findById`, `user.save()` | `200`, `400`, `401`, `404`, `500` | Stores up to 5MB base64 in Mongo `User` doc; unused in UI | None |
| `DELETE /api/auth/delete-account` | JWT (`authenticate`) | None | `Link.deleteMany({user})`, `AnalyticsEvent.deleteMany({linkId})`, `FlagReport.deleteMany`, `User.findByIdAndDelete` | `200`, `401`, `404`, `500` | **Broken cleanup** (`Link.user` and `AnalyticsEvent.linkId` fields don't exist) | None |

#### C. Analytics, Security Scanner, Moderation & Settings Routes

| Method & Route | Auth / AuthZ | Validation & Handler | DB Ops | Responses & Issues | Tests |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET /api/analytics/` | JWT (`authenticate`) | `analyticsRoutes.js:8` | `Link.find({ownerEmail})`, `AnalyticsEvent.find({link:{$in}, createdAt:{$gte}})` | `200 {total,activeLinks,mobile,topLocation,timeline,geo}`, `401`, `500` | None |
| `POST /api/security/scan-url` | **Public / None** | `securityRoutes.js:13` (`url\|targetUrl\|link`) | None (pure heuristic `basicUrlSafetyCheck`) | `200 {url,hostname,score,verdict,reasons,flagRecommended}`, `400`, `500` | None |
| `POST /api/moderation/report` | JWT (`authenticate`) | `moderationRoutes.js:19` (`linkId`, `reason`, `description`) | `Link.findById`, `FlagReport.save()` | `201`, `400`, `404`, `500` (CastError if invalid `linkId` or enum) | None |
| `GET /api/moderation/my-reports` | JWT (`authenticate`) | `moderationRoutes.js:68` | `FlagReport.find({reportedBy})`, N+1 `Link.findById` | `200 [...]`, `401`, `500` | None |
| `GET /api/moderation/reports` | JWT + Admin (`requireRole('admin')`) | `moderationRoutes.js:102` (`status`, `priority`, `reason`, `page`, `limit`) | `FlagReport.find` (**populates wrong `originalUrl` & `username`**), `countDocuments` | `200 {reports, pagination}`, `403`, `500` | None |
| `GET /api/moderation/stats` | JWT + Admin | `moderationRoutes.js:145` | 4x `FlagReport.countDocuments` | `200`, `403`, `500` | None |
| `PATCH /api/moderation/reports/:id` | JWT + Admin | `moderationRoutes.js:172` (`status`, `reviewNotes`, `actionTaken`) | Updates `FlagReport`, optionally blocks/deletes `Link`, creates `AuditLog` | `200`, `403`, `404`, `500` | None |
| `POST /api/moderation/reports/bulk` | JWT + Admin | `moderationRoutes.js:228` (`reportIds`, `action`, `reviewNotes`) | Sequential loop saving `FlagReport`/`Link`, creates `AuditLog` | `200 {message, results}`, `400`, `403`, `500` | None |
| `GET /api/settings` | **NONE (CRITICAL)** | `settingsRoutes.js:28` (Query `email`) | `AdminUser.findOne` or **auto-creates `AdminUser`** | `200 Settings`, `400`, `500` | None |
| `PUT /api/settings/preferences` | **NONE (CRITICAL)** | `settingsRoutes.js:103` (Body `email`, prefs) | `AdminUser` upsert/save | `200`, `400`, `500` | None |
| `PUT /api/settings/security-advanced` | **NONE (CRITICAL)** | `settingsRoutes.js:193` (Body `email`, `twoFactorEnabled`, `securitySettings`) | `AdminUser` upsert/save | `200`, `400`, `500` | None |
| `GET /api/settings/export` | **NONE (CRITICAL)** | `settingsRoutes.js:237` (Query `email`) | Returns `AdminUser`, ALL `Link`s (with plaintext passwords!), ALL `AnalyticsEvent`s | `200`, `400`, `500` | None |
| `POST /api/settings/reset-data` | **NONE (CRITICAL)** | `settingsRoutes.js:266` (Body `email`) | **Deletes all `Link`s & `AnalyticsEvent`s for ANY `email`** | `200`, `400`, `500` | None |
| `DELETE /api/settings/delete-account` | **NONE (CRITICAL)** | `settingsRoutes.js:291` (Body `email`) | **Deletes `AdminUser`, `Link`s, `AnalyticsEvent`s for ANY `email`** | `200`, `400`, `500` | None |

#### D. Zero-Trust & Invitation Routes

| Method & Route | Auth / AuthZ | Handler | DB Ops & Issues | Tests |
| :--- | :--- | :--- | :--- | :--- |
| `POST /api/links/:linkId/invitations/` | **NONE (CRITICAL)** | `invitationController.createInvitations` | Creates `Invitation`s for ANY `linkId`; loops sequentially; no auth/ownership | None |
| `GET /api/links/:linkId/invitations/` | **NONE (CRITICAL)** | `invitationController.getInvitations` | Returns all `Invitation` docs **including secret `token`s** for ANY `linkId` | None |
| `PATCH /api/links/:linkId/invitations/:id/status` | **NONE (CRITICAL)** | `invitationController.updateStatus` | Updates ANY invitation status (`pending`/`frozen`/`revoked`) without auth or `linkId` check | None |
| `GET /api/links/:linkId/invitations/security-events` | **NONE (CRITICAL)** | `securityEventController.getLinkSecurityEvents` | Returns `SecurityEvent`s + populated recipient emails/IPs for ANY `linkId` | None |
| `POST /api/zero-trust/request-otp` | Token in body | `zeroTrustController.requestOtp` | Generates 6-digit OTP on `Invitation`, sends via `sendOTP` (no rate limit/brute force cap!) | None |
| `POST /api/zero-trust/verify` | Token + OTP/password | `zeroTrustController.verifyIdentity` | Verifies OTP (no attempt limit!) & plaintext link password; sets `status:'verified'` | None |
| `POST /api/zero-trust/register-device` | Token (must be `verified`) | `zeroTrustController.registerDevice` | Stores SHA-256 of `(header/body/query fp \| User-Agent)` in `Invitation.trustedDevice` | None |
| `GET /api/zero-trust/access/:token` | `requireZeroTrust` | `zeroTrustController.accessLink` | Atomic `$lt` click increment, then **ALWAYS THROWS 500 (`token is not defined`)** | None |
| `POST /api/invitations/link/:linkId` & `GET /link/:linkId` | JWT + Owner | `invitations.js` | Legacy creator endpoints | None |
| `GET /api/invitations/:token` | Public (by token) | `invitations.js:90` | **Used by `InvitationGate.jsx`!** Returns masked recipient & `allowedVerificationMethods` | None |
| `POST /api/invitations/:token/verify` | Public (by token) | `invitations.js:114` | **CRITICAL BACKDOOR:** accepts `otp === '123456'`; sets `device_fingerprint` cookie | None |
| `GET /api/invitations/:token/access` | Cookie `device_fingerprint` | `invitations.js:179` | Calls `LeakDetectionEngine`; returns `targetUrl` without checking click limits/expiry | None |
| `POST /api/invitations/:token/revoke` & `GET /:token/events` | JWT + Owner | `invitations.js:217,248` | Revokes invitation / fetches `InvitationEvent`s | None |

#### E. Admin Console Routes (`/api/admin/*` — protected by `authenticate` + `requireAdmin`)

| Method & Route | Handler | DB / State Ops & Weaknesses | Tests |
| :--- | :--- | :--- | :--- |
| `GET /api/admin/overview` | `adminRoutes.js:14` | Aggregates `Link` & `AnalyticsEvent`; writes `SYSTEM_EVENT` `AuditLog` on every view | None |
| `GET /api/admin/audit-logs` | `adminRoutes.js:110` (Shadows `adminAuditRoutes.js`!) | Paginated query on `AuditLog` (`action`, `adminId`, `startDate`, `endDate`); ignores `admin` and `search` query params sent by `AuditLogs.jsx`! | None |
| `GET /api/admin/audit-logs/` (`adminAuditRoutes.js`) | **SHADOWED DEAD CODE** | Would support `admin` & `search` RegExp filters, but never reached due to mount order (`server/index.js:95` before `106`) | None |
| `GET / PATCH /api/admin/settings` & `POST /settings/reload` | `adminRoutes.js:158-253` | Reads/updates singleton `SystemSettings` via `Object.assign` (mass assignment); emits `settings:reload`; calls `global.reloadSettings()` | None |
| `GET /api/admin/security/blocked-ips` & `POST /block-ip`, `/unblock-ip` | `adminRoutes.js:257-313` | Reads/mutates process-local `ipBlocker` Set/Map (`blockedIPs` is array of strings); `auditLogger` logs `req.body` | None |
| `GET /api/admin/links/` | `adminLinkRoutes.js:19` | Paginated search (unsafe `new RegExp(search)` ReDoS), `status`, `moderation`, `risk` filters | `api_auth_security.test.js` |
| `PATCH /api/admin/links/:id` | `adminLinkRoutes.js:106` | Updates `status`/`maxClicks`; **double audit logs** (`BLOCK_LINK` middleware + `UPDATE_LINK` script) | None |
| `POST /api/admin/links/:id/flag` & `/bulk-moderate` & `DELETE /:id` & `POST /rescan-safety` | `adminLinkRoutes.js:145-310` | Flags/blocks/deletes/rescans links; `DELETE` double audit logs; `bulk-moderate` sets `status:'blocked'` & `moderationStatus:'removed'` | None |
| `GET /api/admin/users`, `GET /roles`, `POST /`, `PATCH /:id` | `adminUserRoutes.js` | Operates strictly on `AdminUser` collection (disconnected from `User` auth collection); emits `admin:user-added` / `admin:user-updated` globally | `api_auth_security.test.js` (403 check) |

### 7.2 Backend Design Weaknesses

1. **Lack of Separation of Concerns:** `server/index.js` is 891 lines mixing app bootstrap, MongoDB connection, Link CRUD routes, HTML template rendering (`previewHtml`, `iframe`, `secure-view`), webhook networking, conditional redirect evaluation, and Socket.IO auth. Meanwhile, `server/models/controllers/` contains two orphaned legacy controller files inside `models/`.
2. **No Global Error Handler & Unchecked CastErrors:** Express 5 handles rejected async route promises, but passing invalid MongoDB ObjectIds to `:id` routes throws `CastError` -> 500 Internal Server Error instead of 400 Bad Request, and without a custom `(err, req, res, next)` handler, errors leak default Express stack traces outside production.
3. **Unchecked Outbound `http.request` Error:** `sendWebhook()` (`server/index.js:548-563`) has no `req.on('error', ...)` handler and no timeout. Any DNS failure, connection refused, or socket reset triggers an uncaught `'error'` EventEmitter exception that crashes the entire Node.js server.
4. **Pagination & Query Bounds:** `GET /api/links` and `GET /api/admin/links/rescan-safety` have no pagination limit; `GET /api/admin/links`, `/api/admin/audit-logs`, and `/api/moderation/reports` do not clamp `limit` or guard negative `page` numbers (`(page - 1) * limit < 0` throws MongoDB `$skip` errors).
5. **ReDoS via Unescaped `RegExp`:** `adminLinkRoutes.js:34`, `adminUserRoutes.js:55`, `adminAuditRoutes.js:36`, and `adminLinkController.js:22` construct `new RegExp(search.trim(), 'i')` directly from query parameters without escaping regex metacharacters.
6. **Shadowed & Dead Routes:** `adminAuditRoutes.js` is shadowed by `adminRoutes.js` (`GET /api/admin/audit-logs`), causing `AuditLogs.jsx`'s `admin` and `search` filters to silently do nothing. `routes/redirectRoutes.js` and `models/controllers/*` are dead remnants.

---

## 8. Concurrency and Atomicity Analysis

### 8.1 Click-Limit & One-Time Link Consumption (`GET /r/:slug` — `server/index.js:567-635`)

1. **Initial DB State:** `{ _id, slug, clicks: 0, isOneTime: true, maxClicks: 1, status: 'active' }`.
2. **Incoming Concurrent Requests:** $N$ simultaneous `GET /r/:slug` HTTP requests arrive in the same event-loop window.
3. **Actual DB Query / Update:**
   ```js
   // server/index.js:601-625
   if (limit > 0) {
     updatedLink = await Link.findOneAndUpdate(
       { _id: link._id, clicks: { $lt: limit } },
       { $inc: { clicks: 1 } },
       { new: true }
     );
     if (!updatedLink) {
       await Link.updateOne({ _id: link._id, status: { $ne: 'expired' } }, { $set: { status: 'expired' } });
       return res.status(410).send('VanishLink: Click limit reached');
     }
   }
   ```
4. **Atomicity Assessment:** **Yes — the counter check and increment are atomic** at the MongoDB document-lock level (`WiredTiger` document-level write lock). Only `limit` callers can match `clicks: { $lt: limit }` and receive an updated document; the remaining $N - \text{limit}$ callers receive `null` and return HTTP `410`.
5. **Remaining Race Conditions & Edge Cases:**
   - **Frontend Preview Double-Consumption Bug:** When `showPreview: true` and `isOneTime: true`, `RedirectHandler.jsx:246` navigates to `/r/${slug}` *without* `?confirm=1`. `GET /r/:slug` atomically increments `clicks` from `0` to `1` and serves the backend HTML preview page; when the user clicks "Continue to Destination" (`?confirm=1`), the second request to `/r/:slug?confirm=1` fails with **410 Click limit reached**.
   - **Expiration Boundary Race (`expiresAt` vs `clicks`):** `expiresAt` is checked on a stale read (`Link.findOne` at line 569) *before* `findOneAndUpdate` at line 601. If `expiresAt` passes in the millisecond between line 578 and line 601 (or if another request sets `status: 'expired'`), the `findOneAndUpdate` filter does not include `status: { $ne: 'expired' }` or `$or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]`.
   - **Duplicate `expired` Webhook:** Both the winning request (`nextClicks >= limit` at line 629) and a concurrent lazy check (`GET /api/links/:slug` at line 190) race to `status = 'expired'` and fire webhooks independently.
   - **Dynamic `status` Mutation:** On the initial `Link.findOne`, `link.status` is not verified to be `'active'` before running `findOneAndUpdate` (also why `status: 'blocked'` is ignored).
6. **Expected State Under Concurrency:** For `limit = 1`, `clicks === 1`, `status === 'expired'`, 1 success (`200`), $N-1$ rejections (`410`). (Not live-verified in this session due to test blocker; consistent with `evidence/concurrency_patched.json`.)
7. **Midway Failure Behavior:** If `AnalyticsEvent.create` (`server/index.js:646`) fails or the process crashes after `findOneAndUpdate` commits, the click is already consumed (`clicks` incremented) while analytics, webhooks, and HTML delivery are lost (`try/catch` swallows analytics errors).
8. **Retries & Multi-Instance Deployment:** Client retries on timeout consume additional clicks (non-idempotent `GET`). Because atomicity relies on MongoDB's single-document conditional update (`findOneAndUpdate`), it remains safe across multiple Node.js instances **against a single MongoDB primary**, provided `writeConcern: 'majority'` and primary reads (`readPreference: 'primary'`) are used on replica sets.

### 8.2 Additional Shared Mutable State Operations

| Operation & Location | Initial State | Concurrent Input | DB Mechanism | Atomic? | Race Condition / Failure Mode | Multi-Instance Impact |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Zero-Trust Access** (`zeroTrustController.js:122-141`) | `clicks: 0`, `limit > 0` | $N$ `GET /api/zero-trust/access/:token` | `findOneAndUpdate({_id, clicks:{$lt:limit}}, {$inc:{clicks:1}})` | Counter is atomic, **handler always throws 500 (`token is not defined`)** | Consumes click in DB *before* crashing at line 140 (`token` undefined), permanently burning one-time links without delivering URL! Also never sets `status:'expired'`. | Same crash across all instances. |
| **Fallback Invitation Access** (`invitations.js:179-211`) | `Link` + `Invitation` | $N$ `GET /api/invitations/:token/access` | `Invitation.findOne().populate('linkId')` | **No counter update** | Never checks `maxClicks`, `isOneTime`, or `expiresAt`; unlimited concurrent reads. | Same bypass across instances. |
| **Dead Redirect Router** (`redirectRoutes.js:26-32`) | `clickCount: 0` | $N$ `GET /:slug` | `link.clickCount += 1; await link.save()` | **No (RMW)** | Classic TOCTOU + Mongoose `VersionError` (also dead/unmounted and uses wrong field `clickCount`). | N/A (unmounted). |
| **OTP Verification Brute Force** (`authRoutes.js:131-143, 349-362`) | `attempts: 0` | 10 concurrent `POST /register/verify` or `/reset-password` | `OTP.findOne`, `if (attempts >= 5)`, `otpRecord.attempts++`, `otpRecord.save()` | **No (RMW)** | All 10 concurrent requests can read `attempts = 0` simultaneously and attempt 10 guesses before `attempts` reaches 5 (plus `ParallelSaveError` / `VersionError` on same Mongoose doc). | Same race across instances. |
| **OTP Creation** (`authRoutes.js:87-94, 295-296`) | Existing OTP or none | 2 concurrent `initiate` / `forgot-password` | `OTP.deleteMany` followed by `OTP.create` | **No** | Interleaved `deleteMany` + `create` can leave **two** active OTP records (`OTP.findOne` later reads an arbitrary one) or delete the newer OTP. | Same race across instances. |
| **Duplicate User Registration** (`authRoutes.js:152-163`) | No `User` for `email` | 2 concurrent `/register/verify` with same valid code | `User.findOne({email})` -> `User.create` -> `OTP.deleteOne` | **No (check-then-insert)** | Second request hits MongoDB unique index `E11000` inside `User.create`, returning **500** instead of 409 (should catch `11000` or atomically consume OTP via `findOneAndDelete`). | Same across instances. |
| **Slug Creation & Collision** (`server/index.js:285-299`) | No `Link` for `slug` | 2 concurrent `POST /api/links` with same `slug` | `Link.findOne({slug})` -> `Link.create({slug})` | **No** | Both pass `findOne`; second fails `slug` unique index with `E11000` -> returns **500** instead of **409 Conflict**. | Same across instances. |
| **Favorite Toggle** (`server/index.js:424-439`) | `isFavorite: false` | 2 rapid `PATCH /:id/favorite` | `findById` -> `link.isFavorite = !link.isFavorite` -> `save()` | **No (RMW)** | Lost update if two requests read `false` and both write `true`. | Same across instances. |
| **Risk Score & Freeze** (`riskScoringService.js:34-39`, `zeroTrustAuth.js:34-38`) | `confidenceScore: 100` | Concurrent mismatched requests | `newScore = score - penalty; invitation.save()` | **No (RMW)** | Concurrent requests overwrite `confidenceScore` instead of atomic `$inc: { confidenceScore: -penalty }`. | Same across instances. |
| **IP Blocker & Rate Limiters** (`ipBlocker.js`, `rateLimiter.js`) | In-memory `Set` / `Map` | Requests across instances or restarts | Node.js process RAM only | **Process-local only** | Wiped on restart; in multi-instance deployments, attacker gets $K \times \text{limit}$ requests across $K$ pods and blocked IPs on pod A are allowed on pod B. | **Breaks completely under horizontal scaling.** |
| **Link Deletion vs Click** (`server/index.js:447, 646`) | Active `Link` | Concurrent `DELETE /api/links/:id` + `GET /r/:slug` | `findByIdAndDelete` (no cascade) vs `findOneAndUpdate` + `AnalyticsEvent.create` | **No transaction** | If `findOneAndUpdate` runs before delete, click succeeds and writes orphaned `AnalyticsEvent`. `Link` delete never removes `AnalyticsEvent`, `FlagReport`, `Invitation`, `InvitationEvent`, `SecurityEvent`. | Leaves orphaned records across instances. |
| **Singleton Settings Init** (`SystemSettings.js:107-121`) | No settings doc | Concurrent `getSettings()` | `findById` -> `create` -> catches `err.code === 11000` and re-fetches | **Handled safely** | Correctly handles duplicate key race on creation; `updateSettings` (`Object.assign + save`) still has last-writer-wins semantics. | Safe for init; last-writer-wins on updates. |

---

## 9. Security Assessment

### 9.1 Vulnerability Findings

#### SEC-001 — Unauthenticated Settings API Allows Full Data Exfiltration and Account/Link Deletion
- **Severity:** **Critical** (CWE-306 / OWASP A01:2021 Broken Access Control)
- **Affected Files:** `server/index.js:103`, `server/routes/settingsRoutes.js:28-310`
- **Description:** `app.use('/api/settings', settingsRoutes)` has no `authenticate` middleware and trusts `email` directly from `req.query.email` or `req.body.email`.
- **Preconditions:** Network access to backend `/api/settings/*`.
- **Safe Reproduction Procedure:** Send an unauthenticated `GET /api/settings/export?email=<target_email>` or `POST /api/settings/reset-data` with `{"email":"<target_email>"}` without an `Authorization` header.
- **Potential Impact:** Any unauthenticated user can download another user's `AdminUser` settings, all owned `Link` documents (including private links and plaintext `password`s), and all `AnalyticsEvent` visitor IPs/User-Agents, or permanently wipe all links, analytics, and `AdminUser` records for any victim email.
- **Existing Protections:** None.
- **Recommended Remediation:** Apply `authenticate` to `/api/settings`, derive `email` exclusively from `req.user.email` (never `req.query`/`req.body`), and unify `AdminUser` settings into `User`.
- **Regression Test:** Assert `401` on all `/api/settings/*` routes without a JWT and verify `email` query/body parameters cannot target another user's data.

#### SEC-002 — Unauthenticated Zero-Trust Invitation Management & Token Leakage
- **Severity:** **Critical** (CWE-306, CWE-639 / OWASP A01:2021)
- **Affected Files:** `server/index.js:117`, `server/routes/invitationRoutes.js:7-14`, `server/controllers/invitationController.js:6-71`, `server/controllers/securityEventController.js:5-24`
- **Description:** `/api/links/:linkId/invitations` has no `authenticate` middleware and no ownership verification (`// (Assuming req.user is populated by some auth middleware)` is left as a comment at `invitationController.js:15`, and `securityEventController.js:9` states `(omitted for brevity)`).
- **Preconditions:** Attacker obtains or guesses a 24-hex MongoDB `linkId`.
- **Safe Reproduction Procedure:** Call `GET /api/links/<linkId>/invitations` unauthenticated; response returns full `Invitation` documents containing secret `token`s. Call `POST /api/links/<linkId>/invitations` to mint an attacker-controlled invitation or `PATCH .../status` with `{"status":"pending"}` to unfreeze a frozen invitation.
- **Potential Impact:** Complete bypass of Zero-Trust recipient isolation, exfiltration of all invitation tokens and security event logs (recipient emails + IPs), and unauthorized invitation creation/unfreezing.
- **Existing Protections:** None.
- **Recommended Remediation:** Require `authenticate` on all `/api/links/:linkId/invitations` endpoints and verify `link.ownerEmail === req.user.email || req.user.role === 'admin'`. Verify `invitation.linkId.toString() === linkId` in `updateStatus`.
- **Regression Test:** Assert `401` unauthenticated and `403` when user B requests `/api/links/<userA_linkId>/invitations`.

#### SEC-003 — Hardcoded Backdoor OTP (`123456`) in Mounted Fallback Invitations Router
- **Severity:** **Critical** (CWE-798, CWE-287 / OWASP A07:2021 Identification and Authentication Failures)
- **Affected Files:** `server/index.js:115`, `server/routes/invitations.js:114-211`
- **Description:** The legacy router `server/routes/invitations.js` remains mounted at `/api/invitations`. `POST /api/invitations/:token/verify` (`line 128`) checks `if (invitation.linkId.allowedVerificationMethods.includes('email_otp') && otp === '123456') { verified = true; }`. Additionally, `GET /api/invitations/:token/access` returns `targetUrl` without enforcing `maxClicks`, `isOneTime`, `expiresAt`, or `status: 'blocked'`.
- **Preconditions:** Possession of an invitation `token` (obtainable via SEC-002) for a link allowing `email_otp`.
- **Safe Reproduction Procedure:** Call `POST /api/invitations/<token>/verify` with `{"otp":"123456"}` to receive a signed `device_fingerprint` cookie, then call `GET /api/invitations/<token>/access` with that cookie.
- **Potential Impact:** Complete bypass of Email OTP verification and click/expiry controls for any recipient-bound link.
- **Existing Protections:** None on `/api/invitations/:token/verify`.
- **Recommended Remediation:** Remove the `/api/invitations` fallback router (migrate `GET /api/invitations/:token` metadata lookup safely into `zeroTrustRoutes` without the `/verify` backdoor).
- **Regression Test:** Verify `POST /api/invitations/:token/verify` with `otp: "123456"` returns `404` (removed) or `401`.

#### SEC-004 — Link Passwords Stored & Leaked in Plaintext, Checked Only Client-Side
- **Severity:** **Critical** (CWE-256, CWE-602, CWE-319 / OWASP A01:2021, A02:2021)
- **Affected Files:** `server/models/Link.js:108`, `server/index.js:218,311,386,567-636`, `src/pages/Public/RedirectHandler.jsx:57,92`
- **Description:** Link passwords are saved as plaintext strings (`password: password || null`), returned in plaintext in `GET /api/links/:slug` (`res.status(200).json({ status: 'active', link })`), and verified solely in browser JavaScript (`passwordInput === linkData.password`). `GET /r/:slug` performs **zero** password verification.
- **Preconditions:** Any password-protected link with a known slug.
- **Safe Reproduction Procedure:** Request `GET /api/links/<slug>` -> read `link.password` and `link.targetUrl` directly from JSON; or request `GET /r/<slug>` directly without entering a password.
- **Potential Impact:** Complete bypass of link password protection for every password-protected link; exposure of user-chosen passwords (often reused across services) to anyone guessing a slug or calling `/api/settings/export`.
- **Existing Protections:** `GET /api/links/public` omits `password`; `GET /api/links/:slug` does not.
- **Recommended Remediation:** Hash `Link.password` with `bcrypt`, omit `password` and `targetUrl` from unauthenticated `GET /api/links/:slug` when password-protected (return `{ hasPassword: true }` instead), and require server-side verification (`POST /api/links/:slug/unlock` issuing a short-lived signed unlock token validated by `/r/:slug`).
- **Regression Test:** Assert `GET /api/links/:slug` never returns `password` (or `targetUrl` when locked) and `GET /r/:slug` rejects unlocked requests with `401`/`403`.

#### SEC-005 — Admin Link Blocking (`status: 'blocked'`) Not Enforced by Redirect Engine
- **Severity:** **High** (CWE-863 / OWASP A01:2021)
- **Affected Files:** `server/index.js:152-224, 567-636`, `server/routes/adminLinkRoutes.js:114,204`, `server/routes/moderationRoutes.js:192,263`
- **Description:** Blocking a link via Admin Link Management or Moderation Queue sets `link.status = 'blocked'` (and `moderationStatus = 'removed'`), but neither `GET /api/links/:slug` nor `GET /r/:slug` checks `link.status === 'blocked'` or `link.moderationStatus === 'removed'`.
- **Preconditions:** A malicious or reported link has been blocked by an admin.
- **Safe Reproduction Procedure:** Block a link via `PATCH /api/admin/links/:id` with `{"status":"blocked"}`, then request `GET /r/<slug>`.
- **Potential Impact:** Phishing/malware links blocked by moderators remain live and redirect victims.
- **Existing Protections:** `GET /api/links/public` filters `status: { $ne: 'blocked' }`, hiding it from community browse only.
- **Recommended Remediation:** Check `if (link.status === 'blocked' || link.moderationStatus === 'removed') return res.status(403)...` early in both `GET /api/links/:slug` and `GET /r/:slug` (and `secure-view`).
- **Regression Test:** Assert `GET /r/:slug` and `GET /api/links/:slug` return `403` after a link is blocked.

#### SEC-006 — Outbound Webhook SSRF & Unhandled Stream Error Server Crash
- **Severity:** **High** (CWE-918, CWE-248 / OWASP A10:2021 SSRF)
- **Affected Files:** `server/index.js:528-564` (`sendWebhook`), `248, 331, 400`
- **Description:** `POST /api/links` and `PUT /api/links/:id` accept arbitrary `webhookConfig.url` values (no private-IP/loopback/cloud-metadata `169.254.169.254` blocking). `sendWebhook()` dispatches HTTP/HTTPS POST requests without a timeout and **without a `req.on('error', ...)` listener**.
- **Preconditions:** Authenticated user creates/updates a link with `webhookConfig: { enabled: true, url: 'http://127.0.0.1:9999/hook' }` and triggers a click or expiry.
- **Safe Reproduction Procedure:** Trigger `GET /r/<slug>` on a link whose `webhookConfig.url` points to a closed local port or unreachable host; Node emits an unhandled `'error'` event on `ClientRequest`.
- **Potential Impact:** Internal network/metadata probing (SSRF) and **remote Denial of Service crashing the entire Node.js server** via uncaught `'error'` event.
- **Existing Protections:** `new URL(cfg.url)` parses syntax only.
- **Recommended Remediation:** Validate `http:`/`https:` only, resolve DNS and block loopback/private/link-local/RFC1918/ULA CIDRs, enforce a strict timeout (`3000ms`), attach `req.on('error', ...)`, and verify `cfg.triggers` + attach `x-vanishlink-secret` as documented.
- **Regression Test:** Unit/integration test verifying private IP webhook URLs are rejected (`400`) and unreachable webhook targets do not crash the process.

#### SEC-007 — Reflected/Stored HTML Injection (XSS) in `/r/:slug`, Preview HTML, and `/secure-view/:token` + Missing Validation on `PUT /api/links/:id`
- **Severity:** **High** (CWE-79 / OWASP A03:2021 Injection)
- **Affected Files:** `server/index.js:385, 708-715, 747-755, 792-817`
- **Description:**
  1. `PUT /api/links/:id` (`line 385`) updates `link.targetUrl = targetUrl` **without** the `http:`/`https:` protocol check enforced on `POST /api/links`, allowing `javascript:alert(1)` or `data:text/html,...` payloads via update.
  2. `GET /r/:slug` and `GET /secure-view/:token` interpolate `${link.title}`, `${cloakUrl}`, and `${finalTarget}` directly into raw HTML (`<title>${link.title}</title>`, `<iframe src="${cloakUrl}">`, `<a href="${finalTarget}">`) without HTML attribute/tag escaping.
- **Preconditions:** Authenticated user creates or edits a link with `title: '</title><script>alert(1)</script>'` or `targetUrl: 'https://example.com/" onload="alert(1)'` (or updates `targetUrl` to `javascript:...`).
- **Safe Reproduction Procedure:** Create a link with `<script>` in `title` and request `GET /r/<slug>` to observe unescaped HTML tags in response body.
- **Potential Impact:** Stored XSS executed on the VanishLink origin for any visitor opening `/r/:slug` or `/secure-view/:token`, allowing theft of `localStorage` JWTs (`vanishlink_token`) for logged-in users on the same origin.
- **Existing Protections:** `POST /api/links` checks `http:`/`https:` protocol only (`PUT` does not); no HTML escaping exists anywhere.
- **Recommended Remediation:** Apply `http:`/`https:` validation in a shared helper used by both `POST` and `PUT /api/links/:id`; HTML-escape all interpolated strings or return `302` redirects / React-rendered views instead of string-interpolated HTML; add CSP headers (`helmet`).
- **Regression Test:** Test `PUT /api/links/:id` rejects `javascript:`/`data:` (`400`) and `GET /r/:slug` escapes HTML special chars in `title`/`targetUrl`.

#### SEC-008 — Arbitrary `ownerEmail` Assignment on Link Creation & Unverified `User` Bans (Split-Brain Auth)
- **Severity:** **High** (CWE-284, CWE-639 / OWASP A01:2021)
- **Affected Files:** `server/index.js:319`, `server/routes/authRoutes.js:215`, `server/models/User.js:4-16`, `server/routes/adminUserRoutes.js:128-204`
- **Description:**
  1. `POST /api/links` (`line 319`) sets `ownerEmail: ownerEmail || null` from `req.body` instead of `req.user.email`. An authenticated attacker can create a link with `ownerEmail: "victim@example.com"`, injecting malicious links into the victim's dashboard/analytics or making a link unowned (`null`).
  2. `authRoutes.js:215` checks `if (user.status === 'banned')` on `User`, which does not even define a `status` field in `User.js`, while admin banning in `adminUserRoutes.js` updates `AdminUser.status = 'banned'`. Banned users remain completely able to log in and use existing JWTs (no revocation or DB status check in `authenticate`).
- **Preconditions:** Authenticated user account (or admin attempting to ban a user).
- **Safe Reproduction Procedure:** Send `POST /api/links` as User A with `{"targetUrl":"https://example.com","ownerEmail":"userB@example.com"}`; observe User B's `GET /api/links` returns User A's link, and User A cannot even edit/delete it afterward. Banning a user in `/admin/users` leaves `POST /api/auth/login` returning `200`.
- **Potential Impact:** Cross-user dashboard pollution, ineffective user suspension/banning, and unowned links.
- **Existing Protections:** None.
- **Recommended Remediation:** Force `ownerEmail: req.user.email` and `createdBy: req.user.sub` in `POST /api/links`; unify `AdminUser` into `User` (`status: 'active'|'banned'`) and verify `user.status !== 'banned'` in both login and `authenticate` (or short-lived JWT + revocation check).
- **Regression Test:** Verify `POST /api/links` ignores spoofed `ownerEmail` in `req.body`; verify banned users receive `403` on login and authenticated API calls.

#### SEC-009 — Unauthenticated Admin Socket Broadcasts & Divergent Fallback JWT Secrets
- **Severity:** **High** (CWE-200, CWE-798 / OWASP A01:2021, A07:2021)
- **Affected Files:** `server/index.js:657, 840-879`, `server/routes/authRoutes.js:11`, `server/routes/adminRoutes.js:194`, `server/routes/adminUserRoutes.js:114, 196`
- **Description:**
  1. Socket.IO allows unauthenticated connections (`cors: { origin: '*' }`) and broadcasts `admin_new_click` (`{ linkId, slug, clicks }`), `admin:user-added`, and `admin:user-updated` (full `AdminUser` documents) to **all** connected clients via `io.emit(...)`. Private link slugs and click activity leak to any unauthenticated listener.
  2. `authRoutes.js:11` uses fallback secret `'dev-secret-change-in-production'`, whereas `server/index.js:865` and `.github/workflows/backend-ci.yml:41` hardcode `'VanishLink2025SecureKey!@$%^&*()_.+'`. Furthermore, `authRoutes.js:49` compares `adminSecurityKey !== process.env.ADMIN_SECURITY_KEY` — if `ADMIN_SECURITY_KEY` is unset (`undefined`), omitting `adminSecurityKey` passes the check (`undefined !== undefined` is `false`), allowing unauthenticated admin account creation!
- **Preconditions:** Socket connection to backend, or missing `JWT_SECRET`/`ADMIN_SECURITY_KEY` env var.
- **Safe Reproduction Procedure:** Connect a Socket.IO client without auth and listen for `admin_new_click` while hitting `/r/<private-slug>`.
- **Potential Impact:** Information disclosure of private slugs and admin user records; potential unauthenticated admin registration if `ADMIN_SECURITY_KEY` is omitted from deployment environment.
- **Existing Protections:** `join-user-room` checks JWT for `user_new_click`.
- **Recommended Remediation:** Authenticate Socket.IO handshake via `io.use(...)` middleware, scope `admin_new_click` and `admin:user-*` to an authenticated `admin` room, fail fast on startup if `JWT_SECRET` or `ADMIN_SECURITY_KEY` is missing in production, and remove hardcoded secrets from code/CI.
- **Regression Test:** Assert unauthenticated Socket.IO clients cannot connect or receive `admin_new_click`/`admin:user-updated` events; assert `register/initiate` with `role:'admin'` fails with `403`/`500` when `ADMIN_SECURITY_KEY` is unset.

#### SEC-010 — Zero-Trust Device Binding Bypass, Brute-Forceable OTPs & Missing Expiry Check
- **Severity:** **High** (CWE-287, CWE-307 / OWASP A07:2021)
- **Affected Files:** `server/services/fingerprintService.js:11-28`, `server/services/riskScoringService.js:20`, `server/middleware/zeroTrustAuth.js:6-52`, `server/controllers/zeroTrustController.js:31-72`, `server/index.js:767`
- **Description:**
  1. `fingerprintService` hashes only `clientProvidedFP || 'no-client-fp'` + `User-Agent`. `InvitationGate.jsx` never sends `x-device-fingerprint`, so the registered hash is just `SHA256('no-client-fp|' + User-Agent)`. Any attacker on any network with the same `User-Agent` string matches the fingerprint.
  2. `riskScoringService.js:20` checks `invitation.trustedDevice.fingerprintHash` (undefined; actual schema field is `fingerprint`), disabling the `+50` device-mismatch penalty.
  3. `/api/zero-trust/verify` and `/api/zero-trust/request-otp` have no attempt counter/lockout (`6-digit` OTP with no rate limit beyond general limiter) and compare `password !== link.password` in plaintext.
  4. `zeroTrustAuth` never checks `invitation.expiresAt`, `link === null` (causes 500 on deleted link), or `link.leakAction === 'destroy'`.
- **Preconditions:** Attacker obtains invitation token.
- **Recommended Remediation:** Bind device using an `HttpOnly`, `Secure`, `SameSite=Strict` signed device cookie or WebAuthn/cryptographic device key rather than easily spoofed `User-Agent`/`?fp=` query params; fix `fingerprintHash` -> `fingerprint`; add `attempts >= 5` OTP lockout; enforce `invitation.expiresAt` and `link.expiresAt`.

#### SEC-011 — Additional Medium / Low Security Issues
- **SEC-011a (Medium — CWE-798 / CWE-312):** Plaintext OTPs printed to logs (`authRoutes.js:337` logs all active OTP codes in `reset-password`; `emailService.js:26,40` logs OTPs on fallback) and `devCode` returned in JSON responses whenever email fails or is unconfigured in non-production (`authRoutes.js:102,304`).
- **SEC-011b (Medium — CWE-204):** `POST /api/auth/forgot-password` returns `404 Email not found` vs `200`, allowing email enumeration (`authRoutes.js:289`).
- **SEC-011c (Medium — CWE-1333):** Unescaped user input in `new RegExp(search.trim(), 'i')` in `adminLinkRoutes.js:34`, `adminUserRoutes.js:55`, `adminAuditRoutes.js:36` permits ReDoS.
- **SEC-011d (Medium — CWE-345 / CWE-598):** Google OAuth passes JWT in URL query string (`?token=...` at `authRoutes.js:519`), exposing tokens in browser history, proxy logs, and `Referer` headers; furthermore, if `GOOGLE_CLIENT_ID`/`SECRET` are absent, `/api/auth/google/login` & `/register` mint real JWTs for mock accounts (`authRoutes.js:449-482`).
- **SEC-011e (Medium — CWE-693 / CWE-16):** Missing HTTP security headers (`helmet` is absent), permissive Socket.IO `cors: { origin: '*' }`, no MongoDB `sanitizeFilter` (critical given Mongoose CVE below), `ipBlocker` & `rateLimiter` bypass via `127.0.0.1` whitelist and lack of `trust proxy` configuration behind reverse proxies, and `auditLogger` storing unsanitized `req.body` (potentially capturing passwords/keys in `AuditLog.details.body`).
- **SEC-011f (Low — CWE-330):** Random slug generation uses `Math.random().toString(36).substring(2, 8)` (`server/index.js:293`) and OTP generation uses `Math.random()` (`authRoutes.js:16`, `zeroTrustController.js:18`) rather than `crypto.randomInt` / `crypto.randomBytes`.
- **SEC-011g (Low — CWE-602):** Client-side `AuthContext.jsx` trusts `localStorage` `vanishlink_user.role` without server validation on bootstrap (UI route bypass only; backend `requireAdmin` enforces API RBAC).

### 9.2 Dependency Vulnerability Audit (`npm audit --json`)

Executed against `package-lock.json` (root) and `server/package-lock.json` on 2026-12-06:

- **Frontend Root (`npm audit --json`, exit code 1):** **26 vulnerabilities** (`1 critical`, `18 high`, `6 moderate`, `1 low`), including:
  - `cross-spawn` (**critical** — command/argument injection on Windows)
  - `axios` (**high** — SSRF `NO_PROXY` bypass + prototype pollution gadget in `validateStatus` merge)
  - `react-router` / `react-router-dom` (**high** — XSS via open redirects / RSC redirect handling / `turbo-stream` deserialization)
  - `vite` (**high** — path traversal & arbitrary file read via dev WebSocket), `rollup` (**high**), `postcss` (**high**), `ws` (**high**), `socket.io-parser` (**high**), `zod` (**high**), `minimatch` (**high**), `picomatch` (**high**), `nanoid` (**high**), `flatted` (**high**).
- **Backend Server (`cd server && npm audit --json`, exit code 1):** **37 vulnerabilities** (`3 critical`, `11 high`, `23 moderate`), including:
  - `mongoose` (**critical** — improper sanitization of `$nor` in `sanitizeFilter`, prototype pollution in update casting via `__proto__`-prefixed dotted path, connection-level `sanitizeFilter` not applied)
  - `proxy-addr` (**critical** — IP spoofing via IPv4-mapped IPv6 trust subnet)
  - `cross-spawn` (**critical**)
  - `express-rate-limit` (**high** — IPv4-mapped IPv6 addresses bypass per-client rate limiting)
  - `nodemailer` (**high** — SMTP command injection / unintended domain interpretation)
  - `body-parser` (**high**), `path-to-regexp` (**high**), `engine.io` (**high**), `socket.io-parser` (**high**), `ws` (**high**), `ip-address` (**high** via unused `geoip-lite`!).

---

## 10. Authentication and RBAC Analysis

### 10.1 Full Lifecycle Implementation
1. **User Registration (`POST /api/auth/register/initiate` -> `/verify`):** Validates `name`, `email`, `password` (>=6 chars), hashes password with `bcrypt.hash(password, 10)`, stores 6-digit OTP + `passwordHash` in `OTP` (10-min TTL index), emails via Nodemailer (`emailService.js`) or falls back to console + `devCode` in non-production. `/verify` validates code (5-attempt cap), creates `User`, deletes OTP, and returns 7-day JWT (`{ sub, email, role }`).
2. **Admin Registration (`AdminRegister.jsx` -> `POST /api/auth/register/initiate` with `role: 'admin'`):** Checks `adminSecurityKey === process.env.ADMIN_SECURITY_KEY` (`authRoutes.js:49`), bypasses OTP completely, creates `User` with `role: 'admin'`, and returns JWT immediately. **Critical defect:** if `process.env.ADMIN_SECURITY_KEY` is undefined, sending no `adminSecurityKey` matches `undefined === undefined`.
3. **Login (`POST /api/auth/login`):** Looks up `User` by `email`, runs broken `if (user.status === 'banned')` check (`User` schema has no `status`), verifies `user.comparePassword(password)`, updates `lastLoginAt`, logs `LOGIN_ADMIN` (or `LOGIN_FAILED` with dummy `adminId: '000000000000000000000000'` if user unknown), and returns 7-day JWT. Note: `Login.jsx` does not block admins from logging in on `/login`, whereas Google OAuth (`config/passport.js:38`) blocks admins from `/login` (`use_admin_login`).
4. **Google OAuth 2.0 (`GET /api/auth/google/login`, `/register`, `/callback`):** Configured in `config/passport.js` using `state: 'login' | 'register'`. If `GOOGLE_CLIENT_ID`/`SECRET` are missing, routes silently create/log in mock users (`google-user@example.com`). On success, callback redirects to `${FRONTEND_URL}/oauth/callback?token=${token}`.
5. **Logout:** Purely client-side (`AuthContext.logout()` deletes `vanishlink_token` and `vanishlink_user` from `localStorage` and removes Axios default header). There is **no** server-side JWT blacklist, refresh token rotation, or session invalidation — a leaked or post-ban JWT remains valid for 7 days.
6. **Authentication Middleware (`authenticate` at `authRoutes.js:383-398`):** Parses `Authorization: Bearer <token>`, calls `jwt.verify(token, JWT_SECRET)`, attaches decoded payload to `req.user`, returns `401 Missing token` or `401 Invalid token`. Does **not** re-query `User` to confirm user still exists or isn't banned.
7. **RBAC & Ownership Enforcement:**
   - **Backend Admin Guards:** `requireAdmin` (`server/index.js:84-89`) and `requireRole('admin')` (`moderationRoutes.js:9-16`) both enforce `req.user?.role === 'admin'` -> `403` otherwise.
   - **Frontend Guards:** `ProtectedRoute` checks `Boolean(user)` and `AdminRoute` checks `user.role === 'admin'` (`src/router/index.jsx:41-55`). Because `AuthContext` populates `user` directly from `localStorage` without calling `/api/auth/me`, a user can tamper with `localStorage` to view Admin UI shells (though backend admin API calls still return `403`).
   - **Link Ownership Checks:** `PUT /api/links/:id`, `PATCH /api/links/:id/favorite`, `DELETE /api/links/:id`, and `invitations.js` check `link.ownerEmail === req.user.email`.
   - **Broken / Missing Enforcement Paths:**
     - `AdminUser` vs `User` split-brain renders `/admin/users` role edits (`regular`/`premium`/`admin`) and bans completely ineffective against real `User` accounts.
     - `/api/settings/*` and `/api/links/:linkId/invitations/*` lack `authenticate` and ownership checks altogether.
     - `/api/auth/register/initiate` lacks a guard against `process.env.ADMIN_SECURITY_KEY === undefined`.

---

## 11. Database Analysis

### 11.1 Schema & Index Inventory (12 Mongoose Models)

| Model / Collection | Key Fields & Types | Constraints / Indexes | Issues & Assessment |
| :--- | :--- | :--- | :--- |
| `Link` (`links`) | `title`, `metaDescription`, `slug` (req), `targetUrl` (req), `visibility` (`public`/`private`), `isRecipientBound`, `allowedVerificationMethods`, `deviceBindingMode`, `leakAction`, `password` (**plaintext**), `isOneTime`, `maxClicks`, `expiresAt`, `showPreview`, `collection`, `scheduleStart`, `clicks`, `status` (unconstrained String!), `ownerEmail`, `createdBy` (`ObjectId -> User`), `isFavorite`, `isFlagged`, `moderationStatus`, `safetyScore`, `safetyVerdict`, `conditionalRedirect`, `webhookConfig` | `slug` (unique), `{ownerEmail:1, createdAt:-1}`, `{visibility:1, createdAt:-1}` | **No TTL index on `expiresAt`**. `status` has no enum (`active`/`expired`/`blocked`). `createdBy` never set by `POST /api/links`. Missing compound index `{status:1, createdAt:-1}` for `GET /api/admin/overview` & `LinkManagement`. |
| `User` (`users`) | `name` (req), `email` (req), `password` (optional for OAuth, pre-save bcrypt 10 rounds), `role` (`user`/`admin`), `lastLoginAt`, `authProvider` (`local`/`google`), `providerId`, `avatar` (5MB base64!) | `email` (unique) | **Missing `status` field** despite `authRoutes.js:215` checking `user.status === 'banned'`. Storing 5MB base64 avatars inside `User` documents bloats document size toward BSON 16MB limit. |
| `AdminUser` (`adminusers`) | `name` (req), `email` (req), `role` (`regular`/`premium`/`admin`), `status` (`active`/`banned`), `lastLoginAt`, `avatarColor`, `timezone`, `notificationSettings`, `defaultSettings`, `privacy`, `securitySettings`, `autoDestructRules`, `twoFactorEnabled`, `sessions` (unbounded array), `passwordHash` | `email` (unique) | **Split-brain legacy collection** completely decoupled from `User` login/JWT; `sessions` is an unbounded subdocument array; `AdminUser` auto-created on unauthenticated `GET /api/settings?email=...`. |
| `OTP` (`otps`) | `email` (req), `code` (req, plaintext), `purpose` (`register`/`reset`), `expiresAt` (req), `attempts`, `meta` (`Mixed`) | `email` (index), `{expiresAt:1}` (`expireAfterSeconds:0` **TTL index**) | Only collection with a working MongoDB TTL index; lacks compound `{email:1, purpose:1}` index and stores `code` unhashed. |
| `AnalyticsEvent` (`analyticsevents`) | `link` (`ObjectId -> Link`, req), `slug` (req), `ip`, `userAgent`, `deviceType` (`desktop`/`mobile`/`tablet`/`bot`/`unknown`), `country` | `{link:1, createdAt:-1}`, `{slug:1, createdAt:-1}` | Good compound indexes for per-link queries; `adminRoutes.js:20-33,48` runs unindexed full-collection `aggregate` & `distinct('ip')` (`AnalyticsEvent` lacks `{createdAt:1}` index for global 7-day timeline); unbounded growth (no retention TTL). |
| `AuditLog` (`auditlogs`) | `action` (enum of 26 actions), `adminId` (`ObjectId -> User`, req), `adminEmail`, `adminName`, `target`, `targetId`, `details` (`Mixed`), `ip`, `userAgent`, `timestamp` | `timestamp`, `{timestamp:-1}`, `{adminId:1, timestamp:-1}`, `{action:1, timestamp:-1}` | Well-indexed for queries, but **no TTL index** (contradicting UI "Retain for 90 Days"); logs raw `req.body` in `details`; uses sentinel `000000000000000000000000` for anonymous failed logins. |
| `FlagReport` (`flagreports`) | `linkId` (`ObjectId -> Link`, req), `reportedBy`, `reporterEmail`, `reason` (8-enum), `description` (max 500), `status` (`PENDING`/`UNDER_REVIEW`/`APPROVED`/`REJECTED`), `priority`, `reviewedBy`, `reviewedAt`, `reviewNotes`, `actionTaken`, `ipAddress`, `userAgent` | `linkId`, `status`, `{status:1, createdAt:-1}`, `{linkId:1, status:1}` | Missing `{reportedBy:1, createdAt:-1}` index for `GET /api/moderation/my-reports`. |
| `Invitation` (`invitations`) | `linkId` (`ObjectId -> Link`, req), `recipientEmail` (req), `recipientName`, `token` (req), `status` (`pending`/`verified`/`frozen`/`revoked`), `trustedDevice`, `confidenceScore`, `leakReason`, `currentOtp`, `otpExpiresAt`, `expiresAt` | `token` (unique), `{linkId:1, recipientEmail:1}` (unique) | `expiresAt` never checked or TTL-indexed; `currentOtp` stored plaintext. |
| `InvitationEvent` (`invitationevents`) | `invitationId`, `linkId`, `eventType`, `success`, `failureReason`, `ip`, `userAgent`, `country`, `deviceFingerprint`, `timestamp` | `{invitationId:1, timestamp:-1}`, `{linkId:1, timestamp:-1}` | Only populated by fallback `invitations.js` (`leakDetection.js`), not `zeroTrustController.js`. |
| `SecurityEvent` (`securityevents`) | `invitationId`, `linkId` (req), `eventType`, `attemptedFingerprint`, `ipAddress`, `location`, `confidenceOfLeak`, `timestamp`, `resolved` | `{linkId:1, timestamp:-1}`, `invitationId` | Populated by `leakDetector` and `riskScoringService`; never pruned. |
| `SystemSettings` (`systemsettings`) | Singleton `_id: 'system_settings'`, `maxLinkTTL`, `slugRegex`, `allowAnonymousLinks`, `requireEmailVerification`, `rateLimitGeneral/Auth/LinkCreation`, `ipBlockingEnabled`, `suspiciousThreshold`, `blockDuration`, `bannedKeywords`, `autoFlagBannedKeywords`, `enableWatchParty`, `enableAnalytics`, `enableQRCodes`, `autoModeration`, `updatedBy` | `_id` primary | Clean `getSettings()` race handling (`11000`); majority of fields (`maxLinkTTL`, `slugRegex`, `allowAnonymousLinks`, `bannedKeywords`, `autoFlagBannedKeywords`, `ipBlockingEnabled`) are never read/enforced by runtime routes. |
| `WatchRoom` (`watchrooms`) | `roomCode` (unique), `title`, `videoUrl`, `hostId`, `hostName`, `isLive` | `roomCode` (unique) | **Dead/orphaned model** — Watch Room routes/UI were removed in commit `e927c5c`. |

### 11.2 Expiration, Integrity & Database Suitability
- **TTL Index Reality Check:** Only `OTP` has a MongoDB TTL index (`OTPSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })`). Even if `Link.expiresAt` had a TTL index, MongoDB's background TTL monitor runs roughly every 60 seconds and does **not** guarantee exact-second deletion — therefore application-level enforcement (`if (link.expiresAt && now > link.expiresAt)`) is always mandatory for immediate correctness, while TTL indexes handle background storage reclamation. Currently, expired `Link` records stay in MongoDB forever (`SystemSettings.jsx`'s "Hard delete after 7 Days" is purely decorative).
- **Referential Integrity & Orphans:** No MongoDB multi-document transactions are used anywhere. Deleting a `Link` leaves orphaned `AnalyticsEvent`, `FlagReport`, `Invitation`, `InvitationEvent`, and `SecurityEvent` documents; `DELETE /api/auth/delete-account` queries nonexistent fields (`Link.deleteMany({ user })`, `AnalyticsEvent.deleteMany({ linkId })`).
- **Connection Management:** `server/index.js:63-69` calls `mongoose.connect(MONGO_URI)` unconditionally at module-require time and executes `process.exit(1)` on error, coupling module import to DB availability and omitting pool-size/timeout/graceful-close options.
- **MongoDB Suitability & Trade-offs:** Document storage fits nested link rules (`conditionalRedirect`, `webhookConfig`) and single-document atomic counter updates (`findOneAndUpdate`), while schema flexibility masked drift (`User` vs `AdminUser`, `originalUrl` vs `targetUrl`, `fingerprint` vs `fingerprintHash`) and lack of foreign-key cascade constraints causes orphan accumulation.

---

## 12. Real-Time Communication Analysis (Socket.IO)

### 12.1 Initialization & Authentication
- **Server (`server/index.js:838-883`):** Creates `new Server(server, { cors: { origin: '*', methods: ['GET', 'POST'] } })`, binds `app.set('io', io)` and `global._io = io`. There is **no** connection-level `io.use(...)` authentication middleware — any browser or script anywhere can open a WebSocket connection.
- **Client 1 (`src/context/SocketContext.jsx`):** Connects via `io(import.meta.env.VITE_API_URL)`. Because `VITE_API_URL` is `http://localhost:5050/api`, Socket.IO treats `/api` as a custom **namespace** (`/api`), whereas the server only attaches listeners to the default namespace `/`. Furthermore, **`SocketProvider` is never rendered in `src/App.jsx`**, so `useSocket()` returns `undefined` in `Dashboard/Home.jsx` and `Admin/AdminDashboard.jsx`.
- **Client 2 (`src/services/adminSocket.js`):** Correctly strips `/api` (`RAW_API.replace(/\/api\/?$/, '')`) and connects with `transports: ['websocket']` as a module singleton. Used only by `src/pages/Admin/UserControls.jsx`.

### 12.2 Complete Socket.IO Event Inventory

| Event Name | Direction | Emitter Location | Listener Location | Payload Schema | Room / Auth Scope & Bugs |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `connection` / `disconnect` | Lifecycle | Socket.IO | `server/index.js:853,880` | `socket.id` | Unauthenticated; anyone can connect. |
| `join-user-room` | Client -> Server | `SocketContext.jsx:25` (unreachable) | `server/index.js:857` | `{ userId, token }` or string | Verifies JWT (`decoded.sub === targetUserId \|\| role === 'admin'`); **uses hardcoded fallback `'VanishLink2025SecureKey!@$%^&*()_.+'` (different from `authRoutes.js`)**. |
| `auth_error` | Server -> Client | `server/index.js:872,877` | **None in frontend** | `{ message }` | Emitted if room auth fails. |
| `admin_new_click` | Server -> Clients | `server/index.js:657` (`GET /r/:slug`) | `AdminDashboard.jsx:30` (broken: `useSocket()` is `undefined`) | `{ linkId, slug, clicks }` | **Uses `global._io.emit(...)` — broadcasts globally to ALL unauthenticated clients**, leaking private link slugs and click counts. |
| `user_new_click` | Server -> Room | `server/index.js:659` (`GET /r/:slug`) | `Dashboard/Home.jsx:72` (broken: `useSocket()` is `undefined`) | `{ linkId, slug, clicks }` | Scoped to `user:${link.createdBy}`, **but `POST /api/links` never sets `createdBy`**, so it never emits for UI-created links. |
| `settings:reload` | Server -> Clients | `adminRoutes.js:194` (`PATCH /admin/settings`) | **None** | Empty | Broadcast globally via `io.emit`. |
| `admin:user-added` | Server -> Clients | `adminUserRoutes.js:114` (`POST /admin/users`) | `UserControls.jsx:83` | Full `AdminUser` doc | Broadcast globally via `io.emit` to **all** clients, not just admins! |
| `admin:user-updated` | Server -> Clients | `adminUserRoutes.js:196` (`PATCH /admin/users/:id`) | `UserControls.jsx:84` | Full `AdminUser` doc | Broadcast globally via `io.emit` to **all** clients, not just admins! |

### 12.3 Multi-Instance & Lifecycle Risks
- **Missing Cleanup / Singleton:** `adminSocket.js` opens a persistent WebSocket at import time regardless of route/auth status (though `UserControls.jsx` cleans up its listeners via `adminSocket.off(...)`).
- **No Redis Adapter:** Socket.IO uses the default in-memory adapter. Across multiple backend nodes behind a load balancer, `socket.join('user:' + id)` on Node A will never receive events emitted on Node B, and sticky sessions + `@socket.io/redis-adapter` are required before scaling horizontally.
- **No Reconnection State Sync:** Neither `DashboardHome` nor `AdminDashboard` re-fetches `/links` or `/admin/overview` upon Socket.IO `reconnect`, so clicks occurring during brief disconnects are permanently missed from incremental `prev + 1` counters.

---

## 13. Frontend Analysis

### 13.1 Page & Component Verification Findings

- **Routing (`src/router/index.jsx`):** Clear separation of public, auth, `/dashboard/*`, `/admin/*`, `/invite/:token`, and catch-all `/:slug`. Note that `Blocked.jsx` and `Expired.jsx` are imported nowhere (`RedirectHandler.jsx` renders inline cards), and `LoginModern.jsx`, `Sidebar.jsx`, `LinkCard.jsx`, `PasswordPrompt.jsx`, and the `EditLinkForm` duplicated inside `CreateLinkForm.jsx:1255-1554` are all dead/unused code.
- **Broken / Misleading UI Behaviors Confirmed in Code:**
  1. `LandingPage.jsx:208` states *"Password Protection: Links are hashed server-side"*, whereas passwords are stored plaintext and checked client-side in `RedirectHandler.jsx:92`.
  2. `RedirectHandler.jsx:72-75` catches `404` / `403` Axios responses from `GET /api/links/:slug` and jumps straight to `status = 'error'` ("Something went wrong"), rendering the `status === 'not_found'` UI dead/unreachable.
  3. `RedirectHandler.jsx:246` redirects previewed links to `/r/${slug}` without `?confirm=1`, causing double-preview (showing the broken backend HTML with literal `${safetyClass}`, `${safetyText}`, `${finalTarget}` from escaped `\${...}` at `server/index.js:708-711`) and consuming one-time clicks before `?confirm=1`.
  4. `InvitationGate.jsx` fails at the final step (`attemptAccess`) because `/api/zero-trust/access/:token` crashes with HTTP `500` (`token is not defined`), and `InvitationGate` doesn't send a client fingerprint header.
  5. `Dashboard/Settings.jsx`:
     - Toggle switches call `PUT /api/settings/notifications` (missing endpoint -> 404).
     - `handleUpdateProfile` passes `localStorage.getItem('token')` instead of `'vanishlink_token'`.
     - `handleDeleteAccount` calls `/settings/delete-account` (deletes `AdminUser` only, leaving `User` intact) and skips `logout()`.
     - Displays placeholder `"Session list will be wired once full auth is in place."`
  6. `Dashboard/Home.jsx` & `Admin/AdminDashboard.jsx`: `useSocket()` returns `undefined` (dead live counters).
  7. `Admin/Security.jsx:159-169`: maps `blockedIPs` expecting `{ ip, reason, blockedAt }` objects, while backend returns `string[]` -> displays blank rows and breaks Unblock (`undefined` IP -> 400).
  8. `Admin/UserControls.jsx:163-165` & `Admin/LinkManagement.jsx:459`: JSX contains literal backslash-escaped attributes and `\n` text (`rounded-full\">`, `\n`).
  9. `Admin/Moderation.jsx:349`: displays `report.linkId?.originalUrl` instead of `targetUrl` (never shows destination URL).
  10. `Admin/AuditLogs.jsx:10-21`: dropdown options (`UPDATE_CONFIG`, `LOGIN`, `LOGOUT`) do not match backend `AuditLog` enum values (`UPDATE_SETTINGS`, `LOGIN_ADMIN`, `LOGOUT_ADMIN`), and `admin` / `search` inputs are ignored by the shadowing handler in `adminRoutes.js:110`.
  11. `Admin/SystemSettings.jsx:271-293`: Data Retention Policy cards (90d/7d/24h) are purely static UI.
  12. `Navbar.jsx:69-92`: Notification bell displays hardcoded fake notifications ("Welcome to VanishLink", "New Login Detected").
  13. `AIInsightsCard.jsx:107`: escaped `\${isSuccess ? ...}` inside template literal renders raw JS expression as CSS class text.
  14. `EditLinkForm.jsx`: cannot edit `visibility`, `metaDescription`, `scheduleStart`, `conditionalRedirect`, or `webhookConfig`, pre-fills plaintext `link.password`, and shifts `expiresAt` by local timezone offset on `slice(0, 16)`.
  15. `src/utils/date.js:24,30`: `timeAgo()` returns `"m ago"` for both months and minutes.
- **Bundle Size & Heavy Assets:** Stale prebuilt `dist/assets/index-B9t4QqJJ.js` is `1,004,963` bytes (~1 MB single JS bundle, dataless in iCloud) largely due to eager imports of `three`, `@react-three/fiber`, `@react-three/drei`, `gsap`, and `recharts` with no `React.lazy()` route-level code splitting in `src/router/index.jsx`.
- **Accessibility & Responsiveness:** Modals (`Modal.jsx`, `ReportOverlay.jsx`, `QRPopup.jsx`) lack Escape-key handling, focus trapping, and `role="dialog"`; several clickable `<div>` cards (`CreateLinkForm.jsx:639,786`) lack keyboard accessibility (`role="button"` / `tabIndex`).

---

## 14. Testing and Command Results

### 14.1 Executed Commands in This Session

| Command | Execution Environment | Exit / Outcome | Passed / Failed / Details |
| :--- | :--- | :--- | :--- |
| `npm run lint` (root) | Node `v26.13.1`, npm `11.20.0`, macOS arm64 | **BLOCKED (Timed out >8s)** | `eslint .` blocked synchronously in kernel on iCloud `dataless` file `node_modules/eslint/lib/languages/js/source-code/token-store/backward-token-comment-cursor.js` (`lsof` FD `15r`). |
| `npm run build` (root) | Same | **BLOCKED (Timed out >8s)** | `vite build` stalled after printing `vite v7.2.6 building client environment for production...` while resolving `dataless` files inside `node_modules/` (20,434 `dataless` files). |
| `npm test` (`cd server`) | Same; `mongodb-community@8.0` stopped (`error 62`) | **BLOCKED (Timed out >8s)** | `jest --runInBand --detectOpenHandles --forceExit` stalled on iCloud `dataless` file `server/node_modules/find-up/package.json` (`lsof` FD `11r`); additionally, `127.0.0.1:27017` has no running `mongod`. |
| `node -e "require('./index.js')"` (`cd server`) | Same | **BLOCKED (Timed out >5s)** | Stalled reading `dataless` files inside `server/node_modules/` (consistent with pre-existing PID `94459` observed stuck on `server/node_modules/mongodb/lib/cursor/aggregation_cursor.js`, 10,504 `dataless` files in `server/node_modules/`). |
| `npm audit --json` (root) | Same | **Exited `1`** | Executed cleanly (read `package-lock.json`). **26 vulnerabilities** (`1 critical`, `18 high`, `6 moderate`, `1 low`). |
| `npm audit --json` (`cd server`) | Same | **Exited `1`** | Executed cleanly (read `server/package-lock.json`). **37 vulnerabilities** (`3 critical`, `11 high`, `23 moderate`). |

### 14.2 Review of Existing Test Suites (`server/tests/` & CI)

- **Existing Backend Suites (5 Jest suites, 44 total tests by inspection; `NOT RUN` here):**
  1. `server/tests/concurrency.test.js` (4 tests): Tests `isOneTime` (10 concurrent), `maxClicks=3` (10 concurrent), `scheduleStart`, and `expiresAt` on `/r/:slug`.
  2. `server/tests/api_links.test.js` (13 tests): Tests `POST /api/links`, `maxClicks`, `isOneTime`, `scheduleStart`, `expiresAt`, `password` storage (actually asserts plaintext `expect(createRes.body.password).toBe('SuperSecretPassword123')`!), `showPreview`, `PUT`, `DELETE`.
  3. `server/tests/api_auth_security.test.js` (19 tests): Tests JWT missing/invalid/expired/valid, login, OTP registration, RBAC `403` on `/api/admin/links` & `/api/admin/users`, BOLA/IDOR `403` on link `PUT`/`DELETE`/`PATCH`, and `/r/:slug` `403` on `isRecipientBound`.
  4. `server/tests/socketio.test.js` (4 tests): Tests Socket.IO connect, `admin_new_click` broadcast (passing on unauthenticated socket!), `user_new_click` (masks real bug by manually setting `createdBy: targetUserId` in `Link.create`), and `join-user-room` `auth_error`.
  5. `server/tests/security.test.js` (4 tests): Tests `/api/links/public` password omission & private filtering, `javascript:`/`data:` rejection on `POST /api/links`, and 5-attempt OTP lockout.
- **Note on Historical Validation Docs (`docs/BACKEND_ENGINEERING_VALIDATION.md` & `evidence/*.json`):** Those artifacts document a November 2026 run reporting 44/44 passing Jest tests on local MongoDB 8.3.3. They are **historical repository artifacts**, not verified in this session (`BLOCKED` above), and `.github/workflows/backend-ci.yml` only tests backend Jest on `ubuntu-latest` with hardcoded fallback `JWT_SECRET` — **no frontend tests, lint, or Vite build exist in CI**.
- **Critical Missing Test Coverage:**
  - **Zero tests** for `zeroTrustController.js`, `zeroTrustAuth.js`, `invitationRoutes.js`, `invitations.js` (would have caught the `token` `ReferenceError`, `'123456'` backdoor, and unauthenticated endpoints immediately!).
  - **Zero tests** for `settingsRoutes.js`, `moderationRoutes.js`, `analyticsRoutes.js`, `adminRoutes.js`, `adminUserRoutes.js`, `adminLinkRoutes` mutation endpoints, `sendWebhook`, `chooseConditionalTarget`, `PUT /api/links/:id` protocol injection, `GET /api/links/:slug` password leakage, or blocked-link enforcement on `/r/:slug`.
  - **Zero frontend tests** (no Vitest/RTL/Playwright/Cypress) and **zero type checking** (pure JS without TypeScript/JSDoc validation).

---

## 15. Performance and Scalability

### 15.1 Bottlenecks & Runtime Characteristics
- **Two-Query Redirect Overhead:** `GET /r/:slug` executes `Link.findOne({ slug })` (`server/index.js:569`), then `Link.findOneAndUpdate(...)` (`line 601/621`), optionally `Link.updateOne(...)` (`line 630`), and `await AnalyticsEvent.create(...)` (`line 646`) **synchronously before sending the HTTP response** (`res.send(html)` at line 758). Moving `AnalyticsEvent.create` off the critical path (async fire-and-forget or queue) and checking expiry/status in a single `findOneAndUpdate` query would cut redirect DB round-trips in half.
- **Synchronous Event-Loop Blocking & Unbounded Queries:**
  - `GET /api/links/similar` (`linkRoutes.js:37-88`) loads up to 500 `Link` docs, runs `AdminUser.find`, and executes O(N) URL parsing + Jaccard string comparisons synchronously on the Node event loop per debounced keystroke in `CreateLinkForm`.
  - `GET /api/admin/overview` (`adminRoutes.js:17-63`) performs unindexed full-collection `AnalyticsEvent.aggregate`, `AnalyticsEvent.distinct('ip')`, and 7-day `$dateToString` aggregation on every dashboard visit — `distinct('ip')` will hit MongoDB's 16MB result limit and stall at scale.
  - `POST /api/admin/links/rescan-safety` (`adminLinkRoutes.js:277-295`) loads **all** links into memory and saves them sequentially in an `await link.save()` loop (N+1 writes).
  - `GET /api/links` (`server/index.js:143`) and `GET /api/analytics` (`analyticsRoutes.js:21-29`) load all user links and 7 days of events into JS memory instead of using MongoDB aggregation pipelines.
- **Process-Local State Blocking Horizontal Scaling:**
  - `ipBlocker.js` (`blockedIPs` Set, `suspiciousIPs` Map)
  - `rateLimiter.js` (`express-rate-limit` default `MemoryStore`)
  - `Socket.IO` (in-memory adapter without Redis)
  Running >1 Node process/container causes fragmented rate limits, inconsistent IP blocks, and broken cross-node Socket.IO rooms.
- **Local `autocannon` Benchmark Review (Historical `evidence/benchmark_summary.json` — NOT run in this session):**
  - **Environment:** Apple M4 (10 cores, 16 GB RAM), Node `v26.5.0`, local MongoDB `8.3.3` on `127.0.0.1:27017`, `autocannon v8.0.0`, localhost only.
  - **Recorded Metrics (`/r/benchmark-link`, unlimited clicks, `showPreview: false`):**
    - `C=10` (11.01s, 39,626 reqs): `3,603 req/s` avg, `p50: 2ms`, `p99: 5ms`, `0` errors.
    - `C=25` (11.01s, 40,466 reqs): `3,679 req/s` avg, `p50: 6ms`, `p99: 10ms`, `0` errors.
    - `C=50` (10.01s, 32,551 reqs): `3,256 req/s` avg, `p50: 14ms`, `p99: 31ms`, `0` errors.
    - `/api/health` (`C=25`, 5.01s, 270,708 reqs): `54,134 req/s` avg, `0` errors.
  - **Critical Limitations:** Local loopback without TLS, without WAN/DB Atlas network RTT, without replica-set `w:majority` write concerns, against a single pre-provisioned unlimited link (`skip: isLocalhost` in `ipBlocker` and `redirectLimiter` bypassed both middlewares during the benchmark!). These figures **cannot** be cited as production capacity.

### 15.2 Scaling Roadmap (Implemented vs Recommended)

| User Tier | Implemented Today | Recommended Architecture Additions |
| :--- | :--- | :--- |
| **10,000 Users** | Single Node.js + Express 5 + MongoDB + compound indexes (`ownerEmail+createdAt`, `link+createdAt`) | Fix P0 bugs; move `AnalyticsEvent` writes off critical redirect path; add `{status:1, createdAt:-1}` & `{createdAt:-1}` indexes; configure `trust proxy`; enable `helmet` & connection pool tuning. |
| **100,000 Users** | None beyond single-node setup | Read-through **Redis cache** for hot `/r/:slug` metadata (`expiresAt`, `targetUrl`, `isOneTime`) with invalidation on update/delete; Redis-backed `rate-limit-redis` & shared IP blacklist; `@socket.io/redis-adapter`; async job queue (BullMQ/SQS) for webhooks & emails; MongoDB TTL indexes for `AnalyticsEvent` retention. |
| **1,000,000 Users** | None | Multi-region stateless redirect edge workers / horizontal Express pods behind L7 load balancer; Redis Cluster for rate-limiting/hot-slug caching + atomic Lua decrement synced or sharded MongoDB (`slug` hashed shard key); partitioned/OLAP analytics store (ClickHouse/BigQuery) fed via Kafka/stream instead of querying raw `AnalyticsEvent` documents; CDN for SPA & S3/object storage for avatars instead of 5MB Mongo BSON fields. |

---

## 16. Deployment Readiness & DevOps

| Operational Area | Current State | Production Blocker / Risk |
| :--- | :--- | :--- |
| **Workspace / Local Filesystem** | 31,029 iCloud `dataless` files inside `Desktop/VanishLink`; stopped `mongod` (`error 62`); 19 committed `* 2.*` files | **Blocker:** Move project out of iCloud-synced `Desktop` (or disable Optimize Mac Storage / run clean `npm ci` outside iCloud) before running builds/tests. |
| **Environment & Secrets** | Hardcoded fallback JWT secrets (`'dev-secret-change-in-production'` vs `'VanishLink2025SecureKey!@$%^&*()_.+'`); `ADMIN_SECURITY_KEY` comparison vulnerable if undefined | **Blocker:** Fail fast at boot if `JWT_SECRET` or `ADMIN_SECURITY_KEY` is missing; unify secret usage via shared `config/env.js`. |
| **Frontend Deployment (`vercel.json`)** | `vercel.json` has SPA rewrite only; `dist/` has a stale prebuilt bundle (`1,004,963` bytes JS) | No backend hosting config (`Dockerfile`, `render.yaml`, `fly.toml`, or Vercel serverless entrypoint); `RedirectHandler` points to `VITE_API_URL` root `/r/:slug` requiring separate backend origin + CORS + `SameSite` cookie tuning. |
| **HTTPS & Proxy Headers** | `app.set('trust proxy', ...)` is **not configured**; Socket.IO allows `origin: '*'`; `ipBlocker`/`rateLimiter` whitelist `127.0.0.1` | Behind Nginx/Render/Cloudflare, `req.ip` resolves to proxy IP (so `ipBlocker` & `rateLimiter` throttle ALL users together or whitelist proxy if loopback!) and `req.protocol` returns `http` in `zeroTrustController.js:138`. |
| **Health Checks & Graceful Shutdown** | `GET /api/health` returns `{status:'ok'}` without checking `mongoose.connection.readyState`; **no `SIGTERM`/`SIGINT` graceful shutdown** | Orchestrators receive `200 OK` even when MongoDB is disconnected; rolling deploys drop active HTTP/Socket.IO requests & in-flight DB writes. |
| **Observability & Logging** | Unstructured `console.log` everywhere; **logs plaintext OTPs** (`authRoutes.js:337`, `emailService.js`); no centralized error reporting (Sentry/OpenTelemetry) | Sensitive OTP leakage in production log aggregators; hard to trace requests across middleware/controllers. |
| **CI/CD (`.github/workflows/backend-ci.yml`)** | Runs `cd server && npm test` on MongoDB 7.0 with hardcoded fallback `JWT_SECRET` | **Missing:** Frontend `npm run lint`, `npm run build`, frontend/E2E tests, `npm audit`, and zero-trust/settings/moderation backend tests. |

---

## 17. Prioritized Findings (Consolidated Issue Register)

> **Distinction:** `C` = Confirmed Defect in code; `R` = Architectural / Operational Risk; `E` = Enhancement Suggestion.

| ID | Severity | Category | Issue & Type | Evidence | Impact | Recommended Fix | Priority | Regression Test |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | **Critical** | Security / AuthZ | Unauthenticated `/api/settings/*` allows data export, reset, and account wipe for any email **[C]** | `server/index.js:103`, `server/routes/settingsRoutes.js:28-310` | Exfiltration of all links (incl. private + plaintext passwords), analytics IPs, and mass deletion | Add `authenticate`, read `req.user.email` only, remove `email` query/body trust | Must fix before deployment | `GET /api/settings/export` returns `401` unauthenticated; ignores `?email=` |
| **F-02** | **Critical** | Security / AuthZ | Unauthenticated `/api/links/:linkId/invitations` exposes secret tokens & allows minting/revoking **[C]** | `server/index.js:117`, `server/routes/invitationRoutes.js`, `invitationController.js`, `securityEventController.js` | Complete compromise of Zero-Trust links & security event logs | Add `authenticate` + `link.ownerEmail === req.user.email` check on all endpoints | Must fix before deployment | Unauthenticated & cross-user calls return `401` / `403` |
| **F-03** | **Critical** | Security / AuthN | Legacy `/api/invitations/:token/verify` accepts hardcoded OTP `'123456'` & `/access` ignores click/expiry limits **[C]** | `server/index.js:115`, `server/routes/invitations.js:128,179-211` | Total OTP & quota bypass on any recipient-bound invitation | Remove `invitations.js` fallback router; serve metadata safely via `zeroTrustRoutes` | Must fix before deployment | Request to `/api/invitations/:token/verify` with `123456` returns `404`/`401` |
| **F-04** | **Critical** | Security / Crypto | Link passwords stored & leaked in plaintext via `GET /api/links/:slug`, checked client-side only, ignored by `/r/:slug` **[C]** | `server/models/Link.js:108`, `server/index.js:218,567`, `RedirectHandler.jsx:92` | Password protection completely bypassed; user passwords leaked | Bcrypt-hash `Link.password`, strip from public JSON, enforce server-side unlock token in `/r/:slug` | Must fix before deployment | Assert `GET /api/links/:slug` omits `password` & `targetUrl` when locked; `/r/:slug` returns `401` |
| **F-05** | **Critical** | Bug / Core Feature | Zero-Trust final access `accessLink` always throws `500 ReferenceError: token is not defined` after burning click **[C]** | `server/controllers/zeroTrustController.js:116-140`, `InvitationGate.jsx:81` | Zero-Trust sharing completely unusable; burns one-time links on 500 error | Destructure `const { token } = req.params;`, enforce `expiresAt`/`status`, set `status:'expired'` | Must fix before deployment | End-to-end Supertest for `/api/zero-trust/request-otp -> verify -> register-device -> access/:token` |
| **F-06** | **High** | Security / Moderation | Blocked links (`status:'blocked'` / `moderationStatus:'removed'`) still redirect on `/r/:slug` and return active on `/api/links/:slug` **[C]** | `server/index.js:152-224,567-636` | Reported/admin-blocked phishing/malware links stay live | Reject `status === 'blocked'` or `moderationStatus === 'removed'` with `403` in both routes | Must fix before deployment | Block link via admin API, assert `/r/:slug` & `/api/links/:slug` return `403` |
| **F-07** | **High** | Security / SSRF & DoS | `sendWebhook` has no SSRF IP filter, no timeout, and no `req.on('error')` listener (crashes Node server) + ignores `triggers`/`secret` **[C]** | `server/index.js:528-564`, `CreateLinkForm.jsx:1159` | Internal SSRF + unhandled `ClientRequest` error crashes server process | Block private/loopback IPs, attach `req.on('error')` + timeout, send `x-vanishlink-secret` & honor `triggers` | Must fix before deployment | Trigger click on unreachable/loopback webhook URL; assert process stays up & private URL rejected |
| **F-08** | **High** | Security / XSS | Stored HTML/XSS in `/r/:slug` preview/iframe & `/secure-view/:token`; `PUT /api/links/:id` lacks URL protocol check **[C]** | `server/index.js:385,708-758,792-818` | Stored XSS on VanishLink origin; `javascript:` injection via `PUT` | Validate `http:/https:` on `PUT`, HTML-escape interpolated template vars, add `helmet` CSP | Must fix before deployment | `PUT` with `javascript:` returns `400`; `<script>` in `title` is escaped in `/r/:slug` |
| **F-09** | **High** | Auth / RBAC | Split-brain `User` vs `AdminUser`: user bans (`User.status` missing) & role edits in `/admin/users` do not affect login/JWT **[C]** | `User.js`, `AdminUser.js`, `authRoutes.js:215`, `adminUserRoutes.js` | Banned users still log in and retain valid JWTs; admin role changes ineffective | Unify `AdminUser` into `User` (`status: 'active'|'banned'`), enforce ban check in `login` & `authenticate` | Must fix before deployment | Ban user via admin API, verify `login` & `GET /api/links` return `403` |
| **F-10** | **High** | Security / AuthN | `ADMIN_SECURITY_KEY` comparison passes if env var is undefined; mismatched fallback `JWT_SECRET`s **[C]** | `authRoutes.js:11,49`, `server/index.js:865` | Unauthenticated admin signup if env missing; Socket auth fails across fallback secrets | Require non-empty `ADMIN_SECURITY_KEY` & `JWT_SECRET` at boot via shared config module | Must fix before deployment | Boot/test check when `ADMIN_SECURITY_KEY` unset returns `403`/`500` |
| **F-11** | **High** | Security / AuthZ | `POST /api/links` trusts `req.body.ownerEmail` and omits `createdBy` **[C]** | `server/index.js:319` | Cross-user dashboard injection; `user_new_click` room notifications never fire | Force `ownerEmail: req.user.email` and `createdBy: req.user.sub` server-side | Must fix before deployment | Assert `POST /api/links` with spoofed `ownerEmail` stores `req.user.email` |
| **F-12** | **High** | Security / Zero-Trust | `riskScoringService` reads `fingerprintHash` instead of `fingerprint`; `fingerprintService` relies on spoofable UA/query `fp`; OTP has no lockout **[C]** | `riskScoringService.js:20`, `fingerprintService.js:13`, `zeroTrustController.js:31-72` | Device mismatch penalty (`+50`) never applied; weak device binding; brute-forceable OTP | Fix field to `fingerprint`, bind via signed `HttpOnly` cookie/WebAuthn, add 5-attempt OTP lockout | Must fix before deployment | Test mismatched device drops confidence by 50 and freezes token; 5 bad OTPs lock |
| **F-13** | **High** | Security / Real-Time | Unauthenticated Socket.IO broadcasts (`admin_new_click`, `admin:user-*`) leak private slugs & user records globally **[C]** | `server/index.js:657,840`, `adminUserRoutes.js:114,196` | Any unauthenticated WebSocket listener sees private click traffic & user changes | Authenticate Socket.IO handshake via `io.use`, emit admin events only to `admin` room | Must fix before deployment | Unauthenticated socket client rejected or receives zero `admin_*` events |
| **F-14** | **High** | Bug / Frontend+Backend | Preview double-prompt, broken `\${finalTarget}` template escape, and one-time link burn on preview **[C]** | `server/index.js:708-711`, `RedirectHandler.jsx:72,246` | Preview renders raw `${finalTarget}`, burns 1-time link before `?confirm=1`, 404 shows "Something went wrong" | Pass `?confirm=1` from `RedirectHandler`, fix `\${` escapes, handle 404/403 status in `catch` | Should fix soon | Supertest verifying preview HTML contains target URL & 1-time link works via preview |
| **F-15** | **High** | DevOps / Filesystem | 31,029 iCloud `dataless` files block Node/ESLint/Vite/Jest; 19 duplicate `* 2.*` files committed **[C]** | `node_modules/`, `server/node_modules/`, commit `6bbc157` | Cannot run tests, lint, build, or server locally | Move repo outside iCloud-synced `Desktop` (`~/Projects/VanishLink`), delete `* 2.*` files, `npm ci` | Must fix before deployment | `npm run lint && npm run build && cd server && npm test` passes cleanly |
| **F-16** | **Medium** | Security / Dependencies | 26 frontend + 37 backend `npm audit` vulnerabilities (incl. `mongoose`, `proxy-addr`, `axios`, `react-router`, `vite`) **[C]** | `package-lock.json`, `server/package-lock.json` | Exposure to known CVEs (Mongoose filter/prototype pollution, IP spoofing, XSS, SSRF) | Run `npm audit fix` / upgrade major packages (`mongoose`, `express-rate-limit`, `axios`, `react-router-dom`) + enable `sanitizeFilter` | Should fix soon | Clean `npm audit` gate in CI |
| **F-17** | **Medium** | Security / AuthN | Plaintext OTPs logged to stdout (`reset-password`), `forgot-password` email enumeration, mock OAuth enabled on missing creds **[C]** | `authRoutes.js:289,337,449`, `emailService.js:26` | Log exposure of reset codes; email harvesting; fake OAuth accounts if env misconfigured | Remove OTP `console.log`, return generic `200` on `forgot-password`, disable mock OAuth unless `ALLOW_MOCK_OAUTH=true` | Should fix soon | Verify logs contain no OTPs and unknown email returns `200` |
| **F-18** | **Medium** | Bug / Frontend | `SocketContext` unmounted + `/api` namespace bug; `Settings.jsx` calls missing `/settings/notifications` (404); `Security.jsx` expects objects vs strings; `Moderation.jsx` reads `originalUrl`; `AuditLogs.jsx` mismatched enum & shadowed route **[C]** | `App.jsx`, `SocketContext.jsx`, `Settings.jsx:209`, `Security.jsx:159`, `Moderation.jsx:349`, `AuditLogs.jsx`, `adminRoutes.js:110` | Broken live dashboard counters, broken notification toggles, broken IP unblock, missing URL in moderation, broken audit filters | Mount `SocketProvider` with fixed root URL; add `/settings/notifications`; align API/UI schemas; remove shadowed `adminRoutes.js:110` | Should fix soon | Integration tests + React Testing Library tests for admin/settings flows |
| **F-19** | **Medium** | Concurrency / DB | Non-atomic OTP `attempts++`, slug check-then-insert `E11000` -> 500, `User` duplicate `11000` -> 500, `DELETE /auth/delete-account` wrong field names (`user`/`linkId`), no cascade deletes **[C]** | `authRoutes.js:137,685`, `server/index.js:287,461` | OTP brute-force race; sporadic 500s; orphaned DB records | Atomic `$inc` on OTP, catch `11000` -> `409`, fix `createdBy`/`link` in delete-account, cascade deletes | Should fix soon | Concurrency test for OTP verification & duplicate slug creation |
| **F-20** | **Medium** | Security / Infra | Missing `trust proxy`, `helmet` headers, `ReDoS` regex escaping, `req.body` logged in `AuditLog`, OAuth token in URL query **[R/C]** | `server/index.js`, `adminLinkRoutes.js:34`, `auditLogger.js:48`, `authRoutes.js:519` | Rate-limit bypass/collapse behind proxy, ReDoS, password leaks in audit logs, JWT in URL history | Set `trust proxy`, add `helmet`, escape regex inputs, redact sensitive keys in `auditLogger`, use OAuth code exchange | Should fix soon | Test regex metacharacters (`[(`) in admin search don't throw/hang |
| **F-21** | **Medium** | Scalability | Process-local `ipBlocker` & `rateLimiter` RAM stores; unconfigured `SystemSettings` rules (`bannedKeywords`, `maxLinkTTL`, `slugRegex`, `allowAnonymousLinks`); no `Link` TTL cleanup **[C/R]** | `ipBlocker.js`, `rateLimiter.js`, `SystemSettings.js` | Multi-instance scaling breaks rate limits/IP bans; admin settings policies silently ignored | Move firewall/ratelimit to Redis for >1 node; enforce `SystemSettings` rules on creation or remove dead UI toggles | Optional enhancement / Should fix | Test banned keyword auto-flagging & `slugRegex` enforcement |
| **F-22** | **Low** | Code Quality / Docs | `report.md`, `README.md`, `PROJECT_OVERVIEW.md` falsely claim Redis, Helmet, Gemini AI, Link TTL, hashed passwords, Watch Rooms; dead files (`LoginModern`, `Sidebar`, `LinkCard`, `PasswordPrompt`, `redirectRoutes`, `WatchRoom`, `scratch/`, `* 2.*`) **[C]** | `report.md`, `README.md`, `PROJECT_OVERVIEW.md`, `WatchRoom.js`, etc. | Severe credibility loss in technical interviews or audits | Rewrite/prune inaccurate docs (`report.md`), remove dead code, unused deps, and `* 2.*` duplicates | Should fix soon | CI lint rule + clean repo audit |

---

## 18. Genuine Engineering Strengths

Despite critical integration and security gaps, several parts of the codebase reflect real engineering substance:

1. **Atomic MongoDB Conditional Update for Click Quotas (`server/index.js:600-635`):** Replacing a classic read-modify-write `link.save()` race (which caused Mongoose `VersionError` 500 spikes documented in `evidence/concurrency_baseline.json`) with `Link.findOneAndUpdate({ _id: link._id, clicks: { $lt: limit } }, { $inc: { clicks: 1 } }, { new: true })` is the exact idiomatic MongoDB solution to prevent double-consumption under concurrency.
2. **Compound Index Design Backed by `explain('executionStats')` (`server/models/Link.js:171-172`, `AnalyticsEvent.js:21-22`, `server/scripts/db_index_benchmark.js`):** Profiling query plans against >10k links and >130k analytics events and codifying `{ ownerEmail: 1, createdAt: -1 }` and `{ link: 1, createdAt: -1 }` in Mongoose schemas shows real database performance awareness.
3. **Concurrent Singleton Initialization Pattern (`server/models/SystemSettings.js:107-122`):** `SystemSettings.getSettings()` explicitly catches MongoDB duplicate key error `err.code === 11000` on concurrent initialization and re-fetches the singleton document cleanly.
4. **Password Double-Hash Protection (`server/models/User.js:19-27`):** The Mongoose v9 async `pre('save')` hook checks `isModified('password')`, skips null OAuth passwords, and checks `$2a$`/`$2b$` prefixes before hashing to avoid double-hashing pre-hashed OTP registration payloads.
5. **URL Protocol & Heuristic Safety / Similarity Utilities (`server/index.js:264-275`, `server/scripts/urlSafety.js`, `server/utils/linkSimilarity.js`):** Strictly rejecting non-`http:`/`https:` protocols on creation, scoring phishing heuristics (punycode, private IPs, risky TLDs, keywords), and computing multi-signal URL/Jaccard similarity scores are well-structured self-contained modules.
6. **Automated Regression Tests & CI Pipeline (`server/tests/*.test.js`, `.github/workflows/backend-ci.yml`):** Writing targeted Supertest/Jest regression tests for concurrency, BOLA/IDOR, RBAC, OTP lockout, and Socket.IO room authorization — and backing claims with reproducible benchmark scripts (`concurrency_experiment.js`, `db_index_benchmark.js`) — puts the backend testing discipline above typical student projects.

---

## 19. Résumé Bullet Points

> **Rule:** Only make claims strictly supported by verified implementation in the current repository.

### Bullet 1 (Concurrency & Redirect Engine)
> **Engineered an atomic MongoDB conditional-update redirect engine (`findOneAndUpdate` with `$lt` quota guards and `$inc`) in Node.js/Express 5, eliminating read-modify-write double-consumption and Mongoose `VersionError` crashes on one-time and click-limited links.**
- **Technical Meaning:** Uses single-document atomic compare-and-increment in MongoDB to guarantee at most $N$ successful accesses under concurrent HTTP requests.
- **Supporting Files:** `server/index.js:567-635`, `server/tests/concurrency.test.js`, `server/tests/concurrency_experiment.js`.
- **Evidence:** Atomic query filter `{ _id: link._id, clicks: { $lt: limit } }`; `evidence/concurrency_baseline.json` vs `evidence/concurrency_patched.json` (historical).
- **Expected Interviewer Questions:** How does MongoDB's document lock guarantee atomicity here? What happens on a replica set with secondary reads? What happens if `AnalyticsEvent.create` fails after the increment?
- **Do NOT Exaggerate:** Do **not** claim distributed Redis locking, multi-document ACID transactions, or production-verified 3,679 req/s throughput (3,679 req/s was measured on localhost `autocannon` with rate limiters skipping `127.0.0.1`).

### Bullet 2 (Database Indexing & Query Profiling)
> **Diagnosed full collection scans (`COLLSCAN`) across link and click-telemetry queries using MongoDB `explain('executionStats')` and implemented compound Mongoose indexes (`{ownerEmail:1, createdAt:-1}`, `{link:1, createdAt:-1}`), cutting indexed query doc reads from 132,823 to 400 in local profiling.**
- **Technical Meaning:** Replaced unindexed sort/filter scans with covered B-tree index prefix range scans matching dashboard query predicates.
- **Supporting Files:** `server/models/Link.js:171-172`, `server/models/AnalyticsEvent.js:21-22`, `server/scripts/db_index_benchmark.js`, `server/routes/analyticsRoutes.js:21-29`.
- **Evidence:** Schema index declarations and `explain('executionStats')` script in `server/scripts/db_index_benchmark.js`; `evidence/database_index_analysis.json`.
- **Expected Interviewer Questions:** Why put `ownerEmail` before `createdAt` in the compound index? What is the write amplification trade-off of adding indexes to `AnalyticsEvent`? Why doesn't `Link.expiresAt` use a TTL index?
- **Do NOT Exaggerate:** Do **not** claim production latency SLAs or claim `Link.expiresAt` uses a MongoDB TTL index (`OTP` does, `Link` does not).

### Bullet 3 (Auth, RBAC & Automated Regression Suite)
> **Implemented JWT + Google OAuth 2.0 + 6-digit email OTP authentication with Bcrypt password hashing, link-ownership BOLA checks, and a 44-test Jest/Supertest + GitHub Actions CI suite.**
- **Technical Meaning:** Built multi-step OTP verification with attempt lockout on user registration/reset, `Bearer` JWT middleware, role guards on admin endpoints, and automated MongoDB-backed CI tests.
- **Supporting Files:** `server/routes/authRoutes.js`, `server/config/passport.js`, `server/models/User.js`, `server/models/OTP.js`, `server/tests/api_auth_security.test.js`, `server/tests/security.test.js`, `.github/workflows/backend-ci.yml`.
- **Evidence:** Code in `authRoutes.js` & `passport.js`; 44 test definitions in `server/tests/` + CI workflow YAML.
- **Expected Interviewer Questions:** How are passwords hashed vs link passwords? How do you invalidate a stolen JWT? Why did you separate `User` and `AdminUser` (if not fixed yet)?
- **Do NOT Exaggerate:** Do **not** claim link passwords are hashed server-side, do **not** claim Zero-Trust device binding is production-hardened (currently broken/bypassable before remediation), and do **not** claim 100% test coverage.

### Bullet 4 (Full-Stack Conditional Routing & Threat Heuristics)
> **Built a React 19 / Express 5 link-management platform supporting dynamic device/schedule/click-count routing, heuristic URL phishing scoring, Jaccard similarity suggestions, and admin moderation/audit workflows.**
- **Technical Meaning:** Evaluates visitor `User-Agent`, server clock, and click count on redirect, runs rule-based URL risk checks and URL/keyword Jaccard similarity on creation, and persists moderation reports and audit logs.
- **Supporting Files:** `server/index.js:482-525`, `server/scripts/urlSafety.js`, `server/utils/linkSimilarity.js`, `server/routes/moderationRoutes.js`, `src/components/links/CreateLinkForm.jsx`, `src/pages/Admin/Moderation.jsx`.
- **Evidence:** Implemented functions `chooseConditionalTarget`, `basicUrlSafetyCheck`, `scoreSimilarity`, `moderationRoutes.js`.
- **Expected Interviewer Questions:** Is the safety scanner ML-based or heuristic? How do you handle timezones in time-of-day routing? How do you prevent SSRF in webhooks?
- **Do NOT Exaggerate:** **Never** claim Gemini AI integration, Redis/BullMQ queues, Helmet, Geo-fencing, A/B Link Rotator, Biolinks, API Keys, or Watch Parties (`report.md` claims these falsely).

---

## 20. Interview Preparation Material

### 20.1 Project Introductions

- **30-Second Introduction:**
  > "VanishLink is a full-stack ephemeral URL-shortening and controlled link-sharing platform built with React 19, Express 5, MongoDB, and Socket.IO. Unlike standard shorteners, links support self-destruction via expiration timestamps, one-time consumption, or click quotas, plus conditional routing by device, schedule, and click count. My main backend focus was solving concurrency race conditions using atomic MongoDB `findOneAndUpdate` filters, profiling and optimizing dashboard queries with compound indexes, and building a Jest/Supertest regression suite with GitHub Actions CI."

- **60-Second Introduction:**
  > "Standard messaging apps leak shared links indefinitely, and basic shorteners route everyone to a static target without lifecycle controls. VanishLink solves this by wrapping destinations in policy-controlled short links: creators can set `expiresAt` timers, `scheduleStart` windows, strict `isOneTime` or `maxClicks` budgets, conditional redirects based on User-Agent or time-of-day, heuristic phishing scans, and moderation reporting. Under the hood, I replaced a vulnerable read-modify-write redirect pattern—which suffered Mongoose `VersionError` 500 crashes and quota bypasses under concurrent clicks—with atomic MongoDB `findOneAndUpdate({ _id, clicks: { $lt: limit } }, { $inc: { clicks: 1 } })`. I also used MongoDB `explain('executionStats')` to replace full collection scans on user link lists and analytics aggregations with compound indexes, and added JWT + OTP authentication, RBAC admin endpoints, and 44 automated backend tests."

- **2-Minute Technical Explanation:**
  > "VanishLink uses a decoupled React 19 SPA on Vite 7 communicating over REST (Axios) and WebSockets (Socket.IO) with a Node.js/Express 5 monolith backed by MongoDB via Mongoose 9.
  >
  > On link creation (`POST /api/links`), the backend validates `http:`/`https:` schemes, runs a local heuristic phishing check (`urlSafety.js`), ensures slug uniqueness, and persists nested `conditionalRedirect` and `webhookConfig` subdocuments in the `Link` collection. During creation, the frontend also queries `/api/links/similar`, which compares domain/path/platform IDs and title keyword Jaccard similarity against public non-removed links.
  >
  > When a visitor accesses `/r/:slug`, requests pass through in-memory IP blocking (`ipBlocker.js`), `express-rate-limit`, and `detectDirectAccessAttempt`. The redirect handler verifies `scheduleStart` and `expiresAt`, then enforces click budgets atomically using `Link.findOneAndUpdate({ _id, clicks: { $lt: limit } }, { $inc: { clicks: 1 } }, { new: true })`. Because MongoDB acquires a document-level write lock on that update, concurrent requests cannot read stale click counts or trigger Mongoose `VersionError` optimistic concurrency failures; excess concurrent callers get `null` and cleanly receive HTTP `410 Gone`. The handler then evaluates `chooseConditionalTarget`, inserts an `AnalyticsEvent` document, emits Socket.IO click telemetry, dispatches optional webhooks, and renders either a preview page or a cloaked iframe (with YouTube/Google Drive embed rewrites).
  >
  > On the data and security side, I diagnosed `COLLSCAN` bottlenecks on `Link.find({ ownerEmail })` and `AnalyticsEvent.find({ link, createdAt })` and added compound indexes `{ ownerEmail: 1, createdAt: -1 }` and `{ link: 1, createdAt: -1 }`. Authentication uses Bcrypt-hashed `User` passwords, 6-digit OTPs in a TTL-indexed `OTP` collection with 5-attempt lockout, 7-day JWTs, and Passport Google OAuth 2.0. Honest engineering tradeoffs currently in the codebase include in-memory rate-limiting/IP-blocking state (requiring Redis for horizontal scaling), missing server-side link password hashing, and unauthenticated/unfinished Zero-Trust invitation routes that are top of our P0 remediation backlog."

### 20.2 30 Project-Specific Interview Questions & Answers

1. **Q: How does VanishLink enforce one-time links (`isOneTime: true`) when 50 requests arrive simultaneously?**
   **A:** `GET /r/:slug` (`server/index.js:601-619`) executes `Link.findOneAndUpdate({ _id: link._id, clicks: { $lt: limit } }, { $inc: { clicks: 1 } }, { new: true })`. MongoDB's document write lock guarantees only `limit` (`1`) updates match `clicks < 1`; the other 49 return `null`, mark `status: 'expired'`, and return `410 Gone`.
2. **Q: Why did the original `link.clicks += 1; await link.save()` fail under concurrency?**
   **A:** Two reasons: (1) TOCTOU race—multiple handlers read `clicks: 0` before any wrote back, allowing extra accesses on multi-click links; (2) Mongoose optimistic concurrency (`__v` version key)—concurrent `save()` calls threw `VersionError` -> HTTP `500` crashes (up to 94% errors at `C=50` in `evidence/concurrency_baseline.json`).
3. **Q: Why can't single-process JavaScript `async/await` prevent that race condition without an atomic DB query?**
   **A:** Although Node's JS execution is single-threaded, every `await` yields control back to the event loop while awaiting MongoDB I/O. Request A pauses at `await Link.findOne(...)` and Request B enters and reads the same pre-increment state before Request A's `save()` commits.
4. **Q: What happens if a link's `expiresAt` passes, and how does expiration actually work in the database?**
   **A:** Contrary to `PROJECT_OVERVIEW.md`, `Link.js` does **not** have a MongoDB TTL index on `expiresAt` (only `OTP.js` does). Expiration is enforced lazily at read time (`if (link.expiresAt && now > link.expiresAt)`) in `GET /api/links/:slug` (`server/index.js:171`) and `GET /r/:slug` (`server/index.js:578`), which sets `status = 'expired'` and returns `410`.
5. **Q: Even if you added a TTL index on `Link.expiresAt`, would you remove the `now > link.expiresAt` check?**
   **A:** No. MongoDB's TTL background monitor runs roughly every 60 seconds and makes no second-level deletion guarantee. Application-level timestamp checks are still required for exact-millisecond enforcement; TTL indexes only reclaim storage asynchronously.
6. **Q: Explain the compound indexes on `Link` and `AnalyticsEvent` and why key order matters.**
   **A:** `Link` defines `{ ownerEmail: 1, createdAt: -1 }` (`Link.js:171`) to match `Link.find({ ownerEmail }).sort({ createdAt: -1 })` (`server/index.js:143`), eliminating an in-memory `SORT` stage because equality predicate `ownerEmail` narrows the B-tree to entries already ordered by `createdAt DESC`. `AnalyticsEvent` defines `{ link: 1, createdAt: -1 }` (`AnalyticsEvent.js:21`) matching `{ link: { $in: linkIds }, createdAt: { $gte: sevenDaysAgo } }` (`analyticsRoutes.js:26`).
7. **Q: How does `SystemSettings.getSettings()` handle concurrent first-time initialization?**
   **A:** `server/models/SystemSettings.js:107-122` uses a singleton string `_id: 'system_settings'`. If two requests both see `null` and call `create()`, the second catches MongoDB duplicate key error `err.code === 11000` and re-fetches `findById('system_settings')`.
8. **Q: How does `User` password hashing avoid double-hashing during OTP registration?**
   **A:** `authRoutes.js:60` hashes the password with `bcrypt.hash(password, 10)` before saving it inside `OTP.meta` (so plaintext passwords aren't stored in the `OTP` doc). When `User.create` runs on `/register/verify`, `User.js:24` checks `if (this.password.startsWith('$2a$') || this.password.startsWith('$2b$')) return;` inside the `pre('save')` hook.
9. **Q: How does OTP brute-force protection work in `authRoutes.js`, and does it have any remaining flaw?**
   **A:** `OTP.js` tracks `attempts` (default `0`). On wrong codes (`authRoutes.js:136-143, 354-361`), it increments `attempts`, deletes the OTP document, and returns `429` once `attempts >= 5`. **Flaw:** `attempts++` + `otpRecord.save()` is a non-atomic read-modify-write, so concurrent requests can exceed 5 attempts before lockout.
10. **Q: How does `chooseConditionalTarget` evaluate dynamic routing rules?**
    **A:** In `server/index.js:482-525`, if `conditionalRedirect.enabled` is true, it checks in precedence order: (1) `deviceRules` (`mobile`/`desktop`/`tablet`/`bot` via `getDeviceType`), (2) `dayTypeRules` (`weekdayUrl` vs `weekendUrl` using server local `now.getDay()`), (3) `timeOfDayRules` (supports midnight wraparound when `startHour > endHour`), and (4) `clickRules` (`minClicks <= clickCount <= maxClicks`). First match wins.
11. **Q: How does the link similarity engine (`linkSimilarity.js`) score candidate links?**
    **A:** `GET /api/links/similar` fetches up to 500 public non-removed links, filters out the requester's `ownerEmail` and users with `AdminUser.privacy.allowLinkSuggestions === false`, and scores (`>=3` threshold, top 5) using: `+3` same domain (stripped `www.`), `+4` exact path (or `+2` prefix + `+4` matching last slug >=4 chars), `+10` matching YouTube video ID or Twitter/X status ID, and `+3`/`+1` for Jaccard keyword overlap (`>=0.30` / `>=0.15`) on title + metaDescription.
12. **Q: How does `urlSafety.js` detect suspicious URLs, and how does it differ from `safetyScanner.js`?**
    **A:** `urlSafety.js` (`basicUrlSafetyCheck`) is the active scanner used in `POST /api/links` and `POST /api/security/scan-url`. It scores HTTP (`+15`), raw IP hosts (`+25`, `+10` if RFC1918/127), risky TLDs (`+20`), `xn--` punycode (`+25`), phishing keywords (`+10` each, capped at `40`), `@` symbol (`+20`), and length (`+10`/`+20`), auto-flagging at `score >= 70`. `safetyScanner.js` is a separate unused duplicate script with slightly different weights (`autoFlag` at `medium` >= 40).
13. **Q: How does `auditLogger.js` middleware capture admin actions without modifying every controller's return path?**
    **A:** `server/middleware/auditLogger.js:8-68` wraps `res.json` before calling `next()`. When the route responds with `2xx` and `req.user` exists, it resolves `target` (string or callback `(req, data)`) and inserts an `AuditLog` document asynchronously before forwarding to `originalJson(data)`, catching logging errors so audit failures don't break responses.
14. **Q: Why does `server/index.js` wrap target URLs in an `<iframe>` instead of sending HTTP `302`?**
    **A:** To implement URL cloaking (keeping the short link URL in the browser address bar) while rewriting known frame-blocking URLs like `youtube.com/watch`, `youtu.be`, and `drive.google.com/.../view` into embed/preview URLs (`server/index.js:721-738`). Tradeoff: sites sending `X-Frame-Options: DENY` or `frame-ancestors 'none'` fail to render inside the iframe (which `/secure-view/:token` attempts to mitigate with a 2-second fallback bar).
15. **Q: How are Socket.IO private user rooms authenticated on the backend?**
    **A:** In `server/index.js:857-878`, `join-user-room` verifies the supplied JWT using `jwt.verify(token, JWT_SECRET)` and joins `user:${targetUserId}` only if `decoded.sub === targetUserId || decoded.role === 'admin'`; otherwise it emits `auth_error`.
16. **Q: Why does `SocketContext.jsx` currently fail to connect to the backend?**
    **A:** Two defects: (1) `SocketProvider` is never wrapped in `src/App.jsx`, so `useSocket()` returns `undefined`; (2) `SocketContext.jsx:13` calls `io(import.meta.env.VITE_API_URL)`, which includes `/api`, making Socket.IO connect to namespace `/api` instead of `/` (unlike `adminSocket.js` which strips `/api`).
17. **Q: How are link passwords currently implemented, and what is wrong with that design?**
    **A:** Currently `Link.password` is stored in plaintext, returned in `GET /api/links/:slug`, checked in browser JS (`RedirectHandler.jsx:92`), and unchecked on `GET /r/:slug`. Fix: hash with `bcrypt`, withhold `password` and `targetUrl` from `GET /api/links/:slug`, verify via `POST /api/links/:slug/unlock` on the server, and require an unlock token on `/r/:slug`.
18. **Q: Why does `AdminDashboard` / `UserControls` fail to actually ban a logged-in user?**
    **A:** `adminUserRoutes.js` updates `AdminUser` (`adminusers` collection), whereas `authRoutes.js` authenticates against `User` (`users` collection), and `User.js` doesn't even have a `status` field.
19. **Q: What causes `GET /api/zero-trust/access/:token` (`InvitationGate.jsx`) to fail with 500?**
    **A:** `server/controllers/zeroTrustController.js:116` only extracts `{ link, invitation }` from `req.zeroTrust`, then line `140` constructs `/secure-view/${token}` using an undeclared `token` identifier -> `ReferenceError: token is not defined` (after already decrementing/incrementing `clicks`).
20. **Q: Why do `adminAuditRoutes.js` target and admin search filters not work in `AuditLogs.jsx`?**
    **A:** `server/index.js:95` mounts `adminRoutes` at `/api/admin` *before* line `106` mounts `adminAuditRoutes` at `/api/admin/audit-logs`. Because `adminRoutes.js:110` already defines `router.get('/audit-logs', ...)`, Express matches `adminRoutes` first and never reaches `adminAuditRoutes.js`.
21. **Q: How does `ipBlocker` work, and why didn't it block `autocannon` during local benchmarks?**
    **A:** `server/middleware/ipBlocker.js` maintains an in-memory `blockedIPs` `Set` and `suspiciousIPs` `Map` (`count` per 60s window). Lines `57-63` explicitly whitelist `127.0.0.1`, `::1`, and `::ffff:127.0.0.1`, and `rateLimiter.js` also sets `skip: isLocalhost`—so localhost benchmarks bypassed both protections.
22. **Q: Why are `POST /api/links` and `GET /api/analytics` vulnerable to `ownerEmail` / `createdBy` inconsistency?**
    **A:** `POST /api/links` (`server/index.js:319`) reads `ownerEmail: ownerEmail || null` from `req.body` instead of `req.user.email`, and never sets `createdBy: req.user.sub`. Consequently, users can forge `ownerEmail`, `user_new_click` socket rooms (`if (link.createdBy)`) never fire, and `migrateLinks.js` had to be written as a manual script to backfill `createdBy`.
23. **Q: How does `CreateLinkForm` avoid spamming `/api/links/similar` on every keystroke?**
    **A:** Uses a `600ms` `setTimeout` debounce inside `useEffect` (`CreateLinkForm.jsx:142-164`) with cleanup `clearTimeout(timeout)` and ignores empty or non-`http` strings.
24. **Q: How does `QRPopup.jsx` export a PNG without a backend image service?**
    **A:** `react-qr-code` renders an inline `<svg>`, which `handleDownload` serializes via `XMLSerializer`, base64-encodes into a `data:image/svg+xml;base64,...` `Image`, draws onto a `512x512` HTML5 `<canvas>` with white background, and triggers download via `canvas.toDataURL('image/png')`.
25. **Q: How does Google OAuth distinguish login vs registration and admin vs user?**
    **A:** `authRoutes.js:464,483` initiates `passport.authenticate('google', { state: 'login' | 'register' })`. `config/passport.js:30-61` reads `req.query.state` in the callback: `'login'` rejects nonexistent users (`no_account`) and admins (`use_admin_login`); `'register'` rejects existing emails (`account_exists`) and forces `role: 'user'`.
26. **Q: How does `detectDirectAccessAttempt` protect Zero-Trust links?**
    **A:** Mounted on `GET /api/links/:slug` and `GET /r/:slug` (`server/index.js:152,567`), `leakDetector.js` checks `if (link.isRecipientBound)`, records an `unauthorized_access` `SecurityEvent` (`confidenceOfLeak: 20`), and immediately returns `403`.
27. **Q: What happens in `Moderation.jsx` when an admin approves a report with `BLOCKED`?**
    **A:** `moderationRoutes.js:192` sets `report.linkId.status = 'blocked'` and saves `Link`, and logs `APPROVE_REPORT` in `AuditLog`. However, due to a bug in `server/index.js`, `/r/:slug` never checks `link.status === 'blocked'`, so the blocked link still redirects until patched.
28. **Q: Why does `SystemSettings.jsx` claim changes apply "immediately" without restarting Express?**
    **A:** `PATCH /api/admin/settings` (`adminRoutes.js:225`) invokes `global.reloadSettings()`, which iterates over callbacks registered by `rateLimiter.js` and `ipBlocker.js` to refresh module-level `generalMax`, `authMax`, `linkCreationMax`, `SUSPICIOUS_THRESHOLD`, and `BLOCK_DURATION` variables from MongoDB (on a single instance).
29. **Q: Why does `redirectRoutes.js` exist in `server/routes/` if `/r/:slug` is in `server/index.js`?**
    **A:** `redirectRoutes.js` is legacy dead code (referencing an older field name `link.clickCount` and using non-atomic `save()` + `res.redirect`), superseded by the inline `app.get('/r/:slug', ...)` handler in `server/index.js`.
30. **Q: What happens to `AnalyticsEvent` and `Link` volume over time in MongoDB?**
    **A:** Every `/r/:slug` request creates a new `AnalyticsEvent` document (and expired `Link`s are never purged). Without TTL indexes or archival/aggregation rollups, `analyticsevents` grows monotonically, degrading global `AdminDashboard` aggregations (`distinct('ip')`) over time.

### 20.3 15 Difficult Counter-Questions (Interviewer Deep-Dive Probes)

1. **Counter-Question:** *"Your README and `PROJECT_OVERVIEW.md` say link passwords are hashed server-side and never stored in plaintext. Show me where in `Link.js` or `server/index.js` you hash `link.password`."*
   - **Honest Answer:** They aren't hashed yet — that documentation is out of sync with code (`Link.js:108`, `server/index.js:218,311`, `RedirectHandler.jsx:92`). Currently it's stored plaintext and verified client-side, which I identified as Critical Finding `F-04` and plan to fix via `bcrypt` + server-side `/unlock` endpoint.
2. **Counter-Question:** *"If someone knows a link's slug and hits `GET /r/:slug` directly with `curl`, bypassing your React app, doesn't your password protection fail completely?"*
   - **Honest Answer:** Yes, in the current code `GET /r/:slug` does not verify `link.password` at all, and `GET /api/links/:slug` returns the password and `targetUrl` in JSON. Server-side verification in `/r/:slug` is mandatory.
3. **Counter-Question:** *"Your `PROJECT_OVERVIEW.md` explains using a MongoDB TTL index on `Link.expiresAt` so expired links auto-delete with zero CPU. Where is that TTL index in `Link.js`?"*
   - **Honest Answer:** `Link.js` only indexes `{ ownerEmail: 1, createdAt: -1 }` and `{ visibility: 1, createdAt: -1 }`; only `OTP.js:15` has a TTL index. Link expiration is currently checked lazily at read time, so expired `Link` records remain in MongoDB until explicitly deleted.
4. **Counter-Question:** *"In `GET /r/:slug`, you call `Link.findOne` first and then `Link.findOneAndUpdate`. What if `expiresAt` is reached between those two queries, or a moderator blocks the link right before?"*
   - **Honest Answer:** Between line `569` and line `601`, there is a micro-TOCTOU window on `expiresAt`, and `status: 'blocked'` isn't checked at all. Folding `status: 'active'` and `$or: [{ expiresAt: null }, { expiresAt: { $gt: now } }]` directly into the `findOneAndUpdate` filter eliminates that race in a single round-trip.
5. **Counter-Question:** *"If `AnalyticsEvent.create()` succeeds or fails after `findOneAndUpdate`, or the user's connection drops before HTML returns, your click counter was already incremented. How would you make one-time link delivery resilient?"*
   - **Honest Answer:** Incrementing before `res.send` guarantees at-most-once semantics (fail-closed so secrets never leak twice), which is usually preferred over at-least-once for burn-after-reading secrets; moving `AnalyticsEvent.create` off the synchronous critical path reduces failure surface before response flush.
6. **Counter-Question:** *"Look at `server/index.js:548`: what happens to your entire Express server if a user enters `http://127.0.0.1:9999/dead` as a webhook URL?"*
   - **Honest Answer:** `http.request` has no `'error'` event listener, so an `ECONNREFUSED` emits an unhandled `'error'` event and crashes the Node.js process (`F-07`), and without private-IP filtering it also creates an SSRF vector. Adding DNS/CIDR validation, `req.on('error')`, and timeouts resolves both.
7. **Counter-Question:** *"Why are you running `analyticsRoutes` (`GET /api/analytics`) and `adminRoutes` (`GET /api/admin/overview`) aggregations directly over raw `AnalyticsEvent` rows on every page load? What breaks at 10 million clicks?"*
   - **Honest Answer:** `distinct('ip')` hits MongoDB's 16MB BSON limit and `AnalyticsEvent` lacks a `{ createdAt: 1 }` index, causing full scans. At scale, we should maintain daily pre-aggregated rollups (or HyperLogLog/Redis/ClickHouse) and TTL-archive raw events.
8. **Counter-Question:** *"How do you explain having BOTH `User` and `AdminUser` collections, and `adminUserRoutes.js` banning users in `AdminUser` while login checks `User`?"*
   - **Honest Answer:** That's a legacy split-brain from incremental feature development (`AdminUser` came from an early admin/settings prototype, `User` was added later for auth). In `User.js` there is no `status` field, so bans in `/admin/users` don't propagate to login — unifying them into `User` is a top P1 priority.
9. **Counter-Question:** *"If you deploy two replicas behind AWS ALB or Render, what happens to your `ipBlocker`, `rateLimiter`, and `Socket.IO` rooms?"*
   - **Honest Answer:** They all fail to synchronize across nodes because `blockedIPs`, `express-rate-limit`'s default store, and Socket.IO's adapter live in process-local RAM. Plus `trust proxy` isn't set, so `req.ip` would resolve to the load balancer IP. Production horizontal scaling requires `trust proxy`, `rate-limit-redis`, Redis IP sets, and `@socket.io/redis-adapter`.
10. **Counter-Question:** *"Your `Zero-Trust` architecture claims device-bound leak prevention. How hard is it for an attacker with the invitation URL to bypass `fingerprintService.js`?"*
    - **Honest Answer:** Very easy right now: `InvitationGate.jsx` doesn't send `x-device-fingerprint`, so the hash is just `SHA256('no-client-fp|' + User-Agent)`. Worse, `/api/links/:linkId/invitations` lacks auth, `/api/invitations/:token/verify` still accepts `'123456'`, and `/api/zero-trust/access/:token` crashes with `token is not defined`. Fixing auth, removing the fallback router, fixing `token`, and binding to a signed `HttpOnly` device cookie/WebAuthn key are required before claiming Zero-Trust.
11. **Counter-Question:** *"Your `report.md` talks about Redis, Helmet, Gemini AI, Biolinks, Geo-fencing, and 16 Mongoose models. Why aren't those in your repo?"*
    - **Honest Answer:** `report.md` was generated/inflated as an aspirational design doc that drifted far from the actual 12-model codebase; those features are not implemented, and I would remove `report.md` or replace it strictly with verified architecture documentation.
12. **Counter-Question:** *"In `authRoutes.js:49`, what happens if a DevOps engineer deploys your backend and forgets to set `ADMIN_SECURITY_KEY` in `.env`?"*
    - **Honest Answer:** `adminSecurityKey !== process.env.ADMIN_SECURITY_KEY` compares `undefined !== undefined` (`false`), allowing anyone to register as `role: 'admin'` by omitting `adminSecurityKey` from JSON. Startup validation must throw if `ADMIN_SECURITY_KEY` or `JWT_SECRET` is empty.
13. **Counter-Question:** *"Your `GET /r/:slug` serves an `<iframe>` HTML template directly from Express. What happens if `link.title` contains `</title><script>alert(document.cookie)</script>`?"*
    - **Honest Answer:** Stored XSS fires on the VanishLink origin because `title`, `cloakUrl`, and `finalTarget` are interpolated unescaped into template strings (`server/index.js:747-755`), and `PUT /api/links/:id` fails to check `http:`/`https:` protocols. Escaping HTML entities, enforcing protocol validation on `PUT`, and setting strict CSP headers are required.
14. **Counter-Question:** *"In `socketio.test.js`, your `user_new_click` test passes, yet why doesn't `user_new_click` ever fire for links created through your app UI?"*
    - **Honest Answer:** The test manually sets `createdBy: targetUserId` in `Link.create()`, whereas `POST /api/links` (`server/index.js:303-342`) never sets `createdBy`, AND `SocketProvider` isn't wrapped in `App.jsx` and connects to `/api`. That's a classic gap between unit-test setup and real app wiring.
15. **Counter-Question:** *"In your `autocannon` benchmark, you achieved 3,679 req/s on `/r/benchmark-link`. Why isn't that a valid production capacity claim?"*
    - **Honest Answer:** It ran on localhost loopback on an Apple M4 sharing CPU with standalone MongoDB, had zero TLS/WAN latency, bypassed `ipBlocker` and `redirectLimiter` (`skip: isLocalhost`), hit one unlimited link with no preview/rules/webhooks, and didn't model replica-set write concerns.

### 20.4 Five Genuine Engineering Challenges / Design Trade-Offs (Supported by Code)

1. **Atomic Click-Limit Enforcement vs. Optimistic Locking Crashes (`server/index.js:600-635`):**
   - Using Mongoose's built-in optimistic concurrency (`__v` + `.save()`) protects against silent overwrites but fails catastrophically under simultaneous burst load (`VersionError` -> HTTP 500s). Switching to conditional atomic `findOneAndUpdate({ clicks: { $lt: limit } }, { $inc: { clicks: 1 } })` pushes concurrency coordination into MongoDB's single-document write lock, trading higher MongoDB write-lock contention on hot links for strict quota guarantees and zero 500 errors.
2. **Iframe Cloaking vs. `X-Frame-Options` Compatibility (`server/index.js:720-828`):**
   - Returning a `200` HTML wrapper with `<iframe src="...">` masks destination URLs in the browser bar and enables consistent analytics capture, unlike a raw `302` redirect. However, modern sites with `X-Frame-Options: SAMEORIGIN/DENY` or `CSP frame-ancestors` refuse to load in iframes, forcing brittle platform-specific URL rewrites (YouTube/Google Drive) and fallback links (`/secure-view/:token`) while exposing the backend origin to HTML injection if template fields aren't escaped.
3. **Eager In-Memory Firewall & Rate Limiting vs. Horizontal Scalability (`ipBlocker.js`, `rateLimiter.js`):**
   - Keeping `blockedIPs` (`Set`) and `suspiciousIPs` (`Map`) in Node.js heap memory avoids an extra network hop on every incoming HTTP request and allows instant rejection before hitting MongoDB, and `global.reloadSettings()` lets admins adjust thresholds live from `SystemSettings`. The trade-off is process-local state: restarts clear active bans, and multi-instance deployments lose global enforcement until migrated to Redis.
4. **Embedded Analytics vs. Normalized `AnalyticsEvent` Collection (`Link.js`, `AnalyticsEvent.js`, `analyticsRoutes.js`):**
   - Storing an atomic `clicks` counter directly on `Link` enables O(1) atomic quota enforcement (`$lt` + `$inc`) and fast dashboard summary counts, while logging per-click metadata (`ip`, `userAgent`, `deviceType`, `country`) into a separate `AnalyticsEvent` collection avoids blowing MongoDB's 16MB BSON document limit. The trade-off is maintaining two writes per redirect and needing compound indexes (`{ link: 1, createdAt: -1 }`) to avoid slow joins/scans.
5. **Single-Backend Security vs. Frontend Preview UX (`RedirectHandler.jsx` vs `server/index.js`):**
   - Implementing password prompts and safety previews as React states in `RedirectHandler.jsx` provides smooth SPA UI feedback, while `/r/:slug` acts as the backend redirector. Splitting enforcement across client and server created security and UX bugs (client-side plaintext password checks, double-previews, and premature click consumption on one-time links). All security gates (password verification, blocked checks, expiry, atomic consumption) must live authoritatively on the server.

---

## 21. Detailed Project Ratings

| Dimension | Score (/10) | Evidence-Backed Justification |
| :--- | :---: | :--- |
| **Functionality** | **4.5 / 10** | Core link creation, atomic click limits, expiry/schedule checks, and conditional redirects exist, but Zero-Trust access crashes (`500`), preview burns 1-time links, link passwords bypassable, admin bans & link blocks don't take effect, and several settings/socket UI flows fail. |
| **Backend Engineering** | **5.0 / 10** | Good atomic `findOneAndUpdate`, clean schema indexing, and structured route/service folders, weighed down by 891-line `server/index.js`, missing global error middleware, crash-prone `sendWebhook`, shadowed `adminAuditRoutes`, and split `User`/`AdminUser` models. |
| **Frontend Engineering** | **5.0 / 10** | Clean React 19 / Tailwind v4 UI components (`MyLinks`, `Browse`, `CreateLinkForm`, `ClickChart`), marred by unmounted/misconfigured `SocketContext`, 404 `/settings/notifications` calls, schema mismatches (`Security.jsx`, `Moderation.jsx`, `AuditLogs.jsx`), dead files, JSX `\n`/`\"` typos, and ~1 MB unsplit bundle. |
| **Database Design** | **5.5 / 10** | Good compound indexes on `Link`/`AnalyticsEvent` and `OTP` TTL index, plus `SystemSettings` singleton race guard; hurt by dual `User`/`AdminUser` schemas, no cascade deletes (orphans), missing `Link` TTL index, missing `User.status`, and plaintext `Link.password`. |
| **Concurrency & Correctness** | **6.0 / 10** | Strong atomic `$lt` + `$inc` design in `/r/:slug` and `SystemSettings.getSettings()` `11000` guard; weakened by non-atomic OTP `attempts++`, slug check-then-insert races, preview double-consumption, and process-local RAM rate limiting. |
| **Security** | **2.0 / 10** | Critical exploitable flaws: unauthenticated `/api/settings` data dump/wipe, unauthenticated `/api/links/:linkId/invitations`, hardcoded `'123456'` OTP backdoor, plaintext client-checked link passwords, unblocked `/r/:slug`, webhook SSRF + crash, stored HTML XSS, and 63 `npm audit` vulnerabilities across root + server. |
| **Real-Time Communication** | **3.0 / 10** | `join-user-room` JWT auth and `adminSocket` (`UserControls`) work conceptually, but `SocketProvider` is unmounted + hits `/api` namespace, `createdBy` is never populated, and `admin_new_click` / `admin:user-*` leak globally to unauthenticated clients. |
| **Code Quality** | **4.5 / 10** | Readable modular files in parts, but heavy duplication (two `EditLinkForm`s, two safety scanners, two leak engines, 19 `* 2.*` conflict files), dead code (`WatchRoom`, `redirectRoutes`, `LoginModern`, `Sidebar`), unused packages, and misleading logs/comments. |
| **Testing** | **4.0 / 10** | 44 well-written backend Jest/Supertest tests + `concurrency_experiment.js` + GitHub Actions CI are strong for a student project, yet huge critical surfaces (Zero-Trust, settings, moderation, webhooks, frontend, E2E) have 0% coverage and local execution is currently **BLOCKED**. |
| **Performance & Scalability** | **5.0 / 10** | Compound indexes and atomic increments scale well on a single MongoDB node, but synchronous analytics/similarity/rescan loops, unindexed `distinct('ip')`, and process-local RAM state prevent horizontal scaling. |
| **Documentation** | **2.5 / 10** | `docs/BACKEND_ENGINEERING_VALIDATION.md` is well-structured, but `report.md`, `README.md`, `PROJECT_OVERVIEW.md`, and `MODERATION_SYSTEM.md` make major false/hallucinated claims (Redis, Helmet, Gemini AI, 16 models, Link TTL, hashed passwords, Watch Rooms) that damage credibility. |
| **Deployment Readiness** | **2.0 / 10** | Blocked by iCloud `dataless` workspace corruption, hardcoded fallback secrets, missing `trust proxy` / `helmet` / graceful shutdown / DB health check, missing backend deployment manifests, and critical P0 vulnerabilities. |
| **Interview Value** | **6.5 / 10** | Excellent concrete talking points around TOCTOU/MongoDB `findOneAndUpdate`, `explain()` index optimization, and RBAC/OAuth/Socket.IO — **provided** the candidate fixes P0 bugs and strips false `report.md` claims before interviewing. |
| **Overall Project Quality** | **4.0 / 10** | Ambitious feature scope with genuine backend engineering highlights buried under critical unauthenticated routes, broken cross-module wiring, and bloated/inaccurate documentation. |

### Separate Role-Based Ratings
- **Student Portfolio Quality:** **6.0 / 10** (Above-average breadth, polished React UI, real atomic concurrency & `explain()` benchmarking; needs cleanup of dead/duplicate files, broken flows, and inaccurate docs).
- **SDE Backend / Full-Stack Interview Value:** **6.5 / 10** (Strong core story on concurrency + indexing + automated CI tests if presented honestly; huge red flag if an interviewer inspects `/api/settings`, `Link.password`, or `report.md` as-is).
- **Production Readiness:** **1.5 / 10** (**Not deployable** without fixing Critical auth bypasses, XSS/SSRF crashes, split-brain auth, and operational gaps).

---

## 22. Prioritized Remediation Roadmap

### Phase 0 — Immediate Environment & Security Blockers (Must Fix First)
1. **Unblock Workspace:** Move repository off iCloud-synced `Desktop` (e.g., `~/Projects/VanishLink`), delete all 19 `* 2.*` duplicate files and `.github/workflows 2`, start local `mongod`, and run clean `npm ci` in both root and `server/` so `lint`, `build`, and `npm test` execute cleanly.
2. **Lock Down Unauthenticated Routes:** Add `authenticate` + `req.user.email` enforcement to `server/routes/settingsRoutes.js` and `authenticate` + owner check to `server/routes/invitationRoutes.js`. Remove legacy `server/routes/invitations.js` (`'123456'` backdoor).
3. **Fix Critical Redirect & Auth Holes:**
   - Enforce `link.status === 'blocked'` and `link.moderationStatus === 'removed'` in both `GET /api/links/:slug` and `GET /r/:slug` (inside the `findOneAndUpdate` filter alongside `expiresAt` & `scheduleStart`).
   - Hash `Link.password` with `bcrypt`, stop returning `password` and locked `targetUrl` from `GET /api/links/:slug`, and enforce server-side `/api/links/:slug/unlock` tokens in `/r/:slug`.
   - Fix `sendWebhook` SSRF (block private/loopback/metadata IPs), attach `req.on('error')` + timeout, send `x-vanishlink-secret`, and honor `triggers`.
   - Enforce `http:`/`https:` validation on `PUT /api/links/:id` and HTML-escape template variables in `/r/:slug` and `/secure-view/:token`.
   - Enforce `ownerEmail: req.user.email` and `createdBy: req.user.sub` on `POST /api/links`.
   - Require non-empty `JWT_SECRET` & `ADMIN_SECURITY_KEY` at startup; unify fallback secrets; disable mock OAuth unless explicitly opted in (`ALLOW_MOCK_OAUTH=true`).

### Phase 1 — High-Priority Functional & Integrity Fixes
4. **Fix Zero-Trust Flow:** Fix `const { token } = req.params` in `zeroTrustController.accessLink`, fix `fingerprintHash` -> `fingerprint` in `riskScoringService.js`, add 5-attempt OTP lockout, enforce `invitation.expiresAt` and `leakAction === 'destroy'`, and replace spoofable UA/query fingerprint checks with signed `HttpOnly` device cookies.
5. **Unify `User` & `AdminUser`:** Migrate `AdminUser` fields (`status: 'active'|'banned'`, preferences, role) onto `User`, update `adminUserRoutes.js` and `settingsRoutes.js` to query `User`, and enforce `user.status !== 'banned'` in `login` and `authenticate`.
6. **Fix Frontend / Backend Contract Bugs:**
   - Mount `SocketProvider` in `App.jsx`, fix socket URL to strip `/api`, authenticate Socket.IO handshake (`io.use`), and scope `admin_new_click` / `admin:user-*` to an `admin` room.
   - Fix `RedirectHandler.jsx` 404/403 handling and preview `?confirm=1` flow + `\${...}` escapes in `server/index.js:708` and `AIInsightsCard.jsx:107`.
   - Add `PUT /api/settings/notifications`, align `Security.jsx` blocked-IP objects, fix `Moderation.jsx` (`targetUrl` instead of `originalUrl`), remove shadowed `adminRoutes.js:110` so `adminAuditRoutes.js` handles search/admin filters (escaping RegExp), align `AuditLogs.jsx` enum options, and fix `EditLinkForm.jsx` UTC `expiresAt` slicing & JSX typos in `UserControls.jsx` / `LinkManagement.jsx`.

### Phase 2 — Concurrency, DB, CI & Dependency Hardening
7. **Eliminate Remaining Races & Orphans:** Make OTP `attempts` atomic (`$inc`), catch `11000` -> `409` on slug/user creation, fix `DELETE /api/auth/delete-account` (`createdBy`/`link`) and cascade-delete children on link deletion, and optionally add a MongoDB TTL index on `Link` / `AnalyticsEvent` if retention policies are intended.
8. **Infrastructure & CI:** Add `helmet`, `app.set('trust proxy', 1)`, DB-checked `/api/health`, `SIGTERM`/`SIGINT` graceful shutdown, remove OTP stdout logging, run `npm audit fix` / upgrade vulnerable packages, remove unused deps (`geoip-lite`, `ua-parser-js`, `react-youtube`, etc.), and add frontend `lint` + `build` + new backend Zero-Trust/Settings/Moderation tests to GitHub Actions CI.

### Phase 3 — Scale & Documentation Alignment
9. **Clean Up Documentation & Dead Code:** Delete `report.md` hallucinations, update `README.md`/`PROJECT_OVERVIEW.md`/`PROJECT_DESCRIPTION.md` to match verified code only, and delete dead files (`WatchRoom.js`, `redirectRoutes.js`, `LoginModern.jsx`, `Sidebar.jsx`, `LinkCard.jsx`, `PasswordPrompt.jsx`, duplicate `EditLinkForm` in `CreateLinkForm.jsx`, `scratch/`).
10. **Horizontal Scaling (When Needed):** Migrate `ipBlocker`, `rateLimiter`, and Socket.IO adapter to Redis, offload webhooks to a background queue, and optimize `GET /api/admin/overview` aggregations.

---

## 23. Unverified Areas and Limitations

The following could **not** be executed or verified dynamically during this audit:
1. **Frontend Lint & Production Build (`npm run lint`, `npm run build`):** **BLOCKED** — timed out after 8 seconds due to 20,434 iCloud `dataless` files in `node_modules/`.
2. **Backend Automated Test Suite (`cd server && npm test`):** **BLOCKED** — timed out after 8 seconds due to 10,504 iCloud `dataless` files in `server/node_modules/` and stopped local `mongodb-community@8.0` (`error 62`).
3. **Live Express Server Startup & Live HTTP/Socket.IO Probing (`node server/index.js`):** **BLOCKED** — timed out after 5 seconds loading `server/node_modules/` (`dataless`).
4. **Live Concurrency & `autocannon` Benchmarking:** **NOT RUN** — blocked by the same filesystem/database environment blockers; `evidence/*.json` files were audited statically as historical artifacts only.
5. **External Integrations (MongoDB Atlas Cluster, Gmail SMTP Transport, Google OAuth Consent Flow):** **NOT RUN** — external network services were not probed or mutated.

---

## 24. Final Verdict

### **VERDICT: FAIL**

**Evidence-Based Rationale:**
1. **Operational Health ("Is everything working properly?"):** **No.** In the current workspace, neither the frontend build/linter nor the backend server/test suite can start or complete due to 31,029 iCloud-evicted `dataless` files in `node_modules` / `server/node_modules` and a stopped local MongoDB daemon (`error 62`).
2. **Functional & Security Gates:** Even if hydrated and connected to MongoDB, the current revision `6bbc157` fails production and engineering-integrity checks due to **5 Critical** and **9 High** confirmed defects:
   - Complete lack of authentication on `/api/settings/*` (arbitrary data export & deletion) and `/api/links/:linkId/invitations/*` (secret token exfiltration & minting).
   - Hardcoded OTP `'123456'` backdoor in mounted `/api/invitations/:token/verify`.
   - Broken Zero-Trust `/api/zero-trust/access/:token` crashing with `500 ReferenceError: token is not defined`.
   - Plaintext client-side-only link passwords bypassed by `/r/:slug`, admin-blocked links still redirecting on `/r/:slug`, split-brain `User`/`AdminUser` bans failing to block logins, SSRF + process-crashing `sendWebhook`, stored HTML XSS, and unmounted/misconfigured Socket.IO user telemetry.
3. **Documentation Honesty:** Existing documentation (`report.md`, `README.md`, `PROJECT_OVERVIEW.md`) asserts major security and architectural features (server-side link password hashing, Link TTL auto-purge, banned-keyword auto-blocking, Redis, Helmet, Gemini AI, Watch Parties) that are absent or broken in code.

**Path to PASS / CONDITIONAL PASS:** Relocate the workspace out of iCloud Desktop, resolve the **Phase 0 & Phase 1** defects in Section 22, pass `npm run lint`, `npm run build`, and an expanded `npm test` suite covering Zero-Trust/Settings/Moderation/Webhooks, and align project documentation strictly with implemented behavior.
