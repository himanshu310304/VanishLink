// server/middleware/auditLogger.js
const AuditLog = require('../models/AuditLog');

const SENSITIVE_KEY_RE = /(password|secret|token|otp|adminsecuritykey|authorization|cookie)/i;

function redactSensitive(value, depth = 0) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (depth >= 5) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item, depth + 1));
  }
  const result = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      result[k] = '[REDACTED]';
    } else {
      result[k] = redactSensitive(v, depth + 1);
    }
  }
  return result;
}

/**
 * Middleware to log admin actions (redacting any sensitive credentials before persistence).
 */
const auditLogger = (action, getTarget) => {
  return (req, res, next) => {
    const originalJson = res.json.bind(res);

    res.json = async function (data) {
      if (res.statusCode >= 200 && res.statusCode < 300 && req.user) {
        try {
          const admin = req.user;
          const adminId = admin._id || admin.sub;
          if (adminId && admin.email) {
            const target = typeof getTarget === 'function' ? getTarget(req, data) : getTarget;
            if (target) {
              await AuditLog.create({
                action,
                adminId,
                adminEmail: admin.email,
                adminName: admin.name || admin.email,
                target: String(target),
                targetId: req.params.id || data?._id?.toString(),
                details: {
                  method: req.method,
                  path: req.path,
                  body: redactSensitive(req.body),
                  query: redactSensitive(req.query),
                },
                ip: req.ip || req.socket?.remoteAddress || 'unknown',
                userAgent: req.get('user-agent') || 'unknown',
              });
            }
          }
        } catch (err) {
          console.error('Failed to create audit log:', err.message);
        }
      }

      return originalJson(data);
    };

    return next();
  };
};

const createAuditLog = async (action, admin, target, details = {}) => {
  try {
    const adminId = admin?._id || admin?.sub || null;
    await AuditLog.create({
      action,
      adminId,
      adminEmail: admin?.email || 'system',
      adminName: admin?.name || admin?.email || 'System',
      target: String(target || 'system'),
      targetId: details.targetId,
      details: redactSensitive(details),
      ip: details.ip || 'system',
      userAgent: details.userAgent || 'system',
    });
  } catch (err) {
    console.error('Failed to create audit log:', err.message);
  }
};

module.exports = {
  auditLogger,
  createAuditLog,
  redactSensitive,
};
