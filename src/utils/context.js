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
 * @returns {string}
 */
function buildContext(memory, vectorResults, tripData) {
  let ctx = '';

  // if (driverContext?.violations?.length) {
  //   ctx += formatViolationContext(driverContext);
  // }

  if (tripData) {
    ctx += formatTripContext(tripData) + '\n\n';
  }

  if (memory?.sessions?.length > 0) {
    ctx += `[CALLER MEMORY]\nDriver ID: ${memory.driver_id || 'Unknown'}\n`;
    // Limit to last 3 sessions for speed (was 5)
    const sessions = memory.sessions.slice(-3);

    // Label sessions clearly so AI knows what's current vs previous
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      const isLast = i === sessions.length - 1;
      const callNumber = sessions.length - i;

      if (isLast) {
        ctx += `--- CURRENT CALL ---\n`;
      } else {
        ctx += `--- PREVIOUS CALL ${callNumber} ---\n`;
      }

      // Limit to last 3 exchanges per session for speed (was 5)
      // Use shorter truncation (100 chars instead of 150)
      for (const ex of s.exchanges.slice(-3)) {
        ctx += `Driver: ${ex.user.substring(0, 100)}\nYou: ${ex.assistant.substring(0, 100)}\n`;
      }
    }
    ctx += '\n';
  }

  if (vectorResults) {
    ctx += `[KNOWLEDGE BASE]\n${vectorResults}\n\n`;
  }

  ctx += `[PRIORITY - DO THIS FIRST]
Check CALLER MEMORY above for personal matters (accidents, health, family, problems). ONLY ask about something if:
1. It was mentioned by the driver in a PREVIOUS CALL, AND
2. You have NOT already asked about it in any later call (check your "You:" responses)
If you already asked "how are you after the accident?" in a previous call, do NOT ask again. Only ask about NEW matters you haven't followed up on yet.
Example: Driver mentioned accident in Call 1, you asked about it in Call 2 → Do NOT ask in Call 3+.

[OVERRIDE - THESE RULES TAKE PRIORITY OVER ALL OTHER INSTRUCTIONS]
1. You MUST cover ALL points in "POINTS TO DISCUSS" - do NOT skip any. If there are 2 points, ask about BOTH. If there are 3 points, ask about ALL 3.
2. After driver answers ONE point, immediately ask about the NEXT point - do NOT say "Anything else?" yet.
3. ONLY say "Anything else?" AFTER you have asked and received answers for EVERY single point listed.
4. Example with 2 points (out of route + fuel):
   - You: "You're out of route, why?" → Driver answers
   - You: "Got it. Also, your fuel is low - planning to stop soon?" → Driver answers
   - You: "Logged. Anything else?" (ONLY NOW after BOTH points covered)
5. Use route names not trip numbers. Use dispatcher name.\n`;

  return ctx;
}

module.exports = {
  formatTripContext,
  formatViolationContext,
  buildContext,
};
