// server/services/linkPolicyValidator.js
const { validateHttpUrl, validateWebhookUrl } = require('../utils/urlValidator');
const { basicUrlSafetyCheck } = require('../scripts/urlSafety');

const VALID_VERIFICATION_METHODS = ['email_otp', 'password'];

/**
 * Validates conditional routing configuration URLs, time windows, and click bounds.
 */
function validateConditionalRedirectConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return { valid: true, value: undefined };
  if (!cfg.enabled) return { valid: true, value: { ...cfg, enabled: false } };

  const urlFields = [
    cfg.deviceRules?.mobileUrl,
    cfg.deviceRules?.desktopUrl,
    cfg.deviceRules?.tabletUrl,
    cfg.deviceRules?.botUrl,
    cfg.dayTypeRules?.weekdayUrl,
    cfg.dayTypeRules?.weekendUrl,
  ];

  for (const candidate of urlFields) {
    if (candidate) {
      const check = validateHttpUrl(String(candidate));
      if (!check.valid) {
        return { valid: false, message: `Invalid conditional redirect URL: ${check.message}` };
      }
    }
  }

  if (Array.isArray(cfg.timeOfDayRules)) {
    for (const rule of cfg.timeOfDayRules) {
      if (!rule?.url) {
        return { valid: false, message: 'Each time-of-day rule requires a destination URL.' };
      }
      const startHour = Number(rule.startHour);
      const endHour = Number(rule.endHour);
      if (
        !Number.isInteger(startHour) ||
        startHour < 0 ||
        startHour > 23 ||
        !Number.isInteger(endHour) ||
        endHour < 0 ||
        endHour > 24
      ) {
        return { valid: false, message: 'Time-of-day hours must be integers (start 0..23, end 0..24).' };
      }
      const check = validateHttpUrl(String(rule.url));
      if (!check.valid) {
        return { valid: false, message: `Invalid time-of-day rule URL: ${check.message}` };
      }
    }
  }

  if (Array.isArray(cfg.clickRules)) {
    for (const rule of cfg.clickRules) {
      if (!rule?.url) {
        return { valid: false, message: 'Each click rule requires a destination URL.' };
      }
      const minC = Number(rule.minClicks ?? 0);
      const maxC = rule.maxClicks !== null && rule.maxClicks !== undefined && rule.maxClicks !== ''
        ? Number(rule.maxClicks)
        : null;
      if (!Number.isFinite(minC) || minC < 0 || (maxC !== null && (!Number.isFinite(maxC) || maxC < minC))) {
        return { valid: false, message: 'Click rule ranges must be non-negative with maxClicks >= minClicks.' };
      }
      const check = validateHttpUrl(String(rule.url));
      if (!check.valid) {
        return { valid: false, message: `Invalid click rule URL: ${check.message}` };
      }
    }
  }

  return { valid: true, value: cfg };
}

/**
 * Validates and normalizes webhook SSRF protections, secret preservation, and event triggers.
 */
async function normalizeWebhookConfig(cfg, existingWebhook = null) {
  if (!cfg || typeof cfg !== 'object') {
    return { valid: true, value: undefined };
  }

  if (!cfg.enabled) {
    return {
      valid: true,
      value: {
        enabled: false,
        url: null,
        secret: null,
        triggers: {
          onFirstClick: false,
          onExpiry: false,
          onOneTimeComplete: false,
        },
      },
    };
  }

  const webhookValidation = await validateWebhookUrl(cfg.url);
  if (!webhookValidation.valid) {
    return { valid: false, message: webhookValidation.message };
  }

  let resolvedSecret = null;
  if (cfg.clearSecret === true) {
    resolvedSecret = null;
  } else if (typeof cfg.secret === 'string' && cfg.secret.trim()) {
    resolvedSecret = cfg.secret.trim().slice(0, 256);
  } else if (existingWebhook && existingWebhook.secret) {
    resolvedSecret = existingWebhook.secret;
  }

  return {
    valid: true,
    value: {
      enabled: true,
      url: webhookValidation.url,
      secret: resolvedSecret,
      triggers: {
        onFirstClick: Boolean(cfg.triggers?.onFirstClick),
        onExpiry: Boolean(cfg.triggers?.onExpiry),
        onOneTimeComplete: Boolean(cfg.triggers?.onOneTimeComplete),
      },
    },
  };
}

/**
 * Validates expiresAt and scheduleStart dates against maxLinkTTL and temporal ordering.
 */
function validateExpiresAndSchedule({
  expiresAt,
  scheduleStart,
  currentExpiresAt = null,
  currentScheduleStart = null,
  maxLinkTTL = 30,
  now = new Date(),
}) {
  let resolvedExpiresAt = currentExpiresAt;
  if (expiresAt !== undefined) {
    if (!expiresAt) {
      resolvedExpiresAt = null;
    } else {
      const parsed = new Date(expiresAt);
      if (Number.isNaN(parsed.getTime())) {
        return { valid: false, message: 'Invalid expiresAt date' };
      }
      const maxTtlDays = Number(maxLinkTTL) || 30;
      const maxAllowedExpiry = new Date(now.getTime() + maxTtlDays * 86400000 + 60000);
      if (parsed > maxAllowedExpiry) {
        return {
          valid: false,
          message: `Expiration cannot exceed platform limit of ${maxTtlDays} days`,
        };
      }
      resolvedExpiresAt = parsed;
    }
  }

  let resolvedScheduleStart = currentScheduleStart;
  if (scheduleStart !== undefined) {
    if (!scheduleStart) {
      resolvedScheduleStart = null;
    } else {
      const parsed = new Date(scheduleStart);
      if (Number.isNaN(parsed.getTime())) {
        return { valid: false, message: 'Invalid scheduleStart date' };
      }
      resolvedScheduleStart = parsed;
    }
  }

  if (resolvedExpiresAt && resolvedScheduleStart && resolvedScheduleStart >= resolvedExpiresAt) {
    return { valid: false, message: 'scheduleStart must be before expiresAt' };
  }

  return {
    valid: true,
    expiresAt: resolvedExpiresAt,
    scheduleStart: resolvedScheduleStart,
  };
}

/**
 * Evaluates URL heuristics and admin-configured banned keywords consistently on create & update.
 */
function evaluateLinkSafetyAndKeywords({ url, title = '', slug = '', settings, now = new Date() }) {
  const safety = basicUrlSafetyCheck(url);
  let bannedKeywordMatch = false;

  if (
    settings?.autoFlagBannedKeywords &&
    Array.isArray(settings.bannedKeywords) &&
    settings.bannedKeywords.length > 0
  ) {
    const corpus = `${url} ${title || ''} ${slug || ''}`.toLowerCase();
    bannedKeywordMatch = settings.bannedKeywords.some(
      (kw) => kw && corpus.includes(String(kw).toLowerCase())
    );
  }

  const autoEscalated = Boolean(settings?.autoModeration && safety.score >= 40);
  const shouldFlag = Boolean(safety.flagRecommended || bannedKeywordMatch || autoEscalated);

  let flagReason = null;
  if (bannedKeywordMatch) flagReason = 'banned_keyword_match';
  else if (safety.flagRecommended) flagReason = 'auto_flag_safety_scanner';
  else if (autoEscalated) flagReason = 'auto_moderation_medium_risk';

  return {
    safety,
    bannedKeywordMatch,
    shouldFlag,
    flagReason,
    flaggedAt: shouldFlag ? now : null,
  };
}

function sanitizeVerificationMethods(methods, isRecipientBound) {
  if (Array.isArray(methods)) {
    const cleaned = [...new Set(methods.filter((m) => VALID_VERIFICATION_METHODS.includes(m)))];
    if (cleaned.length > 0) return cleaned;
  }
  return isRecipientBound ? ['email_otp'] : [];
}

module.exports = {
  validateConditionalRedirectConfig,
  normalizeWebhookConfig,
  validateExpiresAndSchedule,
  evaluateLinkSafetyAndKeywords,
  sanitizeVerificationMethods,
};
