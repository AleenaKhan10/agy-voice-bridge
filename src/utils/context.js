'use strict';

/**
 * Format a single trip into a concise string
 * @param {Object} t - Trip data
 * @param {boolean} isActive - Whether this is the active trip
 * @returns {string}
 */
function formatSingleTrip(t, _isActive) {
  if (!t) return '';

  const origin = t.pickupCity || t.shipperName || 'Unknown';
  const destination = t.deliveryCity || t.destinationName || 'Unknown';
  const routeDesc = `${origin} → ${destination}`;

  // Out of route warning
  const outOfRoute = t.outOfRoute && t.outOfRoute.includes('Out of Route') ? ' ⚠️ OUT OF ROUTE' : '';

  // ETA display - etaBuffer already contains emoji from Redis, use directly
  const etaDisplay = t.etaBuffer || 'Unknown';

  const lines = [];
  lines.push(`Route: ${routeDesc}`);
  lines.push(`Status: ${t.status || t.subStatusLabel || 'Unknown'}${outOfRoute}`);
  lines.push(`ETA: ${etaDisplay}`);
  lines.push(`Location: ${t.location || 'Unknown'} | Miles Left: ${t.milesLeft || '?'}`);

  // Truck/trailer info
  const fuelStr = t.fuelPercent !== null && t.fuelPercent !== undefined ? `${t.fuelPercent}%` : 'Unknown';
  const speedStr = t.currentSpeed !== null && t.currentSpeed !== undefined ? `${t.currentSpeed}mph` : '0mph';
  lines.push(`Truck: ${t.truckId || '?'} | Fuel: ${fuelStr} | Speed: ${speedStr}`);

  if (t.trailerId) {
    let trailerStatus = t.trailerCheck || 'OK';
    if (trailerStatus.includes('❓')) trailerStatus = 'Unknown';
    else if (trailerStatus.includes('🔴') || trailerStatus.includes('PROBLEM')) trailerStatus = '⚠️ PROBLEM';
    lines.push(`Trailer: ${t.trailerId} | Status: ${trailerStatus}`);
  }

  // Reefer info (important for temperature-sensitive loads)
  if (t.tempSetPoint !== null && t.tempSetPoint !== undefined) {
    const currentTemp = t.tempF !== null && t.tempF !== undefined ? `${t.tempF}°F` : 'Unknown';
    lines.push(`Reefer: Set ${t.tempSetPoint}°F | Current: ${currentTemp} | Mode: ${t.reeferMode || 'Unknown'}`);
  }

  lines.push(`Dispatcher: ${t.dispatcher || 'dispatch'}`);
  lines.push(`Customer: ${t.customer || 'Unknown'}`);

  // Pickup/delivery times
  if (t.pickupTime) {
    const pickupDate = new Date(t.pickupTime);
    lines.push(`Pickup: ${pickupDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
  }
  if (t.deliveryEarliest || t.deliveryLatest) {
    const deliveryStr = t.deliveryEarliest
      ? new Date(t.deliveryEarliest).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : 'TBD';
    lines.push(`Delivery: ${deliveryStr}`);
  }

  return lines.join('\n');
}

/**
 * Format trip data into context string matching 11 Labs prompt format
 * @param {Object} t - Trip data (current/active trip)
 * @param {Array} assignedTrips - Optional array of assigned trips
 * @returns {string}
 */
function formatTripContext(t, assignedTrips) {
  if (!t) return '';

  let ctx = `[DRIVER'S CURRENT TRIP]\n`;
  ctx += formatSingleTrip(t, true);

  // Add next assigned load if available
  if (assignedTrips && assignedTrips.length > 0) {
    // Filter out the current trip and get the next assigned one
    const nextLoad = assignedTrips.find(trip => trip.tripId !== t.tripId && trip.subStatus === 0);
    if (nextLoad) {
      ctx += `\n\n[NEXT ASSIGNED LOAD]\n`;
      const origin = nextLoad.pickupCity || nextLoad.shipperName || 'Unknown';
      const destination = nextLoad.deliveryCity || nextLoad.destinationName || 'Unknown';
      ctx += `Route: ${origin} → ${destination}\n`;
      ctx += `Status: ${nextLoad.status || 'Assigned'}\n`;
      ctx += `ETA: ${nextLoad.etaBuffer || 'TBD'}\n`;
      if (nextLoad.tempSetPoint !== null && nextLoad.tempSetPoint !== undefined) {
        ctx += `Reefer: ${nextLoad.tempSetPoint}°F\n`;
      }
    }
  }

  return ctx;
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
 * Format RingCentral directory for LLM context
 * Used for call transfers - provides list of available contacts
 * @param {Array} directory - Array of directory entries
 * @returns {string}
 */
function formatDirectoryContext(directory) {
  if (!directory || directory.length === 0) {
    console.log('[RC_DIRECTORY_CONTEXT] No directory entries to format');
    return '';
  }

  console.log(`[RC_DIRECTORY_CONTEXT] Formatting ${directory.length} directory entries for LLM context`);

  let ctx = '[COMPANY DIRECTORY - FOR CALL TRANSFERS]\n';
  ctx += 'When driver asks to speak with someone or be transferred:\n';
  ctx += '1. Call "lookup_directory_contact" tool with the name or keyword\n';
  ctx += '2. Use the phone_number from the response to call "transfer_to_number" tool\n\n';

  // Department keywords section
  ctx += 'DEPARTMENT KEYWORDS (use these for general department transfers):\n';
  ctx += '- BILLING: "billing", "accounting", "payment", "invoice", "factoring", "comcheck", "lumper", "detention pay"\n';
  ctx += '- DISPATCH: "dispatch", "load", "freight", "shipment", "delivery", "tracking", "eta", "broker", "shipper"\n';
  ctx += '- MAINTENANCE: "maintenance", "repair", "breakdown", "truck", "tractor", "trailer", "reefer", "tire", "shop"\n';
  ctx += '- SAFETY: "safety", "compliance", "dot", "accident", "incident", "violation", "inspection", "drug test", "injury"\n';
  ctx += '- AFTER HOURS: "after hours", "emergency", "night support", "weekend", "office closed"\n';
  ctx += '- RECRUITING: "recruiting", "hiring", "job", "career", "cdl", "apply", "application"\n';
  ctx += '- CEO/EXECUTIVE: "ceo", "executive", "owner", "management", "escalation"\n\n';

  // Individual contacts section
  ctx += 'INDIVIDUAL CONTACTS (use exact name spellings):\n';
  for (const entry of directory) {
    const name = entry.name || `${entry.first_name || ''} ${entry.last_name || ''}`.trim();
    const firstName = entry.first_name || name.split(' ')[0];
    const dept = entry.department || 'Other';

    ctx += `- "${firstName}" or "${name}" (${dept})\n`;
  }
  ctx += '\n';

  const departments = [...new Set(directory.map(d => d.department))];
  console.log(`[RC_DIRECTORY_CONTEXT] Formatted directory: ${directory.length} contacts in ${departments.length} departments, context length: ${ctx.length} chars`);

  return ctx;
}

/**
 * Build full context from all sources
 * @param {Object} memory - Caller memory
 * @param {string} vectorResults - Vector search results
 * @param {Object} tripData - Current trip data
 * @param {Array} assignedTrips - Optional array of assigned trips
 * @returns {string}
 */
function buildContext(memory, vectorResults, tripData, assignedTrips) {
  let ctx = '';

  // if (driverContext?.violations?.length) {
  //   ctx += formatViolationContext(driverContext);
  // }

  if (tripData) {
    ctx += formatTripContext(tripData, assignedTrips) + '\n\n';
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
  formatDirectoryContext,
  buildContext,
};
