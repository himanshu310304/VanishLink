// server/models/Link.js
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

// ---- Conditional redirect sub-schemas ----

const TimeWindowSchema = new mongoose.Schema(
  {
    // 0–23 (24h)
    startHour: { type: Number, min: 0, max: 23, required: true },
    endHour: { type: Number, min: 0, max: 23, required: true },
    url: { type: String, required: true },
  },
  { _id: false }
);

const ClickRangeSchema = new mongoose.Schema(
  {
    minClicks: { type: Number, default: 0 },
    maxClicks: { type: Number, default: null }, // null = no upper bound
    url: { type: String, required: true },
  },
  { _id: false }
);

const ConditionalRedirectSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },

    deviceRules: {
      mobileUrl: { type: String, default: null },
      desktopUrl: { type: String, default: null },
      tabletUrl: { type: String, default: null },
      botUrl: { type: String, default: null },
    },

    timeOfDayRules: {
      type: [TimeWindowSchema],
      default: [],
    },

    dayTypeRules: {
      weekdayUrl: { type: String, default: null },
      weekendUrl: { type: String, default: null },
    },

    clickRules: {
      type: [ClickRangeSchema],
      default: [],
    },
  },
  { _id: false }
);

// ---- Webhook config ----
const WebhookConfigSchema = new mongoose.Schema(
  {
    enabled: { type: Boolean, default: false },
    url: { type: String, default: null },
    secret: { type: String, default: null },

    triggers: {
      onFirstClick: { type: Boolean, default: false },
      onExpiry: { type: Boolean, default: false },
      onOneTimeComplete: { type: Boolean, default: false },
    },
  },
  { _id: false }
);

const linkSchema = new mongoose.Schema(
  {
    title: { type: String },
    metaDescription: { type: String, default: null },

    slug: { type: String, required: true, unique: true },
    targetUrl: { type: String, required: true },

    visibility: {
      type: String,
      enum: ['public', 'private'],
      default: 'public',
    },

    // Zero-Trust Recipient-Bound sharing
    isRecipientBound: { type: Boolean, default: false },
    allowedVerificationMethods: {
      type: [String],
      enum: ['email_otp', 'password', 'magic_link'],
      default: ['email_otp'],
    },
    deviceBindingMode: {
      type: String,
      enum: ['strict', 'approval', 'flexible'],
      default: 'strict',
    },
    leakAction: {
      type: String,
      enum: ['notify', 'freeze', 'destroy'],
      default: 'notify',
    },

    password: { type: String, default: null },
    passwordVersion: { type: Number, default: 0 },
    isOneTime: { type: Boolean, default: false },
    maxClicks: { type: Number, default: 0, min: 0 }, // 0 = unlimited
    expiresAt: { type: Date, default: null },
    showPreview: { type: Boolean, default: false },
    collection: { type: String, default: 'General' },
    scheduleStart: { type: Date, default: null },

    clicks: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['active', 'expired', 'blocked'],
      default: 'active',
    },

    // Creator info
    creatorName: { type: String, default: 'Anonymous' },
    creatorAvatar: { type: String, default: null },

    ownerEmail: { type: String, default: null, lowercase: true, trim: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // Favorites / Highlights
    isFavorite: { type: Boolean, default: false },

    // Moderation fields
    isFlagged: { type: Boolean, default: false },
    flagReason: { type: String, default: null },
    flaggedAt: { type: Date, default: null },

    moderationStatus: {
      type: String,
      enum: ['clean', 'flagged', 'removed'],
      default: 'clean',
    },
    moderatedBy: { type: String, default: null },
    moderatedAt: { type: Date, default: null },
    moderationNotes: { type: String, default: null },

    safetyScore: { type: Number, default: null },
    safetyVerdict: {
      type: String,
      enum: [null, 'low', 'medium', 'high'],
      default: null,
    },

    conditionalRedirect: {
      type: ConditionalRedirectSchema,
      default: () => ({}),
    },

    webhookConfig: {
      type: WebhookConfigSchema,
      default: () => ({
        enabled: false,
        triggers: {},
      }),
    },
  },
  { timestamps: true, suppressReservedKeysWarning: true }
);

linkSchema.pre('save', async function () {
  if (!this.isModified('password')) return;
  if (!this.password) return;
  if (/^\$2[aby]\$/.test(this.password)) return;
  this.password = await bcrypt.hash(this.password, 10);
});

linkSchema.methods.compareLinkPassword = async function (candidatePassword) {
  if (!this.password || typeof candidatePassword !== 'string') return false;
  return bcrypt.compare(candidatePassword, this.password);
};

function sanitizeLinkTransform(_doc, ret) {
  ret.hasPassword = Boolean(ret.password);
  delete ret.password;
  if (ret.webhookConfig && ret.webhookConfig.secret) {
    ret.webhookConfig = {
      ...ret.webhookConfig,
      hasSecret: true,
    };
    delete ret.webhookConfig.secret;
  }
  return ret;
}

linkSchema.set('toJSON', { transform: sanitizeLinkTransform });
linkSchema.set('toObject', { transform: sanitizeLinkTransform });

linkSchema.index({ ownerEmail: 1, createdAt: -1 });
linkSchema.index({ createdBy: 1, createdAt: -1 });
linkSchema.index({ visibility: 1, status: 1, createdAt: -1 });
linkSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Link', linkSchema);
