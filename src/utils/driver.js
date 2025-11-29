'use strict';

/**
 * Extract driver context from request body
 * @param {Object} body - Request body
 * @returns {Object|null} Driver context
 */
function extractDriverContext(body) {
  if (body.driver_id) {
    return {
      driverId: body.driver_id,
      driverName: body.driver_name || null,
      callType: body.call_type || 'general',
      violations: body.violations || [],
      customRules: body.custom_rules || '',
    };
  }

  if (body.drivers && body.drivers.length > 0) {
    const d = body.drivers[0];
    return {
      driverId: d.driverId,
      driverName: d.driverName,
      phoneNumber: d.phoneNumber,
      callType: body.callType || 'general',
      violations: d.violations?.violationDetails || [],
      customRules: d.customRules || '',
    };
  }

  return null;
}

/**
 * Get caller ID from request
 * @param {Object} req - Express request
 * @param {Object} body - Request body
 * @returns {string} Caller ID
 */
function getCallerId(req, body) {
  const driverContext = extractDriverContext(body);
  if (driverContext?.phoneNumber) {
    return driverContext.phoneNumber.replace(/\D/g, '');
  }
  return (
    body?.caller_id ||
    body?.conversation_id ||
    req.headers['x-conversation-id'] ||
    req.headers['x-caller-id'] ||
    req.ip ||
    'unknown'
  );
}

/**
 * Get driver ID from body or memory
 * @param {Object} body - Request body
 * @param {Object} memory - Caller memory
 * @returns {string|null} Driver ID
 */
function getDriverId(body, memory) {
  const driverContext = extractDriverContext(body);
  if (driverContext?.driverId) return driverContext.driverId;
  if (memory?.driver_id) return memory.driver_id;
  return null;
}

module.exports = {
  extractDriverContext,
  getCallerId,
  getDriverId,
};
