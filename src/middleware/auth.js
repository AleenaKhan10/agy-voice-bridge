'use strict';

const { logger } = require('../services/logger.service');

/**
 * API Key authentication middleware
 * Validates the x-api-key header against configured API keys
 */
function apiKeyAuth(req, res, next) {
  // Skip auth if not configured (development mode)
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    logger.warn('API_KEY not configured - authentication disabled');
    return next();
  }

  // Check for API key in header
  const providedKey = req.headers['x-api-key'];

  if (!providedKey) {
    logger.warn({
      ip: req.ip,
      path: req.path,
    }, 'Missing API key');
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing x-api-key header',
      timestamp: new Date().toISOString(),
    });
  }

  // Validate API key (supports comma-separated multiple keys)
  const validKeys = apiKey.split(',').map(function (k) {
    return k.trim();
  });

  if (!validKeys.includes(providedKey)) {
    logger.warn({
      ip: req.ip,
      path: req.path,
    }, 'Invalid API key');
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Invalid API key',
      timestamp: new Date().toISOString(),
    });
  }

  next();
}

/**
 * Optional API key auth - logs warning but allows request
 * Use for endpoints that should work without auth in dev
 */
function optionalApiKeyAuth(req, res, next) {
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    return next();
  }

  const providedKey = req.headers['x-api-key'];
  if (providedKey) {
    const validKeys = apiKey.split(',').map(function (k) {
      return k.trim();
    });
    if (!validKeys.includes(providedKey)) {
      logger.warn({
        ip: req.ip,
        path: req.path,
      }, 'Invalid API key provided');
    }
  }

  next();
}

/**
 * Validate WebSocket token
 * @param {string} token - Token from query string or header
 * @returns {boolean} - Whether token is valid
 */
function validateWebSocketToken(token) {
  const wsToken = process.env.WS_TOKEN;

  // If no token configured, allow all connections (dev mode)
  if (!wsToken) {
    logger.warn('WS_TOKEN not configured - WebSocket auth disabled');
    return true;
  }

  if (!token) {
    return false;
  }

  // Support multiple tokens
  const validTokens = wsToken.split(',').map(function (t) {
    return t.trim();
  });

  return validTokens.includes(token);
}

/**
 * Extract token from WebSocket request
 * Checks query string (?token=xxx) and headers
 * @param {http.IncomingMessage} req - HTTP request
 * @returns {string|null}
 */
function extractWebSocketToken(req) {
  // Check query string
  const url = new URL(req.url, 'http://localhost');
  const queryToken = url.searchParams.get('token');
  if (queryToken) {
    return queryToken;
  }

  // Check headers
  const headerToken = req.headers['x-ws-token'] || req.headers['authorization'];
  if (headerToken) {
    // Handle "Bearer <token>" format
    if (headerToken.startsWith('Bearer ')) {
      return headerToken.substring(7);
    }
    return headerToken;
  }

  return null;
}

module.exports = {
  apiKeyAuth,
  optionalApiKeyAuth,
  validateWebSocketToken,
  extractWebSocketToken,
};
