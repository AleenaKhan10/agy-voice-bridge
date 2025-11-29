'use strict';

const express = require('express');
const { VERSION } = require('../config');
const { checkHealth, loadMemory, loadTripData } = require('../services');

const router = express.Router();

/**
 * GET /
 * Service info
 */
router.get('/', (_req, res) => {
  res.json({ service: 'AGY Voice Bridge', version: VERSION });
});

/**
 * GET /health
 * Health check endpoint
 */
router.get('/health', async (_req, res) => {
  const redis = await checkHealth();
  res.json({ status: 'healthy', version: VERSION, redis });
});

/**
 * GET /debug/memory/:id
 * Debug endpoint for memory inspection
 */
router.get('/debug/memory/:id', async (req, res) => {
  const memory = await loadMemory(req.params.id);
  res.json(memory || { error: 'none' });
});

/**
 * GET /debug/trip/:id
 * Debug endpoint for trip data inspection
 */
router.get('/debug/trip/:id', async (req, res) => {
  const tripData = await loadTripData(req.params.id);
  res.json(tripData || { error: 'none' });
});

module.exports = router;
