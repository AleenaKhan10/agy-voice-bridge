'use strict';

const Redis = require('ioredis');
const { ENV, CONFIG } = require('../config');

// Memory Redis client
const redis = new Redis(ENV.REDIS_URL, {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

redis.on('error', (err) => console.error('[REDIS ERR]', err.message));

// Trip data Redis client (optional)
let redisTripData = null;
if (ENV.REDIS_TRIP_URL) {
  redisTripData = new Redis(ENV.REDIS_TRIP_URL, {
    maxRetriesPerRequest: 3,
    lazyConnect: true,
  });
  redisTripData.on('error', (err) => console.error('[REDIS TRIP ERR]', err.message));
}

/**
 * Load caller memory from Redis
 * @param {string} callerId - Caller ID
 * @returns {Promise<Object|null>}
 */
async function loadMemory(callerId) {
  try {
    const data = await redis.get(`memory:${callerId}`);
    if (data) {
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    console.error('[MEMORY ERR]', err.message);
    return null;
  }
}

/**
 * Store caller memory to Redis
 * @param {string} callerId - Caller ID
 * @param {string} userMessage - User message
 * @param {string} assistantMessage - Assistant message
 * @param {string} driverId - Driver ID
 * @param {string} tripId - Trip ID
 * @param {Object} existingMemory - Existing memory object
 * @returns {Promise<Object|null>}
 */
async function storeMemory(callerId, userMessage, assistantMessage, driverId, tripId, existingMemory) {
  try {
    const now = Date.now();
    let memory = existingMemory || {
      caller_id: callerId,
      driver_id: driverId,
      sessions: [],
      created_at: new Date().toISOString(),
    };

    if (driverId) memory.driver_id = driverId;

    let currentSession;
    const lastSession = memory.sessions[memory.sessions.length - 1];

    if (!lastSession || now - lastSession.last_activity > CONFIG.SESSION_GAP_MS) {
      currentSession = {
        session_id: `session_${now}`,
        started_at: new Date().toISOString(),
        last_activity: now,
        trip_ids: tripId ? [tripId] : [],
        exchanges: [],
      };
      memory.sessions.push(currentSession);
    } else {
      currentSession = lastSession;
      currentSession.last_activity = now;
      if (tripId && !currentSession.trip_ids.includes(tripId)) {
        currentSession.trip_ids.push(tripId);
      }
    }

    currentSession.exchanges.push({
      timestamp: new Date().toISOString(),
      user: userMessage,
      assistant: assistantMessage,
    });

    memory.updated_at = new Date().toISOString();

    // Fire and forget - don't await
    redis
      .set(`memory:${callerId}`, JSON.stringify(memory), 'EX', CONFIG.MEMORY_TTL)
      .catch((err) => console.error('[MEMORY STORE ERR]', err.message));

    return memory;
  } catch (err) {
    console.error('[MEMORY STORE ERR]', err.message);
    return null;
  }
}

/**
 * Load trip data from Redis
 * @param {string} driverId - Driver ID
 * @returns {Promise<Object|null>}
 */
async function loadTripData(driverId) {
  if (!driverId || !redisTripData) return null;
  try {
    const data = await redisTripData.get(`driver_trip:${driverId}`);
    if (data) {
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    console.error('[TRIP DATA ERR]', err.message);
    return null;
  }
}

/**
 * Check Redis connectivity
 * @returns {Promise<{memory: string, trip: string}>}
 */
async function checkHealth() {
  let r1 = '?';
  let r2 = '?';

  try {
    await redis.ping();
    r1 = 'ok';
  } catch {
    r1 = 'err';
  }

  try {
    if (redisTripData) {
      await redisTripData.ping();
      r2 = 'ok';
    } else {
      r2 = 'n/a';
    }
  } catch {
    r2 = 'err';
  }

  return { memory: r1, trip: r2 };
}

module.exports = {
  redis,
  redisTripData,
  loadMemory,
  storeMemory,
  loadTripData,
  checkHealth,
};
