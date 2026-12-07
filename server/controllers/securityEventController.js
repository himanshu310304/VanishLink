// server/controllers/securityEventController.js
const SecurityEvent = require('../models/SecurityEvent');
const Link = require('../models/Link');
const { isLinkOwnerOrAdmin } = require('./invitationController');

// Get all security events for a specific link (owner or admin only)
exports.getLinkSecurityEvents = async (req, res) => {
  try {
    const { linkId } = req.params;

    const link = await Link.findById(linkId).select('createdBy ownerEmail').lean();
    if (!link) {
      return res.status(404).json({ message: 'Link not found.' });
    }

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'Forbidden: access denied for link security events.' });
    }

    const events = await SecurityEvent.find({ linkId: link._id })
      .sort({ timestamp: -1 })
      .limit(200)
      .populate('invitationId', 'recipientEmail recipientName status')
      .lean();

    return res.status(200).json({ events });
  } catch (error) {
    console.error('Error fetching security events:', error);
    return res.status(500).json({ message: 'Failed to retrieve security events.' });
  }
};
