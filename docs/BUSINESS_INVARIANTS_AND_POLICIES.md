# VanishLink Business Invariants, Policy Precedence & Time Semantics

This document specifies the authoritative security, access-control, quota, and temporal invariants enforced across VanishLink's backend services, controllers, middleware, and Socket.IO gateways.

---

## 1. Core Business Invariants

1. **Atomic Quota Enforcement (`consumeLinkQuota`):**
   - Link clicks never exceed `limit` (`isOneTime ? 1 : maxClicks`).
   - Quota decrement/increment executes as a single atomic `Link.findOneAndUpdate` gated simultaneously on `{ _id, status: 'active', moderationStatus: { $ne: 'removed' }, clicks: { $lt: limit } }`, `expiresAt > now` (or `null`), and `scheduleStart <= now` (or `null`).
   - Excess concurrent requests receive `null` from MongoDB and fail cleanly with HTTP `410` (or `403` for blocked/scheduled) without HTTP `500` errors or optimistic `VersionError` retries.

2. **Cross-Path Blocking & Removal Consistency:**
   - Resources with `status === 'blocked'` or `moderationStatus === 'removed'` are rejected uniformly across:
     - `GET /r/:slug` (`403`)
     - `GET /api/links/:slug` (`403`)
     - `POST /api/links/:slug/unlock` (`403`)
     - `GET /api/links/public` (excluded from query filter)
     - `GET /api/links/similar` (excluded from candidate filter)
     - `/api/zero-trust/invitation/:token`, `/verify`, `/register-device`, `/access/:token`, `/secure-view/:token` (`403`)

3. **Zero Pre-Authorization Destination Disclosure:**
   - For password-protected links (`Link.password != null`), `GET /api/links/:slug` withholds `targetUrl` and `conditionalRedirect` until the caller holds a valid HMAC-signed unlock cookie (`vl_unlock_<sha256_prefix>`) or verified `unlockToken` bound to `slug` and `passwordVersion`.
   - `GET /api/links/public` and `GET /api/links/similar` explicitly exclude password-protected (`password: null`) and recipient-bound (`isRecipientBound: false`) links.
   - Rotating or updating a link's password increments `passwordVersion`, immediately invalidating previously minted unlock tokens/cookies.

4. **Strict Resource Ownership & RBAC Isolation:**
   - Link ownership (`ownerEmail`, `createdBy`) is derived exclusively from the verified JWT on creation (unless `allowAnonymousLinks` is enabled by an admin).
   - Mutations (`PUT /api/links/:id`, `PATCH /api/links/:id/favorite`, `DELETE /api/links/:id`), invitation management (`/api/links/:linkId/invitations/*`), and settings endpoints (`/api/settings*`) reject cross-user requests with HTTP `403` (`404` on mismatched invitation/link pairs).
   - Admin routes require `req.user.role === 'admin'` checked against the **live** MongoDB `User` record (`status`, `role`, `tokenVersion`).

5. **Scoped & Rate-Limited Zero-Trust Invitation Verification:**
   - OTPs are stored as HMAC-SHA256 digests (`otpHelper.hashOtp`) with a `10`-minute TTL (`expiresAt`) and atomic `attempts < 5` lockouts on both OTP and password checks (`429` after 5 failed attempts).
   - Device binding verifies BOTH client fingerprint header (`User-Agent` + `x-device-fingerprint` hash) AND a server-signed `HttpOnly` cookie (`vl_device`).
   - On any `device_mismatch` (`confidenceScore -= 50`, falling to `50 <= 50`) when `leakAction === 'freeze'` or `'destroy'`, access is rejected immediately without consuming click quota: `'freeze'` transitions the invitation to `status: 'frozen'`, while `'destroy'` transitions the link to `status: 'expired'` and the invitation to `status: 'revoked'`.
   - `/secure-view/:token?ticket=...` consumes a short-lived (`60s`) single-use hashed ticket atomically via `Invitation.findOneAndUpdate`.

6. **Real-Time Socket.IO Session & Room Isolation:**
   - Socket connections require a valid JWT whose live `User` document is `status !== 'banned'` and matches `tokenVersion`.
   - Banning or demoting a user increments `tokenVersion` and forcefully disconnects active sockets (`io.in('user:' + id).disconnectSockets(true)`).
   - Joining `user:<id>` requires `id === socket.userId || socket.userRole === 'admin'`; non-admins cannot receive `admin_new_click` or another user's `user_new_click` events.

7. **Live Governance State:**
   - Changes in `SystemSettings` (`maxLinkTTL`, `slugRegex`, `bannedKeywords`, `autoModeration`, `autoFlagBannedKeywords`, `allowAnonymousLinks`, `enableAnalytics`, `enableQRCodes`, dynamic rate limits) and `User` (`status`, `role`, `tokenVersion`) affect runtime authorization without server restart.

8. **Analytics Failure Non-Inflation:**
   - Analytics persistence and Socket.IO/webhook side effects occur *after* `consumeLinkQuota` succeeds and wrap in guarded try/catch blocks (`recordClickAnalyticsAndSocket`), ensuring analytics write failures cannot grant extra link accesses or undo quota consumption.

---

## 2. Authoritative Policy Precedence

Incoming access requests follow this strict ordered evaluation (`checkLinkPolicy`, `detectDirectAccessAttempt`, `requireZeroTrust`, `GET /r/:slug`):

| Priority | Policy Check | Outcome / HTTP Status | Consumes Quota? |
| :--- | :--- | :--- | :--- |
| **1** | **Document Existence** (`!link`) | `404 Not Found` | No |
| **2** | **Admin Block / Moderation Removal** (`status === 'blocked' \|\| moderationStatus === 'removed'`) | `403 Forbidden` | No |
| **3** | **Recipient-Bound Direct-Access Isolation** (`isRecipientBound` on `/r/:slug` or `/api/links/:slug`) | `403 Forbidden` + logs `SecurityEvent` | No |
| **4** | **Time Expiration Boundary** (`expiresAt && now >= expiresAt`) | `410 Gone` + idempotent `status = 'expired'` | No |
| **5** | **Scheduled Activation Boundary** (`scheduleStart && now < scheduleStart`) | `403 Forbidden` (`startsAt` returned on metadata API) | No |
| **6** | **Quota Exhaustion** (`status === 'expired'` or `limit > 0 && clicks >= limit`) | `410 Gone` | No |
| **7** | **Zero-Trust Invitation & Device Binding** (on `/api/zero-trust/*`: expiry, `frozen`/`revoked`/`pending`, cookie+fingerprint) | `403 Forbidden` (or `410` if link expired/quota full) | No |
| **8** | **Link Password Gate** (`link.password && !hasValidUnlockToken`) | Metadata API omits `targetUrl`; `/r/:slug` returns `401` | No |
| **9** | **Prefetch Protection** (`purpose` / `sec-purpose` / `x-moz` includes `prefetch` or `prerender`) | `204 No Content` (`Cache-Control: no-store`) | No |
| **10** | **Safe Preview Mode** (`showPreview && req.query.confirm !== '1'`) | `200 OK` CSP-sandboxed HTML preview | No |
| **11** | **Atomic Consumption & Conditional Redirect** | `200 OK` (API/HTML cloak/redirect) + analytics/webhooks | **Yes (+1)** |

---

## 3. Time Handling, Boundaries, and Daylight Saving Rules

- **Storage Format:** All timestamps (`expiresAt`, `scheduleStart`, `createdAt`, `otpExpiresAt`, `pendingViewTicketExpiresAt`) are persisted in MongoDB as UTC `Date` objects. Frontend `datetime-local` inputs are converted explicitly to ISO-8601 UTC (`new Date(input).toISOString()`) before submission and formatted back to local browser wall-clock time on edit forms (`toLocalDateTimeInputValue`).
- **Inclusive vs Exclusive Boundaries:**
  - `expiresAt` uses an **exclusive upper bound** (`expiresAt > now` to remain active; `now >= expiresAt` is expired and rejected with `410 Gone`). At `now === expiresAt`, access is denied immediately.
  - `scheduleStart` uses an **inclusive lower bound** (`scheduleStart <= now` to be active; `now < scheduleStart` is dormant and rejected with `403`). At `now === scheduleStart`, access is permitted immediately.
  - Conditional `timeOfDayRules` check `hour >= startHour && hour < endHour` for same-day ranges (`startHour <= endHour`), and `hour >= startHour || hour < endHour` for midnight-crossing windows (e.g., `22 -> 04`).
- **Immediate Enforcement Without Background TTL Reliance:** Link expiration (`now >= expiresAt`), OTP expiration (`now >= expiresAt`), and invitation expiration (`now >= expiresAt`) are evaluated synchronously against current server UTC clock (`new Date()`) on every request, and `activeLinks` dashboard analytics share `countCurrentlyActiveLinks` / `checkLinkPolicy` with the redirect engine. MongoDB TTL background indexes (`~60s` sweep granularity) are used only for asynchronous cleanup of `AuditLog`, `OTP`, and `OAuthCode` records—never for security cutoff enforcement.
