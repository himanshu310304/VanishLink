// server/middleware/auth.js
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const { getConfig } = require('../config/env');

async function verifyJwtAndLoadUser(token) {
  const { jwtSecret } = getConfig();
  const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
  if (!payload || !payload.sub || !mongoose.isValidObjectId(payload.sub)) {
    const err = new Error('Invalid token');
    err.statusCode = 401;
    throw err;
  }

  const user = await User.findById(payload.sub).select('name email role status tokenVersion');
  if (!user) {
    const err = new Error('Invalid token');
    err.statusCode = 401;
    throw err;
  }

  if (user.status === 'banned') {
    const err = new Error('Your account has been banned. Please contact support.');
    err.statusCode = 403;
    throw err;
  }

  const tokenVer = typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
  const currentVer = typeof user.tokenVersion === 'number' ? user.tokenVersion : 0;
  if (tokenVer !== currentVer) {
    const err = new Error('Invalid token');
    err.statusCode = 401;
    throw err;
  }

  return {
    sub: user._id.toString(),
    _id: user._id,
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    tokenVersion: currentVer,
  };
}

async function authenticate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!token) {
    return res.status(401).json({ message: 'Missing token' });
  }

  try {
    req.user = await verifyJwtAndLoadUser(token);
    return next();
  } catch (err) {
    const status = err.statusCode || 401;
    return res.status(status).json({ message: status === 403 ? err.message : 'Invalid token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      const primary = roles.length === 1 ? roles[0] : 'Authorized';
      return res.status(403).json({
        message: primary === 'admin' ? 'Admin access required' : `${primary} access required`,
      });
    }
    return next();
  };
}

const requireAdmin = requireRole('admin');

function validateObjectIdParam(paramName = 'id') {
  return (req, res, next) => {
    const val = req.params[paramName];
    if (!val || !mongoose.isValidObjectId(val)) {
      return res.status(400).json({ message: `Invalid ${paramName} parameter` });
    }
    return next();
  };
}

module.exports = {
  authenticate,
  requireAdmin,
  requireRole,
  verifyJwtAndLoadUser,
  validateObjectIdParam,
};
