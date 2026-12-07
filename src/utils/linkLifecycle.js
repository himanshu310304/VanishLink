// src/utils/linkLifecycle.js

/**
 * Computes normalized lifecycle status matching backend checkLinkPolicy semantics:
 * - blocked: status === 'blocked' or moderationStatus === 'removed'
 * - expired: status === 'expired', expiresAt <= now, or click quota exhausted
 * - scheduled: scheduleStart > now
 * - active: otherwise
 */
export function getLinkLifecycleStatus(link, now = new Date()) {
  if (!link) return 'expired';
  if (link.status === 'blocked' || link.moderationStatus === 'removed') {
    return 'blocked';
  }

  const limit = link.isOneTime ? 1 : Number(link.maxClicks) || 0;
  const clicks = Number(link.clicks) || 0;

  if (
    link.status === 'expired' ||
    (link.expiresAt && now >= new Date(link.expiresAt)) ||
    (limit > 0 && clicks >= limit)
  ) {
    return 'expired';
  }

  if (link.scheduleStart && now < new Date(link.scheduleStart)) {
    return 'scheduled';
  }

  return link.status === 'active' || !link.status ? 'active' : 'expired';
}

export function isLinkActiveClient(link, now = new Date()) {
  return getLinkLifecycleStatus(link, now) === 'active';
}
