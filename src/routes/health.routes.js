'use strict';

const express = require('express');
const { VERSION } = require('../config');
const { logger } = require('../services/logger.service');
const { asyncHandler } = require('../middleware');
const {
  checkHealth: checkRedisHealth,
  loadMemory,
  loadTripData,
  getActiveCalls,
  getClientCount,
  loadDriverFacts,
  loadRecentMemories,
} = require('../services');
const { checkHealth: checkSupabaseHealth } = require('../services/supabase.service');

const router = express.Router();
const log = logger.child({ module: 'health-routes' });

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
router.get(
  '/health',
  asyncHandler(async function (_req, res) {
    const [redis, supabase] = await Promise.all([
      checkRedisHealth(),
      checkSupabaseHealth(),
    ]);
    const activeCalls = getActiveCalls();
    const clientCount = getClientCount();

    log.debug({
      redis_status: redis,
      supabase_status: supabase,
      active_calls: activeCalls.length,
      ws_clients: clientCount,
    }, 'Health check');

    res.json({
      status: 'healthy',
      version: VERSION,
      redis: redis,
      supabase: supabase,
      websocket_clients: clientCount,
      active_calls: activeCalls.length,
    });
  })
);

/**
 * GET /debug/memory/:id
 * Debug endpoint for memory inspection
 */
router.get(
  '/debug/memory/:id',
  asyncHandler(async function (req, res) {
    const id = req.params.id;
    log.debug({ id }, 'Debug memory lookup');
    const memory = await loadMemory(id);
    res.json(memory || { error: 'none' });
  })
);

/**
 * GET /debug/trip/:id
 * Debug endpoint for trip data inspection
 */
router.get(
  '/debug/trip/:id',
  asyncHandler(async function (req, res) {
    const id = req.params.id;
    log.debug({ id }, 'Debug trip lookup');
    const tripData = await loadTripData(id);
    res.json(tripData || { error: 'none' });
  })
);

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

/**
 * GET /debug/personal/:driverId
 * Debug endpoint for personal memory inspection (Supabase)
 */
router.get(
  '/debug/personal/:driverId',
  asyncHandler(async function (req, res) {
    const driverId = req.params.driverId;
    log.debug({ driverId }, 'Debug personal memory lookup');

    const [facts, memories] = await Promise.all([
      loadDriverFacts(driverId),
      loadRecentMemories(driverId, 90, 10),
    ]);

    res.json({
      driver_id: driverId,
      facts: facts,
      recent_memories: memories,
    });
  })
);

module.exports = router;
