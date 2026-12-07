// server/middleware/leakDetector.js
const SecurityEvent = require('../models/SecurityEvent');
const Link = require('../models/Link');
const { notifyLinkOwner } = require('../services/linkConsumptionService');

/**
 * Middleware applied to standard link access (e.g. /api/links/:slug, /r/:slug).
 * If the link is recipient-bound, direct access is blocked immediately and logged.
 */
exports.detectDirectAccessAttempt = async (req, res, next) => {
  try {
    const { slug } = req.params;
    if (!slug || typeof slug !== 'string' || slug.length > 128) {
      return res.status(400).json({ message: 'Invalid slug' });
    }

    const link = await Link.findOne({ slug })
      .select('_id slug createdBy ownerEmail isRecipientBound')
      .lean();
    if (!link) {
      return next();
    }

    if (link.isRecipientBound) {
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
      await SecurityEvent.create({
        linkId: link._id,
        eventType: 'unauthorized_access',
        attemptedFingerprint: req.headers['user-agent'] || 'unknown',
        ipAddress: clientIp,
        confidenceOfLeak: 20,
      });
      notifyLinkOwner(
        link,
        'suspicious_activity',
        { slug: link.slug, eventType: 'unauthorized_direct_access', ip: clientIp },
        'notificationSettings',
        'suspiciousActivity'
      ).catch(() => {});

      return res.status(403).json({
        status: 'blocked',
        reason: 'This secure link requires an invitation token. Access denied.',
        message: 'This secure link requires an invitation token. Access denied.',
      });
    }

    return next();
  } catch (error) {
    console.error('Leak Detector Error:', error.message);
    return next(error);
  }
};
