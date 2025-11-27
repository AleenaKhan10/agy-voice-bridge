const express = require("express");
const OpenAI = require("openai");
const { createClient } = require("redis");
const { WebSocketServer } = require('ws');
const http = require('http');
const axios = require('axios');

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', '*');
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/stream' });

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const VECTOR_STORE_ID = process.env.VECTOR_STORE_ID || "vs_69235e12dfa88191a1e385f110cd102d";

const REDIS_URL = process.env.REDIS_URL;
const redis = createClient({ url: REDIS_URL });
const MEMORY_TTL = 7 * 24 * 60 * 60;
const SESSION_GAP_MS = 10 * 60 * 1000;
const INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;

const AIRTABLE_API_KEY = process.env.AIRTABLE_API_KEY;
const AIRTABLE_BASE_ID = process.env.AIRTABLE_BASE_ID || "app7EhEYyXiYWhwcD";
const AIRTABLE_TABLE = process.env.AIRTABLE_TABLE || "tbl8RVSXN1cbW6QJB";

redis.on("error", (err) => console.error("[REDIS ERR]", err.message));
redis.connect().then(() => console.log("[REDIS] Connected"));

const TEST_DRIVER_ID = "123Andy";
const frontendClients = new Map();
const pendingCompletions = new Map();
const inactivityTimers = new Map();
const COMPLETION_DELAY_MS = 5000;

const ENDING_PATTERNS = [
  /\b(goodbye|bye|bye-bye|take care)\b/i,
  /\b(thank you|thanks)\b/i,
  /\b(have a good|have a nice|have a great)\s+(day|one|night)\b/i,
  /\b(that's all|that's it|nothing else|all set|we're good|im good|i'm good)\b/i,
  /\b(talk to you later|talk soon|catch you later)\b/i,
  /\b(appreciate it|appreciate your help)\b/i,
  /\b(record that|note that|log that|got it recorded|make a note)\b/i,
  /\b(that's everything|nothing more|all done|we're done)\b/i,
  /\b(perfect|sounds good|great|okay then)\s*[.!]?\s*$/i
];

const AGENT_ENDING_PATTERNS = [
  /\b(goodbye|bye|take care)\b/i,
  /\b(have a (good|great|nice|safe))\b/i,
  /\b(stay safe|safe travels|drive safe)\b/i,
  /\b(noted|recorded|logged|got it|will do)\b/i,
  /\b(anything else|need anything)\b/i
];

function detectCallEnding(userMessage, assistantMessage) {
  const userEnding = ENDING_PATTERNS.some(p => p.test(userMessage));
  const agentEnding = AGENT_ENDING_PATTERNS.some(p => p.test(assistantMessage));
  if (userEnding && agentEnding) return { ending: true, confidence: 'high' };
  if (userEnding) return { ending: true, confidence: 'medium' };
  if (agentEnding && assistantMessage.includes('?') === false) return { ending: true, confidence: 'low' };
  return { ending: false, confidence: 'none' };
}

function detectDriverIdFromText(text) {
  if (!text) return null;
  const match = text.match(/\b(\d{3,4}[A-Z][a-z]+)\b/);
  return match ? match[1] : null;
}

function detectTripIdFromText(text) {
  if (!text) return null;
  const trMatch = text.match(/\b(TR-\d{7,10}(?:-\d{2})?)\b/i);
  if (trMatch) return trMatch[1].toUpperCase();
  const shMatch = text.match(/\b(SH-\d{7,10})\b/i);
  if (shMatch) return shMatch[1].toUpperCase();
  const tripNumMatch = text.match(/trip\s*(?:#|number|id|num)?\s*[:\-]?\s*(\d{5,10})/i);
  if (tripNumMatch) return `TR-${tripNumMatch[1]}`;
  const shipNumMatch = text.match(/shipment\s*(?:#|number|id|num)?\s*[:\-]?\s*(\d{5,10})/i);
  if (shipNumMatch) return `SH-${shipNumMatch[1]}`;
  const bareMatch = text.match(/\b(\d{6})\b/);
  if (bareMatch && /trip|delivery|load|shipment/i.test(text)) return `TR-${bareMatch[1]}`;
  return null;
}

// ============================================================================
// IMPROVED EXTRACTION PROMPT (v5.7) - Based on ChatGPT analysis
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
}

SEVERITY GUIDE:
- critical: accident, injury, load refused, major breakdown, reefer failure with temp breach
- high: significant delay (2+ hrs), safety concern, equipment down, HOS violation risk
- medium: moderate delay (30min-2hr), minor equipment issue, schedule change, detention
- low: minor update, small delay (<30min), routine change, waiting
- info: status update, no problems, arrived on time

IMPORTANT: 
- Use exact field values shown above (lowercase severity, exact category names)
- If KNOWN DRIVER ID is provided at top, use that exact value for driver_id
- Trip IDs start with TR- or SH-

CALL SESSION:
`;

// ============================================================================
// SESSION-BASED MEMORY MANAGEMENT
// ============================================================================

async function getMemory(callerId) {
  try {
    const data = await redis.get(`memory:${callerId}`);
    if (data) {
      const memory = JSON.parse(data);
      const sessionCount = memory.sessions?.length || 0;
      const totalExchanges = memory.sessions?.reduce((sum, s) => sum + (s.exchanges?.length || 0), 0) || 0;
      console.log("[MEMORY] Found", sessionCount, "sessions,", totalExchanges, "total exchanges", memory.driver_id ? `(driver: ${memory.driver_id})` : "");
      return memory;
    }
  } catch (err) {
    console.error("[MEMORY ERR]", err.message);
  }
  return null;
}

function getCurrentSession(memory) {
  if (!memory?.sessions?.length) return null;
  const lastSession = memory.sessions[memory.sessions.length - 1];
  
  if (lastSession.exchanges?.length > 0) {
    const lastExchange = lastSession.exchanges[lastSession.exchanges.length - 1];
    const lastTime = new Date(lastExchange.timestamp).getTime();
    const now = Date.now();
    
    if (now - lastTime < SESSION_GAP_MS) {
      return lastSession;
    }
  }
  
  return null;
}

async function storeMemory(callerId, userMessage, assistantMessage, detectedDriverId = null, detectedTripId = null) {
  try {
    const key = `memory:${callerId}`;
    const existing = await redis.get(key);
    let memory = existing ? JSON.parse(existing) : { driver_id: null, sessions: [] };
    
    if (memory.conversations && !memory.sessions) {
      console.log("[MEMORY] Migrating old format to sessions");
      memory.sessions = [{
        id: "migrated_" + Date.now(),
        started_at: memory.conversations[0]?.timestamp || new Date().toISOString(),
        ended_at: null,
        trip_id: memory.trip_id || null,
        exchanges: memory.conversations
      }];
      delete memory.conversations;
    }
    if (!memory.sessions) memory.sessions = [];
    
    if (detectedDriverId && !memory.driver_id) {
      memory.driver_id = detectedDriverId;
      console.log("[MEMORY] Stored driver_id:", detectedDriverId);
    }
    
    const now = new Date();
    const timestamp = now.toISOString();
    
    let currentSession = getCurrentSession(memory);
    
    if (!currentSession) {
      currentSession = {
        id: `session_${Date.now()}`,
        started_at: timestamp,
        ended_at: null,
        trip_id: detectedTripId || null,
        exchanges: []
      };
      memory.sessions.push(currentSession);
      console.log("[MEMORY] New session started:", currentSession.id);
    }
    
    if (detectedTripId) {
      currentSession.trip_id = detectedTripId;
    }
    
    currentSession.exchanges.push({
      timestamp,
      user: userMessage,
      assistant: assistantMessage
    });
    
    const cutoff = Date.now() - MEMORY_TTL * 1000;
    memory.sessions = memory.sessions.filter(s => {
      const sessionTime = new Date(s.started_at).getTime();
      return sessionTime > cutoff;
    });
    
    await redis.setEx(key, MEMORY_TTL, JSON.stringify(memory));
    
  } catch (err) {
    console.error("[MEMORY ERR]", err.message);
  }
}

function buildMemoryMessage(memory) {
  if (!memory?.sessions?.length) return null;
  
  let content = `\n\n[CALLER HISTORY]\n`;
  
  if (memory.driver_id) {
    content += `Known Driver ID: ${memory.driver_id}\n`;
  }
  
  const currentSession = memory.sessions[memory.sessions.length - 1];
  if (currentSession?.trip_id) {
    content += `Current Trip: ${currentSession.trip_id}\n`;
  }
  
  content += `\n`;
  
  const recentSessions = memory.sessions.slice(-3);
  
  for (const session of recentSessions) {
    const sessionDate = new Date(session.started_at).toLocaleDateString();
    const sessionTime = new Date(session.started_at).toLocaleTimeString();
    content += `--- Call on ${sessionDate} at ${sessionTime} ---\n`;
    
    if (session.trip_id) {
      content += `Trip: ${session.trip_id}\n`;
    }
    
    const recentExchanges = session.exchanges.slice(-5);
    for (const ex of recentExchanges) {
      content += `Caller: "${ex.user}"\nYou: "${ex.assistant}"\n\n`;
    }
  }
  
  return content;
}

// ============================================================================
// EXTRACTION
// ============================================================================

async function extractMemoryWithAI(session, knownDriverId = null) {
  if (!session?.exchanges?.length) return null;
  
  let conversationText = "";
  
  if (knownDriverId || session.trip_id) {
    conversationText = "KNOWN INFORMATION:\n";
    if (knownDriverId) conversationText += `Driver ID: ${knownDriverId}\n`;
    if (session.trip_id) conversationText += `Trip ID: ${session.trip_id}\n`;
    conversationText += "\n";
  }
  
  for (const ex of session.exchanges) {
    conversationText += `CALLER: ${ex.user}\nAGENT: ${ex.assistant}\n\n`;
  }
  
  console.log("[EXTRACT] Analyzing session with", session.exchanges.length, "exchanges");
  
  try {
    const response = await client.chat.completions.create({
      model: "gpt-5.1",
      messages: [
        { role: "system", content: EXTRACTION_PROMPT },
        { role: "user", content: conversationText }
      ],
      response_format: { type: "json_object" },
      temperature: 0.3
    });
    
    let result = JSON.parse(response.choices[0].message.content);
    
    if (knownDriverId && !result.driver_id) result.driver_id = knownDriverId;
    if (session.trip_id && !result.trip_id) result.trip_id = session.trip_id;
    
    console.log("[EXTRACT] Result:", result.is_meaningful ? "MEANINGFUL" : "not meaningful", "-", result.reason);
    return result;
  } catch (err) {
    console.error("[EXTRACT ERR]", err.message);
    return null;
  }
}

async function createAirtableRecord(extraction, callerId, sessionId) {
  if (!AIRTABLE_API_KEY) {
    console.error("[AIRTABLE] No API key configured");
    return null;
  }
  
  try {
    const fields = {
      "Content": extraction.summary,
      "Timestamp": new Date().toISOString(),
      "Status": "open",
      "Interaction Type": "phone_call",
      "Source System": "11labs"
    };
    
    if (extraction.driver_id) fields["Driver ID"] = extraction.driver_id;
    if (extraction.truck_id) fields["Truck ID"] = extraction.truck_id;
    if (extraction.trailer_id) fields["Trailer ID"] = extraction.trailer_id;
    if (extraction.trip_id) fields["Trip ID"] = extraction.trip_id;
    if (extraction.customer_id) fields["Customer ID"] = extraction.customer_id;
    if (extraction.department) fields["Department"] = extraction.department;
    if (extraction.category) fields["Category"] = extraction.category;
    if (extraction.severity) fields["Severity"] = extraction.severity.toLowerCase();
    
    const response = await axios.post(
      `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${AIRTABLE_TABLE}`,
      { fields },
      {
        headers: {
          'Authorization': `Bearer ${AIRTABLE_API_KEY}`,
          'Content-Type': 'application/json'
        }
      }
    );
    
    console.log("[AIRTABLE] Created record:", response.data.id, extraction.trip_id ? `(Trip: ${extraction.trip_id})` : "");
    
    broadcastToFrontend({
      type: 'memory_created',
      caller_id: callerId,
      session_id: sessionId,
      record_id: response.data.id,
      driver_id: extraction.driver_id,
      trip_id: extraction.trip_id,
      summary: extraction.summary,
      timestamp: new Date().toISOString()
    });
    
    return response.data;
  } catch (err) {
    console.error("[AIRTABLE ERR]", err.response?.data || err.message);
    return null;
  }
}

async function handleCallCompletion(callerId, reason = 'ending_detected') {
  console.log("[CALL COMPLETE]", callerId, `(${reason})`);
  
  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
    inactivityTimers.delete(callerId);
  }
  
  const memory = await getMemory(callerId);
  
  if (!memory?.sessions?.length) {
    console.log("[CALL COMPLETE] No sessions found");
    return;
  }
  
  const currentSession = memory.sessions[memory.sessions.length - 1];
  
  if (!currentSession?.exchanges?.length) {
    console.log("[CALL COMPLETE] No exchanges in current session");
    return;
  }
  
  if (currentSession.exchanges.length < 2) {
    console.log("[CALL COMPLETE] Session too short, skipping");
    return;
  }
  
  if (currentSession.ended_at) {
    console.log("[CALL COMPLETE] Session already extracted");
    return;
  }
  
  currentSession.ended_at = new Date().toISOString();
  await redis.setEx(`memory:${callerId}`, MEMORY_TTL, JSON.stringify(memory));
  
  console.log("[CALL COMPLETE] Session:", currentSession.id, "with", currentSession.exchanges.length, "exchanges");
  
  broadcastToFrontend({
    type: 'call_ended',
    caller_id: callerId,
    session_id: currentSession.id,
    exchanges: currentSession.exchanges.length,
    driver_id: memory.driver_id,
    trip_id: currentSession.trip_id,
    reason: reason,
    timestamp: new Date().toISOString()
  });
  
  const extraction = await extractMemoryWithAI(currentSession, memory.driver_id);
  
  if (!extraction) return;
  
  if (extraction.is_meaningful) {
    console.log("[CALL COMPLETE] Creating memory record");
    await createAirtableRecord(extraction, callerId, currentSession.id);
  } else {
    console.log("[CALL COMPLETE] Not meaningful:", extraction.reason);
    broadcastToFrontend({
      type: 'memory_skipped',
      caller_id: callerId,
      session_id: currentSession.id,
      reason: extraction.reason,
      timestamp: new Date().toISOString()
    });
  }
  
  pendingCompletions.delete(callerId);
}

function scheduleCallCompletion(callerId, reason = 'ending_detected') {
  if (pendingCompletions.has(callerId)) clearTimeout(pendingCompletions.get(callerId));
  const timeout = setTimeout(() => handleCallCompletion(callerId, reason), COMPLETION_DELAY_MS);
  pendingCompletions.set(callerId, timeout);
}

function cancelCallCompletion(callerId) {
  if (pendingCompletions.has(callerId)) {
    clearTimeout(pendingCompletions.get(callerId));
    pendingCompletions.delete(callerId);
  }
}

function resetInactivityTimer(callerId) {
  if (inactivityTimers.has(callerId)) {
    clearTimeout(inactivityTimers.get(callerId));
  }
  const timer = setTimeout(() => {
    console.log("[INACTIVITY] 2 min timeout for", callerId);
    scheduleCallCompletion(callerId, 'inactivity_timeout');
  }, INACTIVITY_TIMEOUT_MS);
  inactivityTimers.set(callerId, timer);
}

// ============================================================================
// WEBSOCKET & FRONTEND
// ============================================================================

wss.on('connection', (ws) => {
  const clientId = Date.now();
  console.log('[FRONTEND] Connected:', clientId);
  frontendClients.set(clientId, ws);
  
  ws.on('close', () => {
    console.log('[FRONTEND] Disconnected:', clientId);
    frontendClients.delete(clientId);
  });
  
  ws.send(JSON.stringify({
    type: 'connected',
    message: 'AGY Bridge v5.7 - Enhanced Extraction',
    timestamp: new Date().toISOString()
  }));
});

function broadcastToFrontend(data) {
  const message = JSON.stringify(data);
  frontendClients.forEach((client, id) => {
    if (client.readyState === 1) client.send(message);
    else frontendClients.delete(id);
  });
}

// ============================================================================
// VECTOR SEARCH
// ============================================================================

function detectEntities(messages) {
  const recentText = messages?.slice(-5).map(m => m.content || "").join(" ") || "";
  const lowerText = recentText.toLowerCase();
  
  const entities = { driver_id: null, truck_id: null, trailer_id: null, trip_id: null, department: null };
  
  const driverMatch = recentText.match(/\b(\d{3,4}[A-Z][a-z]+)\b/);
  if (driverMatch) entities.driver_id = driverMatch[1];
  
  const truckMatch = recentText.match(/truck\s*(?:number|#|id)?\s*[-:]?\s*(\d{5,6})\b/i);
  if (truckMatch) entities.truck_id = truckMatch[1];
  
  const trailerMatch = recentText.match(/(?:trailer|TRL)[-\s]?(\d{3,5})/i);
  if (trailerMatch) entities.trailer_id = `TRL-${trailerMatch[1]}`;
  
  entities.trip_id = detectTripIdFromText(recentText);
  
  if (lowerText.includes('safety') || lowerText.includes('accident')) entities.department = 'safety';
  else if (lowerText.includes('maintenance') || lowerText.includes('repair')) entities.department = 'maintenance';
  else if (lowerText.includes('dispatch') || lowerText.includes('delivery')) entities.department = 'dispatch';
  
  return entities;
}

function buildAttributeFilter(entities) {
  const filters = [];
  if (entities.driver_id) filters.push({ type: "eq", key: "driver_id", value: entities.driver_id });
  if (entities.truck_id) filters.push({ type: "eq", key: "truck_id", value: entities.truck_id });
  if (entities.trailer_id) filters.push({ type: "eq", key: "trailer_id", value: entities.trailer_id });
  if (entities.trip_id) filters.push({ type: "eq", key: "trip_id", value: entities.trip_id });
  
  if (filters.length === 0) return null;
  if (filters.length === 1) return filters[0];
  return { type: "and", filters };
}

async function searchVectorStore(callerId, driverId, messages, tripId = null) {
  const searchKey = `vectorsearch:${callerId}`;
  if (await redis.get(searchKey)) return null;
  await redis.setEx(searchKey, 30, "in_progress");
  
  const entities = detectEntities(messages);
  if (!entities.driver_id && driverId) entities.driver_id = driverId;
  if (!entities.trip_id && tripId) entities.trip_id = tripId;
  
  const userMessages = messages?.filter(m => m.role === "user") || [];
  const query = userMessages.slice(-2).map(m => m.content).join(" ");
  const attributeFilter = buildAttributeFilter(entities);
  
  console.log("[BACKGROUND SEARCH] driver:", entities.driver_id || driverId, "trip:", entities.trip_id || tripId || "none");
  
  try {
    const body = { query, max_num_results: 10 };
    if (attributeFilter) body.filters = attributeFilter;
    
    const response = await axios.post(
      `https://api.openai.com/v1/vector_stores/${VECTOR_STORE_ID}/search`,
      body,
      {
        headers: {
          'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
          'OpenAI-Beta': 'assistants=v2'
        }
      }
    );
    
    const results = response.data;
    
    if (results.data?.length > 0) {
      let contextText = "";
      for (const result of results.data) {
        const attrs = result.attributes || {};
        contextText += `\n--- ${result.filename} (${(result.score*100).toFixed(0)}%) ---\n`;
        if (attrs.driver_id) contextText += `Driver: ${attrs.driver_id} | `;
        if (attrs.truck_id) contextText += `Truck: ${attrs.truck_id} | `;
        if (attrs.trip_id) contextText += `Trip: ${attrs.trip_id}`;
        contextText += `\n`;
        if (result.content?.[0]?.text) contextText += result.content[0].text + "\n";
      }
      await redis.setEx(`vectorcontext:${callerId}`, 600, contextText);
      console.log("[VECTOR CONTEXT READY]", contextText.length, "chars,", results.data.length, "results");
    }
    
    await redis.del(searchKey);
  } catch (err) {
    console.error("[SEARCH ERR]", err.response?.data || err.message);
    await redis.del(searchKey);
  }
}

async function getVectorContext(callerId) {
  const ctx = await redis.get(`vectorcontext:${callerId}`);
  return ctx ? `\n\n[DATABASE RECORDS]\n${ctx}\n[END RECORDS]\n` : "";
}

function getCallerId(req, body) {
  if (body.extra_body?.caller_id) return body.extra_body.caller_id;
  if (body.extra_body?.phone_number) return `phone:${body.extra_body.phone_number}`;
  return `ip:${req.ip || req.headers["x-forwarded-for"] || "unknown"}`;
}

function detectDriverId(messages) {
  for (const msg of messages?.slice(-3) || []) {
    if (msg.role === "user") {
      const match = msg.content?.match(/\b(\d{3,4}[A-Za-z]+)\b/);
      if (match) return match[1];
    }
  }
  return TEST_DRIVER_ID;
}

// ============================================================================
// ROUTES
// ============================================================================

app.get("/", (req, res) => res.send("AGY Bridge v5.7 - Enhanced Extraction"));

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    version: "5.7.0",
    features: ["session_memory", "enhanced_extraction", "inactivity_timeout", "extended_triggers", "severity_guide"],
    vector_store: VECTOR_STORE_ID,
    airtable_configured: !!AIRTABLE_API_KEY,
    session_gap_minutes: SESSION_GAP_MS / 60000,
    inactivity_timeout_minutes: INACTIVITY_TIMEOUT_MS / 60000,
    memory_ttl_days: MEMORY_TTL / 86400,
    frontendClients: frontendClients.size,
    pendingCompletions: pendingCompletions.size,
    activeInactivityTimers: inactivityTimers.size,
    timestamp: new Date().toISOString()
  });
});

app.post("/debug/search", async (req, res) => {
  const { query, driver_id, trip_id } = req.body;
  try {
    const body = { query: query || "records", max_num_results: 10 };
    const filters = [];
    if (driver_id) filters.push({ type: "eq", key: "driver_id", value: driver_id });
    if (trip_id) filters.push({ type: "eq", key: "trip_id", value: trip_id });
    if (filters.length === 1) body.filters = filters[0];
    else if (filters.length > 1) body.filters = { type: "and", filters };
    
    const response = await axios.post(
      `https://api.openai.com/v1/vector_stores/${VECTOR_STORE_ID}/search`,
      body,
      {
        headers: {
          'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
          'OpenAI-Beta': 'assistants=v2'
        }
      }
    );
    
    res.json({ results_count: response.data.data?.length || 0, results: response.data.data });
  } catch (err) {
    res.status(500).json({ error: err.response?.data || err.message });
  }
});

app.post("/debug/extract", async (req, res) => {
  const { caller_id } = req.body;
  if (!caller_id) return res.status(400).json({ error: "caller_id required" });
  try {
    await handleCallCompletion(caller_id, 'manual');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/debug/memory", async (req, res) => {
  const { caller_id } = req.body;
  if (!caller_id) return res.status(400).json({ error: "caller_id required" });
  try {
    const memory = await getMemory(caller_id);
    res.json({ 
      caller_id, 
      driver_id: memory?.driver_id,
      session_count: memory?.sessions?.length || 0,
      sessions: memory?.sessions?.map(s => ({
        id: s.id,
        started_at: s.started_at,
        ended_at: s.ended_at,
        trip_id: s.trip_id,
        exchange_count: s.exchanges?.length || 0
      }))
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================================================
// MAIN CHAT ENDPOINT
// ============================================================================

app.post("/chat/completions", async (req, res) => {
  const { messages, stream } = req.body;
  const start = Date.now();
  const callerId = getCallerId(req, req.body);
  
  cancelCallCompletion(callerId);
  resetInactivityTimer(callerId);
  
  const memory = await getMemory(callerId);
  const memoryContent = buildMemoryMessage(memory);
  
  let knownDriverId = memory?.driver_id || null;
  let knownTripId = null;
  
  if (memory?.sessions?.length) {
    const currentSession = memory.sessions[memory.sessions.length - 1];
    knownTripId = currentSession?.trip_id || null;
  }
  
  const userMessages = messages?.filter(m => m.role === "user") || [];
  if (userMessages.length === 2) {
    const driverId = knownDriverId || detectDriverId(messages);
    console.log("[TRIGGER SEARCH]", driverId, knownTripId ? `trip: ${knownTripId}` : "");
    searchVectorStore(callerId, driverId, messages, knownTripId);
  }
  
  const vectorContext = await getVectorContext(callerId);
  
  let finalMessages = [];
  for (const msg of messages || []) {
    if (msg.role === "system") {
      finalMessages.push({ role: "system", content: msg.content + (memoryContent || "") + vectorContext });
    } else {
      finalMessages.push(msg);
    }
  }
  
  if (!finalMessages.some(m => m.role === "system")) {
    finalMessages.unshift({ role: "system", content: `You are AGY Logistics assistant.${memoryContent || ""}${vectorContext}` });
  }
  
  const userMessage = userMessages[userMessages.length - 1]?.content || "";
  let logInfo = userMessage.substring(0, 40);
  if (vectorContext) logInfo += " ✓CTX";
  if (knownDriverId) logInfo += ` ✓DRV:${knownDriverId}`;
  if (knownTripId) logInfo += ` ✓TRIP:${knownTripId}`;
  console.log("[REQ]", logInfo);
  
  broadcastToFrontend({ type: 'user_message', caller_id: callerId, message: userMessage, driver_id: knownDriverId, trip_id: knownTripId, timestamp: new Date().toISOString() });

  try {
    if (stream) {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.flushHeaders();

      const completion = await client.chat.completions.create({ model: "gpt-5.1", messages: finalMessages, stream: true });

      let fullResponse = "";
      for await (const chunk of completion) {
        res.write("data: " + JSON.stringify(chunk) + "\n\n");
        fullResponse += chunk.choices[0]?.delta?.content || "";
      }
      res.write("data: [DONE]\n\n");
      
      broadcastToFrontend({ type: 'agent_response', caller_id: callerId, message: fullResponse, latency_ms: Date.now() - start, timestamp: new Date().toISOString() });
      
      const detectedDriver = detectDriverIdFromText(userMessage) || detectDriverIdFromText(fullResponse) || knownDriverId;
      const detectedTrip = detectTripIdFromText(userMessage) || detectTripIdFromText(fullResponse) || knownTripId;
      
      await storeMemory(callerId, userMessage, fullResponse, detectedDriver, detectedTrip);
      
      const endingCheck = detectCallEnding(userMessage, fullResponse);
      if (endingCheck.ending) {
        console.log("[ENDING DETECTED]", endingCheck.confidence);
        scheduleCallCompletion(callerId, 'ending_detected');
      }
      
      console.log("[DONE]", Date.now() - start, "ms");
      res.end();
      return;
    }

    const completion = await client.chat.completions.create({ model: "gpt-5.1", messages: finalMessages });
    const assistantMessage = completion.choices[0]?.message?.content || "";
    
    broadcastToFrontend({ type: 'agent_response', caller_id: callerId, message: assistantMessage, latency_ms: Date.now() - start, timestamp: new Date().toISOString() });
    
    const detectedDriver = detectDriverIdFromText(userMessage) || detectDriverIdFromText(assistantMessage) || knownDriverId;
    const detectedTrip = detectTripIdFromText(userMessage) || detectTripIdFromText(assistantMessage) || knownTripId;
    
    await storeMemory(callerId, userMessage, assistantMessage, detectedDriver, detectedTrip);
    
    const endingCheck = detectCallEnding(userMessage, assistantMessage);
    if (endingCheck.ending) {
      console.log("[ENDING DETECTED]", endingCheck.confidence);
      scheduleCallCompletion(callerId, 'ending_detected');
    }
    
    console.log("[DONE]", Date.now() - start, "ms");
    res.json(completion);
  } catch (err) {
    console.error("[ERR]", err.message);
    broadcastToFrontend({ type: 'error', caller_id: callerId, error: err.message, timestamp: new Date().toISOString() });
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 8080;
server.listen(PORT, () => {
  console.log(`AGY Bridge v5.7 on port ${PORT}`);
  console.log(`Session gap: ${SESSION_GAP_MS / 60000} minutes`);
  console.log(`Inactivity timeout: ${INACTIVITY_TIMEOUT_MS / 60000} minutes`);
  console.log(`Memory TTL: ${MEMORY_TTL / 86400} days`);
});
