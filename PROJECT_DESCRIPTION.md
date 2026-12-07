# 🔗 VanishLink: Enterprise-Grade Ephemeral Link & Zero-Trust Secret Sharing Platform

> **Comprehensive System Specification & Architecture Overview**  
> *A production-hardened platform for time-sensitive, self-destructing data distribution, device-bound zero-trust access control, and dynamic traffic routing.*

---

## 1. Executive Summary

**VanishLink** is an advanced, privacy-first ephemeral link management and zero-trust data exchange platform. While standard link shorteners (e.g., Bitly, TinyURL) permanently map a static alias to a URL, VanishLink transforms links into **ephemeral, programmable, and context-aware security envelopes**.

VanishLink allows organizations and individuals to share sensitive URLs, credentials, announcements, and confidential payloads with mathematical certainty that access will be strictly restricted, monitored in real time, and permanently eradicated once predefined conditions are met. 

The platform features:
- **Autonomous Self-Destruction:** Destruction triggers based on elapsed time (TTL), strict single-use ("burn after reading"), or cumulative click quotas with race-condition-immune atomic conditional updates.
- **Zero-Trust Device Binding & Verification:** Recipient-specific invitation tokens that require multi-factor verification (Email OTP and/or link password) and bind via signed `HttpOnly` device cookies and client fingerprints to detect unauthorized link forwarding.
- **Dynamic Context-Aware Redirection:** A real-time routing engine that evaluates visitor context (device type, operating system, crawler bot signatures, time-of-day, day-of-week, and click counts) to route traffic to distinct validated destinations.
- **Automated Threat Intelligence & Moderation:** Heuristic pre-creation URL scanners and banned-keyword flagging paired with an authenticated abuse reporting and administrative moderation workflow.
- **Real-Time Telemetry & Observability:** Live event streaming via WebSockets (Socket.IO), device/referrer analytics, and HMAC-signed SSRF-hardened webhook postbacks on access milestones.
- **Centralized Administrative Operations Suite:** Role-Based Access Control (RBAC), an IP blacklist firewall (`ipBlocker`), live dynamic rate-limiting controls, and immutable audit logs.

---

## 2. Problem Statement & Value Proposition

### The Modern Data Vulnerability Landscape

1. **The "Forever Data" Liability:** Sensitive credentials, API keys, password resets, private staging URLs, and confidential documents sent over communication channels (Slack, Microsoft Teams, Email, WhatsApp) persist indefinitely in chat histories, cloud backups, and third-party servers. If an account is breached months or years later, historical secrets are immediately compromised.
2. **The Forwarding & Leak Vulnerability:** Standard URLs are unrestricted. If a user sends a confidential link to a single vendor or contractor, nothing prevents that recipient from forwarding the link to external third parties.
3. **Blind Redirection Risks:** Traditional link shorteners hide the destination URL, creating an attack vector for phishing and malware. Recipients have no insight into where a link leads before clicking.
4. **Traffic Inefficiency:** Traditional links route all traffic to a single destination regardless of whether the user is on mobile or desktop, browsing during business hours or weekends, or if the visitor is a search engine bot.

### The VanishLink Solution

| Challenge | VanishLink Architectural Solution |
| :--- | :--- |
| **Data Lingering Forever** | **Atomic Lifecycle Enforcement:** Links expire automatically by timestamp, single-use flag, or click quota via centralized policy checks and atomic conditional updates. |
| **Unauthorized Link Forwarding** | **Zero-Trust Device Anchoring:** Invitation tokens bind to the recipient's initial device fingerprint and IP address; forward attempts trigger instant security alerts and access denial. |
| **Phishing / Blind Access** | **Preview Gates & Automated Threat Scanners:** Target URLs are vetted by heuristic security engines upon creation, and recipients can view safety inspection cards before navigating. |
| **Static One-Size-Fits-All Redirection** | **Dynamic Multi-Variable Engine:** Dynamically routes visitors to alternate targets based on device OS, bot detection, time of day, and click volume. |
| **Race Conditions in Limited Access** | **Atomic Database-Level Guarantees:** Atomic conditional updates (`$lt` / `$inc`) eliminate race conditions, preventing limit bypasses under concurrent load. |

---

## 3. Core System Capabilities & Feature Breakdown

### 3.1. Ephemeral Link Lifecycle & Self-Destruction
- **Burn-After-Reading (One-Time Links):** The destination is served exactly once. The moment the initial authorized visitor loads the destination, the link is permanently marked as expired (HTTP 410 Gone) or physically purged.
- **Click Quotas (`maxClicks`):** Creators specify a hard limit on allowed visits (e.g., 5 views). MongoDB atomic conditional locks guarantee that exactly $N$ requests succeed, regardless of concurrent traffic spikes.
- **Time-To-Live Expiration (`expiresAt`):** Links expire at an exact millisecond timestamp and are rejected across preview, metadata, unlock, zero-trust, and redirect endpoints (`HTTP 410 Gone`). (Native MongoDB TTL indexes purge expired OTPs and 90-day audit log entries.)
- **Scheduled Access Delay (`scheduleStart`):** Links remain dormant (HTTP 403 Forbidden) until a designated future timestamp, enabling synchronized embargoed announcements, timed press releases, or digital dead-man switches.
- **Password-Gated Redirection:** Links can be shielded behind a bcrypt-hashed password requiring backend verification (`POST /api/links/:slug/unlock`) to mint a short-lived, `passwordVersion`-bound HMAC unlock token before destination URLs or redirects are exposed.
- **Cloaked vs. Direct vs. Preview Modes:** Creators can choose between:
  1. *Direct 302 Redirect:* Instant forwarding to the destination.
  2. *Cloaked iFrame:* Displays destination content inside an obfuscated container with URL masking.
  3. *Preview Safety Card:* Displays rich metadata, domain safety analysis, and user reporting mechanisms prior to final redirect.

---

### 3.2. Zero-Trust Architecture & Recipient Binding
VanishLink implements a strict **Zero-Trust Link Sharing** paradigm designed for high-security enterprise workflows:
- **Unique Per-Recipient Invitation Tokens:** Rather than sharing a universal slug, the creator issues unique invitation tokens bound to specific recipient email addresses.
- **Multi-Factor Access Verification:** Access can require both an ephemeral 6-digit Email OTP (sent via Nodemailer) and a secret link password.
- **Client Fingerprint & Device Binding:** Upon successful identity verification, the recipient's browser session binds using an `HttpOnly` HMAC-signed device cookie (`vl_device`) alongside normalized `User-Agent`, `x-device-fingerprint` header, and client IP hash.
- **Leak Detection & Dynamic Freezing:** If a secondary actor attempts to open the same invitation link from a different device fingerprint, VanishLink detects the mismatch, records a `SecurityEvent` log, alerts the link owner, and can automatically freeze or revoke the token.
- **Recipient Management Dashboard:** Senders can view access logs per recipient, monitor active device sessions, and manually freeze or revoke individual invitations with one click.

---

### 3.3. Smart Dynamic Redirection Engine
Rather than mapping to a single static URL, VanishLink links can be programmed with conditional routing trees:
- **Device & Platform Routing:** Routes visitors to device-specific destinations (e.g., iOS App Store link for iPhones, Google Play Store for Android, Web app for desktop, and custom targets for search engine crawlers/bots).
- **Temporal & Time-of-Day Routing:** Directs traffic to alternate URLs during specific hours (e.g., routing to an on-call support dashboard during 09:00–17:00 and an emergency ticketing system after-hours).
- **Day-of-Week Routing:** Differentiates weekday traffic from weekend traffic.
- **Click-Tier Routing:** Directs early visitors (Clicks 1–100) to an early-bird destination, and subsequent visitors (Clicks 101+) to a standard landing page.

---

### 3.4. Content Moderation & URL Threat Intelligence
- **Heuristic URL Scanner:** Validates destination URLs against common malware, phishing domains, and suspicious pattern heuristics prior to link generation.
- **Banned Keywords Flagging:** Automatically scans link titles, slugs, and destination URLs against `SystemSettings.bannedKeywords` when `autoFlagBannedKeywords` is enabled. Matching links are flagged (`isFlagged: true`, `flagReason: 'banned_keyword_match'`, `moderationStatus: 'flagged'`) for administrative review and optional blocking.
- **Authenticated Abuse Reporting Portal:** Preview cards and community link feeds allow signed-in users to submit abuse reports with 8 distinct categories (Malware, Phishing, Spam, Copyright Violation, Illegal Content, Misleading, Inappropriate, Other).
- **Admin Moderation Suite:** Administrators can inspect reported links, review reporter comments, view threat priority levels, and perform atomic bulk or individual actions (Approve, Block, Delete, Reject).

---

### 3.5. Real-Time Telemetry, Analytics & Webhooks
- **Live WebSocket Streams:** Powered by Socket.IO, administrators and link owners receive live updates whenever a link is clicked. Link owners are scoped to private user rooms (`user:<id>`), ensuring strict multi-tenant privacy.
- **Rich Telemetry Collection:** Every visit captures timestamp, IP address, device family, operating system, browser, referrer source, and approximate country code.
- **Visual Analytics:** Interactive Recharts visual dashboards detailing click timelines, device breakdowns, and top referring channels.
- **Event-Driven Webhooks:** Configurable SSRF-hardened HTTP/HTTPS webhooks (with DNS IP pinning, redirect blocking, and HMAC-SHA256 `X-VanishLink-Signature` signing) dispatched on critical lifecycle events:
  - `onFirstClick` (`first_click`): Triggered when a link records its first click.
  - `onExpiry` (`expired`): Triggered atomically when a link transitions to `expired` upon quota exhaustion.
  - `onOneTimeComplete` (`one_time_complete`): Dispatched immediately upon single-use link consumption.

---

### 3.6. Enterprise Admin Command Center & Security Suite
- **Role-Based Access Control (RBAC):** Distinct authorization tiers (`user`, `premium`, `admin`) enforced through JWT token payload + database `status`/`tokenVersion` verification and server-side route guards.
- **In-Memory IP Firewall (`ipBlocker`):** Inspects incoming connections against an administrative blacklist, terminating malicious connections before they reach the application layer or database.
- **Dynamic Live Rate Limiting:** Rate limiters dynamically query threshold parameters from MongoDB, enabling administrators to adjust anti-abuse throttles in real time without restarting backend processes.
- **Immutable Audit Logging:** Every administrative action (blocking links, banning users, modifying firewall rules, updating global banned keywords) is recorded in an immutable audit ledger (`AuditLog`).

---

## 4. System Architecture & Request Lifecycle

### 4.1. High-Level Architecture Diagram

```mermaid
flowchart TD
    Client["Client / Web Browser"] --> Ingress["Express 5 Middleware Ingress"]
    
    subgraph IngressPipeline["Security & Gateway Pipeline"]
        Ingress --> CORS["CORS & Header Validation"]
        CORS --> IPBlocker{"IP Firewall (In-Memory Set)"}
        IPBlocker -- Blocked --> Deny[HTTP 403 Forbidden]
        IPBlocker -- Allowed --> RateLimit{"Dynamic Rate Limiter"}
        RateLimit -- Exceeded --> Throttle[HTTP 429 Too Many Requests]
        RateLimit -- Allowed --> Router["Express Route Dispatcher"]
    end

    subgraph ServiceRoutes["Service Routing"]
        Router --> RedirRoute["/r/:slug (Redirect Engine)"]
        Router --> ZeroTrustRoute["/api/zero-trust & /api/links/:linkId/invitations"]
        Router --> LinksRoute["/api/links (CRUD & Scanning)"]
        Router --> AuthRoute["/api/auth (JWT, OTP, Bcrypt)"]
        Router --> AdminRoute["/api/admin/* (RBAC Protected)"]
        Router --> SocketSvc["Socket.IO Server"]
    end

    subgraph CoreEngine["Redirect & Validation Engine"]
        RedirRoute --> ExpCheck{"Check Schedule & Expiry"}
        ExpCheck -- Expired/Early --> Status410[Return 410 / 403]
        ExpCheck -- Active --> AtomicOp["Atomic Increment: findOneAndUpdate({ clicks: { $lt: limit } })"]
        AtomicOp -- Limit Exceeded --> Gone[Mark Expired & Return 410]
        AtomicOp -- Success --> ConditionEngine["Dynamic Rule Evaluator (Device/Time/Day)"]
        ConditionEngine --> AsyncTasks["Asynchronous Side Effects"]
        AsyncTasks --> AnalyticsDB[("Log AnalyticsEvent")]
        AsyncTasks --> SocketBroadcast["Socket.IO Emit (Scoped User Room)"]
        AsyncTasks --> WebhookDispatch["Dispatch HTTPS Webhook"]
        ConditionEngine --> FinalOutput["Serve Preview, Cloaked iFrame, or 302 Redirect"]
    end

    subgraph ZeroTrustFlow["Zero-Trust Gate"]
        ZeroTrustRoute --> RecipientCheck{"Validate Invitation Token"}
        RecipientCheck --> MFA{"OTP & Password Verification"}
        MFA --> Fingerprint{"Hardware Device Match"}
        Fingerprint -- Match --> GrantAccess[Grant Decryption / Redirect]
        Fingerprint -- Mismatch --> SecurityLog["Log SecurityEvent & Freeze Token"]
    end

    subgraph PersistenceLayer["Database Storage (MongoDB)"]
        AnalyticsDB -.-> Mongo[(MongoDB Instance)]
        AtomicOp -.-> Mongo
        RecipientCheck -.-> Mongo
        LinksRoute -.-> Mongo
    end
```

---

### 4.2. Request Lifecycle for an Ephemeral Redirect

1. **Ingress Filtering:** Incoming HTTP requests pass through the `ipBlocker` firewall, verifying the client IP is not blacklisted.
2. **Rate Limiting:** Requests hit `redirectLimiter` to throttle automated scraping tools and DDoS attacks.
3. **Lookup & State Verification:** The system queries the link by `slug`. It checks:
   - Is `scheduleStart` in the future? If yes $\rightarrow$ HTTP 403 Forbidden.
   - Is `expiresAt` in the past? If yes $\rightarrow$ HTTP 410 Gone.
   - Is `status === 'blocked'`? If yes $\rightarrow$ HTTP 403 Blocked.
4. **Atomic Concurrency Guarantee:** If `isOneTime` or `maxClicks` is configured, an atomic MongoDB conditional update is executed:
   ```javascript
   Link.findOneAndUpdate(
     { _id: link._id, clicks: { $lt: limit } },
     { $inc: { clicks: 1 } },
     { new: true }
   );
   ```
   If the update returns null, a concurrent request claimed the final remaining slot. The link is marked expired, and HTTP 410 is returned cleanly.
5. **Dynamic Target Evaluation:** The request headers (User-Agent) and server clock are evaluated against custom routing rules to select the target URL.
6. **Asynchronous Telemetry:** Without blocking the HTTP response, VanishLink logs an `AnalyticsEvent`, triggers any configured webhooks, and broadcasts live click notifications over Socket.IO.
7. **Delivery:** The client receives a direct redirect, a sandboxed iframe, or the interactive preview gate based on configuration.

---

## 5. Engineering Rigor, Concurrency Hardening & Performance Benchmarks

VanishLink has undergone extensive backend performance engineering and empirical validation to ensure resilience under extreme load and adversarial conditions.

### 5.1. Concurrency Vulnerability Eradication (Race Conditions)

* **The Problem:** Traditional Mongoose document workflows (`findOne` $\rightarrow$ check `clicks < limit` $\rightarrow$ `link.clicks++` $\rightarrow$ `link.save()`) suffer from Time-of-Check to Time-of-Use (TOCTOU) race conditions. Under high concurrency, multiple requests read the same click count before any could save, bypassing single-use limits. Additionally, concurrent `link.save()` calls triggered Mongoose `VersionError` crashes, resulting in **up to 94% HTTP 500 error spikes**.
* **The Atomic Fix:** Migrated all state transitions to atomic MongoDB operations (`findOneAndUpdate` with `{ clicks: { $lt: limit } }` query filter and `$inc` operator).
* **Empirical Validation:** Tested across 15 trials with up to 100 concurrent virtual clients ($C \in \{2, 10, 25, 50, 100\}$) on one-time links (`evidence/concurrency_patched.json`):
  - **Baseline (Pre-fix, measured up to $C=50$):** 100% of trials experienced HTTP 500 server errors; click quotas were routinely violated.
  - **Patched (Current, verified up to $C=100$):** **100% pass rate (15/15 trials)**. Exactly 1 request received HTTP 200 OK, exactly $C-1$ requests received HTTP 410 Gone, **0 HTTP 500 errors** were recorded, and `clicks === 1` (`status: 'expired'`).

```
Concurrency Stress Test Results (C = 100 Concurrent Requests, Patched)
┌─────────────────────────┬───────────────────┬───────────────────┐
│ Metric                  │ Baseline (C=50)   │ Patched (C=100)   │
├─────────────────────────┼───────────────────┼───────────────────┤
│ Successful Access (200) │ 1                 │ 1                 │
│ Clean Rejections (410)  │ 2 to 30           │ 99 (100% Clean)   │
│ Server Crashes (500)    │ Up to 47 (94%)    │ 0 (0.00%)         │
│ Database Integrity      │ Corrupted state   │ Exactly 1 Click   │
└─────────────────────────┴───────────────────┴───────────────────┘
```

---

### 5.2. Database Index Profiling & Optimization

Query execution profiling using MongoDB `explain("executionStats")` on a seeded synthetic dataset (10,000 links, 20,000 analytics events — `evidence/database_index_analysis.json`) verified full collection scans and in-memory sorts prior to indexing:

1. **Dashboard Link Retrieval:** Compound index `{ ownerEmail: 1, createdAt: -1 }`
   - *Result:* Replaced `SORT` (`COLLSCAN` over **10,000** documents) with `FETCH` over `IXSCAN` (**100** documents examined, 100 keys examined).
2. **Analytics Aggregation Pipeline:** Compound index `{ link: 1, createdAt: -1 }`
   - *Result:* Replaced `COLLSCAN` (**20,000** documents examined, 3 ms) with `FETCH` over `IXSCAN` (**400** documents examined, 1 ms — **50x fewer** documents scanned).

---

### 5.3. Controlled Local Load Benchmarks

Benchmarked using `autocannon` v8.0.0 for 5 seconds per endpoint against a single local Node.js v24.12.0 process and standalone MongoDB 8.3.3 (`127.0.0.1:27017`) on Apple M4 (`evidence/benchmark_summary.json`, executed under `NODE_ENV=test` with single-IP rate limiters and burst IP blocking bypassed):

| Endpoint | Virtual Clients ($C$) | Total Requests (5s) | Avg Throughput | Avg Latency | p90 Latency | p99 Latency | Non-2xx / Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `GET /r/:slug` | **10** | 16,785 | **3,357 req/s** | **2.37 ms** | 3 ms | 5 ms | **0 / 0** |
| `GET /r/:slug` | **25** | 17,700 | **3,540.2 req/s** | **6.59 ms** | 7 ms | 9 ms | **0 / 0** |
| `GET /r/:slug` | **50** | 17,406 | **3,481.8 req/s** | **13.85 ms** | 15 ms | 19 ms | **0 / 0** |
| `GET /api/links/:slug` | **25** | 37,755 | **7,551.6 req/s** | **2.96 ms** | 4 ms | 5 ms | **0 / 0** |
| `GET /api/links` | **25** | 2,730 | **546 req/s** | **45.47 ms** | 54 ms | 62 ms | **0 / 0** |
| `POST /api/links` | **10** | 13,511 | **2,702.6 req/s** | **3.22 ms** | 4 ms | 5 ms | **0 / 0** |
| `GET /api/analytics` | **25** | 477 | **95.4 req/s** | **254.75 ms** | 303 ms | 397 ms | **0 / 0** |

*Health Check Baseline (`GET /api/health` at C=25):* **30,142.4 req/s** with **0.10 ms** average latency (0 non-2xx, 0 errors).

---

### 5.4. Automated Test Suite & CI/CD Pipeline

The repository includes full-stack automated verification across backend API/integration tests, frontend component tests, and real-browser end-to-end Playwright specs:
- **Backend Jest 30 & Supertest 7 (`server/tests/` — 12 suites, 85 tests):** `concurrency.test.js`, `api_links.test.js`, `api_auth_security.test.js`, `socketio.test.js`, `security.test.js`, `settings_security.test.js`, `zero_trust.test.js`, `webhooks_ssrf.test.js`, `admin_moderation_ip.test.js`, `privacy_settings.test.js`, `migration_and_contracts.test.js`, and `property_boundary_time.test.js`.
- **Frontend Vitest & Testing Library (`src/test/` — 3 files, 17 tests):** Auth/route guards, 2FA login, public redirect/unlock/report auth gating, and forms/admin components.
- **Browser E2E Playwright (`tests/e2e/vanishlink.spec.js` — 9 specs):** Live Chromium coverage of route guards, CRUD, password-protected preview/one-time burn, blocked link enforcement, Zero-Trust OTP + device cookie + single-use `/secure-view`, admin controls, settings password rotation, moderation unblock recovery, and `390x844` mobile layout responsiveness.
- Integrated **GitHub Actions CI Pipeline** (`.github/workflows/backend-ci.yml`) running ESLint (root & `server/`), Vitest, Vite build, `npm audit --omit=dev`, Jest on `mongo:7.0`, and Playwright E2E on pushes and pull requests.

---

## 6. Security Architecture & Threat Mitigation

| Threat Vector | Mitigation Strategy | Implementation Details |
| :--- | :--- | :--- |
| **Cross-Site Scripting (XSS) & Open Redirects** | Strict Protocol Whitelisting & Escaping | Rejects non-HTTP(S) schemes (`javascript:`, `data:`, `vbscript:`); escapes `&`, `<`, `>`, `"`, `'` in HTML responses; enforces Helmet headers and CSP nonces. |
| **Broken Object Level Auth (BOLA / IDOR)** | Verified Identity & Ownership Checks | Authenticates JWT + DB `status`/`tokenVersion`; derives identity from `req.user` (`sub`/`email`) and restricts mutations to link owners (`createdBy`/`ownerEmail`) or explicit admin roles. |
| **Password & Secret Exposure** | Bcrypt Hashing & Versioned Unlock Tokens | Stores bcrypt hashes on `Link.password` (`select: false` / omitted in DTOs), withholds `targetUrl` until `POST /api/links/:slug/unlock` mints a `passwordVersion`-scoped HMAC token. |
| **Zero-Trust Device Spoofing / Leakage** | Signed `HttpOnly` Device Cookie + Single-Use Tickets | Binds recipient verification to hashed OTPs (5-attempt lockout), bcrypt passwords, signed `vl_device` `HttpOnly` cookies, and 60s single-use `viewTicket` records for `/secure-view/:token`. |
| **Webhook SSRF & Spoofing** | DNS-Pinned Transport & HMAC Signatures | Blocks loopback/private/link-local/CGNAT IPs via pre-connect DNS resolution, pins TCP socket IPs, disables `3xx` redirects, enforces 3s timeouts, and signs payloads via `X-VanishLink-Signature`. |
| **NoSQL Operator Injection** | Boundary Key Sanitization | Strips `$`-prefixed keys, `__proto__`, `constructor`, and `prototype` recursively from `req.body` and `req.query` (`stripDangerousKeys`), plus `validateObjectIdParam` on `:id` routes. |
| **WebSocket Eavesdropping** | Handshake JWT + DB Verification | Enforces `io.use` authentication on handshake against MongoDB user state (`status !== 'banned'`, matching `tokenVersion`) and restricts rooms by `user:<id>` or `role === 'admin'`. |
| **DDoS / Malicious IP Abuse** | Dynamic Rate Limiters & In-Memory IP Firewall | Configures `express-rate-limit` instances (including `/unlock` and zero-trust routes) and structured `ipBlocker` expiry checks. |

---

## 7. Technology Stack

### Frontend Architecture
- **Framework & Tooling:** React 19, Vite (Build pipeline, dev proxy, & code splitting)
- **Routing:** React Router v7 (lazy-loaded route bundles + `ProtectedRoute`/`AdminRoute` guards)
- **Styling & Design System:** Tailwind CSS v4, Lucide React icon tokens
- **Data Visualization:** Recharts (Interactive analytics charts)
- **Real-Time Client:** Socket.io-client (authenticated JWT handshake)
- **UI Components & Utilities:** React Hot Toast, React QR Code
- **State Management:** React Context API (`AuthContext`, `ThemeContext`, `SocketContext`)

### Backend Architecture
- **Runtime & Framework:** Node.js, Express 5
- **Database:** MongoDB Community Edition with Mongoose ODM (Compound indexes, atomic operators, schema validation)
- **Real-Time Engine:** Socket.IO
- **Authentication & Security:** JWT (JSON Web Tokens), Passport.js (Google OAuth 2.0 integration), Bcrypt (password hashing)
- **Email Delivery:** Nodemailer (SMTP transport for automated OTP delivery)
- **Quality Assurance & Testing:** Jest 30, Supertest 7, Vitest, Testing Library, Playwright, Autocannon (benchmarking)

---

## 8. Directory Structure & Key Modules

```text
VanishLink/
├── server/                           # Backend API & WebSocket Server
│   ├── config/                       # Env validation, Passport & DB config
│   ├── controllers/                  # Zero-Trust, Invitation & SecurityEvent controllers
│   ├── middleware/                   # Auth/RBAC, ipBlocker, rateLimiter, auditLogger, zeroTrustAuth
│   ├── models/                       # Mongoose schemas (Link, User, Invitation, FlagReport, AuditLog, etc.)
│   ├── routes/                       # Express REST API routes
│   ├── scripts/                      # Migrations, admin provisioning, explain & load benchmarks
│   ├── services/                     # linkConsumptionService, webhookService, cleanupService, riskScoring, fingerprint
│   ├── tests/                        # Jest 30 / Supertest 7 integration & security suites (12 files + concurrency script)
│   ├── utils/                        # urlValidator, otpHelper, emailService, linkSimilarity
│   └── index.js                      # Application entry point, /r/:slug, /secure-view/:token & Socket.IO
│
├── src/                              # React 19 + Vite Frontend Client
│   ├── components/                   # Layout, Link CRUD/QR/Report, Analytics, UI components
│   ├── context/                      # AuthContext, SocketContext, ThemeContext
│   ├── hooks/                        # Custom React hooks (useAuth, useClipboard, useFetch)
│   ├── pages/                        # Admin, Auth, Dashboard, Public & InvitationGate views
│   ├── router/                       # React Router v7 routes & ProtectedRoute/AdminRoute guards
│   ├── services/                     # Axios API client (with JWT interceptor)
│   └── test/                         # Vitest + Testing Library unit/component tests (3 files)
│
├── tests/e2e/                        # Playwright real-browser end-to-end specs
├── evidence/                         # Empirical concurrency trials, index explain & autocannon outputs
└── docs/                             # Engineering validation specifications
```

---

## 9. Typical Real-World Use Cases

1. **Confidential IT & Security Credential Sharing:** Securely distributing initial passwords, server root keys, zero-day remediation steps, or database connection strings to system engineers with a guaranteed burn-after-reading policy.
2. **Zero-Trust Contractor & Vendor Access:** Issuing time-limited staging environment access to third-party contractors bound strictly to their laptop, eliminating the risk of internal links leaking into external chat rooms.
3. **Embargoed Corporate & Media Announcements:** Scheduling product release URLs or investor documents to remain locked until an exact market open time.
4. **Targeted Mobile App Marketing:** Sharing a single smart link on social media that automatically directs iPhone users to Apple TestFlight, Android users to the Google Play Store, and desktop users to a web portal.
5. **Private Whistleblower & Legal Disclosure:** Disseminating sensitive evidence links that instantly self-destruct upon reading, preventing forensic trace recovery.

---

## 10. Quickstart Guide (Local Development)

### Prerequisites
- Node.js (v20.x or v22/v24 LTS)
- MongoDB (Running locally on `mongodb://127.0.0.1:27017` or a MongoDB Atlas URI)

### 1. Environment Setup
Create a `.env` in the root:
```env
VITE_API_URL=http://localhost:5050/api
VITE_APP_URL=http://localhost:5173
```
Create a `server/.env`:
```env
PORT=5050
MONGO_URI=mongodb://127.0.0.1:27017/vanishlink
JWT_SECRET=your_super_secret_jwt_key_at_least_16_chars
ADMIN_SECURITY_KEY=your_admin_key_at_least_8_chars
FRONTEND_URL=http://localhost:5173
EMAIL_USER=your_email@gmail.com
EMAIL_PASS=your_app_password
```

### 2. Install & Seed
```bash
# Install frontend & backend dependencies reproducibly
npm ci
cd server && npm ci

# Provision an admin user cleanly
node scripts/createAdmin.js admin@example.com "Admin User" "strong-password"
cd ..
```

### 3. Run the Application
Open two terminal windows:
```bash
# Terminal 1: Backend Server (runs on http://localhost:5050)
cd server && npm start

# Terminal 2: Frontend Client (runs on http://localhost:5173)
npm run dev
```

### 4. Run Automated Test Suites
```bash
# Frontend lint + Vitest component tests
npm run lint
npm test

# Backend Jest + Supertest suite (requires isolated local MongoDB)
MONGO_URI=mongodb://127.0.0.1:27017/vanishlink_test NODE_ENV=test npm --prefix server test

# Browser E2E tests (Playwright Chromium)
npm run test:e2e
```
*Executes frontend Vitest suites (17 tests across 3 files), backend Jest/Supertest suites (85 tests across 12 files), and Chromium Playwright E2E scenarios (9 specs).*

---

## 11. Summary Assessment

VanishLink is a hardened ephemeral link management and recipient-bound link-sharing platform combining atomic MongoDB click-quota enforcement, bcrypt password unlock gating, signed `HttpOnly` device verification cookies with short-lived single-use viewing tickets, SSRF-safe webhooks, and automated full-stack test coverage.
