// server/middleware/zeroTrustAuth.js
const Invitation = require('../models/Invitation');
const Link = require('../models/Link');
const fingerprintService = require('../services/fingerprintService');
const riskScoringService = require('../services/riskScoringService');
const { markLinkExpiredIfNeeded } = require('../services/linkConsumptionService');

exports.requireZeroTrust = async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!token) {
      return res.status(401).json({ message: 'Zero-Trust access requires an invitation token.' });
    }

    const invitation = await Invitation.findOne({ token }).populate('linkId');
    if (!invitation) {
      return res.status(404).json({ message: 'Invalid or expired invitation.' });
    }

    const now = new Date();
    if (invitation.expiresAt && now > invitation.expiresAt) {
      return res.status(403).json({ message: 'This invitation has expired.' });
    }

    if (invitation.status === 'frozen') {
      return res.status(403).json({ message: 'This invitation has been frozen due to suspicious activity.' });
    }
    if (invitation.status === 'revoked') {
      return res.status(403).json({ message: 'This invitation has been revoked by the creator.' });
    }
    if (invitation.status === 'pending') {
      return res.status(403).json({ message: 'Verification required before access.' });
    }

    const link = invitation.linkId;
    if (!link) {
      return res.status(404).json({ message: 'Target link no longer exists.' });
    }
    if (link.status === 'blocked' || link.moderationStatus === 'removed') {
      return res.status(403).json({ message: 'This link has been blocked or removed.' });
    }
    if (link.expiresAt && now >= new Date(link.expiresAt)) {
      await markLinkExpiredIfNeeded(link, 'time_expired');
      return res.status(410).json({ message: 'This link has expired.' });
    }
    if (link.scheduleStart && now < link.scheduleStart) {
      return res.status(403).json({ message: 'This link is not active yet.' });
    }

    // Verify both device fingerprint and bound signed device cookie
    const isMatch = fingerprintService.matchDevice(req, invitation);

    if (!isMatch) {
      const { isLeak } = await riskScoringService.evaluateAccessRisk(req, invitation);

      if (isLeak) {
        if (link.leakAction === 'freeze') {
          await Invitation.updateOne(
            { _id: invitation._id },
            { $set: { status: 'frozen', pendingViewTicketHash: null } }
          );
        } else if (link.leakAction === 'destroy') {
          await Promise.all([
            Link.updateOne({ _id: link._id }, { $set: { status: 'expired' } }),
            Invitation.updateOne(
              { _id: invitation._id },
              { $set: { status: 'revoked', pendingViewTicketHash: null } }
            ),
          ]);
        }
      }

      return res.status(403).json({ message: 'Access Denied. Device not recognized.' });
    }

    req.zeroTrust = { link, invitation };
    return next();
  } catch (error) {
    console.error('Zero-Trust Auth Error:', error);
    return res.status(500).json({ message: 'Internal server error during Zero-Trust validation.' });
  }
};
