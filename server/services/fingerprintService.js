// server/services/fingerprintService.js
const crypto = require('crypto');
const { sha256Hex, verifyHmacToken } = require('../utils/otpHelper');

const DEVICE_COOKIE_NAME = 'vl_device';

function parseCookies(cookieHeader = '') {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

exports.DEVICE_COOKIE_NAME = DEVICE_COOKIE_NAME;
exports.parseCookies = parseCookies;

/**
 * Extracts and verifies the HMAC-signed HttpOnly device cookie payload for a given invitation.
 */
exports.extractDeviceCookiePayload = (req, invitationId) => {
  const cookies = parseCookies(req.headers.cookie);
  const rawCookie = cookies[DEVICE_COOKIE_NAME];
  if (!rawCookie) return null;

  const payload = verifyHmacToken(rawCookie);
  if (!payload || payload.type !== 'zt_device') return null;
  if (invitationId && String(payload.inv) !== String(invitationId)) return null;
  if (!payload.dt) return null;

  return payload;
};

exports.extractVerifiedDeviceToken = (req, invitationId) => {
  const payload = exports.extractDeviceCookiePayload(req, invitationId);
  return payload ? String(payload.dt) : null;
};

exports.getClientProvidedFingerprint = (req, cookiePayload = null) => {
  const explicitFp =
    req.body?.deviceFingerprint ||
    req.headers['x-device-fingerprint'] ||
    req.query?.fp;

  return explicitFp || cookiePayload?.fp || 'no-client-fp';
};

/**
 * Generates a deterministic SHA-256 fingerprint combining client-provided fingerprint and User-Agent.
 */
exports.generateFingerprint = (req, cookiePayload = null) => {
  const resolvedCookie = cookiePayload || exports.extractDeviceCookiePayload(req);
  const clientProvidedFP = exports.getClientProvidedFingerprint(req, resolvedCookie);

  const rawData = [
    String(clientProvidedFP),
    req.headers['user-agent'] || 'unknown-ua',
  ].join('|');

  return crypto.createHash('sha256').update(rawData).digest('hex');
};

/**
 * Validates BOTH the device fingerprint hash AND the signed HttpOnly device token cookie.
 */
exports.matchDevice = (req, invitation) => {
  const trusted = invitation?.trustedDevice;
  if (!trusted || !trusted.fingerprint) return false;

  const cookiePayload = exports.extractDeviceCookiePayload(req, invitation._id);
  const fpMatch = exports.generateFingerprint(req, cookiePayload) === trusted.fingerprint;
  if (!fpMatch) return false;

  if (trusted.deviceTokenHash) {
    if (!cookiePayload || !cookiePayload.dt) return false;
    return sha256Hex(String(cookiePayload.dt)) === trusted.deviceTokenHash;
  }

  return true;
};
