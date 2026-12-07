// server/utils/urlValidator.js
const dns = require('dns').promises;
const net = require('net');

const MAX_URL_LENGTH = 2048;

function validateHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { valid: false, message: 'URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, message: 'URL is required.' };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { valid: false, message: `URL exceeds maximum length of ${MAX_URL_LENGTH} characters.` };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, message: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      message: 'Invalid URL protocol. Only http: and https: are allowed.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      message: 'URLs containing embedded credentials are not allowed.',
    };
  }

  return { valid: true, url: trimmed, urlObj: parsed };
}

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegex(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0);
}

function isBlockedIpv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return true;

  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8 "this network"
  if (first === 10) return true; // 10.0.0.0/8 RFC1918
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 RFC1918
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (first === 192 && second === 0 && ((n >>> 8) & 0xff) === 2) return true; // TEST-NET-1
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 RFC1918
  if (first === 198 && (second === 18 || second === 19)) return true; // benchmarking
  if (first >= 224) return true; // multicast + reserved

  return false;
}

function isBlockedIpAddress(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') return true;
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) {
    return isBlockedIpv4(ip);
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) {
        return isBlockedIpv4(mapped);
      }
      // Handle hex-encoded IPv4-mapped IPv6 like ::ffff:7f00:1
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isBlockedIpv4(v4);
        }
      }
      return true;
    }
    // Unique local addresses (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    const firstHex = lower.split(':')[0] || '';
    const firstVal = parseInt(firstHex, 16);
    if (Number.isNaN(firstVal)) return true;
    if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (lower.startsWith('2001:db8:')) return true; // documentation
    return false;
  }
  return true;
}

function isBlockedHostnameSyntax(hostname) {
  const host = (hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  return false;
}

async function validateWebhookUrl(rawUrl, options = {}) {
  const baseCheck = validateHttpUrl(rawUrl);
  if (!baseCheck.valid) {
    return { valid: false, message: baseCheck.message };
  }

  const { urlObj } = baseCheck;
  const hostname = urlObj.hostname.replace(/^\[|\]$/g, '');

  if (isBlockedHostnameSyntax(hostname)) {
    return { valid: false, message: 'Webhook URL host is not permitted.' };
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      return { valid: false, message: 'Webhook URL cannot target loopback, private, or link-local IP addresses.' };
    }
    return { valid: true, url: baseCheck.url, urlObj, resolvedAddresses: [{ address: hostname, family: net.isIP(hostname) }] };
  }

  if (options.skipDnsResolution) {
    return { valid: true, url: baseCheck.url, urlObj, resolvedAddresses: [] };
  }

  const lookupFn = options.lookupFn || ((host) => dns.lookup(host, { all: true }));
  let records;
  try {
    records = await lookupFn(hostname);
  } catch {
    return { valid: false, message: 'Webhook hostname could not be resolved.' };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { valid: false, message: 'Webhook hostname resolved to no addresses.' };
  }

  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      return {
        valid: false,
        message: 'Webhook URL resolves to a prohibited private, loopback, or link-local IP address.',
      };
    }
  }

  return { valid: true, url: baseCheck.url, urlObj, resolvedAddresses: records };
}

module.exports = {
  validateHttpUrl,
  validateWebhookUrl,
  escapeHtml,
  escapeRegex,
  isBlockedIpAddress,
};
