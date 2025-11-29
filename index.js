const express = require('express');
const cors = require('cors');
const http = require('http');
const { WebSocketServer } = require('ws');
const Redis = require('ioredis');
const OpenAI = require('openai');
const Airtable = require('airtable');

const app = express();
app.use(cors());
app.use(express.json());

// Create HTTP server and WebSocket
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/stream' });

const VERSION = '5.9.0';
const VERSION_NAME = 'AGY Voice Bridge v5.9.0 - WebSocket Dashboard';

const CONFIG = {
  CHAT_MODEL: process.env.CHAT_MODEL || 'gpt-5.1',
  EXTRACTION_MODEL: process.env.EXTRACTION_MODEL || 'gpt-5.1',
  MEMORY_TTL: 604800,
  SESSION_GAP_MS: 600000,
  VECTOR_CACHE_TTL: 600,
  VECTOR_TIMEOUT_MS: 3000,
  COMPLETION_DELAY_MS: 5000,
  INACTIVITY_TIMEOUT_MS: 30000,
  MIN_EXCHANGES_FOR_EXTRACTION: 2,
};

// ============================================================================
// WEBSOCKET - Frontend Dashboard Connections
// ============================================================================
const frontendClients = new Map();

wss.on('connection', function(ws) {
  const clientId = Date.now();
  console.log('[WS] Dashboard connected:', clientId);
  frontendClients.set(clientId, ws);
  
  ws.on('close', function() {
    console.log('[WS] Dashboard disconnected:', clientId);
    frontendClients.delete(clientId);
  });
  
  ws.on('error', function(err) {
    console.error('[WS] Error:', err.message);
    frontendClients.delete(clientId);
  });
  
  ws.send(JSON.stringify({
    type: 'connected',
    version: VERSION,
    timestamp: new Date().toISOString()
  }));
});

function broadcast(eventType, data) {
  const message = JSON.stringify({
    type: eventType,
    timestamp: new Date().toISOString(),
    ...data
  });
  
  frontendClients.forEach(function(client, id) {
    if (client.readyState === 1) {
      client.send(message);
    } else {
      frontendClients.delete(id);
    }
  });
}

// ============================================================================
// REDIS CONNECTIONS
// ============================================================================
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
redis.on('error', function(err) { console.error('[REDIS ERR]', err.message); });

let redisTripData = null;
if (process.env.REDIS_TRIP_URL) {
  redisTripData = new Redis(process.env.REDIS_TRIP_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  redisTripData.on('error', function(err) { console.error('[REDIS TRIP ERR]', err.message); });
}

// ============================================================================
// OPENAI & AIRTABLE
// ============================================================================
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const airtable = new Airtable({ apiKey: process.env.AIRTABLE_API_KEY });
const memoryBase = airtable.base(process.env.AIRTABLE_BASE_ID);
const memoryTable = memoryBase(process.env.AIRTABLE_TABLE);
const ASSISTANT_ID = process.env.AGY_ASSISTANT_ID;

// ============================================================================
// EXTRACTION PROMPT
// ============================================================================
const EXTRACTION_PROMPT = `You are a memory extraction system for AGY Logistics, a refrigerated freight company.
Analyze this SINGLE CALL SESSION and determine:
1. Is this MEANINGFUL enough to store?
2. If yes, extract the information.

=== MEANINGFUL (SAVE) - If ANY of these apply: ===

1. TRIP-IMPACTING INFORMATION
   - ETA change or delay (traffic, weather, shipper, receiver)
   - Appointment reschedule
   - Route change
   - Load status update (picked up, delivered, in transit)
   - Trailer swap at yard or customer
   - Detention issues
   - Arrived early/late
   - "Running late" or "running behind"

2. SAFETY / INCIDENT EVENTS
   - Accident or near-miss
   - Roadside inspection or DOT issues
   - Violation risk
   - Unsafe conditions (weather, location, shipper)
   - Wellness issues (sick, tired, can't drive, needs rest)
   - Security concerns at location
   - "Don't feel safe" or similar

3. EQUIPMENT / MAINTENANCE ISSUES
   - Breakdown (truck or trailer)
   - Reefer temperature problems or alarms
   - Engine lights, leaks, vibration
   - Tire or brake issues
   - Trailer or door damage
   - Any mechanical concern
   - "Check engine light" or warning lights

4. LOAD PROBLEMS
   - Damaged freight
   - Shortage or overage
   - Refused load
   - Sealed load issues
   - Wrong product or paperwork
   - "They won't take it" or similar

5. CUSTOMER / BUSINESS IMPACT
   - Customer complaint
   - Dock or facility issues
   - Special instructions that affect operations
   - Access problems (gate code, directions)
   - Lumper or unloading issues
   - Wait time complaints

6. DRIVER AVAILABILITY CHANGES
   - Time off request
   - Schedule change
   - Can't continue trip
   - Personal emergency
   - HOS limit / out of hours / "no hours left"
   - "I can only run nights/days"
   - "I can't take that load"
   - "I'm off tomorrow"
   - "My hours are almost up"

7. ENTITY STATE CHANGES
   - If call mentions driver_id, trip_id, truck_id, or trailer_id
   - AND includes ANY change or problem about that entity
   - ALWAYS mark as meaningful

=== NOT MEANINGFUL (SKIP) - ONLY if the call is: ===
- Just greetings ("hello", "checking in") with NO operational info
- Wrong number / misdials
- Silence or hangups
- Questions answered with no downstream impact (asking for address, phone number)
- Pure small talk with no operational content
- "I'm here" with no delay or problem mentioned
- Test calls
- Repeated info already known and unchanged

=== DECISION RULE ===
When in doubt, mark as MEANINGFUL. Better to store too much than miss important operational data.

Respond in JSON:
{
  "is_meaningful": true/false,
  "reason": "Brief explanation",
  "driver_id": "Format: 3-4 digits + FirstName (123Andy, 106Vlad, 1052Mike) - null if not identified",
  "truck_id": "5-6 digit number or null",
  "trailer_id": "TRL-XXXXX format or null",
  "trip_id": "TR-XXXXXXX-XX or SH-XXXXXXX format - null if not mentioned",
  "customer_id": "CUST#### or null",
  "department": "dispatch|safety|maintenance|billing|recruiting|general|Customer Service",
  "category": "Delivery|Pickup|Complaint|Inquiry|InTransit|Accident",
  "severity": "info|low|medium|high|critical",
  "summary": "2-3 sentence summary of THIS CALL ONLY"
}`;

// ============================================================================
// DRIVER CONTEXT EXTRACTION
// ============================================================================
function extractDriverContext(body) {
  if (body.driver_id) {
    return {
      driverId: body.driver_id,
      driverName: body.driver_name || null,
      callType: body.call_type || 'general',
      violations: body.violations || [],
      customRules: body.custom_rules || '',
    };
  }
  if (body.drivers && body.drivers.length > 0) {
    const d = body.drivers[0];
    return {
      driverId: d.driverId,
      driverName: d.driverName,
      phoneNumber: d.phoneNumber,
      callType: body.callType || 'general',
      violations: d.violations && d.violations.violationDetails ? d.violations.violationDetails : [],
      customRules: d.customRules || '',
    };
  }
  return null;
}

function getCallerId(req, body) {
  const ctx = extractDriverContext(body);
  if (ctx && ctx.phoneNumber) return ctx.phoneNumber.replace(/\D/g, '');
  return body.caller_id || body.conversation_id || req.headers['x-conversation-id'] || req.headers['x-caller-id'] || req.ip || 'unknown';
}

function getDriverId(body, memory) {
  const ctx = extractDriverContext(body);
  if (ctx && ctx.driverId) return ctx.driverId;
  if (memory && memory.driver_id) return memory.driver_id;
  return null;
}

function detectTripId(messages) {
  const pattern = /TR-\d{10}-\d{2}/i;
  for (var i = 0; i < messages.length; i++) {
    if (messages[i].content) {
      const match = messages[i].content.match(pattern);
      if (match) return match[0].toUpperCase();
    }
  }
  return null;
}

function needsVectorSearch(message) {
  if (!message || message.length < 20) return false;
  return /\b(violation|accident|incident|history|record|past|previous|check my|look up)\b/i.test(message);
}

const ENDING_PATTERNS = [/\b(goodbye|bye|bye-bye|take care|that'?s all|that'?s it|all set|i'?m done|thanks,? bye|10-4|over and out)\b/i];
function isUserEnding(msg) {
  return msg && msg.length < 100 && ENDING_PATTERNS.some(function(p) { return p.test(msg); });
}

// ============================================================================
// MEMORY FUNCTIONS
// ============================================================================
async function loadMemory(callerId) {
  try {
    const data = await redis.get('memory:' + callerId);
    return data ? JSON.parse(data) : null;
  } catch (err) {
    console.error('[MEMORY ERR]', err.message);
    return null;
  }
}

async function storeMemory(callerId, userMessage, assistantMessage, driverId, tripId, existingMemory) {
  try {
    const now = Date.now();
    var memory = existingMemory || { caller_id: callerId, driver_id: driverId, sessions: [], created_at: new Date().toISOString() };
    if (driverId) memory.driver_id = driverId;

    var currentSession;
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
      if (tripId && !currentSession.trip_ids.includes(tripId)) currentSession.trip_ids.push(tripId);
    }

    currentSession.exchanges.push({
      timestamp: new Date().toISOString(),
      user: userMessage,
      assistant: assistantMessage,
    });

    memory.updated_at = new Date().toISOString();
    redis.set('memory:' + callerId, JSON.stringify(memory), 'EX', CONFIG.MEMORY_TTL).catch(function(err) { console.error('[MEMORY STORE ERR]', err.message); });
    return memory;
  } catch (err) {
    console.error('[MEMORY STORE ERR]', err.message);
    return null;
  }
}

async function loadTripData(driverId) {
  if (!driverId || !redisTripData) return null;
  try {
    const data = await redisTripData.get('driver_trip:' + driverId);
    return data ? JSON.parse(data) : null;
  } catch (err) {
    console.error('[TRIP DATA ERR]', err.message);
    return null;
  }
}

// ============================================================================
// CONTEXT FORMATTING
// ============================================================================
function formatTripContext(t) {
  if (!t) return '';
  const origin = t.pickupCity || t.shipperName || 'pickup';
  const destination = t.deliveryCity || t.destinationName || 'delivery';
  var trailerStatus = 'OK';
  if (t.trailerCheck === '🔴') trailerStatus = '⚠️ PROBLEM';
  else if (t.trailerCheck === '❓') trailerStatus = 'Unknown';
  const fuel = t.fuelPercent ? String(t.fuelPercent).replace(/\n/g, '').trim() : '?';
  const miles = t.milesLeft ? String(t.milesLeft).replace(/\n/g, '').trim() : '?';

  return '[CURRENT TRIP DATA]\n' +
    'Route: ' + origin + ' → ' + destination + '\n' +
    'Status: ' + (t.status || 'unknown') + '\n' +
    'Location: ' + (t.location || 'unknown') + ' | Speed: ' + (t.currentSpeed || 0) + 'mph | Miles Left: ' + miles + '\n' +
    'Truck: ' + (t.truckId || '?') + ' | Fuel: ' + fuel + '% | Trailer: ' + (t.trailerCheck ? trailerStatus : '?') + '\n' +
    'Dispatcher: ' + (t.dispatcher || 'dispatch') + '\n' +
    'ETA: ' + (t.etaBuffer || t.onTimeStatus || t.aiEta || 'unknown') + '\n' +
    'Delivery: ' + (t.deliveryEarliest || '?') + ' to ' + (t.deliveryLatest || '?') + '\n' +
    'Reefer: Set ' + (t.tempSetPoint || '?') + '°F | Mode: ' + (t.reeferMode || '?') + '\n' +
    'Customer: ' + (t.customer || '?') + '\n' +
    'Loaded Miles: ' + (t.loadedMiles || '?');
}

function formatViolationContext(ctx) {
  if (!ctx || !ctx.violations || !ctx.violations.length) return '';
  var out = '\n[CALL PURPOSE: ' + (ctx.callType ? ctx.callType.toUpperCase() : 'VIOLATION CALL') + ']\n';
  out += 'Driver: ' + (ctx.driverName || ctx.driverId) + '\n\nISSUES TO ADDRESS:\n';
  for (var i = 0; i < ctx.violations.length; i++) {
    const v = ctx.violations[i];
    out += (v.type === 'VIOLATION' ? '🔴' : '🟡') + ' ' + v.type + ': ' + v.description + '\n';
  }
  if (ctx.customRules) out += '\nSPECIAL INSTRUCTIONS: ' + ctx.customRules + '\n';
  return out;
}

function buildContext(memory, vectorResults, tripData, driverContext) {
  var ctx = '';
  if (driverContext && driverContext.violations && driverContext.violations.length) ctx += formatViolationContext(driverContext);
  if (tripData) ctx += formatTripContext(tripData) + '\n\n';
  if (memory && memory.sessions && memory.sessions.length > 0) {
    ctx += '[CALLER MEMORY]\nDriver ID: ' + (memory.driver_id || 'Unknown') + '\n';
    const recentSessions = memory.sessions.slice(-2);
    for (var i = 0; i < recentSessions.length; i++) {
      const s = recentSessions[i];
      const recentExchanges = s.exchanges.slice(-3);
      for (var j = 0; j < recentExchanges.length; j++) {
        const ex = recentExchanges[j];
        ctx += 'Driver: ' + ex.user.substring(0, 100) + '\nYou: ' + ex.assistant.substring(0, 100) + '\n';
      }
    }
    ctx += '\n';
  }
  if (vectorResults) ctx += '[KNOWLEDGE BASE]\n' + vectorResults + '\n\n';
  ctx += '[RULES] Use route names not trip numbers. Use dispatcher name. Ask "Anything else?" after logging. Only "Drive safe" after driver says bye.\n';
  return ctx;
}

// ============================================================================
// VECTOR SEARCH
// ============================================================================
async function searchVectorStore(query, driverId) {
  if (!ASSISTANT_ID || !query) return null;
  try {
    const cacheKey = 'vector_cache:' + (driverId || '') + ':' + query.substring(0, 50);
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached);

    const thread = await openai.beta.threads.create();
    await openai.beta.threads.messages.create(thread.id, { role: 'user', content: 'Search driver ' + driverId + ': ' + query });
    const run = await openai.beta.threads.runs.create(thread.id, { assistant_id: ASSISTANT_ID });

    var runStatus = run;
    const startTime = Date.now();
    while (runStatus.status !== 'completed' && runStatus.status !== 'failed') {
      if (Date.now() - startTime > CONFIG.VECTOR_TIMEOUT_MS) return null;
      await new Promise(function(r) { setTimeout(r, 300); });
      runStatus = await openai.beta.threads.runs.retrieve(thread.id, run.id);
    }
    if (runStatus.status === 'failed') return null;

    const messages = await openai.beta.threads.messages.list(thread.id);
    var result = null;
    for (var i = 0; i < messages.data.length; i++) {
      if (messages.data[i].role === 'assistant' && messages.data[i].content && messages.data[i].content[0]) {
        result = messages.data[i].content[0].text.value;
        break;
      }
    }
    if (result) redis.set(cacheKey, JSON.stringify(result), 'EX', CONFIG.VECTOR_CACHE_TTL).catch(function() {});
    return result;
  } catch (err) {
    console.error('[VECTOR ERR]', err.message);
    return null;
  }
}

// ============================================================================
// MEMORY EXTRACTION & AIRTABLE
// ============================================================================
async function extractMemories(exchanges) {
  try {
    var text = '';
    for (var i = 0; i < exchanges.length; i++) {
      text += 'Driver: ' + exchanges[i].user + '\nAgent: ' + exchanges[i].assistant + '\n\n';
    }

    const response = await openai.chat.completions.create({
      model: CONFIG.EXTRACTION_MODEL,
      messages: [
        { role: 'system', content: EXTRACTION_PROMPT },
        { role: 'user', content: text },
      ],
      response_format: { type: 'json_object' },
    });
    const result = JSON.parse(response.choices[0].message.content);
    console.log('[EXTRACT] meaningful=' + result.is_meaningful + ' category=' + result.category + ' severity=' + result.severity);
    
    // Broadcast extraction result
    broadcast('extract', {
      meaningful: result.is_meaningful,
      category: result.category,
      severity: result.severity,
      driver_id: result.driver_id,
      trip_id: result.trip_id,
      reason: result.reason
    });
    
    return result;
  } catch (err) {
    console.error('[EXTRACT ERR]', err.message);
    broadcast('error', { message: 'Extraction failed: ' + err.message });
    return null;
  }
}

async function saveToAirtable(extraction, memory) {
  if (!extraction || !extraction.is_meaningful) {
    console.log('[AIRTABLE] Skipped - not meaningful');
    broadcast('airtable_skip', { reason: 'not meaningful' });
    return null;
  }

  try {
    const session = memory.sessions[memory.sessions.length - 1];
    var text = '';
    for (var i = 0; i < session.exchanges.length; i++) {
      text += 'Driver: ' + session.exchanges[i].user + '\nAgent: ' + session.exchanges[i].assistant + '\n\n';
    }

    const record = {
      'Driver ID': extraction.driver_id || memory.driver_id || '',
      'Trip ID': extraction.trip_id || (session.trip_ids && session.trip_ids[0]) || '',
      'Content': extraction.summary || '',
      'Category': extraction.category || '',
      'Severity': (extraction.severity || 'info').toLowerCase(),
      'Department': extraction.department || '',
      'Status': 'open',
      'Timestamp': new Date().toISOString(),
      'Interaction Type': 'phone_call',
      'Source System': '11labs'
    };

    if (extraction.truck_id) record['Truck ID'] = extraction.truck_id;
    if (extraction.trailer_id) record['Trailer ID'] = extraction.trailer_id;
    if (extraction.customer_id) record['Customer ID'] = extraction.customer_id;

    const created = await memoryTable.create(record);
    console.log('[AIRTABLE] Record created: ' + extraction.category + ' / ' + extraction.severity);
    
    // Broadcast memory creation
    broadcast('memory_created', {
      record_id: created.id,
      driver_id: extraction.driver_id || memory.driver_id,
      trip_id: extraction.trip_id,
      category: extraction.category,
      severity: extraction.severity,
      summary: extraction.summary
    });
    
    return true;
  } catch (err) {
    console.error('[AIRTABLE ERR]', err.message);
    broadcast('error', { message: 'Airtable save failed: ' + err.message });
    return null;
  }
}

// ============================================================================
// CALL COMPLETION HANDLING
// ============================================================================
const inactivityTimers = new Map();
const activeCalls = new Map();

async function handleCallCompletion(callerId, reason) {
  console.log('[CALL COMPLETE] ' + callerId + ' - ' + reason);
  
  // Broadcast call ended
  broadcast('call_complete', {
    caller_id: callerId,
    reason: reason
  });

  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
    inactivityTimers.delete(callerId);
  }
  
  activeCalls.delete(callerId);

  const memory = await loadMemory(callerId);
  if (!memory || !memory.sessions || !memory.sessions.length) {
    console.log('[CALL COMPLETE] No memory found');
    return;
  }

  const session = memory.sessions[memory.sessions.length - 1];
  if (!session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) {
    console.log('[CALL COMPLETE] Not enough exchanges (' + (session.exchanges ? session.exchanges.length : 0) + ')');
    return;
  }

  const extraction = await extractMemories(session.exchanges);
  if (extraction && extraction.is_meaningful) {
    await saveToAirtable(extraction, memory);
  }
}

function resetInactivityTimer(callerId) {
  if (inactivityTimers.has(callerId)) clearTimeout(inactivityTimers.get(callerId));
  inactivityTimers.set(callerId, setTimeout(function() { handleCallCompletion(callerId, 'inactivity'); }, CONFIG.INACTIVITY_TIMEOUT_MS));
}

// ============================================================================
// ROUTES
// ============================================================================
app.post('/chat/completions', async function(req, res) {
  const messages = req.body.messages;
  const stream = req.body.stream;
  const start = Date.now();
  const callerId = getCallerId(req, req.body);
  const driverContext = extractDriverContext(req.body);

  try {
    const t0 = Date.now();
    const memory = await loadMemory(callerId);
    const driverId = getDriverId(req.body, memory);
    const tripData = driverId ? await loadTripData(driverId) : null;
    const redisTime = Date.now() - t0;

    var userMsg = '';
    for (var i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        userMsg = messages[i].content || '';
        break;
      }
    }
    
    var tripId = detectTripId(messages);
    if (!tripId && memory && memory.sessions && memory.sessions.length > 0) {
      const lastSession = memory.sessions[memory.sessions.length - 1];
      if (lastSession.trip_ids && lastSession.trip_ids.length > 0) {
        tripId = lastSession.trip_ids[lastSession.trip_ids.length - 1];
      }
    }

    console.log('[REQ] ' + userMsg.substring(0, 40) + ' ' + (driverId ? '✓' + driverId : '') + ' [redis:' + redisTime + 'ms]');
    
    // Broadcast request
    broadcast('request', {
      caller_id: callerId,
      driver_id: driverId,
      message: userMsg.substring(0, 100),
      redis_ms: redisTime
    });
    
    // Track active call
    activeCalls.set(callerId, { driver_id: driverId, started: Date.now() });

    const shouldSearchVector = needsVectorSearch(userMsg);
    const vectorResults = shouldSearchVector && driverId ? await searchVectorStore(userMsg, driverId) : null;

    const context = buildContext(memory, vectorResults, tripData, driverContext);
    const gptMessages = messages.slice();
    var sysIdx = -1;
    for (var i = 0; i < gptMessages.length; i++) {
      if (gptMessages[i].role === 'system') {
        sysIdx = i;
        break;
      }
    }
    if (sysIdx >= 0) {
      gptMessages[sysIdx].content += '\n\n' + context;
    } else if (context) {
      gptMessages.unshift({ role: 'system', content: context });
    }

    resetInactivityTimer(callerId);
    const t2 = Date.now();

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders();

      const response = await openai.chat.completions.create({ model: CONFIG.CHAT_MODEL, messages: gptMessages, stream: true });
      var fullResp = '';
      var firstChunk = true;

      for await (const chunk of response) {
        if (firstChunk) {
          console.log('[LLM FIRST] ' + (Date.now() - t2) + 'ms');
          firstChunk = false;
        }
        const content = chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content ? chunk.choices[0].delta.content : '';
        fullResp += content;
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: content } }] }) + '\n\n');
      }

      res.write('data: [DONE]\n\n');
      res.end();
      
      const totalTime = Date.now() - start;
      storeMemory(callerId, userMsg, fullResp, driverId, tripId, memory);
      
      // Broadcast response
      broadcast('response', {
        caller_id: callerId,
        driver_id: driverId,
        latency_ms: totalTime
      });
      
      if (isUserEnding(userMsg)) setTimeout(function() { handleCallCompletion(callerId, 'user_ended'); }, CONFIG.COMPLETION_DELAY_MS);
      console.log('[DONE] ' + totalTime + 'ms');
    } else {
      const response = await openai.chat.completions.create({ model: CONFIG.CHAT_MODEL, messages: gptMessages });
      console.log('[LLM] ' + (Date.now() - t2) + 'ms');
      const assistantMsg = response.choices[0].message.content;
      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);
      
      const totalTime = Date.now() - start;
      
      // Broadcast response
      broadcast('response', {
        caller_id: callerId,
        driver_id: driverId,
        latency_ms: totalTime
      });
      
      if (isUserEnding(userMsg)) setTimeout(function() { handleCallCompletion(callerId, 'user_ended'); }, CONFIG.COMPLETION_DELAY_MS);
      console.log('[DONE] ' + totalTime + 'ms');
      res.json({ id: response.id, object: response.object, created: response.created, model: CONFIG.CHAT_MODEL, choices: response.choices, usage: response.usage });
    }
  } catch (err) {
    console.error('[CHAT ERR]', err.message);
    broadcast('error', { caller_id: callerId, message: err.message });
    res.status(500).json({ error: err.message });
  }
});

app.post('/call/end', async function(req, res) {
  await handleCallCompletion(getCallerId(req, req.body), 'webhook');
  res.json({ success: true });
});

app.get('/health', async function(req, res) {
  var r1 = '?';
  var r2 = '?';
  try { await redis.ping(); r1 = 'ok'; } catch (e) { r1 = 'err'; }
  try { if (redisTripData) { await redisTripData.ping(); r2 = 'ok'; } else { r2 = 'n/a'; } } catch (e) { r2 = 'err'; }
  res.json({ 
    status: 'healthy', 
    version: VERSION, 
    redis: { memory: r1, trip: r2 },
    websocket_clients: frontendClients.size,
    active_calls: activeCalls.size
  });
});

app.get('/', function(req, res) {
  res.json({ service: 'AGY Voice Bridge', version: VERSION, websocket: '/stream' });
});

app.get('/debug/memory/:id', async function(req, res) {
  const mem = await loadMemory(req.params.id);
  res.json(mem || { error: 'none' });
});

app.get('/debug/trip/:id', async function(req, res) {
  const trip = await loadTripData(req.params.id);
  res.json(trip || { error: 'none' });
});

app.get('/debug/active', function(req, res) {
  const calls = [];
  activeCalls.forEach(function(v, k) {
    calls.push({ caller_id: k, driver_id: v.driver_id, duration_ms: Date.now() - v.started });
  });
  res.json({ active_calls: calls, websocket_clients: frontendClients.size });
});

// ============================================================================
// START SERVER
// ============================================================================
const PORT = process.env.PORT || 8080;
server.listen(PORT, function() {
  console.log(VERSION_NAME + ' running on ' + PORT);
  console.log('WebSocket endpoint: ws://localhost:' + PORT + '/stream');
});

module.exports = app;

'use strict';

const express = require('express');
const cors = require('cors');
const http = require('http');
const pinoHttp = require('pino-http');
const { VERSION_NAME, ENV } = require('./src/config');
const { chatRoutes, healthRoutes, docsRoutes } = require('./src/routes');
const { initWebSocket, logger } = require('./src/services');
const { errorHandler, notFoundHandler, apiKeyAuth } = require('./src/middleware');

const app = express();

// Create HTTP server
const server = http.createServer(app);

// Initialize WebSocket
initWebSocket(server);

// Request logging (skip health checks to reduce noise)
app.use(
  pinoHttp({
    logger: logger,
    autoLogging: {
      ignore: function (req) {
        return req.url === '/health' || req.url === '/';
      },
    },
  })
);

// Middleware
app.use(cors());
app.use(express.json());

// API Key authentication (skipped if API_KEY not set)
app.use(apiKeyAuth);

// Routes
app.use(chatRoutes);
app.use(healthRoutes);
app.use(docsRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server
const PORT = ENV.PORT;
server.listen(PORT, function () {
  logger.info({ port: PORT, version: VERSION_NAME }, 'Server started');
  logger.info({ endpoint: 'ws://localhost:' + PORT + '/stream' }, 'WebSocket ready');
});

module.exports = app;
