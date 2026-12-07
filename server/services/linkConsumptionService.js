// server/services/linkConsumptionService.js
const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const Invitation = require('../models/Invitation');
const User = require('../models/User');
const SystemSettings = require('../models/SystemSettings');
const { dispatchWebhook } = require('./webhookService');
const { validateHttpUrl } = require('../utils/urlValidator');
const { sendNotificationEmail } = require('../utils/emailService');

let ENABLE_ANALYTICS = true;

const loadAnalyticsSettings = async () => {
  try {
    const settings = await SystemSettings.getSettings();
    if (settings) {
      ENABLE_ANALYTICS = settings.enableAnalytics !== false;
    }
  } catch {
    // retain previous cached flag
  }
};

if (!global.reloadSettingsFunctions) {
  global.reloadSettingsFunctions = [];
}
global.reloadSettingsFunctions.push(loadAnalyticsSettings);

function getDeviceType(userAgent = '') {
  const ua = String(userAgent).toLowerCase();
  if (/mobile/.test(ua)) return 'mobile';
  if (/tablet|ipad/.test(ua)) return 'tablet';
  if (/bot|crawler|spider/.test(ua)) return 'bot';
  return 'desktop';
}

function chooseConditionalTarget(link, deviceType, now, clickCount) {
  const rules = link?.conditionalRedirect;
  if (!rules || !rules.enabled) return null;

  let candidate = null;

  if (rules.deviceRules) {
    const d = (deviceType || '').toLowerCase();
    if (d === 'mobile' && rules.deviceRules.mobileUrl) candidate = rules.deviceRules.mobileUrl;
    else if (d === 'desktop' && rules.deviceRules.desktopUrl) candidate = rules.deviceRules.desktopUrl;
    else if (d === 'tablet' && rules.deviceRules.tabletUrl) candidate = rules.deviceRules.tabletUrl;
    else if (d === 'bot' && rules.deviceRules.botUrl) candidate = rules.deviceRules.botUrl;
  }

  if (!candidate && rules.dayTypeRules) {
    const day = now.getDay();
    const isWeekend = day === 0 || day === 6;
    if (isWeekend && rules.dayTypeRules.weekendUrl) candidate = rules.dayTypeRules.weekendUrl;
    else if (!isWeekend && rules.dayTypeRules.weekdayUrl) candidate = rules.dayTypeRules.weekdayUrl;
  }

  if (!candidate && Array.isArray(rules.timeOfDayRules)) {
    const hour = now.getHours();
    for (const win of rules.timeOfDayRules) {
      if (!win?.url) continue;
      if (
        (win.startHour <= win.endHour && hour >= win.startHour && hour < win.endHour) ||
        (win.startHour > win.endHour && (hour >= win.startHour || hour < win.endHour))
      ) {
        candidate = win.url;
        break;
      }
    }
  }

  if (!candidate && Array.isArray(rules.clickRules)) {
    for (const r of rules.clickRules) {
      if (!r?.url) continue;
      const min = typeof r.minClicks === 'number' ? r.minClicks : 0;
      const max = typeof r.maxClicks === 'number' ? r.maxClicks : null;
      if (clickCount >= min && (max === null || clickCount <= max)) {
        candidate = r.url;
        break;
      }
    }
  }

  if (!candidate) return null;
  const check = validateHttpUrl(candidate);
  return check.valid ? check.url : null;
}

/**
 * Pure access-policy evaluation (does not mutate quota).
 */
function checkLinkPolicy(link, now = new Date()) {
  if (!link) {
    return {
      allowed: false,
      code: 'not_found',
      httpStatus: 404,
      message: 'Link not found',
    };
  }

  if (link.status === 'blocked' || link.moderationStatus === 'removed') {
    return {
      allowed: false,
      code: 'blocked',
      httpStatus: 403,
      message: 'This link has been blocked or removed by moderation.',
    };
  }

  // Expiration boundary: exclusive end — link expires at exact millisecond now >= expiresAt.
  if (link.expiresAt && now >= new Date(link.expiresAt)) {
    return {
      allowed: false,
      code: 'expired',
      httpStatus: 410,
      reason: 'time_expired',
      shouldMarkExpired: link.status !== 'expired',
      message: 'This link has expired.',
    };
  }

  // Schedule boundary: inclusive start — dormant strictly while now < scheduleStart; active at now >= scheduleStart.
  if (link.scheduleStart && now < new Date(link.scheduleStart)) {
    return {
      allowed: false,
      code: 'scheduled',
      httpStatus: 403,
      startsAt: link.scheduleStart,
      message: 'This link is not active yet.',
    };
  }

  const limit = link.isOneTime ? 1 : (link.maxClicks || 0);
  if (link.status === 'expired' || (limit > 0 && (link.clicks || 0) >= limit)) {
    return {
      allowed: false,
      code: 'expired',
      httpStatus: 410,
      reason: 'max_clicks_reached',
      shouldMarkExpired: link.status !== 'expired',
      message: link.isOneTime
        ? 'This one-time link has already been consumed.'
        : 'This link has reached its maximum click limit.',
    };
  }

  if (link.status && link.status !== 'active') {
    return {
      allowed: false,
      code: 'blocked',
      httpStatus: 403,
      message: 'This link is not active.',
    };
  }

  return { allowed: true, limit };
}

const ACTIVE_LINK_SELECT =
  '_id clicks status moderationStatus expiresAt scheduleStart isOneTime maxClicks isRecipientBound';

/**
 * Counts active usable links using the exact same lifecycle definitions as checkLinkPolicy,
 * excluding blocked/removed, expired (now >= expiresAt), dormant scheduled (now < scheduleStart),
 * quota-exhausted, and recipient-bound links whose issued invitations are all frozen/revoked/expired.
 */
async function countCurrentlyActiveLinks(links, now = new Date()) {
  if (!Array.isArray(links) || links.length === 0) return 0;

  const candidates = links.filter((link) => checkLinkPolicy(link, now).allowed);
  if (candidates.length === 0) return 0;

  const recipientLinkIds = candidates
    .filter((link) => link.isRecipientBound && link._id)
    .map((link) => link._id);

  if (recipientLinkIds.length === 0) {
    return candidates.length;
  }

  const invitations = await Invitation.find({ linkId: { $in: recipientLinkIds } })
    .select('linkId status expiresAt')
    .lean();

  const invMap = new Map();
  for (const inv of invitations) {
    const key = String(inv.linkId);
    if (!invMap.has(key)) invMap.set(key, []);
    invMap.get(key).push(inv);
  }

  let activeCount = 0;
  for (const link of candidates) {
    if (!link.isRecipientBound) {
      activeCount += 1;
      continue;
    }
    const list = invMap.get(String(link._id));
    if (!list || list.length === 0) {
      activeCount += 1;
      continue;
    }
    const hasUsableInvitation = list.some(
      (inv) =>
        ['pending', 'verified'].includes(inv.status) &&
        (!inv.expiresAt || now < new Date(inv.expiresAt))
    );
    if (hasUsableInvitation) {
      activeCount += 1;
    }
  }

  return activeCount;
}

/**
 * Non-blocking owner email dispatcher governed by explicit user notification preferences.
 */
async function notifyLinkOwner(link, category, details, prefSection, prefKey) {
  try {
    if (!link) return;
    let owner = null;
    if (link.createdBy) {
      owner = await User.findById(link.createdBy)
        .select(`email ${prefSection}.${prefKey}`)
        .lean();
    } else if (link.ownerEmail) {
      owner = await User.findOne({ email: String(link.ownerEmail).toLowerCase() })
        .select(`email ${prefSection}.${prefKey}`)
        .lean();
    }
    if (!owner?.email) return;
    if (owner?.[prefSection]?.[prefKey] === false) return;
    await sendNotificationEmail(owner.email, category, details);
  } catch {
    // non-blocking notification dispatch
  }
}

/**
 * Marks a link expired idempotently if it wasn't already expired, and fires webhook once.
 */
async function markLinkExpiredIfNeeded(link, reason = 'time_expired') {
  if (!link || link.status === 'expired' || link.status === 'blocked') {
    return false;
  }
  const transitioned = await Link.findOneAndUpdate(
    { _id: link._id, status: 'active' },
    { $set: { status: 'expired' } },
    { returnDocument: 'after' }
  );
  if (transitioned) {
    dispatchWebhook(transitioned, 'expired', { reason }).catch(() => {});
    notifyLinkOwner(
      transitioned,
      'link_destruction',
      { slug: transitioned.slug, reason },
      'notificationSettings',
      'emailOnDestruction'
    ).catch(() => {});
    return true;
  }
  return false;
}

/**
 * Atomically checks active policy + quota and consumes 1 click in a single MongoDB findOneAndUpdate.
 * Guarantees that concurrent requests cannot oversubscribe limit or access blocked/removed/expired links.
 */
async function consumeLinkQuota(linkId, now = new Date()) {
  const current = await Link.findById(linkId);
  const policy = checkLinkPolicy(current, now);
  if (!policy.allowed) {
    if (policy.shouldMarkExpired) {
      await markLinkExpiredIfNeeded(current, policy.reason);
    }
    return {
      granted: false,
      code: policy.code,
      httpStatus: policy.httpStatus,
      message: policy.message,
      startsAt: policy.startsAt || null,
    };
  }

  const limit = policy.limit;
  const atomicFilter = {
    _id: current._id,
    status: 'active',
    moderationStatus: { $ne: 'removed' },
    $and: [
      { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] },
      { $or: [{ scheduleStart: null }, { scheduleStart: { $lte: now } }] },
    ],
  };

  if (limit > 0) {
    atomicFilter.clicks = { $lt: limit };
  }

  const updated = await Link.findOneAndUpdate(
    atomicFilter,
    { $inc: { clicks: 1 } },
    { returnDocument: 'after' }
  );

  if (!updated) {
    const refreshed = await Link.findById(current._id);
    const refreshedPolicy = checkLinkPolicy(refreshed, now);
    if (refreshedPolicy.shouldMarkExpired) {
      await markLinkExpiredIfNeeded(refreshed, refreshedPolicy.reason);
    }
    return {
      granted: false,
      code: refreshedPolicy.code === 'not_found' ? 'not_found' : refreshedPolicy.code || 'expired',
      httpStatus: refreshedPolicy.httpStatus || 410,
      message:
        refreshedPolicy.message ||
        'This link has expired or reached its maximum access limit.',
    };
  }

  if (limit > 0 && updated.clicks >= limit) {
    const expiredDoc = await Link.findOneAndUpdate(
      { _id: updated._id, status: 'active' },
      { $set: { status: 'expired' } },
      { returnDocument: 'after' }
    );
    if (expiredDoc) {
      updated.status = 'expired';
      if (updated.isOneTime) {
        dispatchWebhook(updated, 'one_time_complete', {
          reason: 'one_time_consumed',
        }).catch(() => {});
      }
      const expireReason = updated.isOneTime ? 'one_time_consumed' : 'max_clicks_reached';
      dispatchWebhook(updated, 'expired', {
        reason: expireReason,
      }).catch(() => {});
      notifyLinkOwner(
        updated,
        'link_destruction',
        { slug: updated.slug, reason: expireReason },
        'notificationSettings',
        'emailOnDestruction'
      ).catch(() => {});
    }
  }

  if (updated.clicks === 1) {
    dispatchWebhook(updated, 'first_click').catch(() => {});
  }

  return { granted: true, link: updated };
}

async function recordClickAnalyticsAndSocket(link, req) {
  const rawUserAgent = req.headers['user-agent'] || '';
  const deviceType = getDeviceType(rawUserAgent);
  let ip = req.ip || req.socket?.remoteAddress || 'unknown';
  let userAgent = rawUserAgent;
  let country = req.headers['cf-ipcountry'] || req.headers['x-vercel-ip-country'] || 'Unknown';

  try {
    await loadAnalyticsSettings();
    let trackReferrer = true;
    if (link.createdBy) {
      const owner = await User.findById(link.createdBy)
        .select('privacy.enableReferrerTracking')
        .lean();
      if (owner?.privacy?.enableReferrerTracking === false) {
        trackReferrer = false;
      }
    }

    if (!trackReferrer) {
      ip = 'redacted';
      userAgent = 'redacted';
      country = 'Private';
    }

    if (ENABLE_ANALYTICS) {
      await AnalyticsEvent.create({
        link: link._id,
        slug: link.slug,
        ip,
        userAgent,
        deviceType,
        country,
      });
    }

    const io = req.app?.get?.('io') || global._io;
    if (io) {
      const payload = { linkId: link._id, slug: link.slug, clicks: link.clicks };
      io.to('admin').emit('admin_new_click', payload);
      if (link.createdBy) {
        io.to(`user:${link.createdBy.toString()}`).emit('user_new_click', payload);
      }
    }
  } catch (err) {
    console.error('Failed to record analytics event:', err.message);
  }

  return { userAgent, deviceType, ip, country };
}

module.exports = {
  ACTIVE_LINK_SELECT,
  getDeviceType,
  chooseConditionalTarget,
  checkLinkPolicy,
  countCurrentlyActiveLinks,
  markLinkExpiredIfNeeded,
  consumeLinkQuota,
  recordClickAnalyticsAndSocket,
  notifyLinkOwner,
};
