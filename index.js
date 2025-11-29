const express = require("express");
const cors = require("cors");
const Redis = require("ioredis");
const OpenAI = require("openai");
const Airtable = require("airtable");

const app = express();
app.use(cors());
app.use(express.json());

const VERSION = "5.8.7";
const VERSION_NAME = "AGY Voice Bridge v5.8.7 - Performance Optimized";

const CONFIG = {
  CHAT_MODEL: "gpt-5.1",
  EXTRACTION_MODEL: "gpt-5.1",
  MEMORY_TTL: 604800,
  SESSION_GAP_MS: 600000,
  VECTOR_CACHE_TTL: 600,
  VECTOR_TIMEOUT_MS: 3000,
  COMPLETION_DELAY_MS: 5000,
  INACTIVITY_TIMEOUT_MS: 30000,
  MIN_EXCHANGES_FOR_EXTRACTION: 2
};

const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
redis.on('error', (err) => console.error('[REDIS ERR]', err.message));

let redisTripData = null;
if (process.env.REDIS_TRIP_URL) {
  redisTripData = new Redis(process.env.REDIS_TRIP_URL, { maxRetriesPerRequest: 3, lazyConnect: true });
  redisTripData.on('error', (err) => console.error('[REDIS TRIP ERR]', err.message));
}

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const airtable = new Airtable({ apiKey: process.env.AIRTABLE_API_KEY });
const memoryBase = airtable.base(process.env.AIRTABLE_BASE_ID);
const memoryTable = memoryBase(process.env.AIRTABLE_TABLE);
const ASSISTANT_ID = process.env.AGY_ASSISTANT_ID;

const EXTRACTION_PROMPT = `You are a memory extraction system for AGY Logistics. Extract MEANINGFUL information.
CATEGORIES: 1.TRIP-IMPACTING 2.SAFETY 3.EQUIPMENT 4.LOAD PROBLEMS 5.CUSTOMER IMPACT 6.DRIVER AVAILABILITY 7.ENTITY CHANGES
SEVERITY: critical|high|medium|low|info
OUTPUT JSON: {"is_meaningful":true/false,"summary":"...","category":"...","severity":"...","entities":{"driver_id":null,"trip_id":null},"reason":"..."}`;

function extractDriverContext(body) {
  if (body.driver_id) {
    return { 
      driverId: body.driver_id, 
      driverName: body.driver_name || null,
      callType: body.call_type || "general",
      violations: body.violations || [],
      customRules: body.custom_rules || ""
    };
  }
  if (body.drivers && body.drivers.length > 0) {
    const d = body.drivers[0];
    return {
      driverId: d.driverId,
      driverName: d.driverName,
      phoneNumber: d.phoneNumber,
      callType: body.callType || "general",
      violations: d.violations?.violationDetails || [],
      customRules: d.customRules || ""
    };
  }
  return null;
}

function getCallerId(req, body) {
  const driverContext = extractDriverContext(body);
  if (driverContext?.phoneNumber) return driverContext.phoneNumber.replace(/\D/g, '');
  return body?.caller_id || body?.conversation_id || req.headers["x-conversation-id"] || req.headers["x-caller-id"] || req.ip || "unknown";
}

function getDriverId(body, memory) {
  const driverContext = extractDriverContext(body);
  if (driverContext?.driverId) return driverContext.driverId;
  if (memory?.driver_id) return memory.driver_id;
  return null;
}

function detectTripId(messages) {
  const pattern = /TR-\d{10}-\d{2}/i;
  for (const msg of messages) {
    if (msg.content) {
      const match = msg.content.match(pattern);
      if (match) return match[0].toUpperCase();
    }
  }
  return null;
}

function needsVectorSearch(message) {
  if (!message || message.length < 20) return false;
  const keywords = /\b(violation|accident|incident|history|record|past|previous|check my|look up)\b/i;
  return keywords.test(message);
}

async function loadMemory(callerId) {
  try {
    const data = await redis.get(`memory:${callerId}`);
    if (data) {
      const memory = JSON.parse(data);
      return memory;
    }
    return null;
  } catch (err) {
    console.error("[MEMORY ERR]", err.message);
    return null;
  }
}

async function storeMemory(callerId, userMessage, assistantMessage, driverId, tripId, existingMemory) {
  try {
    const now = Date.now();
    // Use existing memory if passed, avoid re-fetching
    let memory = existingMemory || { caller_id: callerId, driver_id: driverId, sessions: [], created_at: new Date().toISOString() };
    if (driverId) memory.driver_id = driverId;
    
    let currentSession;
    const lastSession = memory.sessions[memory.sessions.length - 1];
    if (!lastSession || (now - lastSession.last_activity) > CONFIG.SESSION_GAP_MS) {
      currentSession = { session_id: `session_${now}`, started_at: new Date().toISOString(), last_activity: now, trip_ids: tripId ? [tripId] : [], exchanges: [] };
      memory.sessions.push(currentSession);
    } else {
      currentSession = lastSession;
      currentSession.last_activity = now;
      if (tripId && !currentSession.trip_ids.includes(tripId)) currentSession.trip_ids.push(tripId);
    }
    currentSession.exchanges.push({ timestamp: new Date().toISOString(), user: userMessage, assistant: assistantMessage });
    memory.updated_at = new Date().toISOString();
    
    // Fire and forget - don't await
    redis.set(`memory:${callerId}`, JSON.stringify(memory), "EX", CONFIG.MEMORY_TTL).catch(err => console.error("[MEMORY STORE ERR]", err.message));
    return memory;
  } catch (err) {
    console.error("[MEMORY STORE ERR]", err.message);
    return null;
  }
}

async function loadTripData(driverId) {
  if (!driverId || !redisTripData) return null;
  try {
    const data = await redisTripData.get(`driver_trip:${driverId}`);
    if (data) {
      return JSON.parse(data);
    }
    return null;
  } catch (err) {
    console.error("[TRIP DATA ERR]", err.message);
    return null;
  }
}

function formatTripContext(t) {
  if (!t) return "";
  
  const origin = t.pickupCity || t.shipperName || "pickup";
  const destination = t.deliveryCity || t.destinationName || "delivery";
  
  let trailerStatus = "OK";
  if (t.trailerCheck === "🔴") trailerStatus = "⚠️ PROBLEM";
  else if (t.trailerCheck === "❓") trailerStatus = "Unknown";
  
  const fuel = t.fuelPercent ? String(t.fuelPercent).replace(/\n/g, '').trim() : "?";
  const miles = t.milesLeft ? String(t.milesLeft).replace(/\n/g, '').trim() : "?";
  
  return `[CURRENT TRIP DATA]
Route: ${origin} → ${destination}
Status: ${t.status || "unknown"}
Location: ${t.location || "unknown"} | Speed: ${t.currentSpeed || 0}mph | Miles Left: ${miles}
Truck: ${t.truckId || "?"} | Fuel: ${fuel}% | Trailer: ${t.trailerCheck ? trailerStatus : "?"}
Dispatcher: ${t.dispatcher || "dispatch"}
ETA: ${t.etaBuffer || t.onTimeStatus || t.aiEta || "unknown"}
Delivery: ${t.deliveryEarliest || "?"} to ${t.deliveryLatest || "?"}
Reefer: Set ${t.tempSetPoint || "?"}°F | Mode: ${t.reeferMode || "?"}
Customer: ${t.customer || "?"}
Loaded Miles: ${t.loadedMiles || "?"}`;
}

function formatViolationContext(driverContext) {
  if (!driverContext?.violations?.length) return "";
  
  let ctx = `\n[CALL PURPOSE: ${driverContext.callType?.toUpperCase() || 'VIOLATION CALL'}]\n`;
  ctx += `Driver: ${driverContext.driverName || driverContext.driverId}\n\n`;
  ctx += `ISSUES TO ADDRESS:\n`;
  
  for (const v of driverContext.violations) {
    const icon = v.type === "VIOLATION" ? "🔴" : "🟡";
    ctx += `${icon} ${v.type}: ${v.description}\n`;
  }
  
  if (driverContext.customRules) {
    ctx += `\nSPECIAL INSTRUCTIONS: ${driverContext.customRules}\n`;
  }
  
  return ctx;
}

async function searchVectorStore(query, driverId) {
  if (!ASSISTANT_ID || !query) return null;
  try {
    const cacheKey = `vector_cache:${driverId || ""}:${query.substring(0, 50)}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached);
    
    const thread = await openai.beta.threads.create();
    await openai.beta.threads.messages.create(thread.id, { role: "user", content: `Search driver ${driverId}: ${query}` });
    const run = await openai.beta.threads.runs.create(thread.id, { assistant_id: ASSISTANT_ID });
    
    let runStatus = run;
    const startTime = Date.now();
    while (runStatus.status !== "completed" && runStatus.status !== "failed") {
      if (Date.now() - startTime > CONFIG.VECTOR_TIMEOUT_MS) return null;
      await new Promise(r => setTimeout(r, 300));
      runStatus = await openai.beta.threads.runs.retrieve(thread.id, run.id);
    }
    if (runStatus.status === "failed") return null;
    
    const messages = await openai.beta.threads.messages.list(thread.id);
    const result = messages.data.find(m => m.role === "assistant")?.content?.[0]?.text?.value;
    if (result) redis.set(cacheKey, JSON.stringify(result), "EX", CONFIG.VECTOR_CACHE_TTL).catch(() => {});
    return result;
  } catch (err) {
    console.error("[VECTOR ERR]", err.message);
    return null;
  }
}

function buildContext(memory, vectorResults, tripData, driverContext) {
  let ctx = "";
  if (driverContext?.violations?.length) ctx += formatViolationContext(driverContext);
  if (tripData) ctx += formatTripContext(tripData) + "\n\n";
  if (memory?.sessions?.length > 0) {
    ctx += `[CALLER MEMORY]\nDriver ID: ${memory.driver_id || "Unknown"}\n`;
    for (const s of memory.sessions.slice(-2)) {
      for (const ex of s.exchanges.slice(-3)) {
        ctx += `Driver: ${ex.user.substring(0, 100)}\nYou: ${ex.assistant.substring(0, 100)}\n`;
      }
    }
    ctx += "\n";
  }
  if (vectorResults) ctx += `[KNOWLEDGE BASE]\n${vectorResults}\n\n`;
  ctx += `[RULES] Use route names not trip numbers. Use dispatcher name. Ask "Anything else?" after logging. Only "Drive safe" after driver says bye.\n`;
  return ctx;
}

async function extractMemories(memory) {
  if (!memory?.sessions?.length) return null;
  const session = memory.sessions[memory.sessions.length - 1];
  if (!session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) return null;
  try {
    let text = "";
    for (const ex of session.exchanges) text += `Driver: ${ex.user}\nAgent: ${ex.assistant}\n\n`;
    const response = await openai.chat.completions.create({
      model: CONFIG.EXTRACTION_MODEL,
      messages: [{ role: "system", content: EXTRACTION_PROMPT }, { role: "user", content: text }],
      response_format: { type: "json_object" }
    });
    return JSON.parse(response.choices[0].message.content);
  } catch (err) {
    console.error("[EXTRACT ERR]", err.message);
    return null;
  }
}

async function saveToAirtable(extraction, memory) {
  if (!extraction?.is_meaningful) return null;
  try {
    const session = memory.sessions[memory.sessions.length - 1];
    let text = "";
    for (const ex of session.exchanges) text += `Driver: ${ex.user}\nAgent: ${ex.assistant}\n\n`;
    
    await memoryTable.create({
      "Driver ID": extraction.entities?.driver_id || memory.driver_id || "",
      "Trip ID": extraction.entities?.trip_id || session.trip_ids?.[0] || "",
      "Full Conversation": text.substring(0, 10000),
      "Created": new Date().toISOString()
    });
    console.log("[AIRTABLE] Record created");
  } catch (err) {
    console.error("[AIRTABLE ERR]", err.message);
  }
}

const inactivityTimers = new Map();

async function handleCallCompletion(callerId, reason) {
  console.log(`[CALL COMPLETE] ${callerId} - ${reason}`);
  if (inactivityTimers.has(callerId)) { clearTimeout(inactivityTimers.get(callerId)); inactivityTimers.delete(callerId); }
  const memory = await loadMemory(callerId);
  if (!memory?.sessions?.length) return;
  const extraction = await extractMemories(memory);
  if (extraction?.is_meaningful) await saveToAirtable(extraction, memory);
}

function resetInactivityTimer(callerId) {
  if (inactivityTimers.has(callerId)) clearTimeout(inactivityTimers.get(callerId));
  inactivityTimers.set(callerId, setTimeout(() => handleCallCompletion(callerId, "inactivity"), CONFIG.INACTIVITY_TIMEOUT_MS));
}

const ENDING_PATTERNS = [/\b(goodbye|bye|bye-bye|take care|that'?s all|that'?s it|all set|i'?m done|thanks,? bye|10-4|over and out)\b/i];
function isUserEnding(msg) { return msg && msg.length < 100 && ENDING_PATTERNS.some(p => p.test(msg)); }

app.post("/chat/completions", async (req, res) => {
  const { messages, stream } = req.body;
  const start = Date.now();
  const callerId = getCallerId(req, req.body);
  const driverContext = extractDriverContext(req.body);
  
  try {
    // PARALLEL: Load memory and trip data at same time
    const t0 = Date.now();
    const memoryPromise = loadMemory(callerId);
    const driverIdFromContext = driverContext?.driverId;
    
    // Get memory first to check for driver ID
    const memory = await memoryPromise;
    const driverId = driverIdFromContext || memory?.driver_id;
    
    // Now load trip data (can't do fully parallel without driver ID)
    const tripData = driverId ? await loadTripData(driverId) : null;
    const t1 = Date.now();
    
    const userMsg = messages?.filter(m => m.role === "user").slice(-1)[0]?.content || "";
    const tripId = detectTripId(messages) || memory?.sessions?.slice(-1)[0]?.trip_ids?.slice(-1)[0];
    
    console.log(`[REQ] ${userMsg.substring(0, 40)} ${driverId ? '✓' + driverId : ''} [redis:${t1-t0}ms]`);
    
    // Vector search only if needed (usually not)
    const shouldSearchVector = needsVectorSearch(userMsg);
    const vectorResults = shouldSearchVector && driverId ? await searchVectorStore(userMsg, driverId) : null;
    
    const context = buildContext(memory, vectorResults, tripData, driverContext);
    let gptMessages = [...messages];
    const sysIdx = gptMessages.findIndex(m => m.role === "system");
    if (sysIdx >= 0) gptMessages[sysIdx].content += "\n\n" + context;
    else if (context) gptMessages.unshift({ role: "system", content: context });
    
    resetInactivityTimer(callerId);
    
    const t2 = Date.now();
    
    if (stream) {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.flushHeaders();
      const response = await openai.chat.completions.create({ model: CONFIG.CHAT_MODEL, messages: gptMessages, stream: true });
      let fullResp = "";
      let firstChunk = true;
      for await (const chunk of response) {
        if (firstChunk) {
          console.log(`[LLM FIRST] ${Date.now() - t2}ms`);
          firstChunk = false;
        }
        const content = chunk.choices[0]?.delta?.content || "";
        fullResp += content;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      // Fire and forget - don't block response
      storeMemory(callerId, userMsg, fullResp, driverId, tripId, memory);
      if (isUserEnding(userMsg)) setTimeout(() => handleCallCompletion(callerId, "user_ended"), CONFIG.COMPLETION_DELAY_MS);
      console.log(`[DONE] ${Date.now() - start}ms total`);
    } else {
      const response = await openai.chat.completions.create({ model: CONFIG.CHAT_MODEL, messages: gptMessages });
      console.log(`[LLM] ${Date.now() - t2}ms`);
      const assistantMsg = response.choices[0].message.content;
      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);
      if (isUserEnding(userMsg)) setTimeout(() => handleCallCompletion(callerId, "user_ended"), CONFIG.COMPLETION_DELAY_MS);
      console.log(`[DONE] ${Date.now() - start}ms total`);
      res.json({ ...response, model: CONFIG.CHAT_MODEL });
    }
  } catch (err) {
    console.error("[CHAT ERR]", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post("/call/end", async (req, res) => {
  await handleCallCompletion(getCallerId(req, req.body), "webhook");
  res.json({ success: true });
});

app.get("/health", async (req, res) => {
  let r1 = "?", r2 = "?";
  try { await redis.ping(); r1 = "ok"; } catch { r1 = "err"; }
  try { if (redisTripData) { await redisTripData.ping(); r2 = "ok"; } else r2 = "n/a"; } catch { r2 = "err"; }
  res.json({ status: "healthy", version: VERSION, redis: { memory: r1, trip: r2 } });
});

app.get("/", (req, res) => res.json({ service: "AGY Voice Bridge", version: VERSION }));
app.get("/debug/memory/:id", async (req, res) => res.json(await loadMemory(req.params.id) || { error: "none" }));
app.get("/debug/trip/:id", async (req, res) => res.json(await loadTripData(req.params.id) || { error: "none" }));

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`${VERSION_NAME} running on ${PORT}`));
module.exports = app;
