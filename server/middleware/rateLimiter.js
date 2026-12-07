// server/middleware/rateLimiter.js
const rateLimit = require('express-rate-limit');
const SystemSettings = require('../models/SystemSettings');

const rateConfig = {
  generalWindowMs: 15 * 60 * 1000,
  generalMax: 1000,
  authWindowMs: 15 * 60 * 1000,
  authMax: 20,
  linkCreationWindowMs: 60 * 60 * 1000,
  linkCreationMax: 100,
};

// Never bypass localhost in production/development; only bypass automated tests
// unless rate limiting is explicitly opted in for limiter verification tests.
const shouldSkipInTest = (req) => {
  return (
    process.env.NODE_ENV === 'test' &&
    process.env.TEST_RATE_LIMIT !== 'true' &&
    req.headers['x-test-rate-limit'] !== 'true'
  );
};

function createGeneralLimiter(windowMs, max) {
  return rateLimit({
    windowMs,
    max,
    message: { message: 'Too many requests from this IP, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
    skip: shouldSkipInTest,
  });
}

function createAuthLimiter(windowMs, max) {
  return rateLimit({
    windowMs,
    max,
    message: { message: 'Too many authentication attempts, please try again after 15 minutes.' },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    skip: shouldSkipInTest,
  });
}

function createLinkCreationLimiter(windowMs, max) {
  return rateLimit({
    windowMs,
    max,
    message: { message: 'Too many links created, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
    skip: shouldSkipInTest,
  });
}

let activeGeneralLimiter = createGeneralLimiter(rateConfig.generalWindowMs, rateConfig.generalMax);
let activeAuthLimiter = createAuthLimiter(rateConfig.authWindowMs, rateConfig.authMax);
let activeLinkCreationLimiter = createLinkCreationLimiter(
  rateConfig.linkCreationWindowMs,
  rateConfig.linkCreationMax
);

const loadSettings = async () => {
  try {
    const settings = await SystemSettings.getSettings();
    if (!settings) return;

    const nextGeneralWin = settings.rateLimitGeneral?.windowMs || rateConfig.generalWindowMs;
    const nextGeneralMax = settings.rateLimitGeneral?.max || rateConfig.generalMax;
    if (nextGeneralWin !== rateConfig.generalWindowMs || nextGeneralMax !== rateConfig.generalMax) {
      rateConfig.generalWindowMs = nextGeneralWin;
      rateConfig.generalMax = nextGeneralMax;
      activeGeneralLimiter = createGeneralLimiter(nextGeneralWin, nextGeneralMax);
    }

    const nextAuthWin = settings.rateLimitAuth?.windowMs || rateConfig.authWindowMs;
    const nextAuthMax = settings.rateLimitAuth?.max || rateConfig.authMax;
    if (nextAuthWin !== rateConfig.authWindowMs || nextAuthMax !== rateConfig.authMax) {
      rateConfig.authWindowMs = nextAuthWin;
      rateConfig.authMax = nextAuthMax;
      activeAuthLimiter = createAuthLimiter(nextAuthWin, nextAuthMax);
    }

    const nextLinkWin = settings.rateLimitLinkCreation?.windowMs || rateConfig.linkCreationWindowMs;
    const nextLinkMax = settings.rateLimitLinkCreation?.max || rateConfig.linkCreationMax;
    if (nextLinkWin !== rateConfig.linkCreationWindowMs || nextLinkMax !== rateConfig.linkCreationMax) {
      rateConfig.linkCreationWindowMs = nextLinkWin;
      rateConfig.linkCreationMax = nextLinkMax;
      activeLinkCreationLimiter = createLinkCreationLimiter(nextLinkWin, nextLinkMax);
    }
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.error('Failed to load rate limiter settings, using defaults:', err.message);
    }
  }
};

if (!global.reloadSettingsFunctions) {
  global.reloadSettingsFunctions = [];
}
global.reloadSettingsFunctions.push(loadSettings);

global.reloadSettings = async () => {
  if (global.reloadSettingsFunctions) {
    for (const fn of global.reloadSettingsFunctions) {
      await fn();
    }
  }
};

if (process.env.NODE_ENV !== 'test') {
  const interval = setInterval(loadSettings, 5 * 60 * 1000);
  if (interval.unref) interval.unref();

  const initial = setTimeout(loadSettings, 2000);
  if (initial.unref) initial.unref();
}

const generalLimiter = (req, res, next) => activeGeneralLimiter(req, res, next);
const authLimiter = (req, res, next) => activeAuthLimiter(req, res, next);
const linkCreationLimiter = (req, res, next) => activeLinkCreationLimiter(req, res, next);

const unlockLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { message: 'Too many password unlock attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  skip: shouldSkipInTest,
});

const redirectLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 1000,
  message: { message: 'Too many redirect attempts detected.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: shouldSkipInTest,
});

module.exports = {
  generalLimiter,
  authLimiter,
  linkCreationLimiter,
  unlockLimiter,
  redirectLimiter,
  loadSettings,
};
