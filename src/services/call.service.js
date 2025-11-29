'use strict';

const { CONFIG } = require('../config');
const { loadMemory } = require('./redis.service');
const { extractMemories } = require('./openai.service');
const { saveToAirtable } = require('./airtable.service');
const { broadcast, untrackCall } = require('./websocket.service');

const inactivityTimers = new Map();

/**
 * Handle call completion - extract and save memories
 * @param {string} callerId - Caller ID
 * @param {string} reason - Completion reason
 */
async function handleCallCompletion(callerId, reason) {
  console.log('[CALL COMPLETE] ' + callerId + ' - ' + reason);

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

  const memory = await loadMemory(callerId);
  if (!memory || !memory.sessions || !memory.sessions.length) {
    console.log('[CALL COMPLETE] No memory found');
    return;
  }

  const session = memory.sessions[memory.sessions.length - 1];
  if (!session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) {
    console.log(
      '[CALL COMPLETE] Not enough exchanges (' + (session.exchanges ? session.exchanges.length : 0) + ')'
    );
    return;
  }

  const extraction = await extractMemories(session.exchanges);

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

  if (extraction && extraction.is_meaningful) {
    await saveToAirtable(extraction, memory);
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
};
