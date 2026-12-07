# VanishLink

VanishLink is a single-node MERN ephemeral URL-shortening and controlled link-sharing platform with atomic click-limit enforcement, password-protected links, dynamic redirection routing, heuristic URL safety scanning, Zero-Trust recipient-bound invitations, abuse moderation, real-time analytics, and an Admin Console.

---

## Key Feature Highlights

### 1. Ephemeral & Controlled Link Management
- **Self-Destruction**: Links expire automatically after a configured timestamp (`expiresAt`) or click quota (`maxClicks`).
- **One-Time Links**: Enforces atomic single-use redirect consumption under concurrency via MongoDB `findOneAndUpdate`.
- **Scheduled Access**: Delays link activation until a future `scheduleStart` timestamp.
- **Password Protection**: Hashes link passwords with `bcrypt`, hides protected destinations from public metadata (`hasPassword: true`), verifies unlocks on the backend (`POST /api/links/:slug/unlock`), and enforces short-lived signed `HttpOnly` unlock cookies/tokens on redirects.
- **Safe Preview Mode**: Optionally renders an escaped, CSP-protected security preview page before consuming click quota (`?confirm=1`).
- **Visibility Controls**: Supports `public` (community browseable) and `private` (owner-only) links.

### 2. Zero-Trust Recipient-Bound Sharing
- **Invitation Management**: Authenticated link owners can issue, inspect, freeze, or revoke recipient invitations (`/api/links/:linkId/invitations`).
- **Multi-Factor Recipient Gate**: Supports HMAC-hashed email OTPs (with 5-attempt lockout) and/or bcrypt-verified link passwords (`/api/zero-trust/*`).
- **Device Binding & Single-Use Viewer**: Binds a verified device using an `HttpOnly` HMAC-signed device cookie plus client fingerprint, records leak risk heuristics (`SecurityEvent`), and issues 60-second single-use viewing tickets for `/secure-view/:token`.

### 3. Dynamic Redirection Engine
Routes visitors to alternative HTTP/HTTPS destinations based on:
- **Device Type**: Mobile, tablet, desktop, or crawler bot.
- **Time of Day**: Configured 24-hour time windows.
- **Day Type**: Weekday vs. weekend URLs.
- **Click Range**: Progressive redirect rules by click count.

### 4. Security, Moderation, Notifications & Webhooks
- **Heuristic URL Scanner & Banned Keywords**: Evaluates target URLs for suspicious patterns (`/api/security/scan-url`) and admin-configured banned keywords (`SystemSettings`), plus `autoModeration` escalation.
- **Moderation Portal**: Authenticated users can report links (`/api/moderation/report`); admins can approve, block (`status: 'blocked'`), or cascade-delete reported links.
- **Hardened Webhooks**: Validates HTTP/HTTPS targets against SSRF (blocks loopback/private/link-local IPs, `.local`/`.internal`, and private DNS resolution), blocks `3xx` redirects, signs payloads with HMAC-SHA256 (`X-VanishLink-Signature`), enforces `3000ms` timeouts, and caps retries.
- **Transactional & Alert Emails**: Supports Gmail SMTP OTP delivery (`EMAIL_USER` / `EMAIL_PASS`) plus optional user-configured email alerts for link destruction (`emailOnDestruction`), Zero-Trust suspicious activity (`suspiciousActivity`), and failed login attempts (`notifyFailedAttempt`), falling back cleanly in local/non-production environments when SMTP is unconfigured.

### 5. Real-Time Analytics & Admin Console
- **Socket.IO Live Telemetry**: Handshake-authenticated WebSocket connections scoped to `user:<id>` and `admin` rooms, with live disconnection on user ban/demotion.
- **Analytics Aggregation**: Unified lifecycle-accurate active-link counts (status, moderation, schedule window, expiration, remaining quota, and non-frozen Zero-Trust availability) plus MongoDB `$facet` click timelines, device share, and geo breakdown (`/api/analytics`).
- **Admin Governance**: Link moderation/rescan, unified user RBAC & instant `tokenVersion` revocation, IPv4/IPv6 firewall blocker (`ipBlocker`), live `SystemSettings` controls, and dynamically filtered redacted audit logs (90-day TTL).

---

## Technology Stack

### Frontend
- **React 19** & **Vite 7** (route-level code splitting with `React.lazy` and isolated Three.js landing scene chunking)
- **React Router v7**, **Tailwind CSS v4**, **Recharts**, **Three.js / R3F**, **Socket.IO Client**, **React QR Code**
- **Testing**: Vitest + React Testing Library + Playwright

### Backend
- **Node.js 24 LTS** & **Express 5**, **Mongoose 9** / **MongoDB 7+**
- **Security**: `helmet`, `bcryptjs`, `jsonwebtoken` (`HS256` + `tokenVersion`), Passport Google OAuth 2.0 (opaque code exchange), `express-rate-limit`, in-memory `ipBlocker`
- **Testing**: Jest 30 + Supertest 7 + `fast-check`

---

## Architecture & Current Single-Node Boundaries

VanishLink currently targets a **single-node MERN deployment**:
- `ipBlocker` (`10,000` blocked / `50,000` suspicious FIFO IP maps), `express-rate-limit` (`MemoryStore`), and Socket.IO room adapters store runtime state in single-process memory.
- Outbound webhooks run asynchronously inside Node with `3000ms` timeouts and bounded retries (`2` prod, `0` test) rather than an external message queue.
- Scaling horizontally across multiple Node instances requires introducing a shared Redis store/adapter (`rate-limit-redis` / `@socket.io/redis-adapter`) and external background workers.

---

## Installation & Local Setup

### Prerequisites
- **Node.js** `v20+` (verified on `v24.12.0` LTS)
- **MongoDB** `v7.0+` (local `mongod` or isolated MongoDB instance; verified on `v8.3.3`)

### 1. Install Dependencies
```bash
npm ci
npm --prefix server ci
```

### 2. Configure Environment Variables
Copy the example templates and populate secure values:
```bash
cp .env.example .env
cp server/.env.example server/.env
```

Key backend variables in `server/.env`:
- `MONGO_URI`: MongoDB connection string (use a dedicated local database for testing — never run tests against production databases).
- `JWT_SECRET`: Strong random secret (`>= 16` chars; server fails fast in production if missing).
- `ADMIN_SECURITY_KEY`: Secret key for admin registration (`/api/auth/admin/register`, `>= 8` chars).
- `FRONTEND_URL`: Allowed SPA origin for CORS and OAuth redirects (default `http://localhost:5173`).
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` *(optional)*: Google OAuth 2.0 client credentials. Without these configured (and unless `ALLOW_MOCK_OAUTH=true` in development), Google OAuth login redirects safely with `?error=oauth_unconfigured`.
- `EMAIL_USER` / `EMAIL_PASS` *(optional)*: Gmail SMTP / App Password credentials for live OTP and alert emails. Without SMTP configured in non-production mode, OTP flows run in local console mode cleanly.

### 3. Migrations & Admin Bootstrap
Migration commands resolve `server/.env` relative to `server/scripts/runMigrations.js` and honor explicit `MONGO_URI=...` overrides from **either** the repository root or `server/`:
```bash
node server/scripts/runMigrations.js --status
node server/scripts/runMigrations.js --dry-run
node server/scripts/runMigrations.js
node server/scripts/runMigrations.js --rollback 003
```
*(Or from `server/`: `npm run migrate -- --dry-run`.)*

Create an initial admin user (when needed):
```bash
node server/scripts/createAdmin.js admin@example.com "Admin Name" "StrongPassword123"
```

### 4. Run Locally & Health Endpoints
```bash
# Terminal 1: Backend API + Socket.IO (http://localhost:5050)
npm --prefix server start

# Terminal 2: Frontend Vite Dev Server (http://localhost:5173)
npm run dev
```

Operational endpoints:
- `GET /api/live` — Liveness probe (`200`)
- `GET /api/health` — Database-aware health (`200 ok` when connected, `503 degraded` when disconnected)
- `GET /api/ready` — Readiness probe (`200 ready` when connected, `503 not_ready` when disconnected)

### 5. Build & Verification Suites
```bash
# Linting (Frontend + Backend), Frontend Unit Tests & Production Build
npm run lint
npx eslint server/
npm test
npm run build

# Backend Jest + Supertest Suite & Coverage (requires local test MongoDB)
MONGO_URI="mongodb://127.0.0.1:27017/vanishlink_test" NODE_ENV=test npm --prefix server test -- --coverage

# Playwright End-to-End Browser Suite (install Chromium once on a clean machine)
npx playwright install chromium
npm run test:e2e
```

---

## Architecture & Operations Documentation
- [`docs/BUSINESS_INVARIANTS_AND_POLICIES.md`](docs/BUSINESS_INVARIANTS_AND_POLICIES.md)
- [`docs/API_CONTRACTS.md`](docs/API_CONTRACTS.md)
- [`docs/OPERATIONAL_RECOVERY_AND_RETENTION.md`](docs/OPERATIONAL_RECOVERY_AND_RETENTION.md)
- [`docs/BACKEND_ENGINEERING_VALIDATION.md`](docs/BACKEND_ENGINEERING_VALIDATION.md)
