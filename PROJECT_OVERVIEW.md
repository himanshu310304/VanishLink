# VanishLink - Project Overview & Interview Guide

This document provides a comprehensive breakdown of the VanishLink project. It is designed to explain the core concept, the problems it solves, its advantages and disadvantages, and includes a dedicated section for technical interviews to help you explain the project to recruiters or engineering managers.

---

## 1. What is this project?
**VanishLink** is a highly secure, time-sensitive URL sharing and secret management platform. It allows users to create encrypted links that only become active under specific conditions (like a timer) or self-destruct after being viewed or after a certain time expires.

It acts as a digital "Dead Man's Switch" for data: if the creator doesn't intervene, or if a timer runs out, the data is automatically released, destroyed, or locked behind a password.

## 2. What does it do?
The core functionality of the platform includes:
- **Scheduled Links:** Links that remain dormant and only become accessible at a specific date and time in the future.
- **Self-Destructing Links (Burn after reading):** Links that automatically delete themselves permanently from the database the moment they are viewed.
- **Password-Protected Payloads:** Adding an encrypted layer to the link, requiring the recipient to have a password to view the destination.
- **Analytics & Tracking:** Tracking how many times a link was clicked, where the clicks came from, and reporting unauthorized access attempts.
- **Robust Admin Dashboard:** A complete administrative suite to monitor users, moderate reported links, block malicious IP addresses, and manage rate limiting rules dynamically.

---

## 3. What problems does it solve?
In the modern digital age, sharing sensitive information (passwords, API keys, private documents, whistleblowing data) over standard messaging apps or email is inherently insecure. 

**VanishLink solves:**
1. **The "Forever Data" Problem:** Messages in Slack or Email live forever. If an account is hacked years later, old secrets are exposed. VanishLink links guarantee the data is deleted from the universe after it is read.
2. **Unauthorized Forwarding:** If you send a sensitive link to a contractor, they could forward it to someone else. With single-view self-destructing links, if a second person clicks it, the data is already gone.
3. **Future Information Release:** If a user wants to ensure data (like a will, a press release, or a timed announcement) is only accessible *after* a specific time, regardless of whether the user is online to send it.

---

## 4. Pros and Cons

### Pros (Advantages)
- **High Security:** Passwords are hashed with `bcryptjs`, and expired links atomically transition to `status: 'expired'` so destinations become inaccessible (`410`) while preserving audit/analytics history until explicit deletion.
- **Defense in Depth:** Built-in IP blocking, brute-force rate limiters, and JWT authentication ensure the API is hardened against bots and attackers.
- **Decoupled Architecture:** Using React for the frontend and Express/Node.js for the backend means the platform is highly scalable and mobile-app ready.
- **Dynamic Configuration:** Admins can change rate limits and security thresholds live from the dashboard without needing to restart the server.

### Cons (Disadvantages/Trade-offs)
- **No Account Recovery for Secrets:** If a user loses the password to a specific link, the data cannot be recovered, not even by the database administrator.
- **Statefulness in Security:** Currently, the IP Blocker uses in-memory tracking (RAM). If the server crashes and restarts, the active block list is wiped clean. (This is a trade-off for blazing fast performance).
- **Reliance on Central Server:** It is not currently decentralized (like Blockchain), meaning users must trust the central server to properly execute the destruction of the data.

---

## 5. Interview Guide: How to talk about this project

If you are discussing this project in a software engineering interview, here are the key talking points, architectural decisions, and potential questions you might be asked.

### Key Technical Achievements to Highlight
* **"I built a custom Security & IP Blocking Middleware."** 
  Explain how you didn't just rely on basic packages, but built a custom middleware (`ipBlocker.js`) that tracks request frequency per IP using an in-memory `Map`, and completely blocks malicious traffic before it ever hits the database.
* **"I implemented Dynamic Rate Limiting."** 
  Explain how your `rateLimiter.js` isn't hardcoded. It fetches limits (like 20 auth attempts / 15 mins) directly from MongoDB, allowing admins to throttle traffic live from a React dashboard during an attack.
* **"I separated concerns using a RESTful Architecture."** 
  Explain your folder structure. You used a classic MVC-style backend (Models, Routes, Middleware) and connected it to a component-based React frontend using Axios.

### Common Interview Questions & How to Answer Them

**Q1: How do you handle database optimization and expiration lifecycle?**
*Answer:* "Short links enforce `expiresAt` checks atomically inside our conditional query (`consumeLinkQuota` via `findOneAndUpdate`) and transition cleanly to `status: 'expired'`, preserving link history for analytics and audit integrity while preventing expired redirects. Short-lived ephemeral collections (`OTP`, `OAuthCode`) and 90-day `AuditLog` records use native MongoDB TTL indexes for zero-overhead cleanup, and high-frequency dashboard queries use compound indexes (`{ ownerEmail: 1, createdAt: -1 }`, `{ createdBy: 1, createdAt: -1 }`, `{ link: 1, createdAt: -1 }`)."

**Q2: What happens if your server restarts? Don't you lose your blocked IPs?**
*Answer:* "Yes, currently the `blockedIPs` Map (`{ ip, reason, blockedAt, expiresAt }`) and rate-limit counters are held in process memory for zero extra infrastructure latency. For multi-instance horizontal scaling, the next step is moving rate-limit and IP block state into a shared Redis store."

**Q3: How do you secure the Admin Dashboard?**
*Answer:* "I implemented database-backed Role-Based Access Control (RBAC). Auth middleware verifies the HS256 JWT signature, checks that the user still exists in MongoDB, verifies `status !== 'banned'`, and matches the token's `tokenVersion` against the user record so bans, logouts, and password resets revoke active tokens immediately. Admin routes also enforce `requireAdmin` on the server alongside React route guards on the client."

**Q4: How did you solve the problem of the React Router catching backend API requests?**
*Answer:* "I kept a strict separation of paths. Backend API and redirect endpoints run under `/api/`, `/r/:slug`, and `/secure-view/:token`. The React router handles everything else, placing a catch-all route `/:slug` at the bottom of the router so the frontend can check link metadata (`GET /api/links/:slug`), prompt for passwords or preview confirmation when enabled, and forward confirmed visits to `/r/:slug`."

---

## 6. Future Scope

While VanishLink is already a robust platform, there are several exciting avenues for future development and scaling:

1. **End-to-End Encryption (E2EE):** Instead of encrypting payloads purely on the server, the frontend could encrypt the data before sending it. The decryption key could be stored in the URL hash (e.g., `vanishlink.com/secret#key123`). Since URL hashes are never sent to the server, the backend would literally be incapable of reading the stored secrets (Zero-Knowledge Architecture).
2. **Redis Integration:** Moving the in-memory rate limiter and IP blocker to a Redis cluster. This would allow the application to scale horizontally across multiple Node.js instances behind a load balancer while sharing a centralized state of blocked IPs.
3. **Self-Destructing File Uploads:** Expanding beyond text payloads to allow users to share encrypted files or images, utilizing AWS S3 lifecycle rules to physically delete the files when the timer expires.
4. **Real-time Notifications:** Integrating WebSockets (Socket.io) to instantly notify the sender the exact millisecond their recipient opens the self-destructing link.
5. **Two-Factor Authentication (2FA):** Implementing TOTP-based (Authenticator App) two-factor authentication for both standard users and admin accounts to further harden account security.
