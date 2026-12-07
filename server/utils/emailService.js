// server/utils/emailService.js
const nodemailer = require('nodemailer');
const { getConfig } = require('../config/env');

let customTransportForTest = null;

function setEmailTransportForTest(transport) {
  customTransportForTest = transport || null;
}

function buildTransport() {
  if (customTransportForTest) {
    return customTransportForTest;
  }

  const { emailUser, emailPass, isTest } = getConfig();
  if (!emailUser || !emailPass || isTest) {
    return null;
  }

  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: emailUser, pass: emailPass },
  });
}

async function sendOTP(email, code, purpose = 'otp') {
  const { emailUser, isProduction, isTest } = getConfig();
  const transporter = buildTransport();
  const subject =
    purpose === 'reset'
      ? 'Your VanishLink password reset code'
      : 'Your VanishLink verification code';
  const text = `Your code is ${code}. It expires in 10 minutes.`;

  if (!transporter) {
    if (!isProduction && !isTest) {
      console.log(`[OTP] ${purpose} dispatch skipped (SMTP not configured)`);
    }
    return { mode: 'console' };
  }

  try {
    await transporter.sendMail({
      from: emailUser || 'no-reply@vanishlink.local',
      to: email,
      subject,
      text,
    });
    return { mode: 'email' };
  } catch (err) {
    console.error('Failed to send email OTP:', err.message);
    return { mode: 'console' };
  }
}

const NOTIFICATION_TEMPLATES = {
  link_destruction: (d = {}) => ({
    subject: `VanishLink alert: /${d.slug || 'link'} destroyed`,
    text: `Your link /${d.slug || 'link'} has expired or reached its destruction condition (${d.reason || 'expired'}).`,
  }),
  suspicious_activity: (d = {}) => ({
    subject: `VanishLink security alert on /${d.slug || 'link'}`,
    text: `Suspicious activity (${d.eventType || 'security_event'}) detected on /${d.slug || 'link'} from IP ${d.ip || 'unknown'}.`,
  }),
  failed_login: (d = {}) => ({
    subject: 'VanishLink alert: Failed login attempt on your account',
    text: `A failed sign-in attempt occurred on your account from IP ${d.ip || 'unknown'}.`,
  }),
};

async function sendNotificationEmail(to, category, details = {}) {
  if (!to || typeof to !== 'string') {
    return { sent: false, reason: 'missing_recipient' };
  }

  const templateFn = NOTIFICATION_TEMPLATES[category];
  if (!templateFn) {
    return { sent: false, reason: 'unknown_category' };
  }

  const transporter = buildTransport();
  if (!transporter) {
    return { sent: false, mode: 'skipped' };
  }

  const { emailUser } = getConfig();
  const { subject, text } = templateFn(details);

  try {
    await transporter.sendMail({
      from: emailUser || 'no-reply@vanishlink.local',
      to,
      subject,
      text,
    });
    return { sent: true, mode: 'email' };
  } catch (err) {
    console.error(`Failed to send ${category} notification:`, err.message);
    return { sent: false, reason: 'transport_error', error: err.message };
  }
}

module.exports = {
  sendOTP,
  sendNotificationEmail,
  setEmailTransportForTest,
};
