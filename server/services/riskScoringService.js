// server/services/riskScoringService.js
const SecurityEvent = require('../models/SecurityEvent');
const Invitation = require('../models/Invitation');

/**
 * Evaluates an incoming access attempt for anomalies and atomically updates
 * the invitation's confidence score.
 */
exports.evaluateAccessRisk = async (req, invitation) => {
  let penalty = 0;
  let reason = null;
  const currentIp = req.ip || req.socket?.remoteAddress || 'unknown';

  // 1. Device Mismatch Heuristic
  if (invitation.trustedDevice && invitation.trustedDevice.fingerprint) {
    penalty += 50;
    reason = 'device_mismatch';
  }

  // 2. IP Change Heuristic
  if (invitation.trustedDevice && invitation.trustedDevice.ip && invitation.trustedDevice.ip !== currentIp) {
    penalty += 10;
    if (!reason) reason = 'ip_change';
  }

  if (penalty === 0) {
    return {
      isLeak: invitation.confidenceScore < 50,
      reason: null,
      updatedConfidence: invitation.confidenceScore,
    };
  }

  // Atomic decrement followed by floor clamp at 0
  let updated = await Invitation.findOneAndUpdate(
    { _id: invitation._id },
    {
      $inc: { confidenceScore: -penalty },
      $set: { leakReason: reason },
    },
    { returnDocument: 'after' }
  );

  let newScore = updated ? updated.confidenceScore : Math.max(0, invitation.confidenceScore - penalty);
  if (updated && newScore < 0) {
    newScore = 0;
    updated = await Invitation.findByIdAndUpdate(
      invitation._id,
      { $set: { confidenceScore: 0 } },
      { returnDocument: 'after' }
    );
  }

  await SecurityEvent.create({
    invitationId: invitation._id,
    linkId: invitation.linkId._id || invitation.linkId,
    eventType: reason === 'device_mismatch' ? 'device_mismatch' : 'unauthorized_access',
    attemptedFingerprint: req.headers['user-agent'] || 'unknown',
    ipAddress: currentIp,
    confidenceOfLeak: penalty,
  });

  return {
    isLeak: newScore <= 50,
    reason,
    updatedConfidence: newScore,
  };
};
