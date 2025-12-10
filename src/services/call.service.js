'use strict';

const { CONFIG } = require('../config');
const { loadMemory } = require('./redis.service');
const { extractMemories, extractPersonalMemories } = require('./openai.service');
const { saveToAirtable } = require('./airtable.service');
const { storeExtraction } = require('./supabase.service');
const { broadcast, untrackCall } = require('./websocket.service');
const { logger } = require('./logger.service');

const inactivityTimers = new Map();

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
  const [extraction, personalExtraction] = await Promise.all([
    extractMemories(session.exchanges),
    extractPersonalMemories(session.exchanges),
  ]);

  // Broadcast extraction result
  if (extraction) {
    broadcast('extract', {
      meaningful: extraction.is_meaningful,
      category: extraction.category,
      severity: extraction.severity,
      driver_id: extraction.driver_id,
      trip_id: extraction.trip_id,
      reason: extraction.reason,
    });
  }

  // Save operational data to Airtable (non-blocking)
  if (extraction && extraction.is_meaningful) {
    saveToAirtable(extraction, memory).catch(function (err) {
      logger.error({ callerId, err: err.message }, 'Failed to save to Airtable');
    });
  }

  // Save personal memories to Supabase (non-blocking)
  if (personalExtraction && personalExtraction.has_personal_info) {
    const effectiveDriverId = extraction?.driver_id || memory.driver_id;
    storeExtraction(personalExtraction, effectiveDriverId, callerId, tripId, rawExchange).catch(function (err) {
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
      // handleCallCompletion(callerId, 'inactivity');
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
    // handleCallCompletion(callerId, reason);
  }, CONFIG.COMPLETION_DELAY_MS);
}

module.exports = {
  inactivityTimers,
  handleCallCompletion,
  resetInactivityTimer,
  scheduleCallCompletion,
};
