// server/middleware/ipBlocker.js
const net = require('net');
const SystemSettings = require('../models/SystemSettings');

// ip -> { ip, reason, blockedAt, expiresAt, timeoutHandle }
const blockedIPs = new Map();
// ip -> { count, lastSeen }
const suspiciousIPs = new Map();

let IP_BLOCKING_ENABLED = true;
let SUSPICIOUS_THRESHOLD = 500;
let BLOCK_DURATION = 10 * 60 * 1000;
const TRACKING_WINDOW = 60 * 1000;
const MAX_BLOCKED_IPS = 10000;
const MAX_SUSPICIOUS_IPS = 50000;

function evictOldestIfFull(map, maxSize, onEvict) {
  while (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const entry = map.get(oldestKey);
    if (onEvict) onEvict(entry);
    map.delete(oldestKey);
  }
}

function normalizeIp(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return '';
  let ip = rawIp.trim();
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIP(mapped) === 4) {
      ip = mapped;
    }
  }
  return ip;
}

const loadSettings = async () => {
  try {
    const settings = await SystemSettings.getSettings();
    if (settings) {
      IP_BLOCKING_ENABLED = settings.ipBlockingEnabled !== false;
      SUSPICIOUS_THRESHOLD = settings.suspiciousThreshold || 500;
      BLOCK_DURATION = (settings.blockDuration || 10) * 60 * 1000;
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.error('Failed to load IP blocker settings, using defaults:', err.message);
    }
  }
};

if (!global.reloadSettingsFunctions) {
  global.reloadSettingsFunctions = [];
}
global.reloadSettingsFunctions.push(loadSettings);

if (process.env.NODE_ENV !== 'test') {
  const reloadInterval = setInterval(loadSettings, 5 * 60 * 1000);
  if (reloadInterval.unref) reloadInterval.unref();

  const initialTimer = setTimeout(loadSettings, 2000);
  if (initialTimer.unref) initialTimer.unref();

  const cleanupInterval = setInterval(() => {
    const now = Date.now();
    for (const [ip, data] of suspiciousIPs.entries()) {
      if (now - data.lastSeen > TRACKING_WINDOW) {
        suspiciousIPs.delete(ip);
      }
    }
    for (const [ip, entry] of blockedIPs.entries()) {
      if (entry.expiresAt && entry.expiresAt.getTime() <= now) {
        if (entry.timeoutHandle) clearTimeout(entry.timeoutHandle);
        blockedIPs.delete(ip);
      }
    }
  }, TRACKING_WINDOW);
  if (cleanupInterval.unref) cleanupInterval.unref();
}

function getBlockedEntry(clientIP) {
  const entry = blockedIPs.get(clientIP);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt.getTime() <= Date.now()) {
    if (entry.timeoutHandle) clearTimeout(entry.timeoutHandle);
    blockedIPs.delete(clientIP);
    return null;
  }
  return entry;
}

/**
 * Middleware to block manually blocked or suspicious high-frequency IPs.
 * Note: never bypasses localhost in production; automatic burst detection is skipped
 * in NODE_ENV==='test' unless x-test-ip-blocker: true is explicitly provided.
 */
const ipBlocker = (req, res, next) => {
  const clientIP = normalizeIp(req.ip || req.socket?.remoteAddress || '');
  if (!clientIP) {
    return next();
  }

  // Always enforce explicit or active IP blocks regardless of host/environment
  const existingBlock = getBlockedEntry(clientIP);
  if (existingBlock) {
    return res.status(403).json({
      message: 'Access denied. Your IP has been blocked due to suspicious activity.',
      blocked: true,
    });
  }

  // Automatic burst tracking respects settings flag and avoids flaking automated test suites
  const shouldAutoCheck =
    IP_BLOCKING_ENABLED &&
    (process.env.NODE_ENV !== 'test' || req.headers['x-test-ip-blocker'] === 'true');

  if (!shouldAutoCheck) {
    return next();
  }

  const now = Date.now();
  const data = suspiciousIPs.get(clientIP);
  if (data) {
    if (now - data.lastSeen > TRACKING_WINDOW) {
      data.count = 1;
      data.lastSeen = now;
    } else {
      data.count += 1;
      data.lastSeen = now;

      if (data.count > SUSPICIOUS_THRESHOLD) {
        blockIP(clientIP, {
          reason: `Automatic threshold exceeded (${data.count} req/min)`,
          durationMs: BLOCK_DURATION,
        });
        suspiciousIPs.delete(clientIP);

        return res.status(403).json({
          message: 'Too many requests. Your IP has been temporarily blocked.',
          blocked: true,
        });
      }
    }
  } else {
    evictOldestIfFull(suspiciousIPs, MAX_SUSPICIOUS_IPS);
    suspiciousIPs.set(clientIP, { count: 1, lastSeen: now });
  }

  return next();
};

const blockIP = (rawIp, options = {}) => {
  const ip = normalizeIp(rawIp);
  if (!ip || net.isIP(ip) === 0) {
    throw Object.assign(new Error('Invalid IP address format'), { statusCode: 400 });
  }

  const existing = blockedIPs.get(ip);
  if (existing?.timeoutHandle) {
    clearTimeout(existing.timeoutHandle);
  } else {
    evictOldestIfFull(blockedIPs, MAX_BLOCKED_IPS, (e) => {
      if (e?.timeoutHandle) clearTimeout(e.timeoutHandle);
    });
  }

  const reason = String(options.reason || 'Manually blocked by admin').trim().slice(0, 200);
  const durationMs =
    typeof options.durationMs === 'number' && options.durationMs > 0
      ? options.durationMs
      : null;
  const blockedAt = new Date();
  const expiresAt = durationMs ? new Date(blockedAt.getTime() + durationMs) : null;

  let timeoutHandle = null;
  if (durationMs) {
    timeoutHandle = setTimeout(() => {
      blockedIPs.delete(ip);
    }, durationMs);
    if (timeoutHandle.unref) timeoutHandle.unref();
  }

  blockedIPs.set(ip, {
    ip,
    reason,
    blockedAt,
    expiresAt,
    timeoutHandle,
  });
  suspiciousIPs.delete(ip);

  return { ip, reason, blockedAt, expiresAt };
};

const unblockIP = (rawIp) => {
  const ip = normalizeIp(rawIp);
  const existing = blockedIPs.get(ip);
  if (existing?.timeoutHandle) {
    clearTimeout(existing.timeoutHandle);
  }
  return blockedIPs.delete(ip);
};

const getBlockedIPs = () => {
  const now = Date.now();
  const items = [];
  for (const [ip, entry] of blockedIPs.entries()) {
    if (entry.expiresAt && entry.expiresAt.getTime() <= now) {
      if (entry.timeoutHandle) clearTimeout(entry.timeoutHandle);
      blockedIPs.delete(ip);
    } else {
      items.push({
        ip: entry.ip,
        reason: entry.reason,
        blockedAt: entry.blockedAt,
        expiresAt: entry.expiresAt,
      });
    }
  }
  return items;
};

const getSuspiciousActivity = () => {
  const activity = [];
  for (const [ip, data] of suspiciousIPs.entries()) {
    activity.push({ ip, count: data.count, lastSeen: new Date(data.lastSeen) });
  }
  return activity.sort((a, b) => b.count - a.count);
};

const clearAllIPBlocksForTest = () => {
  for (const entry of blockedIPs.values()) {
    if (entry.timeoutHandle) clearTimeout(entry.timeoutHandle);
  }
  blockedIPs.clear();
  suspiciousIPs.clear();
};

const getIpBlockerStats = () => ({
  blockedCount: blockedIPs.size,
  suspiciousCount: suspiciousIPs.size,
  maxBlocked: MAX_BLOCKED_IPS,
  maxSuspicious: MAX_SUSPICIOUS_IPS,
});

module.exports = {
  ipBlocker,
  blockIP,
  unblockIP,
  getBlockedIPs,
  getSuspiciousActivity,
  normalizeIp,
  clearAllIPBlocksForTest,
  getIpBlockerStats,
  loadSettings,
};
