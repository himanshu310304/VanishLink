// server/models/SystemSettings.js
const mongoose = require('mongoose');

const systemSettingsSchema = new mongoose.Schema({
  _id: {
    type: String,
    default: 'system_settings',
  },

  // Global Defaults
  maxLinkTTL: {
    type: Number,
    default: 30,
    min: 1,
    max: 365,
  },
  slugRegex: {
    type: String,
    default: '^[a-zA-Z0-9-_]+$',
  },
  allowAnonymousLinks: {
    type: Boolean,
    default: false,
  },
  requireEmailVerification: {
    type: Boolean,
    default: true,
  },

  // Rate Limiting
  rateLimitGeneral: {
    windowMs: { type: Number, default: 15 * 60 * 1000 },
    max: { type: Number, default: 1000 },
  },
  rateLimitAuth: {
    windowMs: { type: Number, default: 15 * 60 * 1000 },
    max: { type: Number, default: 20 },
  },
  rateLimitLinkCreation: {
    windowMs: { type: Number, default: 60 * 60 * 1000 },
    max: { type: Number, default: 100 },
  },

  // Security
  ipBlockingEnabled: {
    type: Boolean,
    default: true,
  },
  suspiciousThreshold: {
    type: Number,
    default: 500,
    min: 10,
    max: 100000,
  },
  blockDuration: {
    type: Number,
    default: 10, // minutes
    min: 1,
    max: 10080,
  },

  // Moderation
  bannedKeywords: {
    type: [String],
    default: [],
  },
  autoFlagBannedKeywords: {
    type: Boolean,
    default: true,
  },

  // Features
  enableAnalytics: {
    type: Boolean,
    default: true,
  },
  enableQRCodes: {
    type: Boolean,
    default: true,
  },

  // Content Moderation
  autoModeration: {
    type: Boolean,
    default: false,
  },

  // Metadata
  lastUpdated: {
    type: Date,
    default: Date.now,
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  },
});

function isSafeSlugRegexPattern(pattern) {
  if (typeof pattern !== 'string') return false;
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 128) return false;
  // Reject obvious nested quantifiers (basic ReDoS defense)
  if (/(\+|\*|\{[^}]+\})\s*\??\s*\)(\+|\*|\{)/.test(trimmed)) return false;
  try {
    new RegExp(trimmed);
    return true;
  } catch {
    return false;
  }
}

systemSettingsSchema.pre('save', function () {
  this.lastUpdated = new Date();
});

systemSettingsSchema.statics.getSettings = async function () {
  let settings = await this.findById('system_settings');
  if (!settings) {
    try {
      settings = await this.create({ _id: 'system_settings' });
    } catch (err) {
      if (err.code === 11000) {
        settings = await this.findById('system_settings');
      } else {
        throw err;
      }
    }
  }
  return settings;
};

const EDITABLE_SETTING_KEYS = new Set([
  'maxLinkTTL',
  'slugRegex',
  'rateLimitGeneral',
  'rateLimitAuth',
  'rateLimitLinkCreation',
  'ipBlockingEnabled',
  'suspiciousThreshold',
  'blockDuration',
  'bannedKeywords',
  'autoFlagBannedKeywords',
  'enableAnalytics',
  'enableQRCodes',
  'autoModeration',
  'allowAnonymousLinks',
]);

const IGNORED_METADATA_KEYS = new Set([
  '_id',
  '__v',
  'lastUpdated',
  'updatedBy',
  'requireEmailVerification',
]);

systemSettingsSchema.statics.updateSettings = async function (rawUpdates, adminId) {
  const settings = await this.getSettings();
  const updates =
    rawUpdates && typeof rawUpdates === 'object' && !Array.isArray(rawUpdates) ? rawUpdates : {};

  for (const key of Object.keys(updates)) {
    if (!EDITABLE_SETTING_KEYS.has(key) && !IGNORED_METADATA_KEYS.has(key)) {
      throw Object.assign(new Error(`Unknown setting key: ${key}`), { statusCode: 400 });
    }
  }

  if (updates.maxLinkTTL !== undefined) {
    const val = Number(updates.maxLinkTTL);
    if (!Number.isFinite(val) || val < 1 || val > 365) {
      throw Object.assign(new Error('maxLinkTTL must be between 1 and 365 days'), { statusCode: 400 });
    }
    settings.maxLinkTTL = Math.floor(val);
  }

  if (updates.slugRegex !== undefined) {
    if (!isSafeSlugRegexPattern(updates.slugRegex)) {
      throw Object.assign(new Error('Invalid or unsafe slugRegex pattern'), { statusCode: 400 });
    }
    settings.slugRegex = updates.slugRegex.trim();
  }

  const rateLimitKeys = ['rateLimitGeneral', 'rateLimitAuth', 'rateLimitLinkCreation'];
  for (const key of rateLimitKeys) {
    if (updates[key] !== undefined) {
      if (!updates[key] || typeof updates[key] !== 'object' || Array.isArray(updates[key])) {
        throw Object.assign(new Error(`${key} must be a configuration object`), { statusCode: 400 });
      }
      const current = settings[key] || {};
      const nextWindow =
        updates[key].windowMs !== undefined ? Number(updates[key].windowMs) : current.windowMs;
      const nextMax =
        updates[key].max !== undefined ? Number(updates[key].max) : current.max;

      if (!Number.isFinite(nextWindow) || nextWindow < 1000 || nextWindow > 86400000) {
        throw Object.assign(new Error(`${key}.windowMs must be between 1000 and 86400000`), { statusCode: 400 });
      }
      if (!Number.isFinite(nextMax) || nextMax < 1 || nextMax > 100000) {
        throw Object.assign(new Error(`${key}.max must be between 1 and 100000`), { statusCode: 400 });
      }
      settings[key] = {
        windowMs: Math.floor(nextWindow),
        max: Math.floor(nextMax),
      };
    }
  }

  if (updates.suspiciousThreshold !== undefined) {
    const val = Number(updates.suspiciousThreshold);
    if (!Number.isFinite(val) || val < 10 || val > 100000) {
      throw Object.assign(new Error('suspiciousThreshold must be between 10 and 100000'), { statusCode: 400 });
    }
    settings.suspiciousThreshold = Math.floor(val);
  }

  if (updates.blockDuration !== undefined) {
    const val = Number(updates.blockDuration);
    if (!Number.isFinite(val) || val < 1 || val > 10080) {
      throw Object.assign(new Error('blockDuration must be between 1 and 10080 minutes'), { statusCode: 400 });
    }
    settings.blockDuration = Math.floor(val);
  }

  if (updates.bannedKeywords !== undefined) {
    if (!Array.isArray(updates.bannedKeywords)) {
      throw Object.assign(new Error('bannedKeywords must be an array'), { statusCode: 400 });
    }
    settings.bannedKeywords = updates.bannedKeywords
      .map((kw) => String(kw || '').trim().toLowerCase())
      .filter((kw) => kw.length > 0 && kw.length <= 64)
      .slice(0, 200);
  }

  const boolKeys = [
    'ipBlockingEnabled',
    'autoFlagBannedKeywords',
    'enableAnalytics',
    'enableQRCodes',
    'autoModeration',
    'allowAnonymousLinks',
  ];
  for (const key of boolKeys) {
    if (updates[key] !== undefined) {
      if (typeof updates[key] !== 'boolean') {
        throw Object.assign(new Error(`${key} must be a boolean`), { statusCode: 400 });
      }
      settings[key] = updates[key];
    }
  }

  settings.updatedBy = adminId || null;
  await settings.save();
  return settings;
};

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
