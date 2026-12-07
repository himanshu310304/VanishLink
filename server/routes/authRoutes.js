// server/routes/authRoutes.js
const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const passport = require('passport');
const User = require('../models/User');
const OTP = require('../models/OTP');
const OAuthCode = require('../models/OAuthCode');
const AuditLog = require('../models/AuditLog');
const { sendOTP, sendNotificationEmail } = require('../utils/emailService');
const { getConfig, timingSafeStringEqual } = require('../config/env');
const { generateNumericOTP, hashOtp, verifyOtpHash, sha256Hex } = require('../utils/otpHelper');
const { authenticate } = require('../middleware/auth');
const { deleteUserAccount } = require('../services/cleanupService');

require('../config/passport');

const router = express.Router();

const TOKEN_TTL = '7d';
const OTP_TTL_MINUTES = 10;
const MAX_OTP_ATTEMPTS = 5;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function signToken(user) {
  const { jwtSecret } = getConfig();
  return jwt.sign(
    {
      sub: user._id.toString(),
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion || 0,
    },
    jwtSecret,
    { expiresIn: TOKEN_TTL, algorithm: 'HS256' }
  );
}

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

async function issueOAuthExchangeCode(userId) {
  const rawCode = crypto.randomBytes(32).toString('hex');
  await OAuthCode.create({
    codeHash: sha256Hex(rawCode),
    userId,
    expiresAt: new Date(Date.now() + 60 * 1000), // 60 seconds
  });
  return rawCode;
}

// POST /api/auth/register/initiate { name, email, password, role?, adminSecurityKey? }
router.post('/register/initiate', async (req, res) => {
  try {
    const config = getConfig();
    const { name, email, password, role, adminSecurityKey } = req.body || {};
    const normalizedEmail = normalizeEmail(email);
    const trimmedName = typeof name === 'string' ? name.trim() : '';

    if (!trimmedName || !normalizedEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'All fields required' });
    }

    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: 'Invalid email format' });
    }

    if (password.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }

    // Security Check: Only allow admin registration when ADMIN_SECURITY_KEY is configured and matches
    let userRole = 'user';
    if (role === 'admin') {
      if (
        !config.adminSecurityKey ||
        !timingSafeStringEqual(String(adminSecurityKey || ''), config.adminSecurityKey)
      ) {
        return res.status(403).json({
          message: 'Invalid Master Security Key. Admin clearance denied.',
        });
      }
      userRole = 'admin';
    }

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({ message: 'Email already registered' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    if (userRole === 'admin') {
      let user;
      try {
        user = await User.create({
          name: trimmedName,
          email: normalizedEmail,
          password: passwordHash,
          role: 'admin',
          status: 'active',
        });
      } catch (createErr) {
        if (createErr.code === 11000) {
          return res.status(409).json({ message: 'Email already registered' });
        }
        throw createErr;
      }

      const token = signToken(user);
      return res.json({
        token,
        user: {
          id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      });
    }

    const code = generateNumericOTP(6);
    const codeDigest = hashOtp(normalizedEmail, 'register', code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    await OTP.findOneAndUpdate(
      { email: normalizedEmail, purpose: 'register' },
      {
        $set: {
          code: codeDigest,
          expiresAt,
          attempts: 0,
          meta: { name: trimmedName, passwordHash, role: userRole },
        },
      },
      { upsert: true, returnDocument: 'after' }
    );

    const result = await sendOTP(normalizedEmail, code, 'register');

    const responsePayload = {
      message: 'Registration code sent',
      mode: result.mode,
    };
    if (result.mode === 'console' && config.allowDevOtpResponse) {
      responsePayload.devCode = code;
    }
    return res.json(responsePayload);
  } catch (err) {
    console.error('Register initiate failed', err);
    return res.status(500).json({ message: 'Registration initiation failed' });
  }
});

// POST /api/auth/register/verify { email, code }
router.post('/register/verify', async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const trimmedCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

    if (!normalizedEmail || !trimmedCode) {
      return res.status(400).json({ message: 'Email and code required' });
    }

    const otpRecord = await OTP.findOne({ email: normalizedEmail, purpose: 'register' });
    if (!otpRecord) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    if (new Date() >= otpRecord.expiresAt) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(401).json({ message: 'Code expired' });
    }

    if ((otpRecord.attempts || 0) >= MAX_OTP_ATTEMPTS) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(429).json({
        message: 'Too many failed verification attempts. Code has been invalidated.',
      });
    }

    if (!verifyOtpHash(normalizedEmail, 'register', trimmedCode, otpRecord.code)) {
      const updatedOtp = await OTP.findOneAndUpdate(
        { _id: otpRecord._id, attempts: { $lt: MAX_OTP_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      );
      if (!updatedOtp || updatedOtp.attempts >= MAX_OTP_ATTEMPTS) {
        await OTP.deleteOne({ _id: otpRecord._id });
        return res.status(429).json({
          message: 'Too many failed verification attempts. Code has been invalidated.',
        });
      }
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    // Atomically consume OTP so concurrent identical verify requests cannot double-register
    const consumedOtp = await OTP.findOneAndDelete({
      _id: otpRecord._id,
      code: otpRecord.code,
      attempts: { $lt: MAX_OTP_ATTEMPTS },
    });

    if (!consumedOtp) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    const { name, passwordHash, role } = consumedOtp.meta || {};
    if (!name || !passwordHash) {
      return res.status(400).json({ message: 'Registration data missing' });
    }

    let user;
    try {
      user = await User.create({
        name,
        email: normalizedEmail,
        password: passwordHash,
        role: role || 'user',
        status: 'active',
      });
    } catch (createErr) {
      if (createErr.code === 11000) {
        return res.status(409).json({ message: 'Email already registered' });
      }
      throw createErr;
    }

    const token = signToken(user);

    return res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    console.error('Register verify failed', err);
    return res.status(500).json({ message: 'Registration verification failed' });
  }
});

// POST /api/auth/login { email, password }
router.post('/login', async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const password = req.body?.password;

    if (!normalizedEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({ message: 'Email and password required' });
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      if (normalizedEmail.includes('@')) {
        try {
          await AuditLog.create({
            action: 'LOGIN_FAILED',
            adminId: null,
            adminEmail: normalizedEmail,
            adminName: 'Unknown',
            target: 'Failed login - user not found',
            ip: req.ip || req.socket?.remoteAddress || 'unknown',
            userAgent: req.get('user-agent') || 'unknown',
          });
        } catch (auditErr) {
          console.error('Failed to log failed login:', auditErr.message);
        }
      }
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (user.status === 'banned') {
      return res.status(403).json({
        message: 'Your account has been banned. Please contact support.',
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
      const userAgent = req.get('user-agent') || 'unknown';
      try {
        await AuditLog.create({
          action: 'LOGIN_FAILED',
          adminId: user._id,
          adminEmail: user.email,
          adminName: user.name,
          target: 'Failed login - incorrect password',
          ip: clientIp,
          userAgent,
        });
      } catch (auditErr) {
        console.error('Failed to log failed login:', auditErr.message);
      }
      if (user.securitySettings?.notifyFailedAttempt !== false) {
        sendNotificationEmail(user.email, 'failed_login', { ip: clientIp, userAgent }).catch(() => {});
      }
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    if (user.twoFactorEnabled) {
      const code = generateNumericOTP(6);
      const codeDigest = hashOtp(user.email, 'login_2fa', code);
      const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);
      await OTP.findOneAndUpdate(
        { email: user.email, purpose: 'login_2fa' },
        { $set: { code: codeDigest, expiresAt, attempts: 0, meta: { userId: String(user._id) } } },
        { upsert: true, returnDocument: 'after' }
      );
      const delivery = await sendOTP(user.email, code, 'login_2fa');
      const challengePayload = {
        requiresTwoFactor: true,
        email: user.email,
        message: 'Two-factor authentication code sent to your email.',
        mode: delivery.mode,
      };
      if (delivery.mode === 'console' && getConfig().allowDevOtpResponse) {
        challengePayload.devCode = code;
      }
      return res.json(challengePayload);
    }

    user.lastLoginAt = new Date();
    await user.save();

    const token = signToken(user);

    if (user.role === 'admin') {
      try {
        await AuditLog.create({
          action: 'LOGIN_ADMIN',
          adminId: user._id,
          adminEmail: user.email,
          adminName: user.name,
          target: 'Admin login successful',
          ip: req.ip || req.socket?.remoteAddress || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        });
      } catch (auditErr) {
        console.error('Failed to log admin login:', auditErr.message);
      }
    }

    return res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatar: user.avatar || null,
      },
    });
  } catch (err) {
    console.error('Login failed', err);
    return res.status(500).json({ message: 'Login failed' });
  }
});

// POST /api/auth/login/verify-2fa { email, code }
router.post('/login/verify-2fa', async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const trimmedCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!normalizedEmail || !trimmedCode) {
      return res.status(400).json({ message: 'Email and 2FA code required' });
    }

    const otpRecord = await OTP.findOne({ email: normalizedEmail, purpose: 'login_2fa' });
    if (!otpRecord) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }
    if (new Date() >= otpRecord.expiresAt) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(401).json({ message: 'Code expired' });
    }
    if ((otpRecord.attempts || 0) >= MAX_OTP_ATTEMPTS) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(429).json({
        message: 'Too many failed verification attempts. Code has been invalidated.',
      });
    }

    if (!verifyOtpHash(normalizedEmail, 'login_2fa', trimmedCode, otpRecord.code)) {
      const updatedOtp = await OTP.findOneAndUpdate(
        { _id: otpRecord._id, attempts: { $lt: MAX_OTP_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      );
      if (!updatedOtp || updatedOtp.attempts >= MAX_OTP_ATTEMPTS) {
        await OTP.deleteOne({ _id: otpRecord._id });
        return res.status(429).json({
          message: 'Too many failed verification attempts. Code has been invalidated.',
        });
      }
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    const consumed = await OTP.findOneAndDelete({
      _id: otpRecord._id,
      code: otpRecord.code,
      attempts: { $lt: MAX_OTP_ATTEMPTS },
    });
    if (!consumed) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) return res.status(401).json({ message: 'Invalid or expired code' });
    if (user.status === 'banned') {
      return res.status(403).json({
        message: 'Your account has been banned. Please contact support.',
      });
    }

    user.lastLoginAt = new Date();
    await user.save();

    const token = signToken(user);
    if (user.role === 'admin') {
      try {
        await AuditLog.create({
          action: 'LOGIN_ADMIN',
          adminId: user._id,
          adminEmail: user.email,
          adminName: user.name,
          target: 'Admin 2FA login successful',
          ip: req.ip || req.socket?.remoteAddress || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        });
      } catch {
        // non-blocking
      }
    }

    return res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatar: user.avatar || null,
      },
    });
  } catch (err) {
    console.error('2FA verify failed', err);
    return res.status(500).json({ message: 'Two-factor verification failed' });
  }
});

// POST /api/auth/logout - server-side JWT tokenVersion invalidation
router.post('/logout', authenticate, async (req, res) => {
  try {
    await User.updateOne({ _id: req.user.sub }, { $inc: { tokenVersion: 1 } });
    if (req.user.role === 'admin') {
      try {
        await AuditLog.create({
          action: 'LOGOUT_ADMIN',
          adminId: req.user.sub,
          adminEmail: req.user.email,
          adminName: req.user.name || req.user.email,
          target: 'Admin logout',
          ip: req.ip || req.socket?.remoteAddress || 'unknown',
          userAgent: req.get('user-agent') || 'unknown',
        });
      } catch {
        // non-blocking
      }
    }
    return res.json({ message: 'Logged out successfully' });
  } catch (err) {
    console.error('Logout failed:', err);
    return res.status(500).json({ message: 'Logout failed' });
  }
});

// POST /api/auth/forgot-password { email }
// Always returns a uniform 200 response to prevent account enumeration.
router.post('/forgot-password', async (req, res) => {
  try {
    const config = getConfig();
    const normalizedEmail = normalizeEmail(req.body?.email);

    if (!normalizedEmail) {
      return res.status(400).json({ message: 'Email required' });
    }

    const genericMessage = 'If an account with that email exists, a reset code has been sent.';
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || user.status === 'banned') {
      return res.json({ message: genericMessage });
    }

    const code = generateNumericOTP(6);
    const codeDigest = hashOtp(normalizedEmail, 'reset', code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    await OTP.findOneAndUpdate(
      { email: normalizedEmail, purpose: 'reset' },
      { $set: { code: codeDigest, expiresAt, attempts: 0, meta: {} } },
      { upsert: true, returnDocument: 'after' }
    );

    const result = await sendOTP(normalizedEmail, code, 'reset');

    const responsePayload = {
      message: genericMessage,
      mode: result.mode,
    };
    if (result.mode === 'console' && config.allowDevOtpResponse) {
      responsePayload.devCode = code;
    }
    return res.json(responsePayload);
  } catch (err) {
    console.error('Forgot password failed', err);
    return res.status(500).json({ message: 'Failed to send reset code' });
  }
});

// POST /api/auth/reset-password { email, code, newPassword }
router.post('/reset-password', async (req, res) => {
  try {
    const normalizedEmail = normalizeEmail(req.body?.email);
    const trimmedCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const newPassword = req.body?.newPassword;

    if (!normalizedEmail || !trimmedCode || typeof newPassword !== 'string' || !newPassword) {
      return res.status(400).json({ message: 'All fields required' });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }

    const otpRecord = await OTP.findOne({ email: normalizedEmail, purpose: 'reset' });
    if (!otpRecord) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    if (new Date() >= otpRecord.expiresAt) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(401).json({ message: 'Code expired' });
    }

    if ((otpRecord.attempts || 0) >= MAX_OTP_ATTEMPTS) {
      await OTP.deleteOne({ _id: otpRecord._id });
      return res.status(429).json({
        message: 'Too many failed verification attempts. Code has been invalidated.',
      });
    }

    if (!verifyOtpHash(normalizedEmail, 'reset', trimmedCode, otpRecord.code)) {
      const updatedOtp = await OTP.findOneAndUpdate(
        { _id: otpRecord._id, attempts: { $lt: MAX_OTP_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      );
      if (!updatedOtp || updatedOtp.attempts >= MAX_OTP_ATTEMPTS) {
        await OTP.deleteOne({ _id: otpRecord._id });
        return res.status(429).json({
          message: 'Too many failed verification attempts. Code has been invalidated.',
        });
      }
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    const consumedOtp = await OTP.findOneAndDelete({
      _id: otpRecord._id,
      code: otpRecord.code,
      attempts: { $lt: MAX_OTP_ATTEMPTS },
    });
    if (!consumedOtp) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      return res.status(401).json({ message: 'Invalid or expired code' });
    }
    if (user.status === 'banned') {
      return res.status(403).json({
        message: 'Your account has been banned. Password reset is unavailable.',
      });
    }

    user.password = newPassword;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    return res.json({ message: 'Password reset successful' });
  } catch (err) {
    console.error('Reset password failed', err);
    return res.status(500).json({ message: 'Password reset failed' });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) return res.status(404).json({ message: 'User not found' });

    return res.json({
      user: {
        id: user._id,
        email: user.email,
        name: user.name,
        role: user.role,
        status: user.status,
        avatar: user.avatar,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error('Auth me failed', err);
    return res.status(500).json({ message: 'Internal error' });
  }
});

// ---- OAuth Routes ----

const isGoogleConfigured = () => {
  const { googleClientId, googleClientSecret } = getConfig();
  return !!(googleClientId && googleClientSecret);
};

const getOrCreateMockUser = async (email, name, role) => {
  const normalizedEmail = normalizeEmail(email);
  let user = await User.findOne({ email: normalizedEmail });
  if (!user) {
    user = await User.create({
      name,
      email: normalizedEmail,
      authProvider: 'google',
      providerId: 'mock-google-id-' + crypto.randomBytes(6).toString('hex'),
      password: null,
      role,
      status: 'active',
    });
  }
  return user;
};

router.get('/google/login', async (req, res, next) => {
  const config = getConfig();
  if (!isGoogleConfigured()) {
    if (!config.allowMockOAuth) {
      return res.redirect(`${config.frontendUrl}/login?error=oauth_unconfigured`);
    }
    try {
      const user = await getOrCreateMockUser('google-user@example.com', 'Mock Google User', 'user');
      if (user.status === 'banned') {
        return res.redirect(`${config.frontendUrl}/login?error=account_banned`);
      }
      user.lastLoginAt = new Date();
      await user.save();

      const code = await issueOAuthExchangeCode(user._id);
      return res.redirect(`${config.frontendUrl}/oauth/callback?code=${encodeURIComponent(code)}`);
    } catch (err) {
      console.error('Mock Google Login failed:', err);
      return res.redirect(`${config.frontendUrl}/login?error=oauth_failed`);
    }
  }
  return passport.authenticate('google', { scope: ['profile', 'email'], session: false, state: 'login' })(
    req,
    res,
    next
  );
});

router.get('/google/register', async (req, res, next) => {
  const config = getConfig();
  if (!isGoogleConfigured()) {
    if (!config.allowMockOAuth) {
      return res.redirect(`${config.frontendUrl}/register?error=oauth_unconfigured`);
    }
    try {
      const rand = crypto.randomBytes(4).toString('hex');
      const user = await getOrCreateMockUser(
        `google-register-${rand}@example.com`,
        `Google Register ${rand}`,
        'user'
      );
      const code = await issueOAuthExchangeCode(user._id);
      return res.redirect(`${config.frontendUrl}/oauth/callback?code=${encodeURIComponent(code)}`);
    } catch (err) {
      console.error('Mock Google Registration failed:', err);
      return res.redirect(`${config.frontendUrl}/login?error=oauth_failed`);
    }
  }
  return passport.authenticate('google', { scope: ['profile', 'email'], session: false, state: 'register' })(
    req,
    res,
    next
  );
});

router.get('/google/callback', (req, res, next) => {
  const config = getConfig();
  if (!isGoogleConfigured()) {
    return res.redirect(`${config.frontendUrl}/login?error=oauth_unconfigured`);
  }
  return passport.authenticate('google', { session: false }, async (err, user, info) => {
    if (err) {
      console.error('Google OAuth error:', err);
      return res.redirect(`${config.frontendUrl}/login?error=oauth_failed`);
    }

    if (!user) {
      if (info?.message === 'no_account') {
        return res.redirect(`${config.frontendUrl}/login?error=no_account`);
      }
      if (info?.message === 'account_banned') {
        return res.redirect(`${config.frontendUrl}/login?error=account_banned`);
      }
      if (info?.message === 'account_exists') {
        return res.redirect(`${config.frontendUrl}/register?error=account_exists`);
      }
      if (info?.message === 'use_admin_login') {
        return res.redirect(`${config.frontendUrl}/login?error=use_admin_login`);
      }
      return res.redirect(`${config.frontendUrl}/login?error=oauth_failed`);
    }

    if (user.status === 'banned') {
      return res.redirect(`${config.frontendUrl}/login?error=account_banned`);
    }

    const code = await issueOAuthExchangeCode(user._id);
    return res.redirect(`${config.frontendUrl}/oauth/callback?code=${encodeURIComponent(code)}`);
  })(req, res, next);
});

// POST /api/auth/oauth/exchange { code } - Exchanges single-use short-lived OAuth code for JWT
router.post('/oauth/exchange', async (req, res) => {
  try {
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!rawCode) {
      return res.status(400).json({ message: 'OAuth exchange code is required' });
    }

    const record = await OAuthCode.findOneAndDelete({
      codeHash: sha256Hex(rawCode),
      expiresAt: { $gt: new Date() },
    });

    if (!record) {
      return res.status(401).json({ message: 'Invalid or expired OAuth code' });
    }

    const user = await User.findById(record.userId);
    if (!user) {
      return res.status(401).json({ message: 'User not found' });
    }
    if (user.status === 'banned') {
      return res.status(403).json({ message: 'Your account has been banned. Please contact support.' });
    }

    const token = signToken(user);
    return res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatar: user.avatar,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error('OAuth code exchange failed:', err);
    return res.status(500).json({ message: 'OAuth exchange failed' });
  }
});

// PATCH /api/auth/update-profile
router.patch('/update-profile', authenticate, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

    if (!name) {
      return res.status(400).json({ message: 'Name is required' });
    }

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    user.name = name;
    await user.save();

    return res.json({
      message: 'Profile updated successfully',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatar: user.avatar,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error('Error updating profile:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// PATCH /api/auth/change-password
router.patch('/change-password', authenticate, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Current password and new password are required' });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ message: 'New password must be at least 6 characters' });
    }

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (!user.password) {
      return res.status(400).json({
        message: 'Password change is not available for Google OAuth accounts without a local password.',
      });
    }

    const isMatch = await bcrypt.compare(String(currentPassword), user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Current password is incorrect' });
    }

    user.password = newPassword;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    await user.save();

    const newToken = signToken(user);
    return res.json({ message: 'Password changed successfully', token: newToken });
  } catch (err) {
    console.error('Error changing password:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Update profile avatar
router.patch('/update-avatar', authenticate, async (req, res) => {
  try {
    const { avatar } = req.body || {};

    if (!avatar || typeof avatar !== 'string') {
      return res.status(400).json({ message: 'Avatar image is required' });
    }

    if (!/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(avatar)) {
      return res.status(400).json({ message: 'Invalid image format (only PNG, JPEG, WebP, or GIF allowed)' });
    }

    const sizeInBytes = (avatar.length * 3) / 4;
    const maxSize = 5 * 1024 * 1024;
    if (sizeInBytes > maxSize) {
      return res.status(400).json({ message: 'Image size exceeds 5MB limit' });
    }

    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    user.avatar = avatar;
    await user.save();

    return res.json({
      message: 'Profile picture updated successfully',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error('Error updating avatar:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Remove profile avatar
router.delete('/remove-avatar', authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    user.avatar = null;
    await user.save();

    return res.json({
      message: 'Profile picture removed successfully',
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
        createdAt: user.createdAt,
      },
    });
  } catch (err) {
    console.error('Error removing avatar:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Delete user account permanently (cascade cleanup)
router.delete('/delete-account', authenticate, async (req, res) => {
  try {
    const user = await User.findById(req.user.sub);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    await deleteUserAccount(user._id, user.email);
    return res.json({ message: 'Account deleted successfully' });
  } catch (err) {
    console.error('Error deleting account:', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = { router, authenticate, signToken };
