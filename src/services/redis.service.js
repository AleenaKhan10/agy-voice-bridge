'use strict';

const Redis = require('ioredis');
const { ENV, CONFIG } = require('../config');
const { logger } = require('./logger.service');

// Memory Redis client - connect eagerly (no lazyConnect)
const redis = new Redis(ENV.REDIS_URL, {
  maxRetriesPerRequest: 3,
});

redis.on('error', function (err) {
  logger.error({ err: err.message }, 'Redis memory error');
});

redis.on('connect', function () {
  logger.info('Redis memory connected');
});

// Trip data Redis client (optional) - connect eagerly
let redisTripData = null;
if (ENV.REDIS_TRIP_URL) {
  redisTripData = new Redis(ENV.REDIS_TRIP_URL, {
    maxRetriesPerRequest: 3,
  });

  redisTripData.on('error', function (err) {
    logger.error({ err: err.message }, 'Redis trip error');
  });

  redisTripData.on('connect', function () {
    logger.info('Redis trip connected');
  });
}

/**
 * Load caller memory from Redis
 * @param {string} callerId - Caller ID
 * @returns {Promise<Object|null>}
 */
async function loadMemory(callerId) {
  try {
    const data = await redis.get('memory:' + callerId);
    if (data) {
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    logger.error({ callerId: callerId, err: err.message }, 'Memory load error');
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
    const memory = existingMemory || {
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
        session_id: 'session_' + now,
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
    redis.set('memory:' + callerId, JSON.stringify(memory), 'EX', CONFIG.MEMORY_TTL).catch(function (err) {
      logger.error({ callerId: callerId, err: err.message }, 'Memory store error');
    });

    return memory;
  } catch (err) {
    logger.error({ callerId: callerId, err: err.message }, 'Memory store error');
    return null;
  }
}

/**
 * Load current/active trip data from Redis
 * @param {string} driverId - Driver ID
 * @returns {Promise<Object|null>}
 */
async function loadTripData(driverId) {
  if (!driverId || !redisTripData) {
    return null;
  }
  try {
    const data = await redisTripData.get('driver_trip:' + driverId);
    if (data) {
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    logger.error({ driverId: driverId, err: err.message }, 'Trip data load error');
    return null;
  }
}

/**
 * Load driver profile from Redis (compiled facts: personality, family, pets, preferences)
 * @param {string} driverId - Driver ID
 * @returns {Promise<string|null>}
 */
async function loadDriverProfile(driverId) {
  if (!driverId) {
    return null;
  }
  try {
    const data = await redis.get('profile:' + driverId);
    return data || null;
  } catch (err) {
    logger.error({ driverId: driverId, err: err.message }, 'Driver profile load error');
    return null;
  }
}

/**
 * Load assigned trips from Redis (subStatus=0, next loads)
 * @param {string} driverId - Driver ID
 * @returns {Promise<Array>}
 */
async function loadAssignedTrips(driverId) {
  if (!driverId || !redisTripData) {
    return [];
  }
  try {
    const data = await redisTripData.get('driver_assigned:' + driverId);
    if (data) {
      return JSON.parse(data);
    }
    return [];
  } catch (err) {
    logger.error({ driverId: driverId, err: err.message }, 'Assigned trips load error');
    return [];
  }
}

/**
 * Load all trips for driver from Redis (sorted by priority)
 * @param {string} driverId - Driver ID
 * @returns {Promise<Array>}
 */
async function loadAllTrips(driverId) {
  if (!driverId || !redisTripData) {
    return [];
  }
  try {
    const data = await redisTripData.get('driver_trips:' + driverId);
    if (data) {
      return JSON.parse(data);
    }
    return [];
  } catch (err) {
    logger.error({ driverId: driverId, err: err.message }, 'All trips load error');
    return [];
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
  } catch (err) {
    logger.warn({ err: err.message }, 'Redis memory health check failed');
    r1 = 'err';
  }

  try {
    if (redisTripData) {
      await redisTripData.ping();
      r2 = 'ok';
    } else {
      r2 = 'n/a';
    }
  } catch (err) {
    logger.warn({ err: err.message }, 'Redis trip health check failed');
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
  loadDriverProfile,
  loadAssignedTrips,
  loadAllTrips,
  checkHealth,
};
