'use strict';

/**
 * Format trip data into context string
 * @param {Object} t - Trip data
 * @returns {string}
 */
function formatTripContext(t) {
  if (!t) return '';

  const origin = t.pickupCity || t.shipperName || 'pickup';
  const destination = t.deliveryCity || t.destinationName || 'delivery';

  let trailerStatus = 'OK';
  if (t.trailerCheck === '🔴') trailerStatus = '⚠️ PROBLEM';
  else if (t.trailerCheck === '❓') trailerStatus = 'Unknown';

  const fuel = t.fuelPercent ? String(t.fuelPercent).replace(/\n/g, '').trim() : '?';
  const miles = t.milesLeft ? String(t.milesLeft).replace(/\n/g, '').trim() : '?';

  return `[CURRENT TRIP DATA]
Route: ${origin} → ${destination}
Status: ${t.status || 'unknown'}
Location: ${t.location || 'unknown'} | Speed: ${t.currentSpeed || 0}mph | Miles Left: ${miles}
Truck: ${t.truckId || '?'} | Fuel: ${fuel}% | Trailer: ${t.trailerCheck ? trailerStatus : '?'}
Dispatcher: ${t.dispatcher || 'dispatch'}
ETA: ${t.etaBuffer || t.onTimeStatus || t.aiEta || 'unknown'}
Delivery: ${t.deliveryEarliest || '?'} to ${t.deliveryLatest || '?'}
Reefer: Set ${t.tempSetPoint || '?'}°F | Mode: ${t.reeferMode || '?'}
Customer: ${t.customer || '?'}
Loaded Miles: ${t.loadedMiles || '?'}`;
}

/**
 * Format violation context
 * @param {Object} driverContext - Driver context with violations
 * @returns {string}
 */
function formatViolationContext(driverContext) {
  if (!driverContext?.violations?.length) return '';

  let ctx = `\n[CALL PURPOSE: ${driverContext.callType?.toUpperCase() || 'VIOLATION CALL'}]\n`;
  ctx += `Driver: ${driverContext.driverName || driverContext.driverId}\n\n`;
  ctx += `ISSUES TO ADDRESS:\n`;

  for (const v of driverContext.violations) {
    const icon = v.type === 'VIOLATION' ? '🔴' : '🟡';
    ctx += `${icon} ${v.type}: ${v.description}\n`;
  }

  if (driverContext.customRules) {
    ctx += `\nSPECIAL INSTRUCTIONS: ${driverContext.customRules}\n`;
  }

  return ctx;
}

/**
 * Build full context from all sources
 * @param {Object} memory - Caller memory
 * @param {string} vectorResults - Vector search results
 * @param {Object} tripData - Trip data
 * @param {Object} driverContext - Driver context
 * @returns {string}
 */
function buildContext(memory, vectorResults, tripData, driverContext) {
  let ctx = '';

  if (driverContext?.violations?.length) {
    ctx += formatViolationContext(driverContext);
  }

  if (tripData) {
    ctx += formatTripContext(tripData) + '\n\n';
  }

  if (memory?.sessions?.length > 0) {
    ctx += `[CALLER MEMORY]\nDriver ID: ${memory.driver_id || 'Unknown'}\n`;
    for (const s of memory.sessions.slice(-2)) {
      for (const ex of s.exchanges.slice(-3)) {
        ctx += `Driver: ${ex.user.substring(0, 100)}\nYou: ${ex.assistant.substring(0, 100)}\n`;
      }
    }
    ctx += '\n';
  }

  if (vectorResults) {
    ctx += `[KNOWLEDGE BASE]\n${vectorResults}\n\n`;
  }

  ctx += `[RULES] Use route names not trip numbers. Use dispatcher name. Ask "Anything else?" after logging. Only "Drive safe" after driver says bye.\n`;

  return ctx;
}

module.exports = {
  formatTripContext,
  formatViolationContext,
  buildContext,
};
