'use strict';

const pino = require('pino');

const isDev = process.env.NODE_ENV !== 'production';

/**
 * Pino logger instance with structured logging
 */
const logger = pino({
  level: process.env.LOG_LEVEL || (isDev ? 'debug' : 'info'),
  base: {
    service: 'agy-voice-bridge',
    version: '5.9.0',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: function (label) {
      return { level: label };
    },
  },
});

/**
 * Create a child logger with additional context
 * @param {Object} bindings - Additional context bindings
 * @returns {pino.Logger}
 */
function createChildLogger(bindings) {
  return logger.child(bindings);
}

/**
 * Request logger for tracking API calls
 * @param {string} callerId - Caller ID
 * @param {string} driverId - Driver ID
 * @returns {pino.Logger}
 */
function requestLogger(callerId, driverId) {
  return logger.child({
    caller_id: callerId,
    driver_id: driverId,
  });
}

module.exports = {
  logger,
  createChildLogger,
  requestLogger,
};
