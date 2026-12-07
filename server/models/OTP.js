// server/models/OTP.js
const mongoose = require('mongoose');

const OTPSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    code: { type: String, required: true }, // HMAC-SHA256 digest of OTP code
    purpose: { type: String, enum: ['register', 'reset', 'login_2fa'], required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

OTPSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
OTPSchema.index({ email: 1, purpose: 1 }, { unique: true });

module.exports = mongoose.model('OTP', OTPSchema);
