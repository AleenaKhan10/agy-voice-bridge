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
function getDriverId() {
  // Support two call signatures for backwards compatibility:
  // 1. getDriverId(body, memory)
  // 2. getDriverId(req, body, memory) -> reads req.headers['x-driver-id']
  let req = null;
  let body = {};
  let memory = null;

  if (arguments.length === 0) return null;

  if (arguments[0] && typeof arguments[0] === 'object' && arguments[0].headers) {
    // Called as getDriverId(req, body, memory)
    req = arguments[0];
    body = arguments[1] || {};
    memory = arguments[2] || null;
  } else {
    // Called as getDriverId(body, memory)
    body = arguments[0] || {};
    memory = arguments[1] || null;
  }

  const driverContext = extractDriverContext(body);
  if (driverContext?.driverId) return driverContext.driverId;

  // Prefer explicit header if provided by upstream (e.g., x-driver-id)
  const headerDriverId = req?.headers?.['x-driver-id'] || req?.headers?.['X-Driver-Id'] || null;
  if (headerDriverId) return headerDriverId;

  if (memory?.driver_id) return memory.driver_id;
  return null;
}

/**
 * Generate unique session ID
 * @returns {string} Unique session ID
 */
function generateSessionId() {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return 'ses_' + timestamp + random;
}

/**
 * Get session ID for WebSocket grouping
 * Priority:
 * 1. Phone number (visible caller ID from phone call)
 * 2. Explicit session_id from body
 * 3. Call SID from body/headers
 * 4. IP-based session (browser widget)
 * 5. Generate unique session_id (hidden phone number)
 *
 * @param {Object} req - Express request
 * @param {Object} body - Request body
 * @returns {Object} Session info { session_id, session_type }
 */
function getSessionId(req, body) {
  const driverContext = extractDriverContext(body);

  // 1. Phone call with visible caller ID
  if (driverContext?.phoneNumber) {
    const phone = driverContext.phoneNumber.replace(/\D/g, '');
    if (phone && phone.length >= 10) {
      return {
        session_id: 'phone_' + phone,
        session_type: 'phone_call',
      };
    }
  }

  // 2. Explicit session_id provided
  if (body?.session_id) {
    return {
      session_id: body.session_id,
      session_type: 'explicit',
    };
  }

  // 3. Call SID (from Vapi or other platforms)
  const callSid = req.headers['x-call-sid'] || body?.call_sid;
  if (callSid) {
    return {
      session_id: callSid,
      session_type: 'call_sid',
    };
  }

  // 4. Caller ID from body/headers (may be IP-based for widgets)
  const callerId = body?.caller_id || req.headers['x-caller-id'];
  if (callerId) {
    // Check if it looks like a phone number
    const digits = callerId.replace(/\D/g, '');
    if (digits.length >= 10) {
      return {
        session_id: 'phone_' + digits,
        session_type: 'phone_call',
      };
    }
    return {
      session_id: 'caller_' + callerId,
      session_type: 'caller_id',
    };
  }

  // 5. Conversation ID (from Vapi or other platforms)
  const conversationId = body?.conversation_id || req.headers['x-conversation-id'];
  if (conversationId) {
    return {
      session_id: 'conv_' + conversationId,
      session_type: 'conversation',
    };
  }

  // 6. IP-based session (browser widget)
  const ip = req.ip || req.socket?.remoteAddress;
  if (ip && ip !== '::1' && ip !== '127.0.0.1') {
    return {
      session_id: 'ip_' + ip.replace(/[.:]/g, '_'),
      session_type: 'browser_widget',
    };
  }

  // 7. Generate unique session ID (fallback for hidden numbers)
  return {
    session_id: generateSessionId(),
    session_type: 'generated',
  };
}

module.exports = {
  extractDriverContext,
  getCallerId,
  getDriverId,
  getSessionId,
  generateSessionId,
};
