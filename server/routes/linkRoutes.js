// server/routes/linkRoutes.js
const express = require('express');
const router = express.Router();
const Link = require('../models/Link');
const User = require('../models/User');
const { authenticate } = require('../middleware/auth');
const { validateQueryAllowlist } = require('../middleware/requestSanitizer');
const { scoreSimilarity } = require('../utils/linkSimilarity');

/**
 * GET /api/links/similar (authenticated)
 *
 * Query:
 *   url / targetUrl / link   -> destination URL to compare against
 *   title?                   -> optional title from form
 *   metaDescription?         -> optional description from form
 */
router.get('/similar', authenticate, async (req, res) => {
  try {
    const queryCheck = validateQueryAllowlist(req.query, [
      'url',
      'targetUrl',
      'link',
      'title',
      'metaDescription',
      'ownerEmail',
    ]);
    if (!queryCheck.valid) {
      return res.status(400).json({ message: queryCheck.message });
    }
    const { url, targetUrl, link, title, metaDescription } = req.query;

    const finalUrl = typeof (url || targetUrl || link) === 'string'
      ? String(url || targetUrl || link).trim()
      : '';
    if (!finalUrl) {
      return res.json([]);
    }

    const targetLink = {
      targetUrl: finalUrl,
      title: typeof title === 'string' ? title.slice(0, 200) : '',
      metaDescription: typeof metaDescription === 'string' ? metaDescription.slice(0, 400) : '',
    };

    const now = new Date();
    const candidates = await Link.find({
      status: 'active',
      moderationStatus: { $ne: 'removed' },
      isRecipientBound: { $ne: true },
      password: null,
      $and: [
        {
          $or: [
            { visibility: 'public' },
            { visibility: { $exists: false } },
          ],
        },
        {
          $or: [
            { expiresAt: null },
            { expiresAt: { $gt: now } },
          ],
        },
        {
          $or: [
            { scheduleStart: null },
            { scheduleStart: { $lte: now } },
          ],
        },
      ],
    })
      .select('slug targetUrl title metaDescription visibility ownerEmail createdBy isOneTime maxClicks clicks')
      .limit(500)
      .lean();

    if (!candidates.length) {
      return res.json([]);
    }

    const ownerEmails = [
      ...new Set(candidates.map((l) => l.ownerEmail).filter(Boolean)),
    ];

    const users = ownerEmails.length
      ? await User.find({ email: { $in: ownerEmails } })
          .select('email privacy.allowLinkSuggestions')
          .lean()
      : [];

    const allowMap = new Map();
    for (const u of users) {
      const privacy = u.privacy || {};
      const allow =
        typeof privacy.allowLinkSuggestions === 'boolean'
          ? privacy.allowLinkSuggestions
          : true;
      allowMap.set(u.email, allow);
    }

    const requesterEmail = String(req.user?.email || '').trim().toLowerCase();
    const requesterId = req.user?.sub ? String(req.user.sub) : '';

    const filtered = candidates.filter((linkDoc) => {
      const limit = linkDoc.isOneTime ? 1 : (linkDoc.maxClicks || 0);
      if (limit > 0 && (linkDoc.clicks || 0) >= limit) {
        return false;
      }
      if (requesterEmail && linkDoc.ownerEmail === requesterEmail) {
        return false;
      }
      if (requesterId && linkDoc.createdBy && String(linkDoc.createdBy) === requesterId) {
        return false;
      }
      if (!linkDoc.ownerEmail) return true;
      return allowMap.get(linkDoc.ownerEmail) !== false;
    });

    const scored = filtered
      .map((linkDoc) => {
        const { score, reasons } = scoreSimilarity(targetLink, linkDoc);
        return { linkDoc, score, reasons };
      })
      .filter((item) => item.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    return res.json(
      scored.map((s) => ({
        id: s.linkDoc._id,
        slug: s.linkDoc.slug,
        targetUrl: s.linkDoc.targetUrl,
        title: s.linkDoc.title,
        metaDescription: s.linkDoc.metaDescription,
        visibility: s.linkDoc.visibility,
        score: s.score,
        reasons: s.reasons,
      }))
    );
  } catch (err) {
    console.error('Error in GET /api/links/similar:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
