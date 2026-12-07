// server/routes/adminLinkRoutes.js
const express = require('express');
const mongoose = require('mongoose');
const Link = require('../models/Link');
const { createAuditLog } = require('../middleware/auditLogger');
const { basicUrlSafetyCheck } = require('../scripts/urlSafety');
const { validateObjectIdParam } = require('../middleware/auth');
const { escapeRegex } = require('../utils/urlValidator');
const { validateQueryAllowlist } = require('../middleware/requestSanitizer');
const { deleteLinkCascade } = require('../services/cleanupService');

const router = express.Router();

/**
 * GET /api/admin/links
 */
router.get('/', async (req, res) => {
  try {
    const queryCheck = validateQueryAllowlist(req.query, [
      'search',
      'status',
      'moderation',
      'risk',
      'page',
      'limit',
    ]);
    if (!queryCheck.valid) {
      return res.status(400).json({ message: queryCheck.message });
    }

    const {
      search = '',
      status,
      moderation,
      risk,
      page: rawPage = 1,
      limit: rawLimit = 20,
    } = req.query;

    const andConditions = [];

    if (typeof search === 'string' && search.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), 'i');
      andConditions.push({
        $or: [{ slug: regex }, { title: regex }, { targetUrl: regex }],
      });
    }

    if (status !== undefined && status !== '') {
      if (typeof status !== 'string' || !['active', 'expired', 'blocked'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status filter' });
      }
      andConditions.push({ status });
    }

    if (moderation !== undefined && moderation !== '') {
      if (moderation === 'flagged') {
        andConditions.push({ moderationStatus: 'flagged' });
      } else if (moderation === 'removed') {
        andConditions.push({ moderationStatus: 'removed' });
      } else {
        return res.status(400).json({ message: 'Invalid moderation filter' });
      }
    }

    if (risk !== undefined && risk !== '') {
      if (risk === 'flagged') {
        andConditions.push({
          $or: [{ isFlagged: true }, { moderationStatus: 'flagged' }],
        });
      } else if (risk === 'high') {
        andConditions.push({ safetyVerdict: 'high' });
      } else {
        return res.status(400).json({ message: 'Invalid risk filter' });
      }
    }

    const q = andConditions.length > 0 ? { $and: andConditions } : {};

    const pageNum = Math.max(1, parseInt(rawPage, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(rawLimit, 10) || 20));

    const [items, total] = await Promise.all([
      Link.find(q)
        .sort({ createdAt: -1 })
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum),
      Link.countDocuments(q),
    ]);

    const pages = Math.ceil(total / limitNum) || 1;

    return res.json({
      items,
      total,
      page: pageNum,
      pages,
      links: items,
      totalLinks: total,
      totalPages: pages,
    });
  } catch (err) {
    console.error('Error in GET /api/admin/links:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * PATCH /api/admin/links/:id
 */
router.patch('/:id', validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status, maxClicks } = req.body || {};

    const update = {};
    if (status !== undefined) {
      if (!['active', 'expired', 'blocked'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status value' });
      }
      update.status = status;
      if (status === 'active') {
        // Reactivating via Admin Link Management clears any prior moderation block/flag cleanly
        update.moderationStatus = 'clean';
        update.isFlagged = false;
        update.flagReason = null;
        update.moderatedBy = req.user?.email || 'admin';
        update.moderatedAt = new Date();
      } else if (status === 'blocked') {
        update.moderationStatus = 'removed';
        update.isFlagged = true;
        update.moderatedBy = req.user?.email || 'admin';
        update.moderatedAt = new Date();
      }
    }

    if (maxClicks !== undefined) {
      const parsed = Number(maxClicks);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000000) {
        return res.status(400).json({ message: 'Invalid maxClicks value' });
      }
      update.maxClicks = Math.floor(parsed);
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ message: 'No valid update fields supplied' });
    }

    const updated = await Link.findByIdAndUpdate(id, { $set: update }, { returnDocument: 'after' });
    if (!updated) return res.status(404).json({ message: 'Link not found' });

    const auditAction =
      update.status === 'blocked'
        ? 'BLOCK_LINK'
        : update.status === 'active'
          ? 'UNBLOCK_LINK'
          : 'UPDATE_LINK';

    await createAuditLog(
      auditAction,
      req.user,
      `slug: ${updated.slug} (id: ${updated._id})`,
      {
        targetId: String(updated._id),
        ip: req.ip,
        userAgent: req.get('user-agent'),
        status: updated.status,
        maxClicks: updated.maxClicks,
      }
    );

    return res.json(updated);
  } catch (err) {
    console.error('Error in PATCH /api/admin/links/:id:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * POST /api/admin/links/:id/flag
 */
router.post('/:id/flag', validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, notes } = req.body || {};

    const link = await Link.findById(id);
    if (!link) return res.status(404).json({ message: 'Link not found' });

    link.isFlagged = true;
    link.flagReason = reason ? String(reason).slice(0, 300) : link.flagReason || 'Manually flagged by admin';
    link.flaggedAt = link.flaggedAt || new Date();
    link.moderationStatus = 'flagged';
    link.moderatedBy = req.user?.email || 'admin';
    link.moderatedAt = new Date();
    if (notes !== undefined) link.moderationNotes = String(notes).slice(0, 500);

    await link.save();

    await createAuditLog('FLAG_LINK', req.user, `slug: ${link.slug} (id: ${link._id})`, {
      targetId: String(link._id),
      ip: req.ip,
      userAgent: req.get('user-agent'),
      reason: link.flagReason,
    });

    return res.json(link);
  } catch (err) {
    console.error('Error in POST /api/admin/links/:id/flag:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * POST /api/admin/links/bulk-moderate
 */
router.post('/bulk-moderate', async (req, res) => {
  try {
    let { ids, action, reason, notes } = req.body || {};
    ids = Array.isArray(ids) ? ids : [];

    if (!ids.length || ids.length > 200) {
      return res.status(400).json({ message: 'ids array must contain between 1 and 200 IDs' });
    }

    const validIds = ids.filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
    if (validIds.length !== ids.length) {
      return res.status(400).json({ message: 'One or more link IDs are invalid' });
    }

    if (!['flag', 'block'].includes(action)) {
      return res.status(400).json({ message: 'action must be "flag" or "block"' });
    }

    const now = new Date();
    const links = await Link.find({ _id: { $in: validIds } }).select('_id flagReason');
    if (links.length === 0) {
      return res.json({ success: true, updatedCount: 0 });
    }

    const ops = links.map((link) => {
      const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : null;
      const setFields =
        action === 'flag'
          ? {
              isFlagged: true,
              flagReason: cleanReason || link.flagReason || 'Bulk flagged by admin',
              flaggedAt: now,
              moderationStatus: 'flagged',
              moderatedBy: req.user?.email || 'admin',
              moderatedAt: now,
            }
          : {
              status: 'blocked',
              isFlagged: true,
              moderationStatus: 'removed',
              moderatedBy: req.user?.email || 'admin',
              moderatedAt: now,
            };

      if (notes) setFields.moderationNotes = String(notes).slice(0, 500);

      return {
        updateOne: {
          filter: { _id: link._id },
          update: { $set: setFields },
        },
      };
    });

    const bulkRes = await Link.bulkWrite(ops);
    const updatedCount = bulkRes.modifiedCount || links.length;

    await createAuditLog(
      action === 'flag' ? 'BULK_FLAG_LINKS' : 'BULK_REMOVE_LINKS',
      req.user,
      `ids: ${validIds.join(',')}`,
      {
        ip: req.ip,
        userAgent: req.get('user-agent'),
        action,
        updatedCount,
      }
    );

    return res.json({ success: true, updatedCount });
  } catch (err) {
    console.error('Error in POST /api/admin/links/bulk-moderate:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * DELETE /api/admin/links/:id
 */
router.delete('/:id', validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await deleteLinkCascade(id);
    if (!deleted) return res.status(404).json({ message: 'Link not found' });

    await createAuditLog(
      'DELETE_LINK',
      req.user,
      `slug: ${deleted.slug} (id: ${deleted._id})`,
      {
        targetId: String(deleted._id),
        ip: req.ip,
        userAgent: req.get('user-agent'),
        title: deleted.title,
        targetUrl: deleted.targetUrl,
        ownerEmail: deleted.ownerEmail || null,
        status: deleted.status,
      }
    );

    return res.json({ success: true });
  } catch (err) {
    console.error('Error in DELETE /api/admin/links/:id:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

/**
 * POST /api/admin/links/rescan-safety
 */
router.post('/rescan-safety', async (req, res) => {
  try {
    const { onlyMissing = true } = req.body || {};
    const query = onlyMissing
      ? { $or: [{ safetyScore: null }, { safetyVerdict: null }] }
      : {};

    const links = await Link.find(query)
      .select('_id targetUrl flagReason flaggedAt isFlagged moderationStatus')
      .lean();
    const now = new Date();

    if (links.length === 0) {
      return res.json({ success: true, updatedCount: 0 });
    }

    const ops = links.map((link) => {
      const safety = basicUrlSafetyCheck(link.targetUrl);
      const isNonScannerFlag =
        Boolean(link.isFlagged) &&
        Boolean(link.flagReason) &&
        !String(link.flagReason).startsWith('auto_flag_safety_scanner');

      const setFields = {
        safetyScore: safety.score,
        safetyVerdict: safety.verdict,
        isFlagged: isNonScannerFlag ? true : safety.flagRecommended,
      };
      if (safety.flagRecommended && !isNonScannerFlag) {
        setFields.flagReason = link.flagReason || 'auto_flag_safety_scanner_rescan';
        setFields.flaggedAt = link.flaggedAt || now;
        if (link.moderationStatus !== 'removed') {
          setFields.moderationStatus = 'flagged';
        }
      }
      return {
        updateOne: {
          filter: { _id: link._id },
          update: { $set: setFields },
        },
      };
    });

    await Link.bulkWrite(ops);
    const updatedCount = links.length;

    await createAuditLog(
      'RESCAN_LINK_SAFETY',
      req.user,
      `rescan_safety onlyMissing=${Boolean(onlyMissing)}`,
      {
        ip: req.ip,
        userAgent: req.get('user-agent'),
        updatedCount,
        onlyMissing: Boolean(onlyMissing),
      }
    );

    return res.json({ success: true, updatedCount });
  } catch (err) {
    console.error('Error in POST /api/admin/links/rescan-safety:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
