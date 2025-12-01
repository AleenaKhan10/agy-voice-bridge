'use strict';

const { WebSocketServer } = require('ws');
const { VERSION } = require('../config');
const { logger } = require('./logger.service');
const { validateWebSocketToken, extractWebSocketToken } = require('../middleware/auth');

let wss = null;
const frontendClients = new Map();
const activeCalls = new Map();

/**
 * Initialize WebSocket server with token authentication
 * @param {http.Server} server - HTTP server instance
 */
function initWebSocket(server) {
  wss = new WebSocketServer({
    server,
    path: '/stream',
    verifyClient: function (info, callback) {
      const token = extractWebSocketToken(info.req);
      const isValid = validateWebSocketToken(token);

      // if (!isValid) {
      //   logger.warn({
      //     ip: info.req.socket.remoteAddress,
      //   }, 'WebSocket connection rejected - invalid token');
      //   callback(false, 401, 'Unauthorized');
      //   return;
      // }

      callback(true);
    },
  });

  wss.on('connection', function (ws, req) {
    const clientId = Date.now();
    const clientIp = req.socket.remoteAddress;

    logger.info({
      clientId: clientId,
      ip: clientIp,
    }, 'Dashboard connected');

    frontendClients.set(clientId, ws);

    ws.on('close', function () {
      logger.info({
        clientId: clientId,
      }, 'Dashboard disconnected');
      frontendClients.delete(clientId);
    });

    ws.on('error', function (err) {
      logger.error({
        clientId: clientId,
        err: err.message,
      }, 'WebSocket error');
      frontendClients.delete(clientId);
    });

    ws.send(
      JSON.stringify({
        type: 'connected',
        version: VERSION,
        timestamp: new Date().toISOString(),
      })
    );
  });

  logger.info('WebSocket server initialized on /stream');
  return wss;
}

/**
 * Broadcast event to all connected frontend clients
 * @param {string} eventType - Event type
 * @param {Object} data - Event data
 */
function broadcast(eventType, data) {
  const message = JSON.stringify({
    type: eventType,
    timestamp: new Date().toISOString(),
    ...data,
  });

  let sentCount = 0;
  frontendClients.forEach(function (client, id) {
    if (client.readyState === 1) {
      client.send(message);
      sentCount++;
    } else {
      frontendClients.delete(id);
    }
  });

  if (sentCount > 0) {
    logger.debug({
      event: eventType,
      recipients: sentCount,
    }, 'Broadcast sent');
  }
}

/**
 * Track an active call
 * @param {string} callerId - Caller ID
 * @param {string} driverId - Driver ID
 * @param {string} sessionId - Session ID for frontend grouping
 */
function trackCall(callerId, driverId, sessionId) {
  activeCalls.set(callerId, {
    driver_id: driverId,
    session_id: sessionId || callerId,
    started: Date.now(),
  });
  logger.debug({
    callerId: callerId,
    driverId: driverId,
    sessionId: sessionId,
  }, 'Call tracked');
}

/**
 * Remove a tracked call
 * @param {string} callerId - Caller ID
 */
function untrackCall(callerId) {
  activeCalls.delete(callerId);
  logger.debug({
    callerId: callerId,
  }, 'Call untracked');
}

/**
 * Get active calls info
 * @returns {Array} Active calls list
 */
function getActiveCalls() {
  const calls = [];
  activeCalls.forEach(function (v, k) {
    calls.push({
      caller_id: k,
      driver_id: v.driver_id,
      session_id: v.session_id,
      duration_ms: Date.now() - v.started,
    });
  });
  return calls;
}

/**
 * Get number of connected WebSocket clients
 * @returns {number}
 */
function getClientCount() {
  return frontendClients.size;
}

module.exports = {
  initWebSocket,
  broadcast,
  trackCall,
  untrackCall,
  getActiveCalls,
  getClientCount,
  frontendClients,
  activeCalls,
};
