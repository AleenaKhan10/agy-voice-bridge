'use strict';

const OpenAI = require('openai');
const { ENV, CONFIG } = require('../config');
const { redis } = require('./redis.service');
const { logger } = require('./logger.service');

const openai = new OpenAI({ apiKey: ENV.OPENAI_API_KEY });

/**
 * Enhanced extraction prompt for v5.9.0
 */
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

/**
 * Personal memory extraction prompt - extracts facts and contextual memories
 */
const PERSONAL_MEMORY_PROMPT = `You are extracting PERSONAL information from a driver call for AGY Logistics.
Focus on information that helps build rapport and personalize future conversations.

**IMPORTANT: "Personal" includes BOTH personal life AND work preferences!**

Extract TWO types of information:

## 1. STRUCTURED FACTS
You MUST use ONLY these exact fact keys (snake_case):

FAMILY FACTS (category: "family"):
- spouse_name - Wife/husband name
- child_1_name, child_2_name, child_3_name - Children names
- child_1_age, child_2_age, child_3_age - Children ages
- parent_mom_name, parent_dad_name - Parent names
- sibling_name - Brother/sister name

PET FACTS (category: "pet"):
- pet_dog_name - Dog's name
- pet_cat_name - Cat's name

PERSONAL FACTS (category: "personal"):
- home_city - City they live in
- home_state - State they live in
- birthday_date - Birthday (format: "Month Day")
- anniversary_date - Wedding anniversary (format: "Month Day")
- years_married - How many years married

WORK PREFERENCE FACTS (category: "preference") - **THESE COUNT AS PERSONAL INFO!**:
- diet_type - vegetarian, vegan, halal, etc.
- favorite_route - Preferred driving route
- favorite_rest_stop - Preferred truck stop (Love's, Pilot, TA, etc.)
- driving_time_preference - "night" or "day"

## 2. CONTEXTUAL MEMORIES
Extract meaningful events/situations:
- Health: driver or family health issues
- Life events: birthdays, anniversaries, celebrations
- Family updates: kid's activities, spouse news
- Personal challenges: stress, fatigue, homesickness
- Positive moments: achievements, good news

=== CRITICAL EXTRACTION RULES ===

**RULE 1: ONLY extract family relationships when EXPLICITLY stated with relationship words:**
- "my wife [Name]" → spouse_name = [Name]
- "my husband [Name]" → spouse_name = [Name]
- "my daughter [Name]" → child_1_name = [Name]
- "my son [Name]" → child_1_name = [Name]
- "my brother [Name]" → sibling_name = [Name]
- "my sister [Name]" → sibling_name = [Name]
- "my cat [Name]" → pet_cat_name = [Name]
- "my dog [Name]" → pet_dog_name = [Name]

**RULE 2: NEVER infer relationships from names alone!**
- If someone says "Sara is doing well" WITHOUT saying "my daughter Sara" → DO NOT extract
- If someone says "Fatima is proud" WITHOUT saying "my wife Fatima" → DO NOT extract
- Names mentioned without explicit relationship words = DO NOT EXTRACT

**RULE 3: Examples of what TO extract:**
- "my wife Fatima keeps asking" → spouse_name = Fatima ✓
- "my daughter Sara has a play" → child_1_name = Sara ✓
- "my cat Milo" → pet_cat_name = Milo ✓
- "my brother Ahmed is visiting" → sibling_name = Ahmed ✓

**RULE 4: Examples of what NOT to extract:**
- "Sara is on cloud nine" (no "my daughter") → DO NOT EXTRACT ✗
- "Fatima is proud too" (no "my wife") → DO NOT EXTRACT ✗
- "Ahmed's visit" (no "my brother") → DO NOT EXTRACT ✗

**RULE 5: When in doubt, DO NOT EXTRACT the relationship fact.**
Only extract memories/events about the person, not the relationship.

Respond in JSON:
{
  "has_personal_info": true/false,
  "facts": [
    {"category": "family", "key": "spouse_name", "value": "Sarah", "source": "my wife Sarah"},
    {"category": "preference", "key": "favorite_rest_stop", "value": "Love's", "source": "Love's is my favorite"}
  ],
  "memories": [
    {"category": "health", "summary": "...", "importance": "high", "expires_in_days": null}
  ]
}

**Set has_personal_info: true if ANY fact or memory is extracted (including preferences)**`;

/**
 * Search vector store using OpenAI Assistants API
 * @param {string} query - Search query
 * @param {string} driverId - Driver ID
 * @returns {Promise<string|null>}
 */
async function searchVectorStore(query, driverId) {
  if (!ENV.AGY_ASSISTANT_ID || !query) return null;

  try {
    const cacheKey = 'vector_cache:' + (driverId || '') + ':' + query.substring(0, 50);
    const cached = await redis.get(cacheKey);
    if (cached) {
      logger.debug({ driverId: driverId }, 'Vector cache hit');
      return JSON.parse(cached);
    }

    const thread = await openai.beta.threads.create();
    await openai.beta.threads.messages.create(thread.id, {
      role: 'user',
      content: 'Search driver ' + driverId + ': ' + query,
    });
    const run = await openai.beta.threads.runs.create(thread.id, {
      assistant_id: ENV.AGY_ASSISTANT_ID,
    });

    let runStatus = run;
    const startTime = Date.now();

    while (runStatus.status !== 'completed' && runStatus.status !== 'failed') {
      if (Date.now() - startTime > CONFIG.VECTOR_TIMEOUT_MS) {
        logger.warn({ driverId: driverId, elapsed: Date.now() - startTime }, 'Vector search timeout');
        return null;
      }
      await new Promise(function (r) {
        setTimeout(r, 300);
      });
      runStatus = await openai.beta.threads.runs.retrieve(thread.id, run.id);
    }

    if (runStatus.status === 'failed') {
      logger.error({ driverId: driverId }, 'Vector search failed');
      return null;
    }

    const messages = await openai.beta.threads.messages.list(thread.id);
    let result = null;
    for (let i = 0; i < messages.data.length; i++) {
      if (
        messages.data[i].role === 'assistant' &&
        messages.data[i].content &&
        messages.data[i].content[0]
      ) {
        result = messages.data[i].content[0].text.value;
        break;
      }
    }

    if (result) {
      redis.set(cacheKey, JSON.stringify(result), 'EX', CONFIG.VECTOR_CACHE_TTL).catch(function () {});
      logger.debug({ driverId: driverId, elapsed: Date.now() - startTime }, 'Vector search complete');
    }

    return result;
  } catch (err) {
    logger.error({ driverId: driverId, err: err.message }, 'Vector search error');
    return null;
  }
}

/**
 * Create chat completion (streaming)
 * @param {Array} messages - Chat messages
 * @param {Object} options - Additional OpenAI options (tools, temperature, etc.)
 * @returns {AsyncIterator}
 */
async function createChatCompletionStream(messages, options = {}) {
  return openai.chat.completions.create({
    model: CONFIG.CHAT_MODEL,
    messages,
    stream: true,
    ...options,
  });
}

/**
 * Create chat completion (non-streaming)
 * @param {Array} messages - Chat messages
 * @param {Object} options - Additional OpenAI options (tools, temperature, etc.)
 * @returns {Promise<Object>}
 */
async function createChatCompletion(messages, options = {}) {
  return openai.chat.completions.create({
    model: CONFIG.CHAT_MODEL,
    messages,
    ...options,
  });
}

/**
 * Extract memories from exchanges using AI
 * @param {Array} exchanges - Session exchanges
 * @returns {Promise<Object|null>}
 */
async function extractMemories(exchanges) {
  try {
    let text = '';
    for (let i = 0; i < exchanges.length; i++) {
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
    logger.info({
      meaningful: result.is_meaningful,
      category: result.category,
      severity: result.severity,
    }, 'Extraction complete');
    return result;
  } catch (err) {
    logger.error({ err: err.message }, 'Extraction error');
    return null;
  }
}

/**
 * Extract personal memories (facts and contextual memories) from exchanges
 * @param {Array} exchanges - Session exchanges
 * @returns {Promise<Object|null>}
 */
async function extractPersonalMemories(exchanges) {
  try {
    let text = '';
    for (let i = 0; i < exchanges.length; i++) {
      text += 'Driver: ' + exchanges[i].user + '\nAgent: ' + exchanges[i].assistant + '\n\n';
    }

    const response = await openai.chat.completions.create({
      model: CONFIG.EXTRACTION_MODEL,
      messages: [
        { role: 'system', content: PERSONAL_MEMORY_PROMPT },
        { role: 'user', content: text },
      ],
      response_format: { type: 'json_object' },
    });

    const result = JSON.parse(response.choices[0].message.content);
    logger.info({
      hasPersonalInfo: result.has_personal_info,
      factCount: (result.facts || []).length,
      memoryCount: (result.memories || []).length,
    }, 'Personal memory extraction complete');
    return result;
  } catch (err) {
    logger.error({ err: err.message }, 'Personal memory extraction error');
    return null;
  }
}

module.exports = {
  openai,
  EXTRACTION_PROMPT,
  PERSONAL_MEMORY_PROMPT,
  searchVectorStore,
  createChatCompletionStream,
  createChatCompletion,
  extractMemories,
  extractPersonalMemories,
};
