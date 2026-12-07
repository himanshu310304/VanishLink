// server/config/env.js
const path = require('path');
const crypto = require('crypto');

const isTestEnv = () => process.env.NODE_ENV === 'test';

// Never auto-load server/.env in test mode or when SKIP_DOTENV=true so test/E2E servers stay isolated.
if (!isTestEnv() && process.env.SKIP_DOTENV !== 'true') {
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
}

const TEST_JWT_FALLBACK = 'vanishlink-isolated-test-jwt-secret-key-min-32-chars';
const TEST_ADMIN_KEY_FALLBACK = 'vanishlink-isolated-test-admin-key';

function getConfig() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const inTest = nodeEnv === 'test';

  const mongoUri =
    process.env.MONGO_URI ||
    (inTest ? 'mongodb://127.0.0.1:27017/vanishlink_test' : 'mongodb://127.0.0.1:27017/vanishlink');

  if (inTest && mongoUri.startsWith('mongodb+srv://') && process.env.ALLOW_REMOTE_TEST_DB !== 'true') {
    throw new Error('Refusing to run test suite against a remote mongodb+srv:// URI.');
  }

  const jwtSecret = process.env.JWT_SECRET || (inTest ? TEST_JWT_FALLBACK : '');
  const adminSecurityKey = process.env.ADMIN_SECURITY_KEY || (inTest ? TEST_ADMIN_KEY_FALLBACK : '');

  if (!inTest) {
    if (!jwtSecret || jwtSecret.trim().length < 16) {
      throw new Error('FATAL: JWT_SECRET environment variable must be configured (minimum 16 characters).');
    }
    if (!adminSecurityKey || adminSecurityKey.trim().length < 8) {
      throw new Error('FATAL: ADMIN_SECURITY_KEY environment variable must be configured (minimum 8 characters).');
    }
  }

  const trustProxyRaw = process.env.TRUST_PROXY_HOPS;
  const trustProxyHops =
    trustProxyRaw === 'false' || trustProxyRaw === '0'
      ? false
      : Number.isInteger(Number(trustProxyRaw)) && Number(trustProxyRaw) > 0
        ? Number(trustProxyRaw)
        : 1;

  return {
    nodeEnv,
    isTest: inTest,
    isProduction: nodeEnv === 'production',
    port: Number(process.env.PORT) || 5050,
    mongoUri,
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
    trustProxyHops,
    jwtSecret,
    adminSecurityKey,
    emailUser: process.env.EMAIL_USER || '',
    emailPass: process.env.EMAIL_PASS || '',
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:5050/api/auth/google/callback',
    allowMockOAuth: !nodeEnv.includes('prod') && process.env.ALLOW_MOCK_OAUTH === 'true',
    allowDevOtpResponse:
      nodeEnv !== 'production' && (inTest || process.env.ALLOW_DEV_OTP_RESPONSE !== 'false'),
  };
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  getConfig,
  timingSafeStringEqual,
};
