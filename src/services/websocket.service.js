'use strict';

const { WebSocketServer } = require('ws');
const { VERSION } = require('../config');

let wss = null;
const frontendClients = new Map();
const activeCalls = new Map();

/**
 * Initialize WebSocket server
 * @param {http.Server} server - HTTP server instance
 */
function initWebSocket(server) {
  wss = new WebSocketServer({ server, path: '/stream' });

  wss.on('connection', function (ws) {
    const clientId = Date.now();
    console.log('[WS] Dashboard connected:', clientId);
    frontendClients.set(clientId, ws);

    ws.on('close', function () {
      console.log('[WS] Dashboard disconnected:', clientId);
      frontendClients.delete(clientId);
    });

    ws.on('error', function (err) {
      console.error('[WS] Error:', err.message);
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

  frontendClients.forEach(function (client, id) {
    if (client.readyState === 1) {
      client.send(message);
    } else {
      frontendClients.delete(id);
    }
  });
}

/**
 * Track an active call
 * @param {string} callerId - Caller ID
 * @param {string} driverId - Driver ID
 */
function trackCall(callerId, driverId) {
  activeCalls.set(callerId, { driver_id: driverId, started: Date.now() });
}

/**
 * Remove a tracked call
 * @param {string} callerId - Caller ID
 */
function untrackCall(callerId) {
  activeCalls.delete(callerId);
}

/**
 * Get active calls info
 * @returns {Array} Active calls list
 */
function getActiveCalls() {
  const calls = [];
  activeCalls.forEach(function (v, k) {
    calls.push({ caller_id: k, driver_id: v.driver_id, duration_ms: Date.now() - v.started });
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
