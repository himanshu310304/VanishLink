// server/routes/zeroTrustRoutes.js
const express = require('express');
const router = express.Router();
const zeroTrustController = require('../controllers/zeroTrustController');
const { requireZeroTrust } = require('../middleware/zeroTrustAuth');
const { authLimiter } = require('../middleware/rateLimiter');

// Public safe metadata lookup for recipient invitation gate
router.get('/invitation/:token', zeroTrustController.getInvitationMetadata);

// Requests a real OTP to be sent via email (rate-limited)
router.post('/request-otp', authLimiter, zeroTrustController.requestOtp);

// Verifies OTP / password and moves invitation to 'verified' state (rate-limited)
router.post('/verify', authLimiter, zeroTrustController.verifyIdentity);

// Registers device fingerprint + signed HttpOnly device cookie
router.post('/register-device', zeroTrustController.registerDevice);

// Gateway access to the protected resource
router.get('/access/:token', requireZeroTrust, zeroTrustController.accessLink);

module.exports = router;
