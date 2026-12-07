// server/routes/adminAuditRoutes.js
const express = require('express');
const mongoose = require('mongoose');
const AuditLog = require('../models/AuditLog');
const { escapeRegex } = require('../utils/urlValidator');
const { validateQueryAllowlist } = require('../middleware/requestSanitizer');

const ALLOWED_AUDIT_QUERY_KEYS = [
  'page',
  'limit',
  'action',
  'admin',
  'adminId',
  'search',
  'startDate',
  'endDate',
];

const router = express.Router();

/**
 * GET /api/admin/audit-logs
 * Query:
 *  - page (default 1, >= 1)
 *  - limit (default 20, clamped 1..100)
 *  - action (optional exact match)
 *  - admin (optional escaped fuzzy search on adminName or adminEmail)
 *  - adminId (optional valid Mongo ObjectId)
 *  - search (optional escaped fuzzy search on target)
 *  - startDate / endDate (optional ISO timestamps)
 */
router.get('/', async (req, res) => {
  try {
    const queryCheck = validateQueryAllowlist(req.query, ALLOWED_AUDIT_QUERY_KEYS);
    if (!queryCheck.valid) {
      return res.status(400).json({ message: queryCheck.message });
    }

    const {
      page: rawPage = 1,
      limit: rawLimit = 20,
      action,
      admin,
      adminId,
      search,
      startDate,
      endDate,
    } = req.query;

    const page = Math.max(1, parseInt(rawPage, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(rawLimit, 10) || 20));

    const query = {};

    if (typeof action === 'string' && action.trim()) {
      query.action = action.trim();
    }

    if (typeof adminId === 'string' && adminId.trim()) {
      const cleanAdminId = adminId.trim();
      if (!mongoose.Types.ObjectId.isValid(cleanAdminId)) {
        return res.status(400).json({ message: 'Invalid adminId format' });
      }
      query.adminId = cleanAdminId;
    } else if (adminId !== undefined && adminId !== '') {
      return res.status(400).json({ message: 'Invalid adminId format' });
    }

    if (typeof admin === 'string' && admin.trim()) {
      const regex = new RegExp(escapeRegex(admin.trim()), 'i');
      query.$or = [{ adminName: regex }, { adminEmail: regex }];
    }

    if (typeof search === 'string' && search.trim()) {
      query.target = new RegExp(escapeRegex(search.trim()), 'i');
    }

    if (startDate || endDate) {
      query.timestamp = {};
      if (typeof startDate === 'string' && startDate) {
        const s = new Date(startDate);
        if (Number.isNaN(s.getTime())) {
          return res.status(400).json({ message: 'Invalid startDate format' });
        }
        query.timestamp.$gte = s;
      }
      if (typeof endDate === 'string' && endDate) {
        const e = new Date(endDate);
        if (Number.isNaN(e.getTime())) {
          return res.status(400).json({ message: 'Invalid endDate format' });
        }
        query.timestamp.$lte = e;
      }
      if (Object.keys(query.timestamp).length === 0) {
        delete query.timestamp;
      }
    }

    const [total, logs, distinctActions] = await Promise.all([
      AuditLog.countDocuments(query),
      AuditLog.find(query)
        .sort({ timestamp: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      AuditLog.distinct('action'),
    ]);

    const schemaEnum = AuditLog.schema.path('action')?.enumValues || [];
    const availableActions = [...new Set([...schemaEnum, ...distinctActions.filter(Boolean)])];
    const totalPages = Math.ceil(total / limit) || 1;

    return res.json({
      logs,
      page,
      limit,
      total,
      pages: totalPages,
      totalPages,
      availableActions,
    });
  } catch (err) {
    console.error('Error in GET /api/admin/audit-logs:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
