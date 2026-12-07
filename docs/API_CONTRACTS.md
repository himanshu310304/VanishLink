# VanishLink REST & Real-Time API Contracts

This specification documents the canonical request, response, error, authentication, and redaction contracts shared by the React SPA (`src/`) and Express + Socket.IO server (`server/`).

---

## 1. Transport, Authentication & Error Conventions

- **Base API Prefix:** `/api` (`VITE_API_URL`, default `http://localhost:5050/api`).
- **Authentication:** `Authorization: Bearer <jwt>` (`7d` TTL, signed with `HS256`). Tokens encode `{ sub, email, role, tokenVersion }`.
- **Unlock & Device Cookies (`HttpOnly`, `SameSite=Lax`, `Secure` in production):**
  - `vl_unlock_<sha256_prefix(slug)>`: HMAC-signed unlock token bound to `{ slug, pwv: passwordVersion, exp }` (`15m`).
  - `vl_device`: HMAC-signed device binding token bound to `{ inv, dt, fp }` (`30d`).
- **Standard Error Responses:** Non-2xx responses return JSON `{ "message": string, ... }` (public link metadata / policy errors also include `"status": "not_found" | "blocked" | "expired" | "scheduled"` and `"reason": string`). Malformed `%`-encoded route parameters (`URIError`) return `400 { "message": "Malformed URL encoding in request" }`.
- **Input Sanitization & Query Allowlists:** Prototype-pollution keys (`$gt`, `__proto__`, `constructor`, `prototype`, dotted `.$`) are stripped on request bodies/params. Query strings (`req.query`) containing MongoDB operators, `[$op]` bracket operators, JSON selector payloads, prototype-pollution keys, unsupported keys, or invalid non-scalar filter types fail cleanly with HTTP `400` to prevent silent filter broadening. Route `:id` / `:linkId` / `:adminId` params must be valid 24-hex Mongo ObjectIds (`400 Invalid <param> ID`).

---

## 2. Authentication Routes (`/api/auth`)

| Method & Path | Auth | Request Payload / Query | Success Response (`2xx`) | Key Errors |
| :--- | :--- | :--- | :--- | :--- |
| `POST /api/auth/register/initiate` | Public | `{ name, email, password, role?, adminSecurityKey? }` | `200 { message, email, mode, devCode? }` | `400`, `403`, `409` |
| `POST /api/auth/register/verify` | Public | `{ email, code }` | `201 { token, user }` | `400`, `401`, `429` |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { token, user }` OR `200 { requiresTwoFactor: true, email, message, mode, devCode? }` | `400`, `401`, `403` (banned) |
| `POST /api/auth/login/verify-2fa` | Public | `{ email, code }` | `200 { token, user }` | `400`, `401`, `403`, `429` |
| `GET /api/auth/me` | JWT | — | `200 { user }` (live DB profile minus `password`) | `401`, `403` |
| `POST /api/auth/logout` | JWT | — | `200 { message }` (increments `tokenVersion`) | `401` |
| `POST /api/auth/forgot-password` | Public | `{ email }` | `200 { message, mode, devCode? }` (uniform response) | `400` |
| `POST /api/auth/reset-password` | Public | `{ email, code, newPassword }` | `200 { message }` (increments `tokenVersion`) | `400`, `401`, `403` (banned), `429` |
| `PATCH /api/auth/change-password` | JWT | `{ currentPassword, newPassword }` | `200 { message, token }` (rotated JWT!) | `400`, `401` |
| `PATCH /api/auth/update-profile` | JWT | `{ name }` | `200 { user }` | `400`, `401` |
| `PATCH /api/auth/update-avatar` | JWT | `{ avatar }` (`https://` or `data:image/(png\|jpeg\|jpg\|webp\|gif);base64,...`, <=2MB) | `200 { user }` | `400`, `401` |
| `DELETE /api/auth/delete-account` | JWT | — | `200 { message, deletedLinks }` | `401` |
| `POST /api/auth/oauth/exchange` | Public | `{ code }` (one-time 60s code) | `200 { token, user }` | `400`, `401`, `403` |

---

## 3. Link Management, Public Discovery & Redirects

| Method & Path | Auth | Contract Details & Redactions |
| :--- | :--- | :--- |
| `GET /api/links` | JWT | Lists caller's links sorted `-createdAt` (`password` stripped by DTO `toJSON`; `hasPassword: boolean`, `webhookConfig.hasSecret: boolean`, `webhookConfig.secret` removed). |
| `GET /api/links/public` | JWT | Lists active, non-removed public links without passwords or recipient binding (`limit: 500`, excluding exhausted click budgets, future `scheduleStart`, and expired timestamps). Omits `ownerEmail`, `createdBy`, and `webhookConfig`; masks `creatorName` as `'Anonymous'` if owner set `privacy.showCreatorName === false`. |
| `GET /api/links/similar` | JWT | Query `{ url, title?, metaDescription? }`. Recommends top-5 active non-blocked public unpassworded non-user links (ignores `?ownerEmail=` query parameter, deriving exclusion from `req.user`). |
| `POST /api/links` | Optional JWT (`allowAnonymousLinks=true`) or Required JWT | Body `{ targetUrl, slug?, title?, metaDescription?, visibility?, isOneTime?, maxClicks?, expiresAt?, scheduleStart?, password?, showPreview?, collection?, creatorName?, isRecipientBound?, allowedVerificationMethods?, deviceBindingMode?, leakAction?, conditionalRedirect?, webhookConfig? }`. Enforces HTTP(S) validation, SSRF-safe webhook validation, `maxLinkTTL`, `slugRegex`, `bannedKeywords`, `autoModeration`, and authenticated user's `autoDestructRules` (`expireAfterDays`, `destroyOnFirstClick`) & `privacy.showCreatorName`. |
| `PUT /api/links/:id` | JWT (Owner/Admin) | Same validation rules + supports `clearPassword: true` or empty `password` to remove link password (`passwordVersion += 1`), or preserves existing webhook secret when `webhookConfig.secret` is omitted. |
| `PATCH /api/links/:id/favorite` | JWT (Owner/Admin) | Toggles `isFavorite`, returns `200` serialized link. |
| `DELETE /api/links/:id` | JWT (Owner/Admin) | Cascade deletes `Link`, `AnalyticsEvent`, `FlagReport`, `Invitation`, `InvitationEvent`, `SecurityEvent`. |
| `GET /api/links/:slug` | Public | Policy-checked metadata (`targetUrl` & `conditionalRedirect` **withheld** when `hasPassword && !hasValidUnlockToken`). Strips `ownerEmail` & `webhookConfig`; masks `creatorName` when `showCreatorName === false`. |
| `POST /api/links/:slug/unlock` | Public | `{ password }` -> sets `HttpOnly` `vl_unlock_<prefix>` cookie and returns `{ unlocked: true, unlockToken, link }`. |
| `GET /r/:slug` | Public | Enforces prefetch bypass (`204`), policy (`403`/`404`/`410`), direct-access ZT block (`403`), unlock check (`401`), CSP preview screen (`showPreview && confirm !== '1'`), atomic consume, conditional routing, analytics, webhooks, and cloaked iframe/embed HTML. |

---

## 4. Settings, Analytics, Moderation, Zero-Trust & Admin APIs

- **Public Feature Flags:** `GET /api/settings/public` (Public) -> `{ enableAnalytics, enableQRCodes, allowAnonymousLinks, maxLinkTTL }`.
- **User Settings (`/api/settings`):** All private endpoints require JWT and return `403` on mismatched `?email=` or body email targeting another user (`GET /api/settings`, `PUT /api/settings/notifications`, `PUT /api/settings/preferences`, `PUT /api/settings/security-advanced`, `GET /api/settings/export` with passwords/secret fields stripped, `POST /api/settings/reset-data`, `DELETE /api/settings/delete-account`). Email alerts for `emailOnDestruction`, `suspiciousActivity`, and `notifyFailedAttempt` dispatch non-blockingly via `emailService.sendNotificationEmail`; `notifyNewDevice` is documented as unsupported under stateless JWT sessions.
- **Analytics:** `GET /api/analytics` (JWT) -> Returns `403 { message }` when `SystemSettings.enableAnalytics === false`; otherwise aggregates owned-link metrics `{ total, activeLinks, mobile, topLocation, timeline, geo }` where `activeLinks` uses the unified lifecycle rules (`countCurrentlyActiveLinks`: status, moderation, schedule window, expiration, click quota, and non-frozen Zero-Trust status).
- **Moderation (`/api/moderation`):**
  - `POST /api/moderation/report` (JWT): Rejects non-string inputs (`400`), self-reports (`400`), and duplicate open reports by the same user (`409`). Respects `SystemSettings.autoModeration`.
  - `GET /api/moderation/my-reports` (JWT): Populates `linkDetails` and `reviewedBy` (`{ _id, name, email }`).
  - `GET /api/moderation/reports` & `/stats` & `PATCH /api/moderation/reports/:id` (Admin JWT): Aggregation-weighted priority sorting (`CRITICAL > HIGH > MEDIUM > LOW`), `HIGH`/`CRITICAL` high-priority counters, atomic link block/delete sync, and `AuditLog` entries.
- **Zero-Trust (`/api/links/:linkId/invitations/*` & `/api/zero-trust/*`):**
  - Owner CRUD (`/api/links/:linkId/invitations`, `PATCH .../:invId/status`, `DELETE .../:invId`, `/security-events`).
  - Recipient endpoints (`/invitation/:token`, `/request-otp`, `/verify`, `/register-device`, `/access/:token`, and `/secure-view/:token?ticket=...`).
- **Admin Governance (`/api/admin/*`):**
  - `GET /api/admin/overview`, `GET/PATCH/DELETE /api/admin/links/*` (`POST /rescan-safety` preserves admin/moderation flags), `GET/POST/PATCH /api/admin/users/*` (disconnects Socket.IO sessions on ban/role change and writes `'CREATE_USER'` audit log), `GET/PATCH /api/admin/settings` (validates editable keys and types), `POST /api/admin/security/block-ip` (validates IP + positive numeric `durationMinutes`), `GET /api/admin/security/blocked-ips`, `POST /api/admin/security/unblock-ip`, `GET /api/admin/audit-logs` (allowlisted scalar filters, `availableActions` dynamically sourced from `AuditLog` schema + distinct logs, ObjectId check on `adminId`, escaped regex, secret/password redaction).
- **Webhooks (`X-VanishLink-Signature`):** Outbound `POST` payloads include `X-VanishLink-Event`, `X-VanishLink-Timestamp`, and HMAC-SHA256 signature `X-VanishLink-Signature: sha256=<hex>` over raw JSON body (never sending plaintext secret headers).
- **Health & Readiness:** `GET /api/health` and `GET /api/ready` return `200` when MongoDB `readyState === 1`, else `503`.
