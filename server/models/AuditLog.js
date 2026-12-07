// server/models/AuditLog.js
const mongoose = require('mongoose');

const AUDIT_TTL_SECONDS = 90 * 24 * 60 * 60; // 90 days

const auditLogSchema = new mongoose.Schema({
  action: {
    type: String,
    required: true,
    enum: [
      'DELETE_LINK',
      'BLOCK_LINK',
      'UNBLOCK_LINK',
      'CREATE_LINK',
      'UPDATE_LINK',
      'FLAG_LINK',
      'BAN_USER',
      'UNBAN_USER',
      'CREATE_USER',
      'CHANGE_USER_ROLE',
      'UPDATE_USER',
      'UPDATE_SETTINGS',
      'BLOCK_IP',
      'UNBLOCK_IP',
      'BULK_DELETE',
      'BULK_BLOCK',
      'BULK_FLAG_LINKS',
      'BULK_REMOVE_LINKS',
      'LOGIN_ADMIN',
      'LOGIN_FAILED',
      'LOGOUT_ADMIN',
      'APPROVE_REPORT',
      'REJECT_REPORT',
      'BULK_MODERATION',
      'SYSTEM_EVENT',
      'VIEW_ADMIN_OVERVIEW',
      'RESCAN_LINK_SAFETY',
    ],
  },
  adminId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
    default: null,
  },
  adminEmail: {
    type: String,
    required: true,
  },
  adminName: {
    type: String,
    required: true,
  },
  target: {
    type: String,
    required: true,
  },
  targetId: {
    type: String,
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
  },
  ip: {
    type: String,
    required: true,
  },
  userAgent: {
    type: String,
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
});

auditLogSchema.index({ timestamp: 1 }, { expireAfterSeconds: AUDIT_TTL_SECONDS });
auditLogSchema.index({ timestamp: -1 });
auditLogSchema.index({ adminId: 1, timestamp: -1 });
auditLogSchema.index({ action: 1, timestamp: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
