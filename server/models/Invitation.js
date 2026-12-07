// server/models/Invitation.js
const mongoose = require('mongoose');

const invitationSchema = new mongoose.Schema({
  linkId: { type: mongoose.Schema.Types.ObjectId, ref: 'Link', required: true },
  recipientEmail: { type: String, required: true, lowercase: true, trim: true },
  recipientName: { type: String, trim: true },
  token: { type: String, unique: true, required: true },
  status: { type: String, enum: ['pending', 'verified', 'frozen', 'revoked'], default: 'pending' },

  trustedDevice: {
    fingerprint: { type: String, default: null },
    deviceTokenHash: { type: String, default: null },
    ip: { type: String },
    userAgent: { type: String },
    registeredAt: { type: Date },
  },

  confidenceScore: { type: Number, default: 100, min: 0, max: 100 },
  leakReason: { type: String, default: null },

  currentOtp: { type: String, default: null }, // HMAC-SHA256 digest of OTP
  otpExpiresAt: { type: Date, default: null },
  otpAttempts: { type: Number, default: 0 },
  passwordAttempts: { type: Number, default: 0 },

  pendingViewTicketHash: { type: String, default: null },
  pendingViewTicketExpiresAt: { type: Date, default: null },

  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, default: null },
});

invitationSchema.index({ linkId: 1, recipientEmail: 1 }, { unique: true });

module.exports = mongoose.model('Invitation', invitationSchema);
