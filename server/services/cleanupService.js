// server/services/cleanupService.js
const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const FlagReport = require('../models/FlagReport');
const Invitation = require('../models/Invitation');
const InvitationEvent = require('../models/InvitationEvent');
const SecurityEvent = require('../models/SecurityEvent');
const OTP = require('../models/OTP');
const OAuthCode = require('../models/OAuthCode');
const User = require('../models/User');

/**
 * Deletes a single link and all dependent child documents.
 */
async function deleteLinkCascade(linkId) {
  const deleted = await Link.findByIdAndDelete(linkId);
  if (!deleted) return null;

  await Promise.all([
    AnalyticsEvent.deleteMany({ link: deleted._id }),
    FlagReport.deleteMany({ linkId: deleted._id }),
    Invitation.deleteMany({ linkId: deleted._id }),
    InvitationEvent.deleteMany({ linkId: deleted._id }),
    SecurityEvent.deleteMany({ linkId: deleted._id }),
  ]);

  return deleted;
}

/**
 * Deletes all links owned by a user (plus dependent child documents),
 * keeping the user account intact.
 */
async function resetUserLinkData(userId, userEmail) {
  const normalizedEmail = String(userEmail || '').trim().toLowerCase();
  const ownershipFilter = {
    $or: [
      ...(normalizedEmail ? [{ ownerEmail: normalizedEmail }] : []),
      ...(userId ? [{ createdBy: userId }] : []),
    ],
  };

  if (ownershipFilter.$or.length === 0) {
    return { deletedLinks: 0 };
  }

  const links = await Link.find(ownershipFilter).select('_id slug').lean();
  const linkIds = links.map((l) => l._id);

  if (linkIds.length > 0) {
    await Promise.all([
      AnalyticsEvent.deleteMany({ link: { $in: linkIds } }),
      FlagReport.deleteMany({ linkId: { $in: linkIds } }),
      Invitation.deleteMany({ linkId: { $in: linkIds } }),
      InvitationEvent.deleteMany({ linkId: { $in: linkIds } }),
      SecurityEvent.deleteMany({ linkId: { $in: linkIds } }),
      Link.deleteMany({ _id: { $in: linkIds } }),
    ]);
  }

  return { deletedLinks: linkIds.length };
}

/**
 * Permanently deletes a user account and all associated data.
 */
async function deleteUserAccount(userId, userEmail) {
  const normalizedEmail = String(userEmail || '').trim().toLowerCase();
  const { deletedLinks } = await resetUserLinkData(userId, normalizedEmail);

  await Promise.all([
    FlagReport.deleteMany({
      $or: [
        ...(userId ? [{ reportedBy: userId }] : []),
        ...(normalizedEmail ? [{ reporterEmail: normalizedEmail }] : []),
      ],
    }),
    ...(normalizedEmail ? [OTP.deleteMany({ email: normalizedEmail })] : []),
    ...(userId ? [OAuthCode.deleteMany({ userId })] : []),
    User.findByIdAndDelete(userId),
  ]);

  return { deletedLinks };
}

module.exports = {
  deleteLinkCascade,
  resetUserLinkData,
  deleteUserAccount,
};
