'use strict';

/**
 * Patterns for detecting call endings
 */
const ENDING_PATTERNS = [
  /\b(goodbye|bye|bye-bye|take care|that'?s all|that'?s it|all set|i'?m done|thanks,? bye|10-4|over and out)\b/i,
];

/**
 * Pattern for detecting trip IDs
 */
const TRIP_ID_PATTERN = /TR-\d{10}-\d{2}/i;

/**
 * Pattern for detecting when vector search is needed
 */
const VECTOR_SEARCH_KEYWORDS =
  /\b(violation|accident|incident|history|record|past|previous|check my|look up)\b/i;

/**
 * Simple messages that don't need memory search (saves ~1.7s)
 */
const SIMPLE_MESSAGE_PATTERNS = [
  /^(hello|hi|hey|yo|what'?s up|howdy|good morning|good afternoon|good evening)[\s!?.]*$/i,
  /^(yes|no|yeah|yep|nope|okay|ok|sure|alright|got it|understood|copy|roger)[\s!?.]*$/i,
  /^(thanks|thank you|appreciate it)[\s!?.]*$/i,
  /^\.\.\.$/,  // silence indicator
];

/**
 * Check if message is simple and doesn't need semantic search
 * @param {string} msg - User message
 * @returns {boolean}
 */
function isSimpleMessage(msg) {
  if (!msg || msg.length > 50) return false;
  return SIMPLE_MESSAGE_PATTERNS.some(function (p) { return p.test(msg.trim()); });
}

/**
 * Check if user message indicates call ending
 * @param {string} msg - User message
 * @returns {boolean}
 */
function isUserEnding(msg) {
  return msg && msg.length < 100 && ENDING_PATTERNS.some((p) => p.test(msg));
}

/**
 * Detect trip ID from messages
 * @param {Array} messages - Chat messages
 * @returns {string|null}
 */
function detectTripId(messages) {
  for (const msg of messages) {
    if (msg.content) {
      const match = msg.content.match(TRIP_ID_PATTERN);
      if (match) return match[0].toUpperCase();
    }
  }
  return null;
}

/**
 * Check if message needs vector search
 * @param {string} message - User message
 * @returns {boolean}
 */
function needsVectorSearch(message) {
  if (!message || message.length < 20) return false;
  return VECTOR_SEARCH_KEYWORDS.test(message);
}

module.exports = {
  ENDING_PATTERNS,
  TRIP_ID_PATTERN,
  VECTOR_SEARCH_KEYWORDS,
  SIMPLE_MESSAGE_PATTERNS,
  isUserEnding,
  isSimpleMessage,
  detectTripId,
  needsVectorSearch,
};
