// server/routes/moderationRoutes.js
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const FlagReport = require('../models/FlagReport');
const Link = require('../models/Link');
const AuditLog = require('../models/AuditLog');
const SystemSettings = require('../models/SystemSettings');
const { authenticate, requireAdmin, validateObjectIdParam } = require('../middleware/auth');
const { validateQueryAllowlist } = require('../middleware/requestSanitizer');
const { deleteLinkCascade } = require('../services/cleanupService');

const ALLOWED_REASONS = [
  'SPAM',
  'MALWARE',
  'PHISHING',
  'INAPPROPRIATE_CONTENT',
  'ILLEGAL_CONTENT',
  'MISLEADING',
  'COPYRIGHT_VIOLATION',
  'OTHER',
];
const ALLOWED_REPORT_STATUSES = ['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'];
const ALLOWED_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const ALLOWED_ACTIONS = ['NONE', 'BLOCKED', 'DELETED', 'WARNING_SENT'];

// Submit a flag/report (authenticated users only)
router.post('/report', authenticate, async (req, res) => {
  try {
    const { linkId, reason, description } = req.body || {};

    if (!linkId || !reason || !description) {
      return res.status(400).json({
        message: 'Link ID, reason, and description are required',
      });
    }

    if (!mongoose.Types.ObjectId.isValid(String(linkId))) {
      return res.status(400).json({ message: 'Invalid linkId format' });
    }

    if (typeof reason !== 'string' || !ALLOWED_REASONS.includes(reason)) {
      return res.status(400).json({ message: 'Invalid report reason' });
    }

    if (typeof description !== 'string') {
      return res.status(400).json({ message: 'Description must be a string' });
    }

    const cleanDescription = description.trim();
    if (!cleanDescription || cleanDescription.length > 500) {
      return res.status(400).json({ message: 'Description must be between 1 and 500 characters' });
    }

    const link = await Link.findById(linkId).select('_id createdBy ownerEmail isFlagged moderationStatus').lean();
    if (!link) {
      return res.status(404).json({ message: 'Link not found' });
    }

    const reportedBy = req.user.sub || req.user._id;
    const isSelfReport =
      (link.createdBy && String(link.createdBy) === String(reportedBy)) ||
      (link.ownerEmail && req.user.email && link.ownerEmail.toLowerCase() === req.user.email.toLowerCase());
    if (isSelfReport) {
      return res.status(400).json({ message: 'You cannot report your own link' });
    }

    const existingReport = await FlagReport.findOne({
      linkId: link._id,
      reportedBy,
      status: { $in: ['PENDING', 'UNDER_REVIEW'] },
    }).select('_id').lean();
    if (existingReport) {
      return res.status(409).json({ message: 'You already have an active report for this link' });
    }

    const highPriorityReasons = ['MALWARE', 'PHISHING', 'ILLEGAL_CONTENT'];
    const priority = highPriorityReasons.includes(reason) ? 'HIGH' : 'MEDIUM';

    const report = new FlagReport({
      linkId: link._id,
      reportedBy,
      reporterEmail: req.user.email,
      reason,
      description: cleanDescription,
      priority,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    await report.save();

    const sysSettings = await SystemSettings.getSettings();
    if (
      sysSettings?.autoModeration &&
      highPriorityReasons.includes(reason) &&
      link.moderationStatus === 'clean'
    ) {
      await Link.updateOne(
        { _id: link._id, moderationStatus: 'clean' },
        {
          $set: {
            isFlagged: true,
            flagReason: `auto_moderation_${reason.toLowerCase()}`,
            flaggedAt: new Date(),
            moderationStatus: 'flagged',
          },
        }
      );
    }

    return res.status(201).json({
      message: 'Report submitted successfully',
      reportId: report._id,
    });
  } catch (error) {
    console.error('Error submitting report:', error);
    return res.status(500).json({ message: 'Failed to submit report' });
  }
});

// Get authenticated user's own reports (without N+1 query)
router.get('/my-reports', authenticate, async (req, res) => {
  try {
    const userId = req.user.sub || req.user._id;

    const reports = await FlagReport.find({ reportedBy: userId })
      .populate('reviewedBy', 'name email')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    const linkIds = [
      ...new Set(reports.map((r) => r.linkId).filter(Boolean).map((id) => String(id))),
    ];
    const links = linkIds.length
      ? await Link.find({ _id: { $in: linkIds } })
          .select('slug title targetUrl status')
          .lean()
      : [];
    const linkMap = new Map(links.map((l) => [String(l._id), l]));

    const reportsWithDetails = reports.map((report) => ({
      ...report,
      linkDetails: report.linkId ? linkMap.get(String(report.linkId)) || null : null,
    }));

    return res.json(reportsWithDetails);
  } catch (error) {
    console.error('Error fetching user reports:', error);
    return res.status(500).json({ message: 'Failed to fetch your reports' });
  }
});

// Get all reports (admin only)
router.get('/reports', authenticate, requireAdmin, async (req, res) => {
  try {
    const queryCheck = validateQueryAllowlist(req.query, [
      'status',
      'priority',
      'reason',
      'page',
      'limit',
    ]);
    if (!queryCheck.valid) {
      return res.status(400).json({ message: queryCheck.message });
    }

    const {
      status,
      priority,
      reason,
      page: rawPage = 1,
      limit: rawLimit = 20,
    } = req.query;

    const query = {};
    if (status !== undefined && status !== '') {
      if (typeof status !== 'string' || !ALLOWED_REPORT_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid status filter' });
      }
      query.status = status;
    }
    if (priority !== undefined && priority !== '') {
      if (typeof priority !== 'string' || !ALLOWED_PRIORITIES.includes(priority)) {
        return res.status(400).json({ message: 'Invalid priority filter' });
      }
      query.priority = priority;
    }
    if (reason !== undefined && reason !== '') {
      if (typeof reason !== 'string' || !ALLOWED_REASONS.includes(reason)) {
        return res.status(400).json({ message: 'Invalid reason filter' });
      }
      query.reason = reason;
    }

    const page = Math.max(1, parseInt(rawPage, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(rawLimit, 10) || 20));
    const skip = (page - 1) * limit;

    const [rawReports, total] = await Promise.all([
      FlagReport.aggregate([
        { $match: query },
        {
          $addFields: {
            priorityWeight: {
              $switch: {
                branches: [
                  { case: { $eq: ['$priority', 'CRITICAL'] }, then: 4 },
                  { case: { $eq: ['$priority', 'HIGH'] }, then: 3 },
                  { case: { $eq: ['$priority', 'MEDIUM'] }, then: 2 },
                  { case: { $eq: ['$priority', 'LOW'] }, then: 1 },
                ],
                default: 0,
              },
            },
          },
        },
        { $sort: { priorityWeight: -1, createdAt: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { priorityWeight: 0 } },
      ]),
      FlagReport.countDocuments(query),
    ]);

    const reports = await FlagReport.populate(rawReports, [
      { path: 'linkId', select: 'slug title targetUrl createdBy status moderationStatus' },
      { path: 'reportedBy', select: 'email name' },
      { path: 'reviewedBy', select: 'email name' },
    ]);

    return res.json({
      reports,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    console.error('Error fetching reports:', error);
    return res.status(500).json({ message: 'Failed to fetch reports' });
  }
});

// Get report statistics (admin only)
router.get('/stats', authenticate, requireAdmin, async (req, res) => {
  try {
    const [totalReports, pendingReports, underReview, highPriority] = await Promise.all([
      FlagReport.countDocuments(),
      FlagReport.countDocuments({ status: 'PENDING' }),
      FlagReport.countDocuments({ status: 'UNDER_REVIEW' }),
      FlagReport.countDocuments({
        priority: { $in: ['HIGH', 'CRITICAL'] },
        status: { $in: ['PENDING', 'UNDER_REVIEW'] },
      }),
    ]);

    return res.json({
      totalReports,
      pendingReports,
      underReview,
      highPriority,
    });
  } catch (error) {
    console.error('Error fetching stats:', error);
    return res.status(500).json({ message: 'Failed to fetch statistics' });
  }
});

// Review a report (admin only)
router.patch(
  '/reports/:id',
  authenticate,
  requireAdmin,
  validateObjectIdParam('id'),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { status, reviewNotes, actionTaken } = req.body || {};

      if (status !== undefined && !ALLOWED_REPORT_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid report status' });
      }
      if (actionTaken !== undefined && !ALLOWED_ACTIONS.includes(actionTaken)) {
        return res.status(400).json({ message: 'Invalid actionTaken value' });
      }

      const report = await FlagReport.findById(id);
      if (!report) {
        return res.status(404).json({ message: 'Report not found' });
      }

      const reviewerId = req.user.sub || req.user._id;
      const targetLinkId = report.linkId;

      if (status) report.status = status;
      if (reviewNotes !== undefined) {
        report.reviewNotes = reviewNotes ? String(reviewNotes).slice(0, 500) : '';
      }
      if (actionTaken) report.actionTaken = actionTaken;
      report.reviewedBy = reviewerId;
      report.reviewedAt = new Date();
      await report.save();

      if (actionTaken === 'BLOCKED' && targetLinkId) {
        await Link.updateOne(
          { _id: targetLinkId },
          {
            $set: {
              status: 'blocked',
              isFlagged: true,
              moderationStatus: 'removed',
              moderatedBy: req.user.email,
              moderatedAt: new Date(),
            },
          }
        );
      } else if (actionTaken === 'DELETED' && targetLinkId) {
        await deleteLinkCascade(targetLinkId);
      }

      await AuditLog.create({
        action: report.status === 'REJECTED' ? 'REJECT_REPORT' : 'APPROVE_REPORT',
        adminId: reviewerId,
        adminEmail: req.user.email,
        adminName: req.user.name || req.user.email,
        target: 'flagreport',
        targetId: String(report._id),
        details: {
          linkId: targetLinkId,
          reason: report.reason,
          actionTaken: report.actionTaken,
          reviewNotes: report.reviewNotes,
        },
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });

      return res.json({
        message: 'Report reviewed successfully',
        report,
      });
    } catch (error) {
      console.error('Error reviewing report:', error);
      return res.status(500).json({ message: 'Failed to review report' });
    }
  }
);

// Bulk action on reports (admin only)
router.post('/reports/bulk', authenticate, requireAdmin, async (req, res) => {
  try {
    const { reportIds, action, reviewNotes } = req.body || {};

    if (!reportIds || !Array.isArray(reportIds) || reportIds.length === 0 || reportIds.length > 200) {
      return res.status(400).json({ message: 'reportIds array (1-200 IDs) is required' });
    }

    const validIds = reportIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
    if (validIds.length !== reportIds.length) {
      return res.status(400).json({ message: 'One or more report IDs are invalid' });
    }

    if (!['APPROVE', 'REJECT', 'DELETE_LINKS', 'BLOCK_LINKS'].includes(action)) {
      return res.status(400).json({ message: 'Invalid action' });
    }

    const reports = await FlagReport.find({ _id: { $in: validIds } });
    const reviewerId = req.user.sub || req.user._id;
    const cleanNotes = reviewNotes ? String(reviewNotes).slice(0, 500) : undefined;

    const results = {
      success: 0,
      failed: 0,
      errors: [],
    };

    for (const report of reports) {
      try {
        const now = new Date();
        if (action === 'APPROVE') {
          report.status = 'APPROVED';
        } else if (action === 'REJECT') {
          report.status = 'REJECTED';
        } else if (action === 'BLOCK_LINKS') {
          if (report.linkId) {
            await Link.updateOne(
              { _id: report.linkId },
              {
                $set: {
                  status: 'blocked',
                  isFlagged: true,
                  moderationStatus: 'removed',
                  moderatedBy: req.user.email,
                  moderatedAt: now,
                },
              }
            );
          }
          report.status = 'APPROVED';
          report.actionTaken = 'BLOCKED';
        } else if (action === 'DELETE_LINKS') {
          const linkIdToDelete = report.linkId;
          report.status = 'APPROVED';
          report.actionTaken = 'DELETED';
          report.reviewedBy = reviewerId;
          report.reviewedAt = now;
          if (cleanNotes !== undefined) report.reviewNotes = cleanNotes;
          await report.save();
          if (linkIdToDelete) {
            await deleteLinkCascade(linkIdToDelete);
          }
          results.success++;
          continue;
        }

        report.reviewedBy = reviewerId;
        report.reviewedAt = now;
        if (cleanNotes !== undefined) report.reviewNotes = cleanNotes;
        await report.save();
        results.success++;
      } catch (err) {
        results.failed++;
        results.errors.push({ reportId: report._id, error: err.message });
      }
    }

    await AuditLog.create({
      action: 'BULK_MODERATION',
      adminId: reviewerId,
      adminEmail: req.user.email,
      adminName: req.user.name || req.user.email,
      target: 'flagreport',
      details: {
        action,
        reportCount: validIds.length,
        successCount: results.success,
        failedCount: results.failed,
        reviewNotes: cleanNotes,
      },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      message: `Bulk action completed: ${results.success} succeeded, ${results.failed} failed`,
      results,
    });
  } catch (error) {
    console.error('Error performing bulk action:', error);
    return res.status(500).json({ message: 'Failed to perform bulk action' });
  }
});

module.exports = router;
