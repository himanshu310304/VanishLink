// server/routes/analyticsRoutes.js
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const SystemSettings = require('../models/SystemSettings');
const {
  ACTIVE_LINK_SELECT,
  countCurrentlyActiveLinks,
} = require('../services/linkConsumptionService');

// GET /api/analytics
router.get('/', async (req, res) => {
  try {
    const settings = await SystemSettings.getSettings();
    if (settings && settings.enableAnalytics === false) {
      return res.status(403).json({ message: 'Analytics collection and reporting is currently disabled by administrator policy.' });
    }

    const userEmail = req.user?.email;
    const userId = req.user?.sub;
    if (!userEmail && !userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const ownershipQuery = {
      $or: [
        ...(userId && mongoose.Types.ObjectId.isValid(userId)
          ? [{ createdBy: new mongoose.Types.ObjectId(userId) }]
          : []),
        ...(userEmail ? [{ ownerEmail: String(userEmail).toLowerCase() }] : []),
      ],
    };

    const now = new Date();
    const sevenDaysAgo = new Date(now);
    sevenDaysAgo.setDate(now.getDate() - 7);

    const links = await Link.find(ownershipQuery)
      .select(ACTIVE_LINK_SELECT)
      .lean();

    let totalClicks = 0;
    const linkIds = [];

    for (const link of links) {
      linkIds.push(link._id);
      totalClicks += link.clicks ?? 0;
    }

    const activeLinks = await countCurrentlyActiveLinks(links, now);

    if (linkIds.length === 0) {
      return res.json({
        total: 0,
        activeLinks: 0,
        mobile: 0,
        topLocation: 'Unknown',
        timeline: [],
        geo: [],
      });
    }

    const [facetResult] = await AnalyticsEvent.aggregate([
      {
        $match: {
          link: { $in: linkIds },
          createdAt: { $gte: sevenDaysAgo },
        },
      },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalEvents: { $sum: 1 },
                mobileCount: {
                  $sum: { $cond: [{ $eq: ['$deviceType', 'mobile'] }, 1, 0] },
                },
              },
            },
          ],
          timeline: [
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
                clicks: { $sum: 1 },
              },
            },
            { $sort: { _id: 1 } },
          ],
          geo: [
            {
              $group: {
                _id: { $ifNull: ['$country', 'Unknown'] },
                clicks: { $sum: 1 },
              },
            },
            { $sort: { clicks: -1 } },
            { $limit: 50 },
          ],
        },
      },
    ]);

    const totalEvents = facetResult?.summary?.[0]?.totalEvents ?? 0;
    const mobileCount = facetResult?.summary?.[0]?.mobileCount ?? 0;
    const mobile = totalEvents > 0 ? Math.round((mobileCount / totalEvents) * 100) : 0;

    const geo = (facetResult?.geo || []).map((g) => ({
      country: g._id || 'Unknown',
      clicks: g.clicks,
    }));
    const topLocation = geo.length > 0 ? geo[0].country : 'Unknown';

    const timeline = (facetResult?.timeline || []).map((t) => ({
      date: t._id,
      clicks: t.clicks,
    }));

    return res.json({
      total: totalClicks,
      activeLinks,
      mobile,
      topLocation,
      timeline,
      geo,
    });
  } catch (err) {
    console.error('Error in GET /api/analytics:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
