// server/routes/adminUserRoutes.js
const express = require('express');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { validateObjectIdParam } = require('../middleware/auth');
const { escapeRegex } = require('../utils/urlValidator');
const { validateQueryAllowlist } = require('../middleware/requestSanitizer');

const router = express.Router();

const ROLE_DEFINITIONS = [
  {
    id: 'user',
    label: 'Regular',
    description: 'Safe default for most users.',
    features: [
      'Create VanishLinks',
      'Basic link analytics',
      'Password-protected & scheduled links',
    ],
  },
  {
    id: 'premium',
    label: 'Premium',
    description: 'Power users with extended capabilities.',
    features: [
      'Everything in Regular',
      'Advanced analytics & geo insights',
      'Link collections & favorites',
      'Zero-Trust recipient sharing',
    ],
  },
  {
    id: 'admin',
    label: 'Admin',
    description: 'Full operational and audit access.',
    features: [
      'Everything in Premium',
      'Access Admin Console',
      'Manage links & users',
      'View audit logs & system config',
    ],
  },
];

const ALLOWED_ROLES = ['user', 'regular', 'premium', 'admin'];
const ALLOWED_STATUSES = ['active', 'banned'];

function sanitizeAdminUserView(userDoc) {
  return {
    _id: userDoc._id,
    id: userDoc._id,
    name: userDoc.name,
    email: userDoc.email,
    role: userDoc.role === 'regular' ? 'user' : userDoc.role,
    status: userDoc.status || 'active',
    lastLoginAt: userDoc.lastLoginAt || null,
    createdAt: userDoc.createdAt,
  };
}

// GET /api/admin/users
router.get('/', async (req, res) => {
  try {
    const queryCheck = validateQueryAllowlist(req.query, ['search', 'role', 'status']);
    if (!queryCheck.valid) {
      return res.status(400).json({ message: queryCheck.message });
    }
    const { search = '', role, status } = req.query;

    const q = {};

    if (typeof search === 'string' && search.trim()) {
      const regex = new RegExp(escapeRegex(search.trim()), 'i');
      q.$or = [{ name: regex }, { email: regex }];
    }

    if (role !== undefined && role !== '') {
      if (typeof role !== 'string' || !ALLOWED_ROLES.includes(role)) {
        return res.status(400).json({ message: 'Invalid role filter' });
      }
      if (role === 'user' || role === 'regular') {
        q.role = { $in: ['user', 'regular'] };
      } else {
        q.role = role;
      }
    }

    if (status !== undefined && status !== '') {
      if (typeof status !== 'string' || !ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid status filter' });
      }
      q.status = status;
    }

    const users = await User.find(q)
      .select('name email role status lastLoginAt createdAt')
      .sort({ name: 1 })
      .limit(200)
      .lean();

    res.json({ users: users.map(sanitizeAdminUserView) });
  } catch (err) {
    console.error('Error in GET /api/admin/users:', err);
    res.status(500).json({ message: 'Internal server error' });
  }
});

// GET /api/admin/users/roles
router.get('/roles', (req, res) => {
  res.json({ roles: ROLE_DEFINITIONS });
});

// POST /api/admin/users
router.post('/', async (req, res) => {
  try {
    const { name, email, role = 'user', status = 'active' } = req.body || {};
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const trimmedName = typeof name === 'string' ? name.trim() : '';

    if (!trimmedName || !normalizedEmail) {
      return res.status(400).json({ message: 'name and email are required' });
    }

    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ message: 'Invalid role' });
    }
    if (!ALLOWED_STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }

    let user;
    try {
      user = await User.create({
        name: trimmedName,
        email: normalizedEmail,
        role: role === 'regular' ? 'user' : role,
        status,
        lastLoginAt: null,
      });
    } catch (createErr) {
      if (createErr.code === 11000) {
        return res.status(409).json({ message: 'User already exists' });
      }
      throw createErr;
    }

    if (req.user) {
      try {
        await AuditLog.create({
          action: 'CREATE_USER',
          adminId: req.user.sub,
          adminEmail: req.user.email,
          adminName: req.user.name || req.user.email,
          target: `Created ${user.role}: ${user.name} (${user.email})`,
          targetId: user._id.toString(),
          details: { role: user.role, status: user.status },
          ip: req.ip || req.socket?.remoteAddress || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        });
      } catch (auditErr) {
        console.error('Failed to log CREATE_USER:', auditErr.message);
      }
    }

    const sanitized = sanitizeAdminUserView(user);
    const io = req.app.get('io');
    if (io) {
      io.to('admin').emit('admin:user-added', sanitized);
    }

    return res.status(201).json(sanitized);
  } catch (err) {
    console.error('Error in POST /api/admin/users:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// PATCH /api/admin/users/:id
router.patch('/:id', validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const { role, status } = req.body || {};

    const update = {};
    if (role !== undefined) {
      if (!ALLOWED_ROLES.includes(role)) {
        return res.status(400).json({ message: 'Invalid role' });
      }
      update.role = role === 'regular' ? 'user' : role;
    }

    if (status !== undefined) {
      if (!ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid status' });
      }
      update.status = status;
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ message: 'No valid fields provided to update.' });
    }

    // Prevent admin from banning themselves or stripping their own admin role accidentally
    if (req.user && req.user.sub === id && (update.status === 'banned' || (update.role && update.role !== 'admin'))) {
      return res.status(400).json({ message: 'Cannot ban or demote your own active admin account.' });
    }

    // Increment tokenVersion so banned or role-changed users' existing JWTs are invalidated immediately
    const updated = await User.findByIdAndUpdate(
      id,
      { $set: update, $inc: { tokenVersion: 1 } },
      { returnDocument: 'after' }
    ).select('name email role status lastLoginAt createdAt');

    if (!updated) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (req.user) {
      try {
        let action = 'UPDATE_USER';
        let target = `${updated.name} (${updated.email})`;

        if (update.status === 'banned') {
          action = 'BAN_USER';
          target = `Banned user: ${updated.name} (${updated.email})`;
        } else if (update.status === 'active') {
          action = 'UNBAN_USER';
          target = `Unbanned user: ${updated.name} (${updated.email})`;
        } else if (update.role) {
          action = 'CHANGE_USER_ROLE';
          target = `Changed role to ${update.role}: ${updated.name} (${updated.email})`;
        }

        await AuditLog.create({
          action,
          adminId: req.user.sub,
          adminEmail: req.user.email,
          adminName: req.user.name || req.user.email,
          target,
          targetId: updated._id.toString(),
          details: { update },
          ip: req.ip || req.socket?.remoteAddress || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        });
      } catch (auditErr) {
        console.error('Failed to create audit log:', auditErr.message);
      }
    }

    const sanitized = sanitizeAdminUserView(updated);
    const io = req.app.get('io');
    if (io) {
      if (update.status === 'banned' || update.role) {
        io.in(`user:${String(updated._id)}`).disconnectSockets(true);
      }
      io.to('admin').emit('admin:user-updated', sanitized);
    }

    return res.json(sanitized);
  } catch (err) {
    console.error('Error in PATCH /api/admin/users/:id:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
