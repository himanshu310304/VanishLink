// server/controllers/invitationController.js
const crypto = require('crypto');
const Invitation = require('../models/Invitation');
const InvitationEvent = require('../models/InvitationEvent');
const Link = require('../models/Link');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_INVITATION_STATUSES = ['pending', 'verified', 'frozen', 'revoked'];

function isLinkOwnerOrAdmin(link, user) {
  if (!link || !user) return false;
  if (user.role === 'admin') return true;
  if (link.createdBy && user.sub && String(link.createdBy) === String(user.sub)) {
    return true;
  }
  if (link.ownerEmail && user.email) {
    return link.ownerEmail.toLowerCase() === String(user.email).toLowerCase();
  }
  return false;
}

exports.isLinkOwnerOrAdmin = isLinkOwnerOrAdmin;

// Create new invitations for a link
exports.createInvitations = async (req, res) => {
  try {
    const { linkId } = req.params;
    const { recipients } = req.body || {};

    const link = await Link.findById(linkId);
    if (!link) return res.status(404).json({ message: 'Link not found' });

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'Forbidden: only the link owner or admin can manage invitations' });
    }

    if (link.status === 'blocked' || link.moderationStatus === 'removed') {
      return res.status(403).json({ message: 'Cannot issue invitations for a blocked or removed link' });
    }

    if (!link.isRecipientBound) {
      return res.status(400).json({ message: 'This link is not configured for recipient-bound sharing.' });
    }

    if (!Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({ message: 'recipients array with at least one recipient is required' });
    }
    if (recipients.length > 50) {
      return res.status(400).json({ message: 'At most 50 invitations can be created per request' });
    }

    const normalizedRecipients = [];
    const seenEmails = new Set();

    for (const r of recipients) {
      const email = String(r?.email || '').trim().toLowerCase();
      const name = String(r?.name || '').trim().slice(0, 120);
      if (!email || !EMAIL_RE.test(email)) {
        return res.status(400).json({ message: `Invalid recipient email: ${r?.email || '(empty)'}` });
      }
      if (!seenEmails.has(email)) {
        seenEmails.add(email);
        normalizedRecipients.push({ email, name });
      }
    }

    const invitations = [];
    for (const recipient of normalizedRecipients) {
      const token = crypto.randomBytes(32).toString('hex');
      const invitation = new Invitation({
        linkId: link._id,
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        token,
        expiresAt: link.expiresAt || null,
      });

      try {
        await invitation.save();
      } catch (saveErr) {
        if (saveErr && saveErr.code === 11000) {
          return res.status(409).json({
            message: `Invitation already exists for ${recipient.email}`,
          });
        }
        throw saveErr;
      }

      await InvitationEvent.create({
        invitationId: invitation._id,
        linkId: link._id,
        recipientEmail: recipient.email,
        eventType: 'created',
        ip: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      });

      const safeInv = invitation.toObject();
      delete safeInv.currentOtp;
      delete safeInv.pendingViewTicketHash;
      if (safeInv.trustedDevice) delete safeInv.trustedDevice.deviceTokenHash;
      invitations.push(safeInv);
    }

    return res.status(201).json({
      message: 'Invitations created successfully',
      invitations,
    });
  } catch (error) {
    console.error('Create Invitations Error:', error);
    return res.status(500).json({ message: 'Error creating invitations' });
  }
};

// Get all invitations for a link
exports.getInvitations = async (req, res) => {
  try {
    const { linkId } = req.params;
    const link = await Link.findById(linkId).select('createdBy ownerEmail').lean();
    if (!link) return res.status(404).json({ message: 'Link not found' });

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'Forbidden: only the link owner or admin can view invitations' });
    }

    const invitations = await Invitation.find({ linkId: link._id })
      .select('-currentOtp -pendingViewTicketHash -trustedDevice.deviceTokenHash')
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({ invitations });
  } catch (error) {
    console.error('Get Invitations Error:', error);
    return res.status(500).json({ message: 'Error fetching invitations' });
  }
};

// Update status (e.g. freeze or revoke)
exports.updateStatus = async (req, res) => {
  try {
    const { linkId, id } = req.params;
    const { status } = req.body || {};

    if (!ALLOWED_INVITATION_STATUSES.includes(status)) {
      return res.status(400).json({
        message: `Invalid status. Allowed values: ${ALLOWED_INVITATION_STATUSES.join(', ')}`,
      });
    }

    const link = await Link.findById(linkId).select('createdBy ownerEmail').lean();
    if (!link) return res.status(404).json({ message: 'Link not found' });

    if (!isLinkOwnerOrAdmin(link, req.user)) {
      return res.status(403).json({ message: 'Forbidden: only the link owner or admin can update invitations' });
    }

    const updateFields = { status };
    if (status === 'revoked' || status === 'frozen') {
      updateFields.currentOtp = null;
      updateFields.otpExpiresAt = null;
      updateFields.otpAttempts = 0;
      updateFields.pendingViewTicketHash = null;
      updateFields.pendingViewTicketExpiresAt = null;
      updateFields['trustedDevice.deviceTokenHash'] = null;
    }

    const invitation = await Invitation.findOneAndUpdate(
      { _id: id, linkId: link._id },
      { $set: updateFields },
      { returnDocument: 'after' }
    ).select('-currentOtp -pendingViewTicketHash -trustedDevice.deviceTokenHash');

    if (!invitation) {
      return res.status(404).json({ message: 'Invitation not found for this link' });
    }

    if (status === 'revoked') {
      await InvitationEvent.create({
        invitationId: invitation._id,
        linkId: link._id,
        recipientEmail: invitation.recipientEmail,
        eventType: 'revoked',
        ip: req.ip || 'unknown',
        userAgent: req.get('user-agent') || 'unknown',
      });
    }

    return res.status(200).json({ message: 'Status updated', invitation });
  } catch (error) {
    console.error('Update Invitation Status Error:', error);
    return res.status(500).json({ message: 'Error updating invitation' });
  }
};
