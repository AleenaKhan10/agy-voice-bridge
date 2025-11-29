'use strict';

const express = require('express');
const { VERSION } = require('../config');
const { checkHealth, loadMemory, loadTripData, getActiveCalls, getClientCount } = require('../services');

const router = express.Router();

/**
 * GET /
 * Service info
 */
router.get('/', function (_req, res) {
  res.json({ service: 'AGY Voice Bridge', version: VERSION, websocket: '/stream' });
});

/**
 * GET /health
 * Health check endpoint
 */
router.get('/health', async function (_req, res) {
  const redis = await checkHealth();
  res.json({
    status: 'healthy',
    version: VERSION,
    redis: redis,
    websocket_clients: getClientCount(),
    active_calls: getActiveCalls().length,
  });
});

/**
 * GET /debug/memory/:id
 * Debug endpoint for memory inspection
 */
router.get('/debug/memory/:id', async function (req, res) {
  const memory = await loadMemory(req.params.id);
  res.json(memory || { error: 'none' });
});

/**
 * GET /debug/trip/:id
 * Debug endpoint for trip data inspection
 */
router.get('/debug/trip/:id', async function (req, res) {
  const tripData = await loadTripData(req.params.id);
  res.json(tripData || { error: 'none' });
});

/**
 * GET /debug/active
 * Debug endpoint for active calls
 */
router.get('/debug/active', function (_req, res) {
  res.json({
    active_calls: getActiveCalls(),
    websocket_clients: getClientCount(),
  });
});

module.exports = router;
