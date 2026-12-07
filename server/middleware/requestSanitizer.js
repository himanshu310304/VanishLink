// server/middleware/requestSanitizer.js

const MAX_DEPTH = 8;

/**
 * Checks whether a property key poses a NoSQL operator or prototype-pollution risk.
 */
function isUnsafeKey(key) {
  if (typeof key !== 'string') return false;
  return (
    key.startsWith('$') ||
    key === '__proto__' ||
    key === 'constructor' ||
    key === 'prototype' ||
    key.includes('.$') ||
    /\[\s*\$[^[\]]*\s*\]/.test(key) ||
    /(?:^|[.[\]])(__proto__|constructor|prototype)(?:$|[.[\]])/i.test(key)
  );
}

/**
 * Checks whether a scalar query string looks like a JSON-encoded MongoDB operator selector.
 */
function looksLikeJsonOperatorString(value) {
  if (typeof value !== 'string') return false;
  return /^\s*\{\s*["']?\$[a-zA-Z_][a-zA-Z0-9_]*["']?\s*:/.test(value);
}

/**
 * Recursively deletes `$` operator and prototype-pollution keys in place on objects/arrays.
 */
function stripDangerousKeys(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return obj;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      stripDangerousKeys(obj[i], depth + 1);
    }
    return obj;
  }

  for (const key of Object.keys(obj)) {
    if (isUnsafeKey(key)) {
      delete obj[key];
    } else if (typeof obj[key] === 'object' && obj[key] !== null) {
      stripDangerousKeys(obj[key], depth + 1);
    }
  }
  return obj;
}

/**
 * Detects whether parsed req.query contains MongoDB operator keys, prototype-pollution keys,
 * nested objects, or operator-like bracket keys (`action[$ne]`, `$where`, etc.).
 */
function detectUnsafeQueryInput(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return null;

  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      const item = obj[i];
      if (item && typeof item === 'object') {
        const nested = detectUnsafeQueryInput(item, depth + 1);
        if (nested) return nested;
      } else if (looksLikeJsonOperatorString(item)) {
        return 'operator_value';
      }
    }
    return null;
  }

  for (const key of Object.keys(obj)) {
    if (isUnsafeKey(key)) {
      return `unsafe_key:${key}`;
    }
    if (/\[\s*(?:__proto__|constructor|prototype)\s*\]/i.test(key)) {
      return `unsafe_prototype_bracket:${key}`;
    }
    const val = obj[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return `nested_object:${key}`;
    }
    if (Array.isArray(val)) {
      const arrIssue = detectUnsafeQueryInput(val, depth + 1);
      if (arrIssue) return arrIssue;
    } else if (looksLikeJsonOperatorString(val)) {
      return `operator_value:${key}`;
    }
  }

  return null;
}

/**
 * Copies plain own properties from Express 5's null-prototype query object into a safe `{}` object.
 */
function cloneCleanQuery(rawQuery) {
  const clean = {};
  if (!rawQuery || typeof rawQuery !== 'object') return clean;
  for (const key of Object.keys(rawQuery)) {
    if (!isUnsafeKey(key)) {
      const val = rawQuery[key];
      if (Array.isArray(val)) {
        clean[key] = val.map((item) =>
          item && typeof item === 'object' ? stripDangerousKeys({ ...item }) : item
        );
      } else if (val && typeof val === 'object') {
        clean[key] = stripDangerousKeys({ ...val });
      } else {
        clean[key] = val;
      }
    }
  }
  return clean;
}

/**
 * Global Express 5 defense-in-depth sanitizer middleware.
 * Rejects dangerous query operator injections loudly with HTTP 400 to prevent silent filter
 * broadening, and strips dangerous keys across body, params, and query cleanly.
 */
function requestSanitizerMiddleware(req, res, next) {
  if (req.body && typeof req.body === 'object') {
    stripDangerousKeys(req.body);
  }
  if (req.params && typeof req.params === 'object') {
    stripDangerousKeys(req.params);
  }
  if (req.query && typeof req.query === 'object') {
    const unsafeReason = detectUnsafeQueryInput(req.query);
    if (unsafeReason) {
      return res.status(400).json({ message: 'Invalid query parameter syntax' });
    }
    const cleanQuery = cloneCleanQuery(req.query);
    Object.defineProperty(req, 'query', {
      value: cleanQuery,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return next();
}

/**
 * Validates route query parameters against an explicit allowlist and rejects array/object
 * values on scalar fields to prevent silent filter broadening.
 */
function validateQueryAllowlist(query, allowedKeys = [], scalarKeys = allowedKeys) {
  if (!query || typeof query !== 'object') {
    return { valid: true, query: {} };
  }

  const allowedSet = new Set(allowedKeys);
  const scalarSet = new Set(scalarKeys);

  for (const key of Object.keys(query)) {
    if (isUnsafeKey(key)) {
      return { valid: false, message: `Invalid query parameter: ${key}` };
    }
    if (!allowedSet.has(key)) {
      return { valid: false, message: `Unsupported query parameter: ${key}` };
    }
    const val = query[key];
    if (scalarSet.has(key)) {
      if (typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
        return { valid: false, message: `Invalid type for query parameter: ${key}` };
      }
      if (looksLikeJsonOperatorString(String(val))) {
        return { valid: false, message: `Invalid operator syntax in query parameter: ${key}` };
      }
    }
  }

  return { valid: true, query };
}

module.exports = {
  isUnsafeKey,
  stripDangerousKeys,
  detectUnsafeQueryInput,
  requestSanitizerMiddleware,
  validateQueryAllowlist,
};
