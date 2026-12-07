// server/controllers/zeroTrustController.js
const crypto = require('crypto');
const Invitation = require('../models/Invitation');
const InvitationEvent = require('../models/InvitationEvent');
const SecurityEvent = require('../models/SecurityEvent');
const fingerprintService = require('../services/fingerprintService');
const riskScoringService = require('../services/riskScoringService');
const { sendOTP } = require('../utils/emailService');
const {
  generateNumericOTP,
  hashOtp,
  verifyOtpHash,
  sha256Hex,
  signHmacToken,
} = require('../utils/otpHelper');
const {
  checkLinkPolicy,
  consumeLinkQuota,
  markLinkExpiredIfNeeded,
  recordClickAnalyticsAndSocket,
  notifyLinkOwner,
} = require('../services/linkConsumptionService');

const MAX_OTP_ATTEMPTS = 5;

function getSafeDeviceCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: '/',
  };
}

function checkInvitationAndLinkUsable(invitation, now = new Date()) {
  if (!invitation) {
    return { ok: false, httpStatus: 404, message: 'Invalid invitation token.' };
  }
  if (invitation.expiresAt && now >= invitation.expiresAt) {
    return { ok: false, httpStatus: 403, message: 'This invitation has expired.' };
  }
  if (invitation.status === 'frozen' || invitation.status === 'revoked') {
    return { ok: false, httpStatus: 403, message: 'Invitation is not active.' };
  }

  const link = invitation.linkId;
  if (!link) {
    return { ok: false, httpStatus: 404, message: 'Target link no longer exists.' };
  }
  if (!link.isRecipientBound) {
    return { ok: false, httpStatus: 403, message: 'Invitation is no longer valid for this link.' };
  }

  const policy = checkLinkPolicy(link, now);
  if (!policy.allowed) {
    return {
      ok: false,
      httpStatus: policy.httpStatus,
      message: policy.message,
      shouldMarkExpired: policy.shouldMarkExpired,
      reason: policy.reason,
      link,
    };
  }

  return { ok: true, link };
}

/**
 * GET /api/zero-trust/invitation/:token
 * Public metadata lookup for the invitation gate (redacts OTP, password, targetUrl, and device hashes).
 */
exports.getInvitationMetadata = async (req, res) => {
  try {
    const { token } = req.params;
    const invitation = await Invitation.findOne({ token }).populate('linkId');
    const usable = checkInvitationAndLinkUsable(invitation);
    if (!usable.ok) {
      if (usable.shouldMarkExpired && usable.link) {
        await markLinkExpiredIfNeeded(usable.link, usable.reason);
      }
      return res.status(usable.httpStatus).json({ message: usable.message });
    }

    const link = usable.link;
    return res.status(200).json({
      email: invitation.recipientEmail,
      recipientName: invitation.recipientName,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      link: {
        title: link.title,
        slug: link.slug,
        allowedVerificationMethods: link.allowedVerificationMethods || ['email_otp'],
        isOneTime: Boolean(link.isOneTime),
        showPreview: Boolean(link.showPreview),
        expiresAt: link.expiresAt,
      },
    });
  } catch (error) {
    console.error('Get invitation metadata error:', error);
    return res.status(500).json({ message: 'Failed to retrieve invitation.' });
  }
};

exports.requestOtp = async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ message: 'Invitation token is required.' });
    }

    const invitation = await Invitation.findOne({ token }).populate('linkId');
    const usable = checkInvitationAndLinkUsable(invitation);
    if (!usable.ok) {
      if (usable.shouldMarkExpired && usable.link) {
        await markLinkExpiredIfNeeded(usable.link, usable.reason);
      }
      return res.status(usable.httpStatus).json({ message: usable.message });
    }

    const allowedMethods = usable.link.allowedVerificationMethods || [];
    if (!allowedMethods.includes('email_otp')) {
      return res.status(400).json({ message: 'Email OTP is not enabled for this link.' });
    }

    const otp = generateNumericOTP(6);
    invitation.currentOtp = hashOtp(invitation.recipientEmail, 'zero_trust', otp);
    invitation.otpExpiresAt = new Date(Date.now() + 10 * 60000);
    invitation.otpAttempts = 0;
    await invitation.save();

    await sendOTP(invitation.recipientEmail, otp, 'VanishLink Verification');

    return res.status(200).json({
      message: `OTP sent to ${invitation.recipientEmail}`,
    });
  } catch (error) {
    console.error('Request Zero-Trust OTP error:', error);
    return res.status(500).json({ message: 'Error sending OTP' });
  }
};

exports.verifyIdentity = async (req, res) => {
  try {
    const { token, otp, password } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ message: 'Invitation token is required.' });
    }

    const invitation = await Invitation.findOne({ token }).populate('linkId');
    const usable = checkInvitationAndLinkUsable(invitation);
    if (!usable.ok) {
      if (usable.shouldMarkExpired && usable.link) {
        await markLinkExpiredIfNeeded(usable.link, usable.reason);
      }
      return res.status(usable.httpStatus).json({ message: usable.message });
    }

    const link = usable.link;
    const allowedMethods = link.allowedVerificationMethods || [];

    // OTP VERIFICATION (atomic lockout across concurrent attempts)
    if (allowedMethods.includes('email_otp')) {
      if (!invitation.currentOtp || !invitation.otpExpiresAt) {
        return res.status(401).json({ message: 'No active OTP. Please request a new code.' });
      }
      if (new Date() >= invitation.otpExpiresAt) {
        return res.status(401).json({ message: 'OTP has expired. Please request a new one.' });
      }
      if ((invitation.otpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        return res.status(429).json({ message: 'Too many invalid OTP attempts. Please request a new code.' });
      }

      const validOtp = verifyOtpHash(
        invitation.recipientEmail,
        'zero_trust',
        otp,
        invitation.currentOtp
      );

      if (!validOtp) {
        const incremented = await Invitation.findOneAndUpdate(
          {
            _id: invitation._id,
            currentOtp: invitation.currentOtp,
            otpAttempts: { $lt: MAX_OTP_ATTEMPTS },
          },
          { $inc: { otpAttempts: 1 } },
          { returnDocument: 'after' }
        );

        if (!incremented || incremented.otpAttempts >= MAX_OTP_ATTEMPTS) {
          await Invitation.updateOne(
            { _id: invitation._id },
            { $set: { currentOtp: null, otpExpiresAt: null } }
          );
          await SecurityEvent.create({
            invitationId: invitation._id,
            linkId: link._id,
            eventType: 'brute_force',
            attemptedFingerprint: req.headers['user-agent'] || 'unknown',
            ipAddress: req.ip || 'unknown',
            confidenceOfLeak: 80,
          });
          notifyLinkOwner(
            link,
            'suspicious_activity',
            { slug: link.slug, eventType: 'brute_force_otp', ip: req.ip || 'unknown' },
            'notificationSettings',
            'suspiciousActivity'
          ).catch(() => {});
          return res.status(429).json({
            message: 'Too many invalid OTP attempts. Please request a new code.',
          });
        }

        return res.status(401).json({ message: 'Invalid OTP.' });
      }
    }

    // PASSWORD VERIFICATION (hashed via bcrypt; atomic brute-force lockout)
    if (allowedMethods.includes('password')) {
      if ((invitation.passwordAttempts || 0) >= MAX_OTP_ATTEMPTS) {
        return res.status(429).json({
          message: 'Too many invalid password attempts. Invitation temporarily locked.',
        });
      }
      if (!password || !(await link.compareLinkPassword(password))) {
        const pwInc = await Invitation.findOneAndUpdate(
          { _id: invitation._id, passwordAttempts: { $lt: MAX_OTP_ATTEMPTS } },
          { $inc: { passwordAttempts: 1 } },
          { returnDocument: 'after' }
        );
        if (!pwInc || pwInc.passwordAttempts >= MAX_OTP_ATTEMPTS) {
          await Invitation.updateOne(
            { _id: invitation._id, status: { $ne: 'revoked' } },
            { $set: { status: 'frozen', leakReason: 'brute_force_password' } }
          );
          await SecurityEvent.create({
            invitationId: invitation._id,
            linkId: link._id,
            eventType: 'brute_force',
            attemptedFingerprint: req.headers['user-agent'] || 'unknown',
            ipAddress: req.ip || 'unknown',
            confidenceOfLeak: 85,
          });
          notifyLinkOwner(
            link,
            'suspicious_activity',
            { slug: link.slug, eventType: 'brute_force_password', ip: req.ip || 'unknown' },
            'notificationSettings',
            'suspiciousActivity'
          ).catch(() => {});
          return res.status(429).json({
            message: 'Too many invalid password attempts. Invitation has been frozen.',
          });
        }
        return res.status(401).json({ message: 'Invalid link password.' });
      }
    }

    const verifiedUpdate = await Invitation.findOneAndUpdate(
      {
        _id: invitation._id,
        status: { $in: ['pending', 'verified'] },
        ...(allowedMethods.includes('email_otp')
          ? { currentOtp: invitation.currentOtp, otpAttempts: { $lt: MAX_OTP_ATTEMPTS } }
          : {}),
      },
      {
        $set: {
          status: 'verified',
          currentOtp: null,
          otpExpiresAt: null,
          otpAttempts: 0,
          passwordAttempts: 0,
        },
      },
      { returnDocument: 'after' }
    );
    if (!verifiedUpdate) {
      return res.status(429).json({
        message: 'Verification state changed concurrently. Please request a fresh code and retry.',
      });
    }

    await InvitationEvent.create({
      invitationId: invitation._id,
      linkId: link._id,
      recipientEmail: invitation.recipientEmail,
      eventType: 'verified',
      success: true,
      ip: req.ip || 'unknown',
      userAgent: req.headers['user-agent'] || 'unknown',
    });

    return res.status(200).json({
      message: 'Verification successful. Proceed to device registration.',
    });
  } catch (error) {
    console.error('Verify Identity Error:', error);
    return res.status(500).json({ message: 'Server error during verification.' });
  }
};

exports.registerDevice = async (req, res) => {
  try {
    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ message: 'Invitation token is required.' });
    }

    const invitation = await Invitation.findOne({ token }).populate('linkId');
    if (!invitation || invitation.status !== 'verified') {
      return res.status(403).json({ message: 'Requires verification first.' });
    }

    const usable = checkInvitationAndLinkUsable(invitation);
    if (!usable.ok) {
      return res.status(usable.httpStatus).json({ message: usable.message });
    }

    const fingerprintHash = fingerprintService.generateFingerprint(req);

    // Prevent another device from re-registering over an existing trusted binding
    if (invitation.trustedDevice && invitation.trustedDevice.fingerprint) {
      const sameDevice = fingerprintService.matchDevice(req, invitation);
      if (!sameDevice) {
        const { isLeak, reason } = await riskScoringService.evaluateAccessRisk(req, invitation);
        notifyLinkOwner(
          usable.link,
          'suspicious_activity',
          {
            slug: usable.link.slug,
            eventType: isLeak ? `leak_${usable.link.leakAction}` : 'device_mismatch',
            ip: req.ip || 'unknown',
          },
          'notificationSettings',
          'suspiciousActivity'
        ).catch(() => {});
        if (isLeak) {
          if (usable.link.leakAction === 'freeze') {
            await Invitation.updateOne(
              { _id: invitation._id },
              { $set: { status: 'frozen', leakReason: reason || 'device_mismatch' } }
            );
          } else if (usable.link.leakAction === 'destroy') {
            await Promise.all([
              markLinkExpiredIfNeeded(usable.link, 'leak_detected'),
              Invitation.updateOne(
                { _id: invitation._id },
                {
                  $set: {
                    status: 'revoked',
                    leakReason: reason || 'device_mismatch',
                    currentOtp: null,
                    otpExpiresAt: null,
                    pendingViewTicketHash: null,
                    pendingViewTicketExpiresAt: null,
                  },
                }
              ),
            ]);
          }
        }
        return res.status(403).json({
          message: 'Device mismatch. Invitation is already bound to another device.',
        });
      }

      const rawDeviceToken =
        fingerprintService.extractVerifiedDeviceToken(req, invitation._id) ||
        crypto.randomBytes(24).toString('hex');
      if (!invitation.trustedDevice.deviceTokenHash) {
        invitation.trustedDevice.deviceTokenHash = sha256Hex(rawDeviceToken);
      }
      invitation.trustedDevice.registeredAt = new Date();
      await invitation.save();

      const clientFp = fingerprintService.getClientProvidedFingerprint(
        req,
        fingerprintService.extractDeviceCookiePayload(req, invitation._id)
      );
      const signedDeviceCookie = signHmacToken({
        type: 'zt_device',
        inv: String(invitation._id),
        dt: rawDeviceToken,
        fp: String(clientFp),
      });
      res.cookie(
        fingerprintService.DEVICE_COOKIE_NAME,
        signedDeviceCookie,
        getSafeDeviceCookieOptions()
      );

      return res.status(200).json({ message: 'Device re-verified successfully.' });
    }

    const clientFp = fingerprintService.getClientProvidedFingerprint(req);
    const rawDeviceToken = crypto.randomBytes(24).toString('hex');
    const signedDeviceCookie = signHmacToken({
      type: 'zt_device',
      inv: String(invitation._id),
      dt: rawDeviceToken,
      fp: String(clientFp),
    });

    invitation.trustedDevice = {
      fingerprint: fingerprintHash,
      deviceTokenHash: sha256Hex(rawDeviceToken),
      ip: req.ip || req.socket?.remoteAddress || 'unknown',
      userAgent: req.headers['user-agent'] || 'unknown',
      registeredAt: new Date(),
    };

    await invitation.save();

    res.cookie(
      fingerprintService.DEVICE_COOKIE_NAME,
      signedDeviceCookie,
      getSafeDeviceCookieOptions()
    );

    return res.status(200).json({
      message: 'Device registered successfully. You now have access.',
    });
  } catch (error) {
    console.error('Register Device Error:', error);
    return res.status(500).json({ message: 'Error registering device.' });
  }
};

exports.accessLink = async (req, res) => {
  try {
    const { token } = req.params;
    const { link, invitation } = req.zeroTrust;

    // Atomically enforce policy & quota only after all Zero-Trust checks have passed
    const consumption = await consumeLinkQuota(link._id, new Date());
    if (!consumption.granted) {
      return res.status(consumption.httpStatus || 410).json({
        message: consumption.message || 'Access Denied. This link is no longer available.',
      });
    }

    const updatedLink = consumption.link;
    await recordClickAnalyticsAndSocket(updatedLink, req);

    // Mint short-lived (60s) single-use view ticket so /secure-view/:token cannot be replayed
    const rawTicket = crypto.randomBytes(24).toString('hex');
    await Invitation.updateOne(
      { _id: invitation._id },
      {
        $set: {
          pendingViewTicketHash: sha256Hex(rawTicket),
          pendingViewTicketExpiresAt: new Date(Date.now() + 60 * 1000),
        },
      }
    );

    await InvitationEvent.create({
      invitationId: invitation._id,
      linkId: link._id,
      recipientEmail: invitation.recipientEmail,
      eventType: 'access_attempt',
      success: true,
      ip: req.ip || 'unknown',
      userAgent: req.headers['user-agent'] || 'unknown',
      deviceFingerprint: invitation.trustedDevice?.fingerprint,
    });

    const host = req.get('host');
    const protocol = req.protocol;
    const securePath = `/secure-view/${encodeURIComponent(token)}?ticket=${encodeURIComponent(rawTicket)}`;
    const secureUrl = host ? `${protocol}://${host}${securePath}` : securePath;

    return res.status(200).json({
      message: 'Access granted.',
      targetUrl: secureUrl,
      securePath,
      invitationStatus: invitation.status,
      clicksRemaining:
        updatedLink.isOneTime || updatedLink.maxClicks > 0
          ? Math.max(0, (updatedLink.isOneTime ? 1 : updatedLink.maxClicks) - updatedLink.clicks)
          : null,
    });
  } catch (error) {
    console.error('Zero-Trust accessLink error:', error);
    return res.status(500).json({ message: 'Error granting access.' });
  }
};
