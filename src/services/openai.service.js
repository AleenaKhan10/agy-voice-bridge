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
 * Personal memory extraction prompt - ENHANCED v2.0 for better intelligence
 * - More comprehensive pattern recognition
 * - Better handling of implicit information
 * - Smarter categorization
 */
const PERSONAL_MEMORY_PROMPT = `You are an EXPERT personal information extraction system for AGY Logistics.
Your mission: Extract EVERY piece of personal information to build a rich driver profile for personalized, empathetic conversations.

## CRITICAL RULES

1. **EXTRACT AGGRESSIVELY** - When in doubt, extract it. Better to capture than miss.
2. **LISTEN FOR IMPLICIT INFO** - People don't always state things directly:
   - "I have to pick up the kids from soccer" → has children who play soccer
   - "My wife's birthday is next week" → married, wife has upcoming birthday
   - "Been driving for 20 years" → experienced driver, years_driving: 20
3. **RELATIONSHIP MUST BE STATED** - For names, the relationship must be explicit:
   - ✅ "my son Michael" → extract child_1_name: Michael
   - ❌ "Michael is sick" → DO NOT extract (who is Michael?)
   - ✅ "my dog is sick, his name is Max" → extract pet_dog_name: Max

## STRUCTURED FACTS (use these keys or create new ones)

### FAMILY (category: "family")
| Key | Examples |
|-----|----------|
| spouse_name | wife/husband name |
| spouse_occupation | what spouse does |
| child_1_name, child_2_name, child_3_name | children's names |
| child_1_age, child_2_age, child_3_age | children's ages |
| child_1_school, child_2_school | where kids go to school |
| child_1_activity | "my son plays baseball" |
| parent_mom_name, parent_dad_name | parents' names |
| sibling_name | brother/sister name |
| grandchildren_count | number of grandkids |

### PETS (category: "pet")
| Key | Examples |
|-----|----------|
| pet_dog_name, pet_dog_name_2 | dog names (can have multiple) |
| pet_cat_name | cat name |
| pet_dog_breed | "I have a German Shepherd" |
| pet_other_name | other pets |

### PERSONAL (category: "personal")
| Key | Examples |
|-----|----------|
| driver_name, driver_preferred_name | what they like to be called |
| home_city, home_state, hometown | where they live/from |
| birthday_date, birthday_month | "my birthday is in March" |
| anniversary_date | wedding anniversary |
| years_married | how long married |
| age | driver's age |
| military_service | veteran status, branch |
| health_condition | diabetes, back problems, etc. |

### PREFERENCES (category: "preference")
| Key | Examples |
|-----|----------|
| diet_type | vegetarian, no pork, diabetic diet |
| favorite_food, favorite_drink | food preferences |
| favorite_route | "I love the I-40 route" |
| favorite_rest_stop, favorite_truck_stop | preferred stops |
| driving_time_preference | "I prefer night driving" |
| music_preference | country, rock, podcasts |
| hobbies, interests | fishing, hunting, sports |
| sports_team | "I'm a Cowboys fan" |
| coffee_preference | "I drink my coffee black" |

### WORK (category: "work")
| Key | Examples |
|-----|----------|
| years_driving | experience level |
| previous_company | where they worked before |
| truck_preference | Kenworth, Peterbilt, etc. |
| trailer_preference | reefer, flatbed, etc. |
| home_time_preference | "I like to be home weekends" |
| preferred_region | "I like running the Midwest" |

### LIFE EVENTS (category: "life_event") - Extract as MEMORIES, not facts
- Upcoming birthdays, anniversaries, weddings
- Health appointments
- Kids' events (graduation, games, recitals)
- Vacations planned
- Family visits

## CONTEXTUAL MEMORIES (events worth remembering)

Extract as memories when driver mentions:
- **Health** (category: "health"): Illness, doctor visits, injuries - theirs or family
- **Family updates** (category: "family_update"): Kids' achievements, spouse news
- **Life events** (category: "life_event"): Birthdays, weddings, funerals, births
- **Work plans** (category: "work_plan"): Time off, schedule preferences
- **Personal challenges** (category: "personal_challenge"): Stress, difficulties
- **Celebrations** (category: "celebration"): Good news, achievements
- **Pets** (category: "pets"): Pet news, vet visits

## MEMORY IMPORTANCE LEVELS
- **critical**: Death, serious illness, emergency
- **high**: Health issues, important life events
- **normal**: Regular updates, preferences
- **low**: Minor mentions, passing comments

## MEMORY EXPIRATION
- Health issues: 7-14 days
- Upcoming events: until event date + 3 days
- Ongoing situations: 30 days
- Preferences/facts: no expiration (null)

## EXAMPLE EXTRACTIONS

INPUT: "Hey, I need to take tomorrow off. My daughter Emma has a soccer tournament and my wife Sarah really wants me there. We've been married 15 years next month."

OUTPUT:
{
  "has_personal_info": true,
  "facts": [
    {"category": "family", "key": "child_1_name", "value": "Emma", "source": "My daughter Emma"},
    {"category": "family", "key": "child_1_activity", "value": "soccer", "source": "daughter Emma has a soccer tournament"},
    {"category": "family", "key": "spouse_name", "value": "Sarah", "source": "my wife Sarah"},
    {"category": "family", "key": "years_married", "value": "15", "source": "married 15 years"}
  ],
  "memories": [
    {"category": "family_update", "summary": "Driver taking time off for daughter Emma's soccer tournament", "importance": "normal", "expires_in_days": 3},
    {"category": "life_event", "summary": "Driver's 15th wedding anniversary coming up next month", "importance": "high", "expires_in_days": 35}
  ]
}

## RESPONSE FORMAT

{
  "has_personal_info": true/false,
  "facts": [
    {"category": "...", "key": "...", "value": "...", "source": "exact quote from conversation"}
  ],
  "memories": [
    {"category": "...", "summary": "Clear, contextual summary", "importance": "critical/high/normal/low", "expires_in_days": number or null}
  ]
}

IMPORTANT: Set has_personal_info: true if you extract ANY fact or memory. Extract everything personal - this data helps us treat drivers like valued individuals, not just employees.

Respond with valid JSON only.`;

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
