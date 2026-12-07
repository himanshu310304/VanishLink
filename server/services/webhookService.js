// server/services/webhookService.js
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { validateWebhookUrl } = require('../utils/urlValidator');

function shouldDispatchForTrigger(triggers = {}, eventType) {
  if (!triggers || typeof triggers !== 'object') return false;
  if (eventType === 'first_click') return Boolean(triggers.onFirstClick);
  if (eventType === 'expired') return Boolean(triggers.onExpiry);
  if (eventType === 'one_time_complete') return Boolean(triggers.onOneTimeComplete);
  return false;
}

function sendSingleRequest(urlObj, payload, headers, resolvedAddresses, timeoutMs) {
  return new Promise((resolve, reject) => {
    const client = urlObj.protocol === 'https:' ? https : http;
    const chosen = Array.isArray(resolvedAddresses) && resolvedAddresses.length > 0
      ? resolvedAddresses[0]
      : null;

    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: `${urlObj.pathname}${urlObj.search}`,
      method: 'POST',
      headers,
    };

    // Pin TCP target to the already-validated IP address to prevent DNS rebinding TOCTOU
    if (chosen) {
      reqOptions.lookup = (_hostname, opts, cb) => {
        if (typeof opts === 'function') {
          return opts(null, chosen.address, chosen.family || 4);
        }
        if (opts && opts.all) {
          return cb(null, [{ address: chosen.address, family: chosen.family || 4 }]);
        }
        return cb(null, chosen.address, chosen.family || 4);
      };
      if (urlObj.protocol === 'https:') {
        reqOptions.servername = urlObj.hostname;
      }
    }

    const req = client.request(reqOptions, (res) => {
      // Drain response body cleanly without following redirects (prevents redirect-based SSRF)
      res.resume();
      res.on('end', () => {
        if (res.statusCode >= 300 && res.statusCode < 400) {
          resolve({ statusCode: res.statusCode, redirectBlocked: true });
          return;
        }
        if (res.statusCode >= 500) {
          const err = new Error(`Webhook target returned HTTP ${res.statusCode}`);
          err.statusCode = res.statusCode;
          reject(err);
          return;
        }
        resolve({ statusCode: res.statusCode });
      });
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Webhook request timed out after ${timeoutMs}ms`));
    });

    req.on('error', (err) => {
      reject(err);
    });

    req.write(payload);
    req.end();
  });
}

async function dispatchWebhook(link, eventType, extra = {}, options = {}) {
  const cfg = link?.webhookConfig;
  if (!cfg || !cfg.enabled || !cfg.url) {
    return { sent: false, reason: 'disabled' };
  }

  if (!options.ignoreTriggerCheck && !shouldDispatchForTrigger(cfg.triggers, eventType)) {
    return { sent: false, reason: 'trigger_disabled' };
  }

  const validation = await validateWebhookUrl(cfg.url, options);
  if (!validation.valid) {
    return { sent: false, reason: 'ssrf_blocked', error: validation.message };
  }

  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({
    event: eventType,
    slug: link.slug,
    clicks: link.clicks,
    occurredAt: new Date().toISOString(),
    ...extra,
  });

  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    'User-Agent': 'VanishLink-Webhook/1.0',
    'X-VanishLink-Event': String(eventType),
    'X-VanishLink-Timestamp': timestamp,
  };

  if (cfg.secret) {
    const signature = crypto
      .createHmac('sha256', String(cfg.secret))
      .update(payload)
      .digest('hex');
    headers['X-VanishLink-Signature'] = `sha256=${signature}`;
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 3000;
  const maxRetries = Number.isFinite(options.maxRetries)
    ? options.maxRetries
    : process.env.NODE_ENV === 'test'
      ? 0
      : 2;
  const retryDelayMs = Number.isFinite(options.retryDelayMs) ? options.retryDelayMs : 500;

  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await sendSingleRequest(
        validation.urlObj,
        payload,
        headers,
        validation.resolvedAddresses,
        timeoutMs
      );
      if (result.redirectBlocked) {
        return { sent: false, reason: 'redirect_blocked', statusCode: result.statusCode };
      }
      return { sent: true, statusCode: result.statusCode, attempts: attempt + 1 };
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = retryDelayMs * 2 ** attempt;
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  return {
    sent: false,
    reason: 'delivery_failed',
    error: lastError ? lastError.message : 'Unknown error',
    attempts: maxRetries + 1,
  };
}

module.exports = {
  dispatchWebhook,
  shouldDispatchForTrigger,
};
