'use strict';

const { logger } = require('../services/logger.service');

/**
 * Global error handler middleware
 * Catches all errors and returns standardized error responses
 */
function errorHandler(err, req, res, _next) {
  const statusCode = err.statusCode || err.status || 500;
  const message = err.message || 'Internal Server Error';

  // Log the error with context
  logger.error({
    err: {
      message: err.message,
      stack: err.stack,
      code: err.code,
    },
    req: {
      method: req.method,
      url: req.url,
      headers: {
        'user-agent': req.headers['user-agent'],
        'x-caller-id': req.headers['x-caller-id'],
      },
    },
    statusCode: statusCode,
  }, 'Request error');

  // Don't leak stack traces in production
  const response = {
    error: message,
    statusCode: statusCode,
    timestamp: new Date().toISOString(),
  };

  if (process.env.NODE_ENV !== 'production' && err.stack) {
    response.stack = err.stack;
  }

  res.status(statusCode).json(response);
}

/**
 * Not found handler - catches 404 errors
 */
function notFoundHandler(req, res, _next) {
  logger.warn({
    method: req.method,
    url: req.url,
  }, 'Route not found');

  res.status(404).json({
    error: 'Not Found',
    statusCode: 404,
    path: req.url,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Async wrapper to catch errors in async route handlers
 * @param {Function} fn - Async route handler
 * @returns {Function} Wrapped handler
 */
function asyncHandler(fn) {
  return function (req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/**
 * Create a custom error with status code
 * @param {string} message - Error message
 * @param {number} statusCode - HTTP status code
 * @returns {Error}
 */
function createError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

module.exports = {
  errorHandler,
  notFoundHandler,
  asyncHandler,
  createError,
};
