// server/routes/adminRoutes.js
const express = require('express');
const net = require('net');
const router = express.Router();

const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const AuditLog = require('../models/AuditLog');
const SystemSettings = require('../models/SystemSettings');
const {
  getBlockedIPs,
  getSuspiciousActivity,
  blockIP,
  unblockIP,
} = require('../middleware/ipBlocker');
const { auditLogger, createAuditLog, redactSensitive } = require('../middleware/auditLogger');
const {
  ACTIVE_LINK_SELECT,
  countCurrentlyActiveLinks,
} = require('../services/linkConsumptionService');

// GET /api/admin/overview
router.get('/overview', async (req, res) => {
  try {
    const now = new Date();
    const [totalLinks, activeCandidates, clickAgg, uniqueAgg] = await Promise.all([
      Link.countDocuments({}),
      Link.find({ status: 'active', moderationStatus: { $ne: 'removed' } })
        .select(ACTIVE_LINK_SELECT)
        .lean(),
      AnalyticsEvent.aggregate([
        {
          $group: {
            _id: null,
            totalClicks: { $sum: 1 },
            mobileClicks: {
              $sum: {
                $cond: [{ $eq: ['$deviceType', 'mobile'] }, 1, 0],
              },
            },
          },
        },
      ]),
      AnalyticsEvent.aggregate([
        { $group: { _id: '$ip' } },
        { $count: 'uniqueVisitors' },
      ]),
    ]);
    const activeLinks = await countCurrentlyActiveLinks(activeCandidates, now);

    const totalClicks = clickAgg[0]?.totalClicks ?? 0;
    const mobileClicks = clickAgg[0]?.mobileClicks ?? 0;
    const uniqueVisitors = uniqueAgg[0]?.uniqueVisitors ?? 0;
    const mobilePercent =
      totalClicks > 0 ? Math.round((mobileClicks / totalClicks) * 100) : 0;

    const since = new Date();
    since.setDate(since.getDate() - 6);

    const timelineAgg = await AnalyticsEvent.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          clicks: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const timeline = timelineAgg.map((row) => ({
      date: row._id,
      clicks: row.clicks,
    }));

    const recentEventsRaw = await AnalyticsEvent.find({})
      .sort({ createdAt: -1 })
      .limit(5)
      .select('slug ip country createdAt')
      .lean();

    const recentEvents = recentEventsRaw.map((ev) => ({
      id: ev._id.toString(),
      message: `Link /${ev.slug} clicked from ${ev.country || 'Unknown'} (${ev.ip || 'unknown IP'})`,
      createdAt: ev.createdAt,
    }));

    if (req.user) {
      await createAuditLog('VIEW_ADMIN_OVERVIEW', req.user, 'VIEW_ADMIN_OVERVIEW', {
        ip: req.ip,
        userAgent: req.get('user-agent'),
        totalLinks,
        totalClicks,
      });
    }

    return res.json({
      totalLinks,
      totalClicks,
      activeLinks,
      uniqueVisitors,
      mobilePercent,
      timeline,
      recentEvents,
    });
  } catch (err) {
    console.error('Admin overview error:', err);
    return res.status(500).json({ message: 'Failed to load admin overview' });
  }
});

// GET /api/admin/settings
router.get('/settings', async (req, res) => {
  try {
    const settings = await SystemSettings.getSettings();
    return res.json(settings);
  } catch (err) {
    console.error('Settings fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch settings' });
  }
});

// PATCH /api/admin/settings
router.patch('/settings', async (req, res) => {
  try {
    const adminId = req.user?.sub || req.user?._id;
    const settings = await SystemSettings.updateSettings(req.body || {}, adminId);

    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('settings:reload');
    }

    if (req.user) {
      await AuditLog.create({
        action: 'UPDATE_SETTINGS',
        adminId,
        adminEmail: req.user.email,
        adminName: req.user.name || req.user.email,
        target: 'System configuration',
        details: { updates: redactSensitive(req.body) },
        ip: req.ip || req.socket?.remoteAddress || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      });
    }

    if (global.reloadSettings) {
      await global.reloadSettings();
    }

    return res.json(settings);
  } catch (err) {
    if (err.statusCode === 400) {
      return res.status(400).json({ message: err.message });
    }
    console.error('Settings update error:', err);
    return res.status(500).json({ message: 'Failed to update settings' });
  }
});

// POST /api/admin/settings/reload
router.post('/settings/reload', async (req, res) => {
  try {
    if (global.reloadSettings) {
      await global.reloadSettings();
      return res.json({ message: 'Settings reloaded successfully' });
    }
    return res.json({ message: 'Reload function not available' });
  } catch {
    return res.status(500).json({ message: 'Failed to reload settings' });
  }
});

// GET /api/admin/security/blocked-ips
router.get('/security/blocked-ips', async (req, res) => {
  try {
    const blockedIPs = getBlockedIPs();
    const suspicious = getSuspiciousActivity();

    return res.json({
      blockedIPs,
      suspiciousActivity: suspicious,
    });
  } catch (err) {
    console.error('Blocked IPs fetch error:', err);
    return res.status(500).json({ message: 'Failed to fetch blocked IPs' });
  }
});

// POST /api/admin/security/block-ip
router.post(
  '/security/block-ip',
  auditLogger('BLOCK_IP', (req) => `IP: ${req.body?.ip || 'unknown'}`),
  async (req, res) => {
    try {
      const { ip, reason, durationMinutes } = req.body || {};
      const cleanIp = String(ip || '').trim();
      if (!cleanIp || net.isIP(cleanIp) === 0) {
        return res.status(400).json({ message: 'Valid IPv4 or IPv6 address required' });
      }

      let durationMs = null;
      if (durationMinutes !== undefined && durationMinutes !== null && durationMinutes !== '') {
        const parsedMinutes = Number(durationMinutes);
        if (!Number.isFinite(parsedMinutes) || parsedMinutes <= 0 || parsedMinutes > 525600) {
          return res.status(400).json({ message: 'durationMinutes must be a positive number' });
        }
        durationMs = parsedMinutes * 60 * 1000;
      }

      const entry = blockIP(cleanIp, {
        reason: typeof reason === 'string' && reason.trim() ? reason : 'Manually blocked by admin',
        durationMs,
      });

      return res.json({
        success: true,
        message: `IP ${entry.ip} has been blocked`,
        blocked: entry,
      });
    } catch (err) {
      if (err.statusCode === 400) {
        return res.status(400).json({ message: err.message });
      }
      console.error('Block IP error:', err);
      return res.status(500).json({ message: 'Failed to block IP' });
    }
  }
);

// POST /api/admin/security/unblock-ip
router.post(
  '/security/unblock-ip',
  auditLogger('UNBLOCK_IP', (req) => `IP: ${req.body?.ip || 'unknown'}`),
  async (req, res) => {
    try {
      const { ip } = req.body || {};
      const cleanIp = String(ip || '').trim();
      if (!cleanIp || net.isIP(cleanIp) === 0) {
        return res.status(400).json({ message: 'Valid IPv4 or IPv6 address required' });
      }

      unblockIP(cleanIp);
      return res.json({ success: true, message: `IP ${cleanIp} has been unblocked` });
    } catch (err) {
      console.error('Unblock IP error:', err);
      return res.status(500).json({ message: 'Failed to unblock IP' });
    }
  }
);

module.exports = router;
