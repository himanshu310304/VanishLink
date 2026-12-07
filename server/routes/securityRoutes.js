// server/routes/securityRoutes.js
const express = require('express');
const { basicUrlSafetyCheck } = require('../scripts/urlSafety');

const router = express.Router();

/**
 * POST /api/security/scan-url
 * Body can be: { url } OR { targetUrl } OR { link }
 */
router.post('/scan-url', (req, res) => {
  try {
    const { url, targetUrl, link } = req.body || {};
    const finalUrl = String(url || targetUrl || link || '').trim();

    if (!finalUrl) {
      return res.status(400).json({ message: 'url is required' });
    }

    if (finalUrl.length > 2048) {
      return res.status(400).json({ message: 'URL exceeds maximum length of 2048 characters' });
    }

    const result = basicUrlSafetyCheck(finalUrl);
    return res.json(result);
  } catch (err) {
    console.error('URL safety scan failed:', err);
    return res.status(500).json({ message: 'Failed to scan URL' });
  }
});

module.exports = router;
