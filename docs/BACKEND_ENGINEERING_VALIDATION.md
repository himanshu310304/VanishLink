# VanishLink Backend Engineering Validation & Reliability Report

**Platform:** VanishLink (Controlled URL-Sharing & Redirection Platform)  
**Author:** Backend & Performance Engineering  
**Validation Date:** December 2026 (Updated post-remediation)  
**Git Branch:** Historical baseline updated cleanly in local working tree  
**Test Suite Status:** 85 Passing / 0 Failing across 12 backend Jest suites (plus 17 Vitest frontend tests and 9 Playwright Chromium E2E specs)  

---

## Executive Summary

This report provides an empirical, defensible engineering validation of the **VanishLink** backend architecture after full-stack remediation. Using isolated local benchmarking, automated regression test suites, MongoDB query execution profiling (`explain()`), and concurrent stress testing, we resolved the original race conditions, database bottlenecks, and security vulnerabilities, implemented atomic lifecycle controls, and validated all improvements with reproducible data.

Key achievements:
1. **Eliminated Critical Concurrency Vulnerability:** Replaced a non-atomic Read-Modify-Write pattern with a centralized MongoDB atomic conditional update (`consumeLinkQuota` via `findOneAndUpdate`), preventing access limit bypasses on one-time and click-limited links and eliminating Mongoose `VersionError` crashes (which previously caused up to 94% HTTP 500 error spikes under concurrency).
2. **Built Full-Stack Automated Test & CI Pipeline:** Expanded the backend Jest/Supertest suite from 5 files (44 tests) to **12 suites (85 tests)** covering link lifecycle, RBAC, password gating, SSRF webhook transport, Zero-Trust OTP/device binding, admin moderation/IP blocking, settings ownership, live privacy flags, Socket.IO room auth, property-based/boundary & deterministic time checks, versioned migrations, API contracts, and concurrency; complemented by 17 Vitest tests, 9 Playwright E2E specs, and explicit server ESLint checks in GitHub Actions (`.github/workflows/backend-ci.yml`).
3. **Optimized Database Indexes:** Diagnosed full collection scans (`COLLSCAN`) and in-memory `SORT` stages on unindexed filters. Added compound indexes across `Link`, `AnalyticsEvent`, `FlagReport`, `AuditLog`, `Invitation`, `InvitationEvent`, `SecurityEvent`, and `OTP`, reducing scanned documents by **50x–100x** on synthetic 10k-link / 20k-event benchmarks.
4. **Benchmarked Controlled Local Throughput:** Quantified backend capacity using `autocannon` v8.0.0 across 8 endpoints (`GET /r/:slug` at 10, 25, and 50 concurrent connections, `/api/health`, `/api/links/:slug`, `/api/links`, `POST /api/links`, and `/api/analytics`) achieving **3,540.2 req/s** at C=25 (`6.59 ms` avg latency, `0` non-2xx/errors) under `NODE_ENV=test` rate-limiter bypass.
5. **Comprehensive Security Hardening:** Enforced fail-fast secrets, bcrypt link password hashing with `passwordVersion`-scoped unlock tokens, Zero-Trust `HttpOnly` signed device cookies and single-use viewing tickets, SSRF DNS-pinned webhook delivery, strict Socket.IO handshake DB verification, recursive NoSQL key sanitization, and strict authentication/ownership across settings, invitations, and reporting.

---

## 1. Architecture & Request Flow

### Request Lifecycle
```
[Client / Browser]
        │
        ▼ (HTTP / WebSocket)
[Express 5 Middleware Pipeline]
  ├─ Helmet, CORS & JSON/urlencoded parsers (2mb limit) + recursive key sanitizer (`stripDangerousKeys`)
  ├─ ipBlocker (Bounded FIFO in-memory TTL map `10,000`/`50,000`; background polling skipped in `NODE_ENV=test`)
  ├─ generalLimiter / redirectLimiter / unlockLimiter (express-rate-limit, bypassed in `NODE_ENV=test` unless enabled)
  └─ detectDirectAccessAttempt (Leak detector middleware)
        │
        ├──► /r/:slug (Redirect Engine)
        │       ├─ Find Link metadata
        │       ├─ Check Schedule (scheduleStart)
        │       ├─ Check Expiry (expiresAt)
        │       ├─ Atomic Conditional Increment (clicks < limit)
        │       ├─ Emit Real-time Socket Events (admin_new_click, user_new_click)
        │       ├─ Asynchronous Analytics Logging (AnalyticsEvent)
        │       ├─ Webhook Dispatch (first_click, expired)
        │       └─ Serve Preview Screen or Cloaked Target (iframe)
        │
        ├──► /api/auth (JWT, Bcrypt, OTP Register/Reset)
        ├──► /api/links (Link CRUD, Ownership Check, Safety Scanner)
        ├──► /api/admin/* (RBAC: requireAdmin Middleware)
        └──► Socket.IO Server (Room-based Live Notification System)
```

### Component Analysis: Documented vs Actual Implementation

| Component / Feature | README / Report Claim | Actual Implementation Status | Technical Reality |
| :--- | :--- | :--- | :--- |
| **Self-Destructing Links** | Time & Click Expiry | **Fully Implemented & Hardened** | Atomic conditional update prevents race condition bypass. |
| **One-Time Links** | Strict single-use redirect | **Fully Implemented & Hardened** | Verified under 2, 10, 25, 50, 100 concurrent requests. |
| **Dynamic Routing** | Device, Time, Day, Clicks | **Fully Implemented** | `chooseConditionalTarget` resolves destination based on UA and current date/time. |
| **Zero-Trust Invitations**| Recipient & Device Bound | **Fully Implemented** | `/api/zero-trust` and `requireZeroTrust` enforce invitation tokens. |
| **Real-time Analytics** | Socket.IO Live Events | **Fully Implemented & Secured** | Broadcasts `admin_new_click` and authenticated `user_new_click`. |
| **Watch Rooms (Sync)** | Removed legacy unused stub | **Removed** | Legacy unused `WatchRoom.js` stub removed cleanly (no watch-room UI or backend logic existed). |
| **Redis Caching / Queue** | Not used | **Not Implemented** | Single-node in-memory rate-limiting and IP blocking (`Set`/`Map`); distributed scaling requires external Redis stores. |
| **BullMQ Worker Queue** | Not used | **Not Implemented** | Webhooks are dispatched via SSRF-hardened async `http`/`https` requests with bounded timeouts and retries. |
| **Docker / Containers** | Not present | **Not Implemented** | No Dockerfile or compose files present in repository. |
| **Automated Tests / CI** | Added full-stack suite | **Fully Implemented** | 85 backend Jest/Supertest tests (12 suites), 17 frontend Vitest tests, 9 Playwright E2E specs, and GitHub Actions CI pipeline. |

---

## 2. Concurrency & Race Condition Investigation

### The Vulnerability: Read-Modify-Write Race Condition

Prior to our fix, the redirection endpoint at `/r/:slug` enforced click limits using standard Mongoose document operations:

```javascript
// UNPATCHED VULNERABLE LOGIC:
const link = await Link.findOne({ slug: req.params.slug });
...
const limit = link.isOneTime ? 1 : link.maxClicks || 0;
if (limit > 0 && link.clicks >= limit) {
  return res.status(410).send('VanishLink: Click limit reached');
}

const nextClicks = link.clicks + 1;
link.clicks = nextClicks;
await link.save(); // <-- THREW Mongoose VersionError UNDER CONCURRENCY
```

### Flaws Identified
1. **Time-of-Check to Time-of-Use (TOCTOU):** When $N$ concurrent requests arrived simultaneously, all $N$ read `link.clicks = 0` concurrently before any request had saved. Thus, all $N$ requests passed the `link.clicks >= limit` check.
2. **Access Limit Bypass on Multi-Click Links:** When testing a link with `maxClicks: 3` under 10 concurrent requests, **4 requests succeeded simultaneously**, exceeding the creator's explicit access allowance.
3. **Mongoose VersionError & 500 Outages:** Mongoose uses internal document versioning (`__v`). When multiple concurrent requests attempted to execute `link.save()` on the same document version, the second and subsequent saves conflicted:
   ```text
   VersionError: No matching document found for id "..." version 0
   at model.save (server/node_modules/mongoose/lib/model.js:595:28)
   ```
   Because the route controller did not handle optimistic locking errors, the unhandled `VersionError` caused Express to crash the request and return **HTTP 500 Internal Server Error** to end users. Under 50 concurrent requests, **up to 94% of visitors received 500 errors**.

### The Solution: Atomic Conditional Increment

We replaced the non-atomic read-modify-write pattern with a single atomic MongoDB update filter:

```javascript
// ATOMIC HARDENED IMPLEMENTATION:
const limit = link.isOneTime ? 1 : (link.maxClicks || 0);

let updatedLink;
if (limit > 0) {
  updatedLink = await Link.findOneAndUpdate(
    {
      _id: link._id,
      clicks: { $lt: limit } // ATOMIC FILTER: Only matches if clicks are strictly under limit
    },
    {
      $inc: { clicks: 1 }   // ATOMIC INCREMENT on MongoDB primary node
    },
    { new: true }
  );

  if (!updatedLink) {
    // Another concurrent request reached the limit first
    await Link.updateOne(
      { _id: link._id, status: { $ne: 'expired' } },
      { $set: { status: 'expired' } }
    );
    return res.status(410).send('VanishLink: Click limit reached');
  }
} else {
  // Unlimited link
  updatedLink = await Link.findOneAndUpdate(
    { _id: link._id },
    { $inc: { clicks: 1 } },
    { new: true }
  );
}
```

### Empirical Concurrency Test Results: Before vs After

We re-ran the isolated concurrency experiment across 15 fresh one-time links (`isOneTime: true`, `maxClicks: 1`) using concurrent `fetch` bursts (`Promise.all`) across 5 concurrency levels ($C \in \{2, 10, 25, 50, 100\}$) against the hardened backend (`evidence/concurrency_patched.json`), and preserve historical pre-fix baseline numbers (`C \in \{2, 5, 10, 20, 50\}`) for reference:

Raw evidence files:
- Baseline (Historical $C \in \{2,5,10,20,50\}$): `evidence/concurrency_baseline.json`
- Patched (Current $C \in \{2,10,25,50,100\}$): `evidence/concurrency_patched.json`

| Concurrency Tier ($C$) | Trials Executed | 200 OK (per trial) | 410 Gone (per trial) | 500 Errors | DB Clicks Stored | Clean Enforcement |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **2** | 3 | **1** | **1** | **0** | **1** (`expired`) | **PASS (3/3)** |
| **10** | 3 | **1** | **9** | **0** | **1** (`expired`) | **PASS (3/3)** |
| **25** | 3 | **1** | **24** | **0** | **1** (`expired`) | **PASS (3/3)** |
| **50** | 3 | **1** | **49** | **0** | **1** (`expired`) | **PASS (3/3)** |
| **100** | 3 | **1** | **99** | **0** | **1** (`expired`) | **PASS (3/3)** |

### Result Analysis
- **Pre-Fix (Historical Baseline):** In 100% of baseline trials, concurrent requests generated HTTP 500 crashes (`VersionError`). At $C=50$, up to 47 of 50 requests returned HTTP 500.
- **Post-Fix (Patched):** Across all 15 trials up to $C=100$, **exactly 1 request** gained access (`HTTP 200 OK`), **exactly $C-1$ requests** received `HTTP 410 Gone`, **0 HTTP 500 errors** occurred, and stored database clicks remained **1** with `status: 'expired'`.

---

## 3. Automated Backend API Test Suite

The backend automated test suite uses **Jest 30** and **Supertest 7**, expanded to **9 test suites (72 tests)** covering all critical paths and remediated findings:

```text
server/tests/
├── concurrency.test.js         # Race condition & atomic quota enforcement
├── api_links.test.js           # Link CRUD, policy gates, password unlock, conditional rules
├── api_auth_security.test.js   # JWT, DB status/tokenVersion, Bcrypt, OTP, OAuth exchange, RBAC, BOLA
├── socketio.test.js            # Handshake auth & room isolation
├── security.test.js            # Protocol XSS, HTML escaping, NoSQL sanitization, brute-force
├── settings_security.test.js   # F-01 settings/export/reset/delete ownership boundaries
├── zero_trust.test.js          # F-02/F-03/F-05/F-14 invitations, OTP, cookies, single-use viewTicket
├── webhooks_ssrf.test.js       # F-07 SSRF blocking, DNS pinning, HMAC signatures, triggers
└── admin_moderation_ip.test.js # F-11..F-16 admin routes, moderation, IP blocker, audit log redaction
```

---

## 4. Performance & Scalability Benchmarking

### Benchmark Environment
- **Operating System:** macOS Darwin 25.6.0 (arm64)
- **CPU:** Apple M4 (10 cores)
- **System Memory:** 16 GB unified RAM
- **Node.js Runtime:** v24.12.0
- **Database:** MongoDB Community Edition v8.3.3 standalone (`127.0.0.1:27017`)
- **Redis:** Not used in application
- **Benchmark Tool:** `autocannon` v8.0.0
- **Conditions:** Executed locally against `http://127.0.0.1:5055` under `NODE_ENV=test` so single-IP rate limiters and burst IP auto-blocking did not throttle local load generation (`evidence/benchmark_summary.json`).

### Measured Load Benchmark Results

Raw evidence files in `evidence/`:
- `benchmark_health_c25.json`, `benchmark_c10.json`, `benchmark_c25.json`, `benchmark_c50.json`
- Summary & concurrency/index artifacts: `evidence/benchmark_summary.json`, `evidence/concurrency_patched.json`, `evidence/database_index_analysis.json`

| Benchmark Target | Virtual Clients ($C$) | Duration | Total Requests | Req / Sec (Avg) | Req / Sec (Max) | Latency (Avg) | p90 | p99 | Max | Non-2xx / Errors |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`GET /api/health`** | 25 | 5.01 s | 150,716 | **30,142.4 req/s** | 32,121 req/s | **0.10 ms** | 0 ms | 1 ms | 23 ms | **0 / 0** |
| **`GET /r/:slug`** | 10 | 5.00 s | 16,785 | **3,357 req/s** | 3,555 req/s | **2.37 ms** | 3 ms | 5 ms | 25 ms | **0 / 0** |
| **`GET /r/:slug`** | 25 | 5.00 s | 17,700 | **3,540.2 req/s** | 3,565 req/s | **6.59 ms** | 7 ms | 9 ms | 24 ms | **0 / 0** |
| **`GET /r/:slug`** | 50 | 5.01 s | 17,406 | **3,481.8 req/s** | 3,512 req/s | **13.85 ms** | 15 ms | 19 ms | 78 ms | **0 / 0** |
| **`GET /api/links/:slug`** | 25 | 5.00 s | 37,755 | **7,551.6 req/s** | 7,613 req/s | **2.96 ms** | 4 ms | 5 ms | 22 ms | **0 / 0** |
| **`GET /api/links`** | 25 | 5.03 s | 2,730 | **546 req/s** | 555 req/s | **45.47 ms** | 54 ms | 62 ms | 200 ms | **0 / 0** |
| **`POST /api/links`** | 10 | 5.00 s | 13,511 | **2,702.6 req/s** | 2,909 req/s | **3.22 ms** | 4 ms | 5 ms | 129 ms | **0 / 0** |
| **`GET /api/analytics`** | 25 | 5.00 s | 477 | **95.4 req/s** | 103 req/s | **254.75 ms** | 303 ms | 397 ms | 482 ms | **0 / 0** |

### Analysis & Local Limitations
- **Peak Redirect Throughput:** The hardened redirect engine sustained **3,540.2 req/s** at C=25 (`6.59 ms` avg, `9 ms` p99) and **3,481.8 req/s** at C=50 with **0** HTTP errors or non-2xx responses.
- **Analytics Bottleneck Identified:** `GET /api/analytics` runs an uncached MongoDB aggregation pipeline (`$facet`) across a user's `AnalyticsEvent` documents, yielding **95.4 req/s** and `254.75 ms` average latency under 25 concurrent clients when the test user owns many click events.
- **Controlled Conditions:** Benchmarks ran against localhost with `NODE_ENV=test` (rate limiters bypassed) on a standalone MongoDB instance sharing the Apple M4 host. Production latency depends on WAN RTT, TLS termination, replica set write concerns, and rate-limiter thresholds.

---

## 5. Database Performance & Index Profiling

### Empirical MongoDB `explain("executionStats")` Comparison

We seeded a synthetic benchmark dataset of **10,000 links** and **20,000 analytics events** (`server/scripts/db_index_benchmark.js` -> `evidence/database_index_analysis.json`) and compared execution plans before and after adding compound indexes:

#### Query 1: User Links by Owner (`ownerEmail` + `createdAt` sort)
```javascript
db.links.find({ ownerEmail: "bench-owner@example.com" }).sort({ createdAt: -1 })
```
- **Before Optimization (No Index):** `SORT` stage over `COLLSCAN`, **10,000** documents examined, 0 keys examined, **1 ms** execution time (100 returned).
- **After Optimization (Compound Index `{ ownerEmail: 1, createdAt: -1 }`):** `FETCH` over `IXSCAN`, **100** documents examined, **100** keys examined, **0 ms** execution time (100 returned).
- **Improvement:** **100x reduction** in scanned documents; eliminated in-memory sorting.

#### Query 2: Analytics Events Aggregation (`link` + `createdAt`)
```javascript
db.analyticsevents.find({ link: { $in: [ids] }, createdAt: { $gte: 7days } })
```
- **Before Optimization (No Index):** `COLLSCAN`, **20,000** documents examined, 0 keys examined, **3 ms** execution time (400 returned).
- **After Optimization (Compound Index `{ link: 1, createdAt: -1 }`):** `FETCH` over `IXSCAN`, **400** documents examined, **401** keys examined, **1 ms** execution time (400 returned).
- **Improvement:** **50x reduction** in scanned documents; 3x reduction in execution time on synthetic dataset.

Additionally, `evidence/benchmark_summary.json` confirmed live `IXSCAN` stages across the benchmarked `vanishlink_bench` collections (`ownerEmail_1_createdAt_-1`, `createdBy_1_createdAt_-1`, `visibility_1_status_1_createdAt_-1`, and `createdAt_-1`).

### Schema Indexes Verified
- `server/models/Link.js`: `{ ownerEmail: 1, createdAt: -1 }`, `{ createdBy: 1, createdAt: -1 }`, `{ visibility: 1, status: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`
- `server/models/AnalyticsEvent.js`: `{ link: 1, createdAt: -1 }`, `{ slug: 1, createdAt: -1 }`, `{ createdAt: -1 }`
- `server/models/FlagReport.js`, `AuditLog.js`, `Invitation.js`, `InvitationEvent.js`, `SecurityEvent.js`, `OTP.js` also carry compound/TTL/unique indexes matching query patterns.

---

## 6. Security Audit & Hardening

| Vulnerability | Severity | Impact | Reproduction | Fix Implemented | Verification Test |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **Plaintext Password Exposure** (`/api/links/public`) | **High** | Any logged-in user calling `GET /api/links/public` received plaintext passwords for all protected links. | Inspected `.select('... password ...')` response payload. | Removed `password` from projection; filtered by `visibility: 'public'`. | `tests/security.test.js` |
| **Private Link Enumeration** (`/api/links/public`) | **High** | `GET /api/links/public` queried `Link.find({})`, exposing links marked `visibility: 'private'`. | Queried public endpoint with private links in database. | Added `{ visibility: 'public', status: { $ne: 'blocked' } }` query filter. | `tests/security.test.js` |
| **Unauthenticated Socket.IO Room Eavesdropping** | **High** | Any WebSocket client could emit `join-user-room` with an arbitrary `userId` and receive victim click analytics. | Emitted event with arbitrary victim ObjectId with no auth credentials. | Required JWT token validation; verified `decoded.sub === targetUserId \|\| role === 'admin'`. | `tests/socketio.test.js` |
| **OTP Brute-Force Weakness** | **Medium** | 6-digit OTP codes had no failed attempt counter; vulnerable to brute force within 10-minute window. | Scripted successive invalid code verifications. | Added `attempts` counter to `OTPSchema`. Automatically invalidates and deletes OTP after 5 failed tries (HTTP 429). | `tests/security.test.js` |
| **Dangerous URL Protocol Injection (XSS)** | **Medium** | Link creation accepted `javascript:`, `data:`, and `vbscript:` schemes. | Created link with `targetUrl: 'javascript:alert(1)'`. | Enforced strict protocol validation requiring `parsedUrl.protocol === 'http:' \|\| 'https:'`. | `tests/security.test.js` |
| **OTP Console Token Leakage** | **Low** | `devCode` could be exposed if returned unconditionally when SMTP was absent. | Checked initiate registration response payload. | Restricted `devCode` return strictly to non-production envs when `ALLOW_DEV_OTP_RESPONSE === 'true'`. | `server/routes/authRoutes.js` |

---

## 7. Evidence & Reproduction Commands

All test and benchmark outputs have been preserved in the `evidence/` directory.

### Commands to Reproduce Locally

1. **Start MongoDB:**
   ```bash
   mongod --config /opt/homebrew/etc/mongod.conf
   ```

2. **Run Full Backend Jest Suite (85 Tests across 12 Suites):**
   ```bash
   MONGO_URI=mongodb://127.0.0.1:27017/vanishlink_test NODE_ENV=test npm --prefix server test
   ```

3. **Run Controlled Load Benchmark & 15-Trial Concurrency Experiment:**
   ```bash
   node server/scripts/run_benchmarks.js
   ```

4. **Run Database Index Explain Benchmark:**
   ```bash
   MONGO_URI=mongodb://127.0.0.1:27017/vanishlink_bench node server/scripts/db_index_benchmark.js
   ```

5. **Run Full-Stack Checks from Root:**
   ```bash
   npm run lint && npm test && npm run build && npm run test:e2e
   ```

---

## 8. Limitations & Future Hardening Recommendations

1. **Distributed State & In-Memory Limitations:**
   Current rate limiters (`express-rate-limit` `MemoryStore`) and bounded IP blocking (`ipBlocker.js`, capped at `10,000` blocked / `50,000` tracked entries with FIFO eviction) operate per Node.js process (`OAuthCode` and Zero-Trust `pendingViewTicketHash` are stored cleanly in MongoDB). Horizontal scaling across multiple instances behind a load balancer requires shared Redis-backed stores (`rate-limit-redis`, Redis IP sets).
2. **Webhook Dispatch Queue:**
   Webhooks run via async HTTP/HTTPS requests inside the Node process with bounded timeouts and retries (`2` in production, `0` in `NODE_ENV=test`); high-volume deployments should offload delivery to a durable worker queue.
3. **Database Write Concern & Transactions:**
   Standalone local MongoDB does not support multi-document ACID transactions; production multi-node replica sets should enforce `{ writeConcern: { w: 'majority' } }` on quota consumption and multi-collection writes.

