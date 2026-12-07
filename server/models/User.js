// server/models/User.js
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const NotificationSettingsSchema = new mongoose.Schema(
  {
    emailOnDestruction: { type: Boolean, default: true },
    suspiciousActivity: { type: Boolean, default: true },
  },
  { _id: false }
);

const DefaultSettingsSchema = new mongoose.Schema(
  {
    collection: { type: String, default: 'General' },
    showPreview: { type: Boolean, default: true },
    maxClicks: { type: Number, default: 0 },
    isOneTime: { type: Boolean, default: false },
  },
  { _id: false, suppressReservedKeysWarning: true }
);

const PrivacySettingsSchema = new mongoose.Schema(
  {
    showCreatorName: { type: Boolean, default: true },
    enableReferrerTracking: { type: Boolean, default: true },
    allowLinkSuggestions: { type: Boolean, default: true },
  },
  { _id: false }
);

const SecuritySettingsSchema = new mongoose.Schema(
  {
    notifyNewDevice: { type: Boolean, default: true },
    notifyFailedAttempt: { type: Boolean, default: true },
  },
  { _id: false }
);

const AutoDestructRulesSchema = new mongoose.Schema(
  {
    expireAfterDays: { type: Number, default: null },
    destroyOnFirstClick: { type: Boolean, default: false },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: false },
    role: {
      type: String,
      enum: ['user', 'regular', 'premium', 'admin'],
      default: 'user',
    },
    status: {
      type: String,
      enum: ['active', 'banned'],
      default: 'active',
      index: true,
    },
    tokenVersion: { type: Number, default: 0 },
    lastLoginAt: { type: Date, default: null },
    authProvider: { type: String, enum: ['local', 'google'], default: 'local' },
    providerId: { type: String, default: null },
    avatar: { type: String, default: null },

    // Unified profile & user settings (consolidated from legacy AdminUser)
    avatarColor: { type: String, default: '#10B981' },
    timezone: { type: String, default: 'UTC' },
    notificationSettings: {
      type: NotificationSettingsSchema,
      default: () => ({}),
    },
    defaultSettings: {
      type: DefaultSettingsSchema,
      default: () => ({}),
    },
    privacy: {
      type: PrivacySettingsSchema,
      default: () => ({}),
    },
    securitySettings: {
      type: SecuritySettingsSchema,
      default: () => ({}),
    },
    autoDestructRules: {
      type: AutoDestructRulesSchema,
      default: () => ({}),
    },
    twoFactorEnabled: { type: Boolean, default: false },
  },
  { timestamps: true }
);

userSchema.index({ role: 1, status: 1 });

// Hash password before saving if modified (Mongoose v9 async pre without next)
userSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  if (!this.password) return;
  if (/^\$2[aby]\$/.test(this.password)) return;

  this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.comparePassword = async function (candidatePassword) {
  if (!this.password || typeof candidatePassword !== 'string') return false;
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.password;
    delete ret.tokenVersion;
    return ret;
  },
});

module.exports = mongoose.model('User', userSchema);
