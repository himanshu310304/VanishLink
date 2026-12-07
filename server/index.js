// server/index.js
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const mongoose = require('mongoose');
const http = require('http');
const crypto = require('crypto');
const { Server } = require('socket.io');

const { getConfig } = require('./config/env');
const config = getConfig();

const Link = require('./models/Link');
const User = require('./models/User');
const Invitation = require('./models/Invitation');
const SystemSettings = require('./models/SystemSettings');
const analyticsRoutes = require('./routes/analyticsRoutes');
const adminRoutes = require('./routes/adminRoutes');
const adminLinkRoutes = require('./routes/adminLinkRoutes');
const adminUserRoutes = require('./routes/adminUserRoutes');
const moderationRoutes = require('./routes/moderationRoutes');
const { router: authRoutes } = require('./routes/authRoutes');
const settingsRoutes = require('./routes/settingsRoutes');
const adminAuditRoutes = require('./routes/adminAuditRoutes');
const securityRoutes = require('./routes/securityRoutes');
const linkRoutes = require('./routes/linkRoutes');
const zeroTrustRoutes = require('./routes/zeroTrustRoutes');
const invitationRoutes = require('./routes/invitationRoutes');

const { authenticate, requireAdmin, verifyJwtAndLoadUser, validateObjectIdParam } = require('./middleware/auth');
const {
  generalLimiter,
  authLimiter,
  linkCreationLimiter,
  unlockLimiter,
  redirectLimiter,
} = require('./middleware/rateLimiter');
const { ipBlocker } = require('./middleware/ipBlocker');
const { detectDirectAccessAttempt } = require('./middleware/leakDetector');
const { requireZeroTrust } = require('./middleware/zeroTrustAuth');
const { isLinkOwnerOrAdmin } = require('./controllers/invitationController');
const { parseCookies } = require('./services/fingerprintService');
const { deleteLinkCascade } = require('./services/cleanupService');
const {
  checkLinkPolicy,
  chooseConditionalTarget,
  consumeLinkQuota,
  markLinkExpiredIfNeeded,
  recordClickAnalyticsAndSocket,
} = require('./services/linkConsumptionService');
const {
  validateConditionalRedirectConfig,
  normalizeWebhookConfig,
  validateExpiresAndSchedule,
  evaluateLinkSafetyAndKeywords,
  sanitizeVerificationMethods,
} = require('./services/linkPolicyValidator');
const { validateHttpUrl, escapeHtml } = require('./utils/urlValidator');
const { signHmacToken, verifyHmacToken, sha256Hex } = require('./utils/otpHelper');

const passport = require('passport');
require('./config/passport');

const app = express();
app.set('trust proxy', config.trustProxyHops);
app.disable('x-powered-by');

const allowedOrigins = config.frontendUrl
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const corsOriginValidator = (origin, callback) => {
  if (!origin) return callback(null, true);
  if (allowedOrigins.includes(origin)) return callback(null, true);
  if (!config.isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
    return callback(null, true);
  }
  return callback(new Error('Not allowed by CORS'));
};

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin: corsOriginValidator,
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

const { requestSanitizerMiddleware } = require('./middleware/requestSanitizer');
app.use(requestSanitizerMiddleware);

app.use(passport.initialize());

// Global IP blocker & API rate limits
app.use(ipBlocker);
app.use('/api/', generalLimiter);
app.use('/api/auth', authLimiter, authRoutes);

const RESERVED_SLUGS = new Set([
  'api',
  'admin',
  'login',
  'register',
  'dashboard',
  'invite',
  'r',
  'secure-view',
  'oauth',
  'oauth-callback',
  'forgot-password',
  'admin-login',
  'admin-register',
  'admin-forgot-password',
  'health',
  'live',
  'ready',
]);

function getUnlockCookieName(slug) {
  return `vl_unlock_${sha256Hex(slug).slice(0, 16)}`;
}

function getUnlockCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    maxAge: 15 * 60 * 1000,
    path: '/',
  };
}

function hasValidUnlockToken(req, link) {
  if (!link || !link.password) return true;

  const cookies = parseCookies(req.headers.cookie);
  const candidates = [
    cookies[getUnlockCookieName(link.slug)],
    req.headers['x-link-unlock-token'],
    typeof req.query.unlockToken === 'string' ? req.query.unlockToken : null,
  ].filter(Boolean);

  const expectedVersion = link.passwordVersion || 0;
  const nowMs = Date.now();

  for (const token of candidates) {
    const payload = verifyHmacToken(String(token));
    if (
      payload &&
      payload.type === 'link_unlock' &&
      payload.slug === link.slug &&
      Number(payload.pwv || 0) === expectedVersion &&
      Number(payload.exp || 0) > nowMs
    ) {
      return true;
    }
  }

  return false;
}

// Validate conditional/webhook helpers consolidated in services/linkPolicyValidator.js

function buildEmbedUrl(rawTarget) {
  try {
    const urlObj = new URL(rawTarget);
    const host = urlObj.hostname.toLowerCase();
    if ((host === 'youtube.com' || host === 'www.youtube.com') && urlObj.pathname === '/watch') {
      const v = urlObj.searchParams.get('v');
      if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?autoplay=1`;
    } else if (host === 'youtu.be') {
      const v = urlObj.pathname.slice(1);
      if (v) return `https://www.youtube.com/embed/${encodeURIComponent(v)}?autoplay=1`;
    } else if (host === 'drive.google.com' && urlObj.pathname.endsWith('/view')) {
      urlObj.pathname = urlObj.pathname.replace(/\/view$/, '/preview');
      return urlObj.toString();
    }
  } catch {
    // Fallback to validated target URL
  }
  return rawTarget;
}

function formatRedirectErrorText(code, message) {
  if (code === 'not_found') return 'VanishLink: Not found';
  if (code === 'scheduled') return 'VanishLink: Not active yet';
  if (code === 'blocked') return 'VanishLink: This link has been blocked or removed.';
  if (code === 'expired' && /limit|consumed/i.test(message || '')) {
    return 'VanishLink: Click limit reached';
  }
  if (code === 'expired') return 'VanishLink: Expired';
  return `VanishLink: ${message || 'Unavailable'}`;
}

// ---------------- HEALTH & READINESS ---------------- //

app.get('/api/live', (_req, res) => {
  res.status(200).json({ status: 'alive' });
});

app.get('/api/ready', (_req, res) => {
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    db: ready ? 'connected' : 'disconnected',
  });
});

app.get('/api/health', (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'ok' : 'degraded',
    db: dbReady ? 'connected' : 'disconnected',
    uptime: Math.floor(process.uptime()),
  });
});

// ---------------- MOUNTED FEATURE ROUTERS ---------------- //

app.use('/api/analytics', authenticate, analyticsRoutes);
app.use('/api/admin/links', authenticate, requireAdmin, adminLinkRoutes);
app.use('/api/admin/users', authenticate, requireAdmin, adminUserRoutes);
app.use('/api/admin/audit-logs', authenticate, requireAdmin, adminAuditRoutes);
app.use('/api/admin', authenticate, requireAdmin, adminRoutes);
app.use('/api/moderation', moderationRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/links', linkRoutes);
app.use('/api/zero-trust', zeroTrustRoutes);
app.use('/api/links/:linkId/invitations', invitationRoutes);

// ---------------- LINK CRUD ---------------- //

// GET /api/links/public - fetch public active non-sensitive links (authenticated)
app.get('/api/links/public', authenticate, async (req, res) => {
  try {
    const now = new Date();
    const links = await Link.find({
      visibility: 'public',
      status: 'active',
      moderationStatus: { $ne: 'removed' },
      isRecipientBound: { $ne: true },
      password: null,
      $and: [
        { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
        { $or: [{ scheduleStart: null }, { scheduleStart: { $lte: now } }] },
      ],
    })
      .sort({ createdAt: -1 })
      .limit(500)
      .select(
        '_id slug targetUrl title metaDescription clicks createdAt creatorName createdBy showPreview isOneTime maxClicks collection status safetyVerdict'
      )
      .lean();

    const creatorIds = [...new Set(links.map((l) => l.createdBy).filter(Boolean).map(String))];
    const creators = creatorIds.length
      ? await User.find({ _id: { $in: creatorIds } }).select('privacy.showCreatorName').lean()
      : [];
    const showNameMap = new Map(
      creators.map((u) => [String(u._id), u.privacy?.showCreatorName !== false])
    );

    const safeLinks = links
      .filter((l) => {
        const limit = l.isOneTime ? 1 : (l.maxClicks || 0);
        return !(limit > 0 && (l.clicks || 0) >= limit);
      })
      .map((l) => {
        const allowCreator = l.createdBy ? showNameMap.get(String(l.createdBy)) !== false : true;
        const copy = { ...l };
        delete copy.createdBy;
        if (!allowCreator) {
          copy.creatorName = 'Anonymous';
        }
        return copy;
      });

    return res.json(safeLinks);
  } catch (err) {
    console.error('Error fetching public links:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// GET /api/links - list links owned by authenticated user
app.get('/api/links', authenticate, async (req, res) => {
  try {
    const links = await Link.find({
      $or: [{ createdBy: req.user.sub }, { ownerEmail: req.user.email }],
    }).sort({ createdAt: -1 });

    return res.json(links);
  } catch (err) {
    console.error('Error fetching links:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// POST /api/links/:slug/unlock - verify link password and issue link-scoped unlock cookie + token
app.post(
  '/api/links/:slug/unlock',
  unlockLimiter,
  detectDirectAccessAttempt,
  async (req, res) => {
    try {
      const { slug } = req.params;
      const { password } = req.body || {};

      const link = await Link.findOne({ slug });
      const policy = checkLinkPolicy(link);

      if (!policy.allowed) {
        if (policy.shouldMarkExpired) {
          await markLinkExpiredIfNeeded(link, policy.reason);
        }
        return res.status(policy.httpStatus).json({
          status: policy.code,
          reason: policy.message,
          message: policy.message,
        });
      }

      if (link.password) {
        if (!password || typeof password !== 'string' || !(await link.compareLinkPassword(password))) {
          return res.status(401).json({ message: 'Incorrect password' });
        }
      }

      const unlockToken = signHmacToken({
        type: 'link_unlock',
        slug: link.slug,
        pwv: link.passwordVersion || 0,
        exp: Date.now() + 15 * 60 * 1000,
      });

      res.cookie(getUnlockCookieName(link.slug), unlockToken, getUnlockCookieOptions());

      const safeLink = link.toJSON();
      delete safeLink.ownerEmail;
      delete safeLink.webhookConfig;

      return res.status(200).json({
        unlocked: true,
        unlockToken,
        link: safeLink,
      });
    } catch (err) {
      console.error('Error in POST /api/links/:slug/unlock:', err);
      return res.status(500).json({ message: 'Internal server error' });
    }
  }
);

// GET /api/links/:slug - fetch link metadata (withholds destination if password-locked)
app.get('/api/links/:slug', detectDirectAccessAttempt, async (req, res) => {
  try {
    const { slug } = req.params;
    const link = await Link.findOne({ slug });

    const policy = checkLinkPolicy(link);
    if (!policy.allowed) {
      if (policy.shouldMarkExpired) {
        await markLinkExpiredIfNeeded(link, policy.reason);
      }
      return res.status(policy.httpStatus).json({
        status: policy.code,
        reason: policy.message,
        message: policy.message,
        ...(policy.startsAt ? { startsAt: policy.startsAt } : {}),
      });
    }

    const safeLink = link.toJSON();
    delete safeLink.ownerEmail;
    delete safeLink.webhookConfig;

    if (link.createdBy) {
      const owner = await User.findById(link.createdBy).select('privacy.showCreatorName').lean();
      if (owner?.privacy?.showCreatorName === false) {
        safeLink.creatorName = 'Anonymous';
      }
    }

    if (safeLink.hasPassword && !hasValidUnlockToken(req, link)) {
      delete safeLink.targetUrl;
      delete safeLink.conditionalRedirect;
    }

    return res.status(200).json({
      status: 'active',
      link: safeLink,
    });
  } catch (err) {
    console.error('Error in GET /api/links/:slug:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

async function optionalAuthenticateForLinkCreate(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authenticate(req, res, next);
  }
  const settings = await SystemSettings.getSettings();
  if (settings?.allowAnonymousLinks) {
    req.user = null;
    return next();
  }
  return res.status(401).json({ message: 'Missing token' });
}

// POST /api/links - create a new short link (protected unless allowAnonymousLinks enabled)
app.post('/api/links', optionalAuthenticateForLinkCreate, linkCreationLimiter, async (req, res) => {
  try {
    const {
      url,
      targetUrl,
      slug,
      title,
      metaDescription,
      password,
      isOneTime,
      maxClicks,
      expiresAt,
      showPreview,
      collection,
      scheduleStart,
      creatorName,
      conditionalRedirect,
      webhookConfig,
      visibility,
      isRecipientBound,
      allowedVerificationMethods,
      deviceBindingMode,
      leakAction,
    } = req.body || {};

    const finalUrl = typeof (url || targetUrl) === 'string' ? String(url || targetUrl).trim() : '';
    if (!finalUrl) {
      return res.status(400).json({ message: 'destination url is required' });
    }

    const urlValidation = validateHttpUrl(finalUrl);
    if (!urlValidation.valid) {
      return res.status(400).json({ message: urlValidation.message });
    }

    const condValidation = validateConditionalRedirectConfig(conditionalRedirect);
    if (!condValidation.valid) {
      return res.status(400).json({ message: condValidation.message });
    }

    const webhookValidation = await normalizeWebhookConfig(webhookConfig);
    if (!webhookValidation.valid) {
      return res.status(400).json({ message: webhookValidation.message });
    }

    const settings = await SystemSettings.getSettings();
    const now = new Date();

    const ownerDoc = req.user?.sub
      ? await User.findById(req.user.sub).select('name privacy autoDestructRules defaultSettings').lean()
      : null;

    const effectiveAutoDestroy =
      isOneTime !== undefined ? Boolean(isOneTime) : Boolean(ownerDoc?.autoDestructRules?.destroyOnFirstClick);

    let effectiveExpiresAtInput = expiresAt;
    if (effectiveExpiresAtInput === undefined && ownerDoc?.autoDestructRules?.expireAfterDays) {
      const days = Math.min(ownerDoc.autoDestructRules.expireAfterDays, settings?.maxLinkTTL || 30);
      effectiveExpiresAtInput = new Date(now.getTime() + days * 86400000);
    }

    const dateValidation = validateExpiresAndSchedule({
      expiresAt: effectiveExpiresAtInput,
      scheduleStart,
      maxLinkTTL: settings?.maxLinkTTL || 30,
      now,
    });
    if (!dateValidation.valid) {
      return res.status(400).json({ message: dateValidation.message });
    }

    let parsedMaxClicks = 0;
    if (maxClicks !== undefined && maxClicks !== null && maxClicks !== '') {
      const n = Number(maxClicks);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return res.status(400).json({ message: 'maxClicks must be between 0 and 10000000' });
      }
      parsedMaxClicks = Math.floor(n);
    }

    // Slug validation & generation
    let finalSlug;
    let isCustomSlug = false;
    if (typeof slug === 'string' && slug.trim()) {
      isCustomSlug = true;
      const normalizedSlug = slug.trim();
      if (normalizedSlug.length > 64) {
        return res.status(400).json({ message: 'Slug cannot exceed 64 characters' });
      }
      if (RESERVED_SLUGS.has(normalizedSlug.toLowerCase())) {
        return res.status(400).json({ message: `Slug "${normalizedSlug}" is reserved` });
      }
      try {
        const slugRe = new RegExp(settings?.slugRegex || '^[a-zA-Z0-9-_]+$');
        if (!slugRe.test(normalizedSlug)) {
          return res.status(400).json({ message: 'Slug violates allowed character rules' });
        }
      } catch {
        if (!/^[a-zA-Z0-9-_]+$/.test(normalizedSlug)) {
          return res.status(400).json({ message: 'Slug violates allowed character rules' });
        }
      }

      const existing = await Link.findOne({ slug: normalizedSlug }).select('_id').lean();
      if (existing) {
        return res.status(409).json({ message: 'Slug already taken' });
      }
      finalSlug = normalizedSlug;
    } else {
      for (let i = 0; i < 6; i++) {
        const candidate = crypto.randomBytes(5).toString('base64url').slice(0, 7);
        if (RESERVED_SLUGS.has(candidate.toLowerCase())) continue;
        const exists = await Link.findOne({ slug: candidate }).select('_id').lean();
        if (!exists) {
          finalSlug = candidate;
          break;
        }
      }
      if (!finalSlug) {
        finalSlug = crypto.randomBytes(6).toString('hex');
      }
    }

    const { safety, shouldFlag, flagReason, flaggedAt } = evaluateLinkSafetyAndKeywords({
      url: finalUrl,
      title: typeof title === 'string' ? title : '',
      slug: finalSlug,
      settings,
      now,
    });

    const finalVisibility = visibility === 'private' ? 'private' : 'public';
    const allowCreatorName = ownerDoc?.privacy?.showCreatorName !== false;
    const resolvedCreatorName = !allowCreatorName
      ? 'Anonymous'
      : creatorName
        ? String(creatorName).slice(0, 80)
        : req.user?.name || 'Anonymous';

    const linkPayload = {
      title: typeof title === 'string' && title ? title.slice(0, 200) : finalUrl,
      metaDescription: typeof metaDescription === 'string' && metaDescription ? metaDescription.slice(0, 500) : null,
      slug: finalSlug,
      targetUrl: finalUrl,
      clicks: 0,
      status: 'active',
      createdAt: now,

      password: typeof password === 'string' && password.length > 0 ? password : null,
      passwordVersion: typeof password === 'string' && password.length > 0 ? 1 : 0,
      isOneTime: effectiveAutoDestroy,
      maxClicks: effectiveAutoDestroy ? 1 : parsedMaxClicks,
      expiresAt: dateValidation.expiresAt,
      showPreview: Boolean(showPreview),
      collection: collection ? String(collection).trim().slice(0, 64) : 'General',
      scheduleStart: dateValidation.scheduleStart,
      creatorName: resolvedCreatorName,
      ownerEmail: req.user?.email || null,
      createdBy: req.user?.sub || null,
      isFavorite: false,

      visibility: finalVisibility,
      isRecipientBound: Boolean(isRecipientBound),
      allowedVerificationMethods: sanitizeVerificationMethods(
        allowedVerificationMethods,
        Boolean(isRecipientBound)
      ),
      deviceBindingMode: ['strict', 'approval', 'flexible'].includes(deviceBindingMode)
        ? deviceBindingMode
        : 'strict',
      leakAction: ['notify', 'freeze', 'destroy'].includes(leakAction) ? leakAction : 'notify',

      conditionalRedirect: condValidation.value,
      webhookConfig: webhookValidation.value,

      safetyScore: safety.score,
      safetyVerdict: safety.verdict,
      isFlagged: shouldFlag,
      flagReason,
      flaggedAt,
      moderationStatus: shouldFlag ? 'flagged' : 'clean',
    };

    try {
      const newLink = await Link.create(linkPayload);
      return res.status(201).json(newLink);
    } catch (createErr) {
      if (createErr && createErr.code === 11000 && isCustomSlug) {
        return res.status(409).json({ message: 'Slug already taken' });
      }
      throw createErr;
    }
  } catch (err) {
    console.error('Error in POST /api/links:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// PUT /api/links/:id - update link details (owner or admin)
app.put('/api/links/:id', authenticate, validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      metaDescription,
      targetUrl,
      password,
      clearPassword,
      isOneTime,
      maxClicks,
      expiresAt,
      showPreview,
      collection,
      creatorName,
      scheduleStart,
      conditionalRedirect,
      webhookConfig,
      visibility,
      isRecipientBound,
      allowedVerificationMethods,
    } = req.body || {};

    const link = await Link.findById(id);
    if (!link) {
      return res.status(404).json({ message: 'Link not found' });
    }

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'You do not have permission to edit this link' });
    }

    const settings = await SystemSettings.getSettings();
    const now = new Date();

    if (targetUrl !== undefined) {
      const finalTargetUrl = typeof targetUrl === 'string' ? targetUrl.trim() : '';
      const urlCheck = validateHttpUrl(finalTargetUrl);
      if (!urlCheck.valid) {
        return res.status(400).json({ message: urlCheck.message });
      }
      link.targetUrl = finalTargetUrl;
    }

    if (conditionalRedirect !== undefined) {
      const condValidation = validateConditionalRedirectConfig(conditionalRedirect);
      if (!condValidation.valid) {
        return res.status(400).json({ message: condValidation.message });
      }
      link.conditionalRedirect = condValidation.value;
    }

    if (webhookConfig !== undefined) {
      const webhookValidation = await normalizeWebhookConfig(webhookConfig, link.webhookConfig);
      if (!webhookValidation.valid) {
        return res.status(400).json({ message: webhookValidation.message });
      }
      if (webhookValidation.value !== undefined) {
        link.webhookConfig = webhookValidation.value;
      }
    }

    if (title !== undefined) {
      link.title = typeof title === 'string' ? title.slice(0, 200) : String(title).slice(0, 200);
    }
    if (metaDescription !== undefined) {
      link.metaDescription = metaDescription ? String(metaDescription).slice(0, 500) : null;
    }

    if (clearPassword === true || password === null || password === '') {
      link.password = null;
      link.passwordVersion = (link.passwordVersion || 0) + 1;
    } else if (typeof password === 'string' && password.length > 0) {
      link.password = password;
      link.passwordVersion = (link.passwordVersion || 0) + 1;
    }

    if (isOneTime !== undefined) link.isOneTime = Boolean(isOneTime);
    if (maxClicks !== undefined) {
      const n = Number(maxClicks);
      if (!Number.isFinite(n) || n < 0 || n > 10000000) {
        return res.status(400).json({ message: 'Invalid maxClicks value' });
      }
      link.maxClicks = link.isOneTime ? 1 : Math.floor(n);
    } else if (link.isOneTime) {
      link.maxClicks = 1;
    }

    const dateValidation = validateExpiresAndSchedule({
      expiresAt,
      scheduleStart,
      currentExpiresAt: link.expiresAt,
      currentScheduleStart: link.scheduleStart,
      maxLinkTTL: settings?.maxLinkTTL || 30,
      now,
    });
    if (!dateValidation.valid) {
      return res.status(400).json({ message: dateValidation.message });
    }
    link.expiresAt = dateValidation.expiresAt;
    link.scheduleStart = dateValidation.scheduleStart;

    // Re-evaluate heuristic safety & banned keywords consistently whenever targetUrl or title changes
    if (targetUrl !== undefined || title !== undefined) {
      const { safety, shouldFlag, flagReason, flaggedAt } = evaluateLinkSafetyAndKeywords({
        url: link.targetUrl,
        title: link.title,
        slug: link.slug,
        settings,
        now,
      });
      link.safetyScore = safety.score;
      link.safetyVerdict = safety.verdict;
      if (shouldFlag && link.moderationStatus !== 'removed') {
        link.isFlagged = true;
        link.flagReason = flagReason || link.flagReason;
        link.flaggedAt = link.flaggedAt || flaggedAt;
        link.moderationStatus = 'flagged';
      }
    }

    if (showPreview !== undefined) link.showPreview = Boolean(showPreview);
    if (collection !== undefined) link.collection = String(collection).trim().slice(0, 64) || 'General';
    if (creatorName !== undefined) link.creatorName = String(creatorName).slice(0, 80);
    if (visibility !== undefined) {
      link.visibility = visibility === 'private' ? 'private' : 'public';
    }
    if (isRecipientBound !== undefined) link.isRecipientBound = Boolean(isRecipientBound);
    if (allowedVerificationMethods !== undefined) {
      link.allowedVerificationMethods = sanitizeVerificationMethods(
        allowedVerificationMethods,
        link.isRecipientBound
      );
    }

    const updated = await link.save();
    return res.status(200).json(updated);
  } catch (err) {
    console.error('Error in PUT /api/links/:id:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// PATCH /api/links/:id/favorite - atomic toggle favorite status
app.patch('/api/links/:id/favorite', authenticate, validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const link = await Link.findById(id);
    if (!link) {
      return res.status(404).json({ message: 'Link not found' });
    }

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'You do not have permission to modify this link' });
    }

    const updated = await Link.findByIdAndUpdate(
      id,
      { $set: { isFavorite: !link.isFavorite } },
      { returnDocument: 'after' }
    );
    return res.status(200).json(updated);
  } catch (err) {
    console.error('Error in PATCH /api/links/:id/favorite:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// DELETE /api/links/:id - cascade delete link and dependent docs
app.delete('/api/links/:id', authenticate, validateObjectIdParam('id'), async (req, res) => {
  try {
    const { id } = req.params;
    const link = await Link.findById(id).select('_id createdBy ownerEmail').lean();
    if (!link) {
      return res.status(404).json({ message: 'Link not found' });
    }

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'You do not have permission to delete this link' });
    }

    await deleteLinkCascade(id);
    return res.status(200).json({ message: 'Link deleted successfully' });
  } catch (err) {
    console.error('Error in DELETE /api/links/:id:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// ---------------- REDIRECT & SECURE VIEW ROUTES ---------------- //

app.get('/r/:slug', redirectLimiter, detectDirectAccessAttempt, async (req, res) => {
  try {
    // Prevent browser link-prefetching from consuming one-time or limited-click quotas
    const purpose = String(
      req.headers.purpose || req.headers['sec-purpose'] || req.headers['x-moz'] || ''
    ).toLowerCase();
    if (purpose.includes('prefetch') || purpose.includes('prerender')) {
      res.set('Cache-Control', 'no-store');
      return res.status(204).end();
    }

    const link = await Link.findOne({ slug: req.params.slug });
    const policy = checkLinkPolicy(link, new Date());
    if (!policy.allowed) {
      if (policy.shouldMarkExpired) {
        await markLinkExpiredIfNeeded(link, policy.reason);
      }
      return res.status(policy.httpStatus).send(formatRedirectErrorText(policy.code, policy.message));
    }

    if (link.isRecipientBound) {
      return res
        .status(403)
        .send('VanishLink: This secure link requires a valid invitation token.');
    }

    // Enforce backend password unlock verification on every redirect attempt
    if (link.password && !hasValidUnlockToken(req, link)) {
      return res
        .status(401)
        .send('VanishLink: Password verification required before accessing this link.');
    }

    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');

    // Preview screen renders BEFORE quota consumption so 1-time links are not wasted
    if (link.showPreview && req.query.confirm !== '1') {
      const targetCheck = validateHttpUrl(link.targetUrl);
      const previewDestination = targetCheck.valid ? targetCheck.url : '';
      const isFlagged = link.moderationStatus === 'flagged' || link.isFlagged;
      const isScanned = link.safetyVerdict !== null;

      let safetyClass = 'unknown';
      let safetyText = 'Not Scanned';
      if (isFlagged) {
        safetyClass = 'flagged';
        safetyText = 'Flagged (Potentially Unsafe)';
      } else if (isScanned) {
        safetyClass = 'clean';
        safetyText = 'Scanned & Safe';
      }

      const nonce = crypto.randomBytes(16).toString('base64');
      res.set(
        'Content-Security-Policy',
        `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'none'; base-uri 'none'; form-action 'none'`
      );

      const continueHref =
        typeof req.query.unlockToken === 'string' && req.query.unlockToken
          ? `?confirm=1&unlockToken=${encodeURIComponent(req.query.unlockToken)}`
          : '?confirm=1';

      const previewHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Security Preview - VanishLink</title>
  <style nonce="${nonce}">
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
    .card { background: #1e293b; padding: 32px; border-radius: 16px; border: 1px solid #334155; text-align: center; max-width: 450px; width: 90%; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1); }
    h2 { margin-top: 0; font-size: 24px; color: #f8fafc; }
    p { color: #94a3b8; margin-bottom: 24px; font-size: 15px; line-height: 1.6; }
    .destination { background: #0f172a; padding: 16px; border-radius: 8px; border: 1px solid #334155; word-break: break-all; color: #38bdf8; font-family: ui-monospace, monospace; font-size: 14px; margin-bottom: 24px; text-align: left; }
    .btn { display: inline-block; background: #10b981; color: white; text-decoration: none; padding: 12px 24px; border-radius: 8px; font-weight: 600; font-size: 16px; transition: background 0.2s; cursor: pointer; border: none; width: 100%; box-sizing: border-box; }
    .btn:hover { background: #059669; }
    .safety { display: inline-block; padding: 6px 16px; border-radius: 999px; font-size: 13px; font-weight: 600; margin-bottom: 24px; }
    .safety.clean { background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.3); }
    .safety.flagged { background: rgba(239, 68, 68, 0.15); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.3); }
    .safety.unknown { background: rgba(234, 179, 8, 0.15); color: #eab308; border: 1px solid rgba(234, 179, 8, 0.3); }
  </style>
</head>
<body>
  <div class="card">
    <h2>Security Preview</h2>
    <p>The creator of this link has enabled preview mode. Please review the destination below before proceeding.</p>
    <div class="safety ${escapeHtml(safetyClass)}">${escapeHtml(safetyText)}</div>
    <div class="destination">${escapeHtml(previewDestination)}</div>
    <a href="${escapeHtml(continueHref)}" class="btn">Continue to Destination</a>
  </div>
</body>
</html>`;
      return res.send(previewHtml);
    }

    const now = new Date();
    const consumption = await consumeLinkQuota(link._id, now);
    if (!consumption.granted) {
      return res
        .status(consumption.httpStatus)
        .send(formatRedirectErrorText(consumption.code, consumption.message));
    }

    const updatedLink = consumption.link;
    const { deviceType } = await recordClickAnalyticsAndSocket(updatedLink, req);

    let finalTarget = updatedLink.targetUrl;
    const conditional = chooseConditionalTarget(updatedLink, deviceType, now, updatedLink.clicks);
    if (conditional) finalTarget = conditional;

    const validatedTarget = validateHttpUrl(finalTarget);
    if (!validatedTarget.valid) {
      return res.status(400).send('VanishLink: Unsafe destination URL');
    }

    const cloakUrl = buildEmbedUrl(validatedTarget.url);
    const nonce = crypto.randomBytes(16).toString('base64');
    res.set(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'nonce-${nonce}'; frame-src http: https:; script-src 'none'; base-uri 'none'; form-action 'none'`
    );

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(updatedLink.title || 'VanishLink')}</title>
  <style nonce="${nonce}">
    body, html { margin: 0; padding: 0; height: 100%; overflow: hidden; background-color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }
    iframe { border: none; width: 100%; height: 100%; position: absolute; top: 0; left: 0; z-index: 1; }
  </style>
</head>
<body>
  <iframe src="${escapeHtml(cloakUrl)}" allowfullscreen allow="autoplay; encrypted-media"></iframe>
</body>
</html>`;
    return res.send(html);
  } catch (err) {
    console.error('Redirect handler error:', err);
    return res.status(500).send('VanishLink: Internal server error');
  }
});

// Secure single-use viewer route for Zero-Trust invitations
app.get('/secure-view/:token', requireZeroTrust, async (req, res) => {
  try {
    const { link, invitation } = req.zeroTrust;

    const rawTicket = typeof req.query.ticket === 'string' ? req.query.ticket : '';
    if (!rawTicket) {
      return res.status(403).send('VanishLink: Valid viewing ticket required.');
    }

    const ticketDoc = await Invitation.findOneAndUpdate(
      {
        _id: invitation._id,
        pendingViewTicketHash: sha256Hex(rawTicket),
        pendingViewTicketExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          pendingViewTicketHash: null,
          pendingViewTicketExpiresAt: null,
        },
      },
      { returnDocument: 'after' }
    );

    if (!ticketDoc) {
      return res.status(403).send('VanishLink: Viewing ticket expired or already consumed.');
    }

    const urlCheck = validateHttpUrl(link.targetUrl);
    if (!urlCheck.valid) {
      return res.status(400).send('VanishLink: Unsafe destination URL');
    }

    const finalTarget = urlCheck.url;
    const cloakUrl = buildEmbedUrl(finalTarget);
    const nonce = crypto.randomBytes(16).toString('base64');

    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-src http: https:; base-uri 'none'; form-action 'none'`
    );

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(link.title || 'VanishLink Secure View')}</title>
  <style nonce="${nonce}">
    body, html { margin: 0; padding: 0; height: 100%; overflow: hidden; background-color: #0f172a; font-family: system-ui, -apple-system, sans-serif; }
    iframe { border: none; width: 100%; height: 100%; position: absolute; top: 0; left: 0; z-index: 1; }
    .fallback-bar { position: absolute; bottom: 0; left: 0; right: 0; background: rgba(15, 23, 42, 0.95); padding: 16px 24px; z-index: 10; display: flex; justify-content: space-between; align-items: center; border-top: 1px solid #334155; backdrop-filter: blur(10px); transform: translateY(100%); transition: transform 0.4s cubic-bezier(0.4, 0, 0.2, 1); box-shadow: 0 -4px 6px -1px rgba(0, 0, 0, 0.1); }
    .fallback-bar.show { transform: translateY(0); }
    .btn { background: #3b82f6; color: white; text-decoration: none; padding: 10px 20px; border-radius: 8px; font-weight: 600; font-size: 14px; transition: all 0.2s; box-shadow: 0 2px 4px rgba(59, 130, 246, 0.3); }
    .btn:hover { background: #2563eb; transform: translateY(-1px); }
    .text-container { display: flex; flex-direction: column; gap: 4px; }
    .text-title { color: #f8fafc; font-weight: 600; font-size: 14px; margin: 0; }
    .text-desc { font-size: 13px; color: #94a3b8; margin: 0; }
    @media (max-width: 600px) {
      .fallback-bar { flex-direction: column; gap: 16px; text-align: center; padding: 20px; }
      .btn { width: 100%; text-align: center; box-sizing: border-box; }
    }
  </style>
</head>
<body>
  <iframe src="${escapeHtml(cloakUrl)}" allowfullscreen allow="autoplay; encrypted-media"></iframe>
  <div class="fallback-bar" id="fallback">
    <div class="text-container">
      <p class="text-title">Page refusing to connect or blank?</p>
      <p class="text-desc">This website has high security that blocks hidden links.</p>
    </div>
    <a href="${escapeHtml(finalTarget)}" rel="noopener noreferrer" class="btn">Open Site Directly</a>
  </div>
  <script nonce="${nonce}">
    setTimeout(() => {
      const el = document.getElementById('fallback');
      if (el) el.classList.add('show');
    }, 2000);
  </script>
</body>
</html>`;
    return res.send(html);
  } catch (err) {
    console.error('Secure view error:', err);
    return res.status(500).send('VanishLink: Internal server error');
  }
});

// Global 4-arg Express error handler
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Malformed JSON payload' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Request payload too large' });
  }
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({ message: 'CORS origin not permitted' });
  }
  if (err instanceof URIError || err?.name === 'URIError') {
    return res.status(400).json({ message: 'Malformed URL encoding in request' });
  }
  const rawStatus = Number(err?.statusCode ?? err?.status);
  const validStatus =
    Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 500;
  if (validStatus >= 500) {
    console.error('Unhandled API error:', err);
  }
  return res.status(validStatus).json({
    message: validStatus < 500 && err?.message ? err.message : 'Internal server error',
  });
});

// ---------------- SOCKET.IO (AUTHENTICATED HANDSHAKE) ---------------- //

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: corsOriginValidator,
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

app.set('io', io);
global._io = io;

io.use(async (socket, next) => {
  try {
    const authHeader = socket.handshake.headers?.authorization || '';
    const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = socket.handshake.auth?.token || headerToken;

    if (!token) {
      return next(new Error('Authentication required'));
    }

    const user = await verifyJwtAndLoadUser(token);
    socket.user = user;
    return next();
  } catch (err) {
    return next(new Error(err.message || 'Authentication failed'));
  }
});

io.on('connection', (socket) => {
  if (socket.user) {
    socket.join(`user:${socket.user.sub}`);
    if (socket.user.role === 'admin') {
      socket.join('admin');
    }
  }

  socket.on('join-user-room', (data) => {
    const targetUserId = typeof data === 'object' ? data?.userId : data;
    if (!targetUserId || !socket.user) {
      socket.emit('auth_error', { message: 'Authentication required to subscribe to private events' });
      return;
    }

    if (String(socket.user.sub) === String(targetUserId) || socket.user.role === 'admin') {
      socket.join(`user:${targetUserId}`);
      return;
    }

    socket.emit('auth_error', { message: 'Forbidden: cannot subscribe to another user room' });
  });
});

// ---------------- DATABASE LIFECYCLE & SHUTDOWN ---------------- //

async function connectDB(uri = config.mongoUri) {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  await mongoose.connect(uri);
  return mongoose.connection;
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close();
  }
}

async function startServer() {
  await connectDB();
  await new Promise((resolve) => server.listen(config.port, resolve));
  console.log(`API + Socket server running on http://localhost:${config.port}`);
  return server;
}

if (require.main === module && !config.isTest) {
  startServer().catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });

  const shutdown = async (signal) => {
    console.log(`${signal} received, shutting down gracefully...`);
    io.close();
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = { app, server, io, connectDB, disconnectDB, startServer };
