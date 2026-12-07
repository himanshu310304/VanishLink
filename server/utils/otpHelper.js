// server/utils/otpHelper.js
const crypto = require('crypto');
const { getConfig, timingSafeStringEqual } = require('../config/env');

function generateNumericOTP(digits = 6) {
  const min = 10 ** (digits - 1);
  const max = 10 ** digits;
  return crypto.randomInt(min, max).toString();
}

function hashOtp(email, purpose, code) {
  const { jwtSecret } = getConfig();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  return crypto
    .createHmac('sha256', jwtSecret)
    .update(`otp:${purpose}:${normalizedEmail}:${String(code || '').trim()}`)
    .digest('hex');
}

function verifyOtpHash(email, purpose, candidateCode, storedDigest) {
  if (!candidateCode || !storedDigest) return false;
  const candidateDigest = hashOtp(email, purpose, candidateCode);
  return timingSafeStringEqual(candidateDigest, storedDigest);
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function signHmacToken(payloadObj) {
  const { jwtSecret } = getConfig();
  const data = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', jwtSecret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyHmacToken(tokenStr) {
  if (!tokenStr || typeof tokenStr !== 'string') return null;
  const parts = tokenStr.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const { jwtSecret } = getConfig();
  const expectedSig = crypto.createHmac('sha256', jwtSecret).update(data).digest('base64url');
  if (!timingSafeStringEqual(sig, expectedSig)) return null;
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

module.exports = {
  generateNumericOTP,
  hashOtp,
  verifyOtpHash,
  sha256Hex,
  signHmacToken,
  verifyHmacToken,
};
