'use strict';

const { CONFIG } = require('../config');
const { loadMemory } = require('./redis.service');
const { extractMemories, extractPersonalMemories } = require('./openai.service');
const { saveToAirtable } = require('./airtable.service');
const { storeExtraction } = require('./supabase.service');
const { broadcast, untrackCall } = require('./websocket.service');
const { logger } = require('./logger.service');

const inactivityTimers = new Map();
const lastPeriodicExtraction = new Map(); // Track last extraction exchange count per caller
const completedSessions = new Set(); // Track completed sessions to prevent duplicate Airtable saves
const COMPLETED_SESSION_TTL_MS = 10 * 60 * 1000; // Clean up after 10 minutes

/**
 * Handle call completion - extract and save memories
 * @param {string} callerId - Caller ID
 * @param {string} reason - Completion reason
 */
async function handleCallCompletion(callerId, reason) {
  logger.info({ callerId: callerId, reason: reason }, 'Call complete');

  // Broadcast call ended
  broadcast('call_complete', {
    caller_id: callerId,
    reason: reason,
  });

  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
    inactivityTimers.delete(callerId);
  }

  untrackCall(callerId);

  // Try to load memory - if not found by callerId, try normalized phone number
  let memory = await loadMemory(callerId);
  let effectiveCallerId = callerId;

  if (!memory || !memory.sessions || !memory.sessions.length) {
    // Try with normalized phone number (remove + and country code variations)
    const normalizedPhone = callerId.replace(/^\+?1?/, '').replace(/\D/g, '');
    if (normalizedPhone.length === 10) {
      memory = await loadMemory('+1' + normalizedPhone);
      if (memory && memory.sessions && memory.sessions.length) {
        effectiveCallerId = '+1' + normalizedPhone;
        logger.debug({ callerId, effectiveCallerId }, 'Found memory by normalized phone');
      }
    }
  }

  if (!memory || !memory.sessions || !memory.sessions.length) {
    logger.debug({ callerId: callerId }, 'No memory found');
    return;
  }

  const session = memory.sessions[memory.sessions.length - 1];
  if (!session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) {
    logger.debug({
      callerId: callerId,
      exchanges: session.exchanges ? session.exchanges.length : 0,
    }, 'Not enough exchanges for extraction');
    return;
  }

  // Deduplication: Check if this session was already completed
  // Use session_id as key to prevent multiple Airtable saves for the same session
  const sessionKey = session.session_id || (callerId + ':' + session.started_at);
  if (completedSessions.has(sessionKey)) {
    logger.info({ callerId, sessionKey, reason }, 'Session already completed, skipping duplicate extraction');
    return;
  }

  // Mark session as completed
  completedSessions.add(sessionKey);

  // Schedule cleanup after TTL
  setTimeout(function () {
    completedSessions.delete(sessionKey);
  }, COMPLETED_SESSION_TTL_MS);

  // Build raw exchange text for context storage
  let rawExchange = '';
  for (let i = 0; i < session.exchanges.length; i++) {
    rawExchange += 'Driver: ' + session.exchanges[i].user + '\nAgent: ' + session.exchanges[i].assistant + '\n\n';
  }

  // Get trip ID from session
  const tripId = session.trip_ids && session.trip_ids.length > 0
    ? session.trip_ids[session.trip_ids.length - 1]
    : null;

  // Run both extractions in parallel
  logger.info({ callerId, exchangeCount: session.exchanges.length }, 'Starting extractions');

  const [extraction, personalExtraction] = await Promise.all([
    extractMemories(session.exchanges),
    extractPersonalMemories(session.exchanges),
  ]);

  // Log personal extraction results in detail
  logger.info({
    callerId,
    hasPersonalInfo: personalExtraction?.has_personal_info,
    factCount: (personalExtraction?.facts || []).length,
    memoryCount: (personalExtraction?.memories || []).length,
    facts: personalExtraction?.facts,
    memories: personalExtraction?.memories,
  }, 'Personal extraction result');

  // IMPORTANT: Use ONLY memory.driver_id, not extraction.driver_id
  // The extraction prompt may extract wrong values like "Andy" from conversation
  // The reliable driver_id comes from x-driver-id header stored in memory.driver_id
  const effectiveDriverId = memory.driver_id || null;

  // Broadcast extraction result
  if (extraction) {
    broadcast('extract', {
      meaningful: extraction.is_meaningful,
      category: extraction.category,
      severity: extraction.severity,
      driver_id: effectiveDriverId, // Use memory.driver_id, not extraction.driver_id
      trip_id: extraction.trip_id,
      reason: extraction.reason,
    });
  }

  // Save operational data to Airtable (non-blocking)
  if (extraction && extraction.is_meaningful) {
    // Override extraction.driver_id with the reliable one from memory
    extraction.driver_id = effectiveDriverId;
    saveToAirtable(extraction, memory).catch(function (err) {
      logger.error({ callerId, err: err.message }, 'Failed to save to Airtable');
    });
  }

  // Save personal memories to Supabase (non-blocking)
  if (personalExtraction && personalExtraction.has_personal_info) {
    logger.info({
      callerId,
      effectiveDriverId,
      tripId,
      factCount: (personalExtraction.facts || []).length,
      memoryCount: (personalExtraction.memories || []).length,
    }, 'Storing personal memories to Supabase');

    storeExtraction(personalExtraction, effectiveDriverId, callerId, tripId, rawExchange)
      .then(function () {
        logger.info({ callerId, effectiveDriverId }, 'Personal memories stored successfully');
      })
      .catch(function (err) {
        logger.error({ callerId, err: err.message }, 'Failed to store personal memories');
      });

    // Broadcast personal memory extraction
    broadcast('personal_memory', {
      caller_id: callerId,
      driver_id: effectiveDriverId,
      fact_count: (personalExtraction.facts || []).length,
      memory_count: (personalExtraction.memories || []).length,
    });
  }
}

/**
 * Run periodic extraction in background (non-blocking)
 * Only extracts personal memories, doesn't end the call
 * @param {string} callerId - Caller ID
 * @param {string} driverId - Driver ID
 * @param {Object} memory - Current memory object
 * @param {number} exchangeCount - Current exchange count
 */
function runPeriodicExtraction(callerId, driverId, memory, exchangeCount) {
  const PERIODIC_INTERVAL = CONFIG.PERIODIC_EXTRACTION_INTERVAL || 5;

  // Check if we should run extraction
  const lastCount = lastPeriodicExtraction.get(callerId) || 0;
  if (exchangeCount - lastCount < PERIODIC_INTERVAL) {
    return; // Not enough new exchanges
  }

  // Update last extraction count
  lastPeriodicExtraction.set(callerId, exchangeCount);

  // Run extraction in background (fire and forget)
  setImmediate(async function () {
    try {
      logger.info({ callerId, driverId, exchangeCount }, 'Starting periodic extraction');

      const session = memory.sessions[memory.sessions.length - 1];
      if (!session || !session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) {
        return;
      }

      // Build raw exchange text
      let rawExchange = '';
      for (let i = 0; i < session.exchanges.length; i++) {
        rawExchange += 'Driver: ' + session.exchanges[i].user + '\nAgent: ' + session.exchanges[i].assistant + '\n\n';
      }

      const tripId = session.trip_ids && session.trip_ids.length > 0
        ? session.trip_ids[session.trip_ids.length - 1]
        : null;

      // Only run personal extraction (not operational/Airtable)
      const personalExtraction = await extractPersonalMemories(session.exchanges);

      if (personalExtraction && personalExtraction.has_personal_info) {
        logger.info({
          callerId,
          driverId,
          factCount: (personalExtraction.facts || []).length,
          memoryCount: (personalExtraction.memories || []).length,
        }, 'Periodic extraction found personal info');

        await storeExtraction(personalExtraction, driverId, callerId, tripId, rawExchange);

        logger.info({ callerId, driverId }, 'Periodic extraction stored successfully');

        // Broadcast periodic extraction
        broadcast('periodic_extraction', {
          caller_id: callerId,
          driver_id: driverId,
          exchange_count: exchangeCount,
          fact_count: (personalExtraction.facts || []).length,
          memory_count: (personalExtraction.memories || []).length,
        });
      } else {
        logger.debug({ callerId, exchangeCount }, 'Periodic extraction: no personal info found');
      }
    } catch (err) {
      logger.error({ callerId, err: err.message }, 'Periodic extraction failed');
    }
  });
}

/**
 * Reset inactivity timer for caller
 * @param {string} callerId - Caller ID
 */
function resetInactivityTimer(callerId) {
  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
  }

  inactivityTimers.set(
    callerId,
    setTimeout(function () {
      handleCallCompletion(callerId, 'inactivity');
    }, CONFIG.INACTIVITY_TIMEOUT_MS)
  );
}

/**
 * Schedule call completion after delay
 * @param {string} callerId - Caller ID
 * @param {string} reason - Completion reason
 */
function scheduleCallCompletion(callerId, reason) {
  reason = reason || 'user_ended';
  setTimeout(function () {
    handleCallCompletion(callerId, reason);
  }, CONFIG.COMPLETION_DELAY_MS);
}

module.exports = {
  inactivityTimers,
  handleCallCompletion,
  resetInactivityTimer,
  scheduleCallCompletion,
  runPeriodicExtraction,
};
