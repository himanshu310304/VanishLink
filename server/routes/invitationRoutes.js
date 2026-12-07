// server/routes/invitationRoutes.js
const express = require('express');
const router = express.Router({ mergeParams: true });
const invitationController = require('../controllers/invitationController');
const securityEventController = require('../controllers/securityEventController');
const { authenticate, validateObjectIdParam } = require('../middleware/auth');

router.use(authenticate);
router.use(validateObjectIdParam('linkId'));

// /api/links/:linkId/invitations
router.post('/', invitationController.createInvitations);
router.get('/', invitationController.getInvitations);

// Update status (verified/pending/frozen/revoked)
router.patch('/:id/status', validateObjectIdParam('id'), invitationController.updateStatus);

// Security events for the link
router.get('/security-events', securityEventController.getLinkSecurityEvents);

module.exports = router;
