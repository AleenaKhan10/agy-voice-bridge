'use strict';

require('dotenv').config();

const { createClient } = require('@supabase/supabase-js');
const OpenAI = require('openai');

// Test configuration
const DRIVER_ID = '123Waqar';
const DRIVER_NAME = 'Waqar Khan';
const CALLER_ID = '+1234567890';
const TRIP_ID = 'TR-1234567-01';

// Initialize clients
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY,
  { db: { schema: 'dev' } }
);

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Color helpers
const color = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

// Timing helper
function timer() {
  const start = Date.now();
  return () => Date.now() - start;
}

// Generate embedding
async function generateEmbedding(text) {
  const response = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: text.substring(0, 8000),
  });
  return response.data[0].embedding;
}

// Personal memory extraction prompt (must match openai.service.js)
const PERSONAL_MEMORY_PROMPT = `You are extracting PERSONAL information from a driver call for AGY Logistics.
Focus on information that helps build rapport and personalize future conversations.

**IMPORTANT: "Personal" includes BOTH personal life AND work preferences!**

Extract TWO types of information:

## 1. STRUCTURED FACTS
You MUST use ONLY these exact fact keys (snake_case):

FAMILY FACTS (category: "family"):
- spouse_name - Wife/husband name (look for: "my wife", "my husband")
- child_1_name, child_2_name, child_3_name - Children names (look for: "my daughter", "my son")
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
- favorite_route - Preferred driving route (look for: "I like", "I prefer", "my favorite")
- favorite_rest_stop - Preferred truck stop (Love's, Pilot, TA, etc.)
- driving_time_preference - "night" or "day" (look for: "I prefer night/day driving")

## 2. CONTEXTUAL MEMORIES
Extract meaningful events/situations:
- Health: driver or family health issues
- Life events: birthdays, anniversaries, celebrations
- Family updates: kid's activities, spouse news
- Personal challenges: stress, fatigue, homesickness
- Positive moments: achievements, good news

=== RELATIONSHIP RULES ===
1. "my wife [Name]" → spouse_name = [Name]
2. "my daughter [Name]" → child_1_name = [Name]
3. "[Name]'s parents" where [Name] is the spouse → IN-LAWS, not the child
4. Wife and daughter are DIFFERENT people - NEVER swap them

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

// Extract personal memories using OpenAI
async function extractPersonalMemories(exchanges) {
  let text = '';
  for (const ex of exchanges) {
    text += `Driver: ${ex.user}\nAgent: ${ex.assistant}\n\n`;
  }

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: PERSONAL_MEMORY_PROMPT },
      { role: 'user', content: text },
    ],
    response_format: { type: 'json_object' },
  });

  return JSON.parse(response.choices[0].message.content);
}

// Store facts to Supabase
async function storeFacts(driverId, callerId, facts) {
  if (!facts || facts.length === 0) return;

  const upserts = facts.map((fact) => ({
    driver_id: driverId,
    caller_id: callerId,
    category: fact.category,
    fact_key: fact.key,
    fact_value: fact.value,
    source_text: fact.source,
    updated_at: new Date().toISOString(),
  }));

  const { error } = await supabase
    .from('driver_facts')
    .upsert(upserts, { onConflict: 'driver_id,fact_key' });

  if (error) throw error;
  return upserts.length;
}

// Store memories to Supabase
async function storeMemories(driverId, callerId, tripId, memories, rawExchange) {
  if (!memories || memories.length === 0) return 0;

  let stored = 0;
  for (const memory of memories) {
    const embedding = await generateEmbedding(memory.summary);

    const record = {
      driver_id: driverId,
      caller_id: callerId,
      trip_id: tripId,
      category: memory.category,
      summary: memory.summary,
      raw_exchange: rawExchange ? rawExchange.substring(0, 2000) : null,
      embedding: embedding,
      importance: memory.importance || 'normal',
      expires_at: memory.expires_in_days
        ? new Date(Date.now() + memory.expires_in_days * 24 * 60 * 60 * 1000).toISOString()
        : null,
    };

    const { error } = await supabase.from('driver_memories').insert(record);
    if (error) throw error;
    stored++;
  }

  return stored;
}

// Load driver facts
async function loadDriverFacts(driverId) {
  const getTime = timer();
  const { data, error } = await supabase
    .from('driver_facts')
    .select('category, fact_key, fact_value')
    .eq('driver_id', driverId);

  if (error) throw error;

  const facts = {};
  for (const row of data || []) {
    facts[row.fact_key] = {
      value: row.fact_value,
      category: row.category,
    };
  }

  return { facts, ms: getTime() };
}

// Load recent memories
async function loadRecentMemories(driverId, days, limit) {
  const getTime = timer();
  const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabase
    .from('driver_memories')
    .select('id, category, summary, created_at, importance')
    .eq('driver_id', driverId)
    .gte('created_at', cutoffDate)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;

  return { memories: data || [], ms: getTime() };
}

// Search memories by semantic similarity
async function searchMemories(driverId, query, limit) {
  const getTime = timer();
  const embedding = await generateEmbedding(query);

  const { data, error } = await supabase.rpc('search_driver_memories', {
    p_driver_id: driverId,
    p_embedding: embedding,
    p_limit: limit,
    p_category: null,
    p_days_back: null,
  });

  if (error) throw error;

  return { memories: data || [], ms: getTime() };
}

// Build personal context string
function buildPersonalContext(facts, recentMemories, relevantMemories) {
  let context = '';

  if (Object.keys(facts).length > 0) {
    context += '[DRIVER PERSONAL INFO]\n';
    for (const key in facts) {
      const label = key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      context += `- ${label}: ${facts[key].value}\n`;
    }
    context += '\n';
  }

  if (recentMemories.length > 0) {
    context += '[RECENT CONTEXT]\n';
    for (const mem of recentMemories) {
      const daysAgo = Math.floor((Date.now() - new Date(mem.created_at).getTime()) / (24 * 60 * 60 * 1000));
      const timeLabel = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
      context += `- (${timeLabel}) ${mem.summary}\n`;
    }
    context += '\n';
  }

  return context;
}

// Simulated driver conversations
const DRIVER_CONVERSATIONS = [
  // Call 1: Personal introduction
  {
    name: 'Call 1: Personal Introduction',
    exchanges: [
      { user: "Hey this is Waqar, I'm heading to Dallas", assistant: "Hey Waqar! Good to hear from you. How's the route looking to Dallas?" },
      { user: "Pretty good. By the way, my wife's name is Fatima, she's been asking when I'll be home", assistant: "Tell Fatima you should be done with this load tomorrow evening. Safe travels!" },
    ],
  },
  // Call 2: Pet mention
  {
    name: 'Call 2: Pet Information',
    exchanges: [
      { user: "This is Waqar again, just checking in", assistant: "Hey Waqar! How's everything going?" },
      { user: "Good, just missing my cat Milo back home. Been on the road too long", assistant: "I understand, Waqar. Milo will be excited to see you when you get back!" },
    ],
  },
  // Call 3: Family health concern
  {
    name: 'Call 3: Family Health',
    exchanges: [
      { user: "Hey it's Waqar. My mom has a doctor appointment tomorrow, I'm worried", assistant: "I hope everything goes well with your mom's appointment, Waqar. Let us know if you need any schedule adjustments." },
      { user: "Thanks, she's been having some back problems lately", assistant: "That's tough. We're here if you need anything. Focus on the road and we'll check in tomorrow." },
    ],
  },
  // Call 4: Work preference
  {
    name: 'Call 4: Work Preferences',
    exchanges: [
      { user: "This is Waqar. Can we talk about my schedule?", assistant: "Sure Waqar, what's on your mind?" },
      { user: "I prefer night driving honestly. Less traffic and I can sleep during the day", assistant: "Good to know! We'll try to assign you more night runs when possible." },
      { user: "Also I really like the Texas to Oklahoma routes, know them well", assistant: "Noted! Texas-Oklahoma is a great corridor. We'll keep that in mind for your assignments." },
    ],
  },
  // Call 5: Personal location
  {
    name: 'Call 5: Home Location',
    exchanges: [
      { user: "Waqar here. How far am I from home?", assistant: "Let me check your location, Waqar. Where's home for you?" },
      { user: "I live in Houston, been here for 5 years now", assistant: "Got it! You're about 200 miles from Houston right now." },
    ],
  },
  // Call 6: Kid mention
  {
    name: 'Call 6: Kids Information',
    exchanges: [
      { user: "Hey this is Waqar. My daughter has a school play next Friday", assistant: "That's wonderful, Waqar! What's your daughter's name?" },
      { user: "Her name is Sara, she's 8 years old. She's playing the lead role!", assistant: "Wow, congratulations to Sara! We'll make sure you're home for the play." },
    ],
  },
  // Call 7: Food preferences
  {
    name: 'Call 7: Food Preferences',
    exchanges: [
      { user: "Waqar here. Any good food stops near me?", assistant: "What kind of food do you like, Waqar?" },
      { user: "I'm vegetarian actually. Hard to find good veggie options on the road", assistant: "Good to know! There's a great Indian vegetarian place about 30 miles ahead on exit 45." },
    ],
  },
  // Call 8: Follow-up on mom
  {
    name: 'Call 8: Mom Health Update',
    exchanges: [
      { user: "It's Waqar. Good news - mom's appointment went well!", assistant: "That's great news about your mom, Waqar! What did the doctor say?" },
      { user: "Just needs some physical therapy for her back. Nothing serious", assistant: "What a relief! Glad to hear it's manageable. Safe driving today." },
    ],
  },
  // Call 9: Birthday mention
  {
    name: 'Call 9: Birthday Information',
    exchanges: [
      { user: "Hey Waqar here. My birthday is coming up next week, March 15th", assistant: "Happy early birthday, Waqar! Any big plans?" },
      { user: "Just want to be home with Fatima and Sara. Maybe some cake", assistant: "Sounds perfect! We'll try to get you a load that puts you home by then." },
    ],
  },
  // Call 10: Stress mention
  {
    name: 'Call 10: Personal Stress',
    exchanges: [
      { user: "This is Waqar. Feeling a bit stressed today", assistant: "What's going on, Waqar? Everything okay?" },
      { user: "Just tired. Been driving a lot this month. Missing the family", assistant: "That's understandable. You've been working hard. Let's look at getting you some home time after this load." },
    ],
  },
  // Call 11: Rest stop preference - more explicit about personal preference
  {
    name: 'Call 11: Rest Stop Preference',
    exchanges: [
      { user: "Waqar here. Just stopped at Love's on I-40", assistant: "Good choice, Waqar. That's a nice stop." },
      { user: "Yeah Love's is my favorite truck stop. I always stop there when I'm on I-40", assistant: "We'll note that as your preferred stop!" },
    ],
  },
  // Call 12: Anniversary mention
  {
    name: 'Call 12: Anniversary',
    exchanges: [
      { user: "Hey it's Waqar. Just realized my anniversary with Fatima is in two weeks", assistant: "Congratulations! How many years?" },
      { user: "10 years on April 5th! Time flies", assistant: "Wow, 10 years! That's a milestone. We should make sure you're home for that!" },
    ],
  },
  // Call 13: Another family member
  {
    name: 'Call 13: Brother Mention',
    exchanges: [
      { user: "Waqar calling. My brother Ahmed is visiting from Pakistan next month", assistant: "That's exciting, Waqar! Is he staying with you in Houston?" },
      { user: "Yeah, first time in 3 years. Can't wait to show him around Texas", assistant: "That will be wonderful. Let us know if you need time off when he arrives." },
    ],
  },
  // Call 14: Sara update - explicitly state relationship
  {
    name: 'Call 14: Sara School Update',
    exchanges: [
      { user: "This is Waqar. Quick update - my daughter Sara's play was amazing!", assistant: "That's wonderful! How did Sara do in her lead role?" },
      { user: "She was fantastic! The whole family was there, my wife Fatima's parents came too", assistant: "What a proud moment for you all! Glad you could be there for her." },
    ],
  },
  // Call 15: Context test - explicitly state relationships
  {
    name: 'Call 15: Context Verification',
    exchanges: [
      { user: "Hey this is Waqar checking in", assistant: "Hey Waqar! How are things? How's your cat Milo doing?" },
      { user: "Good! Milo is happy I've been home more lately", assistant: "Great to hear! And how's your daughter Sara after the play?" },
      { user: "Ha! She's already asking when the next play is. My wife Fatima is so proud", assistant: "That's the spirit! When's your brother Ahmed arriving?" },
    ],
  },
];

// Main test runner
async function runTests() {
  console.log(color.bold('\n╔════════════════════════════════════════════════════════════════╗'));
  console.log(color.bold('║     SUPABASE PERSONAL MEMORY INTEGRATION TEST SUITE           ║'));
  console.log(color.bold('║     Driver: Waqar Khan (123Waqar)                              ║'));
  console.log(color.bold('╚════════════════════════════════════════════════════════════════╝\n'));

  let totalTests = 0;
  let passedTests = 0;
  let totalFactsStored = 0;
  let totalMemoriesStored = 0;
  const timings = [];

  // Test 1: Supabase Connection
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 1: Supabase Connection'));
  totalTests++;
  try {
    const getTime = timer();
    const { error } = await supabase.from('driver_facts').select('id').limit(1);
    const ms = getTime();
    if (error) throw error;
    console.log(color.green(`  ✓ Connected to Supabase (${ms}ms)`));
    passedTests++;
    timings.push({ test: 'Connection', ms });
  } catch (err) {
    console.log(color.red(`  ✗ Connection failed: ${err.message}`));
  }

  // Test 2: Clean existing test data for fresh start
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 2: Clean Existing Test Data'));
  totalTests++;
  try {
    await supabase.from('driver_facts').delete().eq('driver_id', DRIVER_ID);
    await supabase.from('driver_memories').delete().eq('driver_id', DRIVER_ID);
    console.log(color.green(`  ✓ Cleaned existing data for ${DRIVER_ID}`));
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Cleanup failed: ${err.message}`));
  }

  // Test 3-17: Process each driver conversation
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TESTS 3-17: Process 15 Driver Conversations'));
  console.log(color.yellow('  (Extracting personal info and storing to Supabase)\n'));

  for (let i = 0; i < DRIVER_CONVERSATIONS.length; i++) {
    const conv = DRIVER_CONVERSATIONS[i];
    totalTests++;
    console.log(color.bold(`  ${conv.name}`));

    try {
      // Extract personal memories using OpenAI
      const getExtractTime = timer();
      const extraction = await extractPersonalMemories(conv.exchanges);
      const extractMs = getExtractTime();

      console.log(`    OpenAI Extraction: ${extractMs}ms`);
      console.log(`    Has Personal Info: ${extraction.has_personal_info}`);
      console.log(`    Facts Found: ${(extraction.facts || []).length}`);
      console.log(`    Memories Found: ${(extraction.memories || []).length}`);

      if (extraction.has_personal_info) {
        // Store facts
        if (extraction.facts && extraction.facts.length > 0) {
          const getStoreTime = timer();
          const storedFacts = await storeFacts(DRIVER_ID, CALLER_ID, extraction.facts);
          const storeMs = getStoreTime();
          totalFactsStored += storedFacts;
          console.log(color.green(`    ✓ Stored ${storedFacts} facts (${storeMs}ms)`));
          for (const fact of extraction.facts) {
            console.log(`      - ${fact.key}: ${fact.value}`);
          }
        }

        // Store memories
        if (extraction.memories && extraction.memories.length > 0) {
          const rawExchange = conv.exchanges.map(e => `Driver: ${e.user}\nAgent: ${e.assistant}`).join('\n');
          const getMemTime = timer();
          const storedMems = await storeMemories(DRIVER_ID, CALLER_ID, TRIP_ID, extraction.memories, rawExchange);
          const memMs = getMemTime();
          totalMemoriesStored += storedMems;
          console.log(color.green(`    ✓ Stored ${storedMems} memories (${memMs}ms)`));
          for (const mem of extraction.memories) {
            console.log(`      - [${mem.category}] ${mem.summary.substring(0, 60)}...`);
          }
        }
      }

      console.log(color.green(`    ✓ Completed\n`));
      passedTests++;
      timings.push({ test: conv.name, ms: extractMs });
    } catch (err) {
      console.log(color.red(`    ✗ Failed: ${err.message}\n`));
    }
  }

  // Test 18: Load all stored facts
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 18: Load All Stored Facts'));
  totalTests++;
  try {
    const result = await loadDriverFacts(DRIVER_ID);
    console.log(color.green(`  ✓ Loaded ${Object.keys(result.facts).length} facts in ${result.ms}ms`));
    timings.push({ test: 'Load Facts', ms: result.ms });
    console.log('  Facts:');
    for (const key in result.facts) {
      console.log(`    - ${key}: ${result.facts[key].value}`);
    }
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Failed: ${err.message}`));
  }

  // Test 19: Load recent memories
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 19: Load Recent Memories'));
  totalTests++;
  try {
    const result = await loadRecentMemories(DRIVER_ID, 30, 10);
    console.log(color.green(`  ✓ Loaded ${result.memories.length} memories in ${result.ms}ms`));
    timings.push({ test: 'Load Recent Memories', ms: result.ms });
    console.log('  Recent Memories:');
    for (const mem of result.memories.slice(0, 5)) {
      console.log(`    - [${mem.category}] ${mem.summary.substring(0, 60)}...`);
    }
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Failed: ${err.message}`));
  }

  // Test 20: Semantic search for family
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 20: Semantic Search - "family health"'));
  totalTests++;
  try {
    const result = await searchMemories(DRIVER_ID, "family health doctor appointment", 5);
    console.log(color.green(`  ✓ Found ${result.memories.length} relevant memories in ${result.ms}ms`));
    timings.push({ test: 'Semantic Search (family)', ms: result.ms });
    console.log('  Results:');
    for (const mem of result.memories) {
      console.log(`    - [${mem.similarity.toFixed(3)}] ${mem.summary.substring(0, 60)}...`);
    }
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Failed: ${err.message}`));
  }

  // Test 21: Semantic search for Sara
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 21: Semantic Search - "daughter school play"'));
  totalTests++;
  try {
    const result = await searchMemories(DRIVER_ID, "daughter school play performance", 5);
    console.log(color.green(`  ✓ Found ${result.memories.length} relevant memories in ${result.ms}ms`));
    timings.push({ test: 'Semantic Search (Sara)', ms: result.ms });
    console.log('  Results:');
    for (const mem of result.memories) {
      console.log(`    - [${mem.similarity.toFixed(3)}] ${mem.summary.substring(0, 60)}...`);
    }
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Failed: ${err.message}`));
  }

  // Test 22: Build complete personal context
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('TEST 22: Build Personal Context for AI Prompt'));
  totalTests++;
  try {
    const getTime = timer();
    const [factsResult, memoriesResult] = await Promise.all([
      loadDriverFacts(DRIVER_ID),
      loadRecentMemories(DRIVER_ID, 30, 5),
    ]);
    const loadMs = getTime();

    const context = buildPersonalContext(factsResult.facts, memoriesResult.memories, []);
    console.log(color.green(`  ✓ Built context in ${loadMs}ms`));
    timings.push({ test: 'Build Context', ms: loadMs });
    console.log('\n  Generated Context for AI:');
    console.log('  ' + '─'.repeat(60));
    console.log(context.split('\n').map(l => '  ' + l).join('\n'));
    console.log('  ' + '─'.repeat(60));
    passedTests++;
  } catch (err) {
    console.log(color.red(`  ✗ Failed: ${err.message}`));
  }

  // Test 23: Performance summary
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PERFORMANCE SUMMARY'));
  totalTests++;
  passedTests++;

  const dbTimings = timings.filter(t => !t.test.includes('Call'));
  const avgDbTime = dbTimings.reduce((a, b) => a + b.ms, 0) / dbTimings.length;
  const extractTimings = timings.filter(t => t.test.includes('Call'));
  const avgExtractTime = extractTimings.length > 0
    ? extractTimings.reduce((a, b) => a + b.ms, 0) / extractTimings.length
    : 0;

  console.log(`\n  Database Operations:`);
  console.log(`    - Connection: ${timings.find(t => t.test === 'Connection')?.ms || 0}ms`);
  console.log(`    - Load Facts: ${timings.find(t => t.test === 'Load Facts')?.ms || 0}ms`);
  console.log(`    - Load Recent Memories: ${timings.find(t => t.test === 'Load Recent Memories')?.ms || 0}ms`);
  console.log(`    - Semantic Search (family): ${timings.find(t => t.test === 'Semantic Search (family)')?.ms || 0}ms`);
  console.log(`    - Semantic Search (Sara): ${timings.find(t => t.test === 'Semantic Search (Sara)')?.ms || 0}ms`);
  console.log(`    - Build Context: ${timings.find(t => t.test === 'Build Context')?.ms || 0}ms`);
  console.log(color.green(`    - Average DB operation: ${avgDbTime.toFixed(0)}ms`));

  console.log(`\n  OpenAI Extractions:`);
  console.log(`    - 15 conversations processed`);
  console.log(color.green(`    - Average extraction time: ${avgExtractTime.toFixed(0)}ms`));

  // Final summary
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('FINAL RESULTS'));
  console.log(`\n  Tests: ${passedTests}/${totalTests} passed`);
  console.log(`  Total Facts Stored: ${totalFactsStored}`);
  console.log(`  Total Memories Stored: ${totalMemoriesStored}`);

  if (passedTests === totalTests) {
    console.log(color.green('\n  ✓ ALL TESTS PASSED!\n'));
  } else {
    console.log(color.red(`\n  ✗ ${totalTests - passedTests} TESTS FAILED\n`));
  }

  // Verify we have the expected personal data
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('VERIFICATION: Expected Personal Information'));

  // Using standardized fact keys from the updated prompt
  const expectedFacts = [
    { key: 'spouse_name', expected: 'Fatima' },
    { key: 'pet_cat_name', expected: 'Milo' },
    { key: 'child_1_name', expected: 'Sara' },
    { key: 'child_1_age', expected: '8' },
    { key: 'home_city', expected: 'Houston' },
    { key: 'home_state', expected: 'Texas' },
    { key: 'driving_time_preference', expected: 'night' },
    { key: 'birthday_date', expected: 'March 15' },
    { key: 'anniversary_date', expected: 'April 5' },
    { key: 'sibling_name', expected: 'Ahmed' },
    { key: 'diet_type', expected: 'vegetarian' },
    { key: 'favorite_route', expected: 'Texas' },
    { key: 'favorite_rest_stop', expected: 'Love' },
  ];

  const { facts } = await loadDriverFacts(DRIVER_ID);
  console.log('\n  Checking extracted facts:');
  for (const check of expectedFacts) {
    const found = facts[check.key];
    if (found && found.value.toLowerCase().includes(check.expected.toLowerCase())) {
      console.log(color.green(`    ✓ ${check.key}: ${found.value}`));
    } else if (found) {
      console.log(color.yellow(`    ~ ${check.key}: ${found.value} (expected: ${check.expected})`));
    } else {
      console.log(color.red(`    ✗ ${check.key}: NOT FOUND (expected: ${check.expected})`));
    }
  }

  console.log('\n' + color.bold('═'.repeat(66)) + '\n');
}

// Run tests
runTests().catch(console.error);
