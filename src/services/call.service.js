'use strict';

const { CONFIG } = require('../config');
const { loadMemory } = require('./redis.service');
const { extractMemories } = require('./openai.service');
const { saveToAirtable } = require('./airtable.service');

const inactivityTimers = new Map();

/**
 * Handle call completion - extract and save memories
 * @param {string} callerId - Caller ID
 * @param {string} reason - Completion reason
 */
async function handleCallCompletion(callerId, reason) {
  console.log(`[CALL COMPLETE] ${callerId} - ${reason}`);

  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
    inactivityTimers.delete(callerId);
  }

  const memory = await loadMemory(callerId);
  if (!memory?.sessions?.length) return;

  const extraction = await extractMemories(memory);
  if (extraction?.is_meaningful) {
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
    setTimeout(() => handleCallCompletion(callerId, 'inactivity'), CONFIG.INACTIVITY_TIMEOUT_MS)
  );
}

/**
 * Schedule call completion after delay
 * @param {string} callerId - Caller ID
 * @param {string} reason - Completion reason
 */
function scheduleCallCompletion(callerId, reason = 'user_ended') {
  setTimeout(() => handleCallCompletion(callerId, reason), CONFIG.COMPLETION_DELAY_MS);
}

module.exports = {
  inactivityTimers,
  handleCallCompletion,
  resetInactivityTimer,
  scheduleCallCompletion,
};
