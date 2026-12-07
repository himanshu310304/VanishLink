// server/routes/settingsRoutes.js
const express = require('express');
const User = require('../models/User');
const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const SystemSettings = require('../models/SystemSettings');
const { authenticate } = require('../middleware/auth');
const {
  resetUserLinkData,
  deleteUserAccount,
} = require('../services/cleanupService');

const router = express.Router();

// Non-sensitive platform feature flags (readable by SPA without admin creds)
router.get('/public', async (_req, res) => {
  try {
    const settings = await SystemSettings.getSettings();
    return res.json({
      enableAnalytics: settings?.enableAnalytics !== false,
      enableQRCodes: settings?.enableQRCodes !== false,
      allowAnonymousLinks: Boolean(settings?.allowAnonymousLinks),
      maxLinkTTL: settings?.maxLinkTTL || 30,
    });
  } catch (err) {
    console.error('Error in GET /api/settings/public:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// All remaining /api/settings endpoints require a valid authenticated user
router.use(authenticate);

/**
 * Prevent cross-user enumeration/modification if an explicit email query/body
 * parameter is supplied that differs from the authenticated user's email.
 */
function ensureSelfScope(req, res, next) {
  const candidate =
    req.query?.email !== undefined ? req.query.email : req.body?.email;
  if (candidate !== undefined && candidate !== null && candidate !== '') {
    const normalizedCandidate = String(candidate).trim().toLowerCase();
    const authEmail = String(req.user?.email || '').trim().toLowerCase();
    if (normalizedCandidate !== authEmail) {
      return res
        .status(403)
        .json({ message: 'Forbidden: cannot access or modify another user account' });
    }
  }
  return next();
}

router.use(ensureSelfScope);

function formatSettingsPayload(user) {
  const notif = user.notificationSettings || {};
  const def = user.defaultSettings || {};
  const privacy = user.privacy || {};
  const sec = user.securitySettings || {};
  const auto = user.autoDestructRules || {};

  return {
    name: user.name,
    email: user.email,
    role: user.role,
    avatar: user.avatar || null,
    avatarColor: user.avatarColor || '#10B981',
    timezone: user.timezone || 'UTC',

    notifications: {
      emailOnDestruction: notif.emailOnDestruction ?? true,
      suspiciousActivity: notif.suspiciousActivity ?? true,
    },

    defaultSettings: {
      collection: def.collection ?? 'General',
      showPreview: def.showPreview ?? true,
      maxClicks: def.maxClicks ?? 0,
      isOneTime: def.isOneTime ?? false,
    },

    privacy: {
      showCreatorName: privacy.showCreatorName ?? true,
      enableReferrerTracking: privacy.enableReferrerTracking ?? true,
      allowLinkSuggestions: privacy.allowLinkSuggestions ?? true,
    },

    securitySettings: {
      notifyNewDevice: sec.notifyNewDevice ?? true,
      notifyFailedAttempt: sec.notifyFailedAttempt ?? true,
    },

    autoDestructRules: {
      expireAfterDays: auto.expireAfterDays ?? null,
      destroyOnFirstClick: auto.destroyOnFirstClick ?? false,
    },

    twoFactorEnabled: user.twoFactorEnabled ?? false,

    sessions: [
      {
        id: 'current-jwt',
        current: true,
        provider: user.authProvider || 'local',
        lastActive: user.lastLoginAt || user.updatedAt || user.createdAt,
      },
    ],
  };
}

/**
 * GET /api/settings
 * Returns profile + all settings for the authenticated user.
 */
router.get('/', async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    return res.json(formatSettingsPayload(user));
  } catch (err) {
    console.error('Error in GET /api/settings:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * PUT /api/settings/notifications
 */
router.put('/notifications', async (req, res) => {
  try {
    const notifications = req.body?.notifications;
    if (!notifications || typeof notifications !== 'object') {
      return res.status(400).json({ message: 'notifications object is required' });
    }

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const current = user.notificationSettings || {};
    user.notificationSettings = {
      emailOnDestruction:
        typeof notifications.emailOnDestruction === 'boolean'
          ? notifications.emailOnDestruction
          : current.emailOnDestruction ?? true,
      suspiciousActivity:
        typeof notifications.suspiciousActivity === 'boolean'
          ? notifications.suspiciousActivity
          : current.suspiciousActivity ?? true,
    };

    await user.save();

    return res.json({
      message: 'Notification settings updated',
      notifications: user.notificationSettings,
    });
  } catch (err) {
    console.error('Error in PUT /api/settings/notifications:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * PUT /api/settings/preferences
 */
router.put('/preferences', async (req, res) => {
  try {
    const {
      avatarColor,
      timezone,
      defaultSettings,
      privacy,
      autoDestructRules,
    } = req.body || {};

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (avatarColor !== undefined) {
      if (typeof avatarColor !== 'string' || !/^#[0-9a-fA-F]{3,8}$/.test(avatarColor.trim())) {
        return res.status(400).json({ message: 'Invalid avatarColor hex value' });
      }
      user.avatarColor = avatarColor.trim();
    }

    if (timezone !== undefined) {
      if (typeof timezone !== 'string' || !timezone.trim() || timezone.trim().length > 64) {
        return res.status(400).json({ message: 'Invalid timezone' });
      }
      user.timezone = timezone.trim();
    }

    if (defaultSettings !== undefined) {
      if (typeof defaultSettings !== 'object' || defaultSettings === null) {
        return res.status(400).json({ message: 'Invalid defaultSettings' });
      }
      const currentDefault = user.defaultSettings || {};
      let nextMaxClicks = currentDefault.maxClicks ?? 0;
      if (defaultSettings.maxClicks !== undefined) {
        const parsed = Number(defaultSettings.maxClicks);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) {
          return res.status(400).json({ message: 'maxClicks must be between 0 and 1000000' });
        }
        nextMaxClicks = Math.floor(parsed);
      }

      user.defaultSettings = {
        collection:
          typeof defaultSettings.collection === 'string' && defaultSettings.collection.trim()
            ? defaultSettings.collection.trim().slice(0, 64)
            : currentDefault.collection ?? 'General',
        showPreview:
          typeof defaultSettings.showPreview === 'boolean'
            ? defaultSettings.showPreview
            : currentDefault.showPreview ?? true,
        maxClicks: nextMaxClicks,
        isOneTime:
          typeof defaultSettings.isOneTime === 'boolean'
            ? defaultSettings.isOneTime
            : currentDefault.isOneTime ?? false,
      };
    }

    if (privacy !== undefined) {
      if (typeof privacy !== 'object' || privacy === null) {
        return res.status(400).json({ message: 'Invalid privacy object' });
      }
      const currentPrivacy = user.privacy || {};
      user.privacy = {
        showCreatorName:
          typeof privacy.showCreatorName === 'boolean'
            ? privacy.showCreatorName
            : currentPrivacy.showCreatorName ?? true,
        enableReferrerTracking:
          typeof privacy.enableReferrerTracking === 'boolean'
            ? privacy.enableReferrerTracking
            : currentPrivacy.enableReferrerTracking ?? true,
        allowLinkSuggestions:
          typeof privacy.allowLinkSuggestions === 'boolean'
            ? privacy.allowLinkSuggestions
            : currentPrivacy.allowLinkSuggestions ?? true,
      };
    }

    if (autoDestructRules !== undefined) {
      if (typeof autoDestructRules !== 'object' || autoDestructRules === null) {
        return res.status(400).json({ message: 'Invalid autoDestructRules' });
      }
      const currentAuto = user.autoDestructRules || {};
      let expireAfterDays = currentAuto.expireAfterDays ?? null;
      if (autoDestructRules.expireAfterDays !== undefined) {
        if (autoDestructRules.expireAfterDays === null || autoDestructRules.expireAfterDays === '') {
          expireAfterDays = null;
        } else {
          const parsedDays = Number(autoDestructRules.expireAfterDays);
          if (!Number.isFinite(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
            return res.status(400).json({ message: 'expireAfterDays must be between 1 and 3650' });
          }
          expireAfterDays = Math.floor(parsedDays);
        }
      }

      user.autoDestructRules = {
        expireAfterDays,
        destroyOnFirstClick:
          typeof autoDestructRules.destroyOnFirstClick === 'boolean'
            ? autoDestructRules.destroyOnFirstClick
            : currentAuto.destroyOnFirstClick ?? false,
      };
    }

    await user.save();

    return res.json({
      message: 'Preferences updated',
      settings: formatSettingsPayload(user),
    });
  } catch (err) {
    console.error('Error in PUT /api/settings/preferences:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * PUT /api/settings/security-advanced
 */
router.put('/security-advanced', async (req, res) => {
  try {
    const { twoFactorEnabled, securitySettings } = req.body || {};

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (twoFactorEnabled !== undefined) {
      user.twoFactorEnabled = Boolean(twoFactorEnabled);
    }

    if (securitySettings !== undefined) {
      if (typeof securitySettings !== 'object' || securitySettings === null) {
        return res.status(400).json({ message: 'Invalid securitySettings' });
      }
      const cur = user.securitySettings || {};
      user.securitySettings = {
        notifyNewDevice:
          typeof securitySettings.notifyNewDevice === 'boolean'
            ? securitySettings.notifyNewDevice
            : cur.notifyNewDevice ?? true,
        notifyFailedAttempt:
          typeof securitySettings.notifyFailedAttempt === 'boolean'
            ? securitySettings.notifyFailedAttempt
            : cur.notifyFailedAttempt ?? true,
      };
    }

    await user.save();

    return res.json({
      message: 'Security settings updated',
      twoFactorEnabled: user.twoFactorEnabled,
      securitySettings: user.securitySettings,
    });
  } catch (err) {
    console.error('Error in PUT /api/settings/security-advanced:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * GET /api/settings/export
 * Returns sanitized user profile + owned links + analytics events.
 */
router.get('/export', async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const links = await Link.find({
      $or: [
        { createdBy: user._id },
        { ownerEmail: user.email },
      ],
    });
    const linkIds = links.map((l) => l._id);

    const events = linkIds.length
      ? await AnalyticsEvent.find({ link: { $in: linkIds } }).sort({ createdAt: -1 }).limit(5000).lean()
      : [];

    return res.json({
      user: user.toJSON(),
      links: links.map((l) => l.toJSON()),
      analyticsEvents: events,
    });
  } catch (err) {
    console.error('Error in GET /api/settings/export:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * POST /api/settings/reset-data
 * Deletes all links and analytics owned by the authenticated user while keeping their account.
 */
router.post('/reset-data', async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const { deletedLinks } = await resetUserLinkData(user._id, user.email);

    return res.json({
      message: 'All your links and analytics were deleted.',
      deletedLinks,
    });
  } catch (err) {
    console.error('Error in POST /api/settings/reset-data:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * DELETE /api/settings/delete-account
 * Permanently deletes the authenticated user account and all owned data.
 */
router.delete('/delete-account', async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const { deletedLinks } = await deleteUserAccount(user._id, user.email);

    return res.json({
      message: 'Account and all data deleted.',
      deletedLinks,
    });
  } catch (err) {
    console.error('Error in DELETE /api/settings/delete-account:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
