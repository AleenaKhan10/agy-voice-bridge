'use strict';

const { createClient } = require('@supabase/supabase-js');
const { ENV } = require('../config');
const { logger } = require('./logger.service');
const { openai } = require('./openai.service');

const log = logger.child({ module: 'supabase' });

// In-memory cache for driver facts (rarely change, expensive to fetch)
const factsCache = new Map();
const FACTS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

// In-memory cache for recent memories (changes less frequently than expected)
const memoriesCache = new Map();
const MEMORIES_CACHE_TTL_MS = 60 * 1000; // 1 minute (shorter TTL)

// Initialize Supabase client
let supabase = null;

if (ENV.SUPABASE_URL && ENV.SUPABASE_KEY) {
  supabase = createClient(ENV.SUPABASE_URL, ENV.SUPABASE_KEY, {
    db: { schema: 'dev' },
  });
  log.info('Supabase client initialized');
} else {
  log.warn('Supabase credentials not configured - personal memory disabled');
}

/**
 * Generate embedding for text using OpenAI
 * @param {string} text - Text to embed
 * @returns {Promise<number[]|null>}
 */
async function generateEmbedding(text) {
  if (!text || text.length < 3) return null;

  try {
    const response = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: text.substring(0, 8000), // Limit input size
    });
    return response.data[0].embedding;
  } catch (err) {
    log.error({ err: err.message }, 'Embedding generation error');
    return null;
  }
}

/**
 * Load all structured facts for a driver (with in-memory caching)
 * @param {string} driverId - Driver ID
 * @returns {Promise<Object>}
 */
async function loadDriverFacts(driverId) {
  if (!supabase || !driverId) return {};

  // Check cache first
  const cached = factsCache.get(driverId);
  if (cached && Date.now() - cached.timestamp < FACTS_CACHE_TTL_MS) {
    log.debug({ driverId, factCount: Object.keys(cached.facts).length, cached: true }, 'Facts loaded (cached)');
    return cached.facts;
  }

  try {
    const start = Date.now();
    const { data, error } = await supabase
      .from('driver_facts')
      .select('category, fact_key, fact_value')
      .eq('driver_id', driverId);

    if (error) {
      log.error({ driverId, err: error.message }, 'Load facts error');
      return cached ? cached.facts : {};
    }

    // Transform to object: { wife_name: "L", dog_name: "Jack" }
    const facts = {};
    for (const row of data || []) {
      facts[row.fact_key] = {
        value: row.fact_value,
        category: row.category,
      };
    }

    // Update cache
    factsCache.set(driverId, { facts, timestamp: Date.now() });

    log.debug({ driverId, factCount: Object.keys(facts).length, ms: Date.now() - start }, 'Facts loaded');
    return facts;
  } catch (err) {
    log.error({ driverId, err: err.message }, 'Load facts error');
    return cached ? cached.facts : {};
  }
}

/**
 * Load facts by caller ID (when driver ID unknown)
 * @param {string} callerId - Caller ID (phone number)
 * @returns {Promise<Object>}
 */
async function loadCallerFacts(callerId) {
  if (!supabase || !callerId) return {};

  try {
    const start = Date.now();
    const { data, error } = await supabase
      .from('driver_facts')
      .select('category, fact_key, fact_value, driver_id')
      .eq('caller_id', callerId);

    if (error) {
      log.error({ callerId, err: error.message }, 'Load caller facts error');
      return {};
    }

    const facts = {};
    let foundDriverId = null;
    for (const row of data || []) {
      facts[row.fact_key] = {
        value: row.fact_value,
        category: row.category,
      };
      if (row.driver_id) foundDriverId = row.driver_id;
    }

    log.debug({ callerId, factCount: Object.keys(facts).length, ms: Date.now() - start }, 'Caller facts loaded');
    return { facts, driverId: foundDriverId };
  } catch (err) {
    log.error({ callerId, err: err.message }, 'Load caller facts error');
    return {};
  }
}

/**
 * Load recent important memories (with caching)
 * @param {string} driverId - Driver ID
 * @param {number} days - Days to look back
 * @param {number} limit - Max memories to return
 * @returns {Promise<Array>}
 */
async function loadRecentMemories(driverId, days, limit) {
  days = days || 30;
  limit = limit || 5;

  if (!supabase || !driverId) return [];

  // Check cache first
  const cacheKey = driverId + ':' + days + ':' + limit;
  const cached = memoriesCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < MEMORIES_CACHE_TTL_MS) {
    log.debug({ driverId, memoryCount: cached.data.length, cached: true }, 'Recent memories loaded (cached)');
    return cached.data;
  }

  try {
    const start = Date.now();
    const cutoffDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from('driver_memories')
      .select('category, summary, created_at, importance')
      .eq('driver_id', driverId)
      .gte('created_at', cutoffDate)
      .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) {
      log.error({ driverId, err: error.message }, 'Load recent memories error');
      return cached ? cached.data : [];
    }

    // Update cache
    memoriesCache.set(cacheKey, { data: data || [], timestamp: Date.now() });

    log.debug({ driverId, memoryCount: (data || []).length, ms: Date.now() - start }, 'Recent memories loaded');
    return data || [];
  } catch (err) {
    log.error({ driverId, err: err.message }, 'Load recent memories error');
    return cached ? cached.data : [];
  }
}

/**
 * Search memories by semantic similarity
 * @param {string} driverId - Driver ID
 * @param {string} query - Search query
 * @param {Object} options - Search options
 * @returns {Promise<Array>}
 */
async function searchMemories(driverId, query, options) {
  options = options || {};
  const limit = options.limit || 5;
  const category = options.category || null;
  const daysBack = options.daysBack || null;

  if (!supabase || !driverId || !query) return [];

  try {
    const start = Date.now();

    // Generate embedding for the query
    const embedding = await generateEmbedding(query);
    if (!embedding) return [];

    const { data, error } = await supabase.rpc('search_driver_memories', {
      p_driver_id: driverId,
      p_embedding: embedding,
      p_limit: limit,
      p_category: category,
      p_days_back: daysBack,
    });

    if (error) {
      log.error({ driverId, err: error.message }, 'Search memories error');
      return [];
    }

    log.debug({
      driverId,
      query: query.substring(0, 50),
      resultCount: (data || []).length,
      ms: Date.now() - start,
    }, 'Memory search complete');

    return data || [];
  } catch (err) {
    log.error({ driverId, err: err.message }, 'Search memories error');
    return [];
  }
}

/**
 * Store extracted facts to Supabase
 * @param {string} driverId - Driver ID
 * @param {string} callerId - Caller ID
 * @param {Array} facts - Array of fact objects
 * @returns {Promise<void>}
 */
async function storeFacts(driverId, callerId, facts) {
  if (!supabase || !facts || facts.length === 0) return;

  try {
    const start = Date.now();

    // Deduplicate facts by key (keep the last occurrence)
    // This prevents "ON CONFLICT DO UPDATE command cannot affect row a second time" error
    const factsByKey = {};
    for (const fact of facts) {
      factsByKey[fact.key] = fact;
    }
    const dedupedFacts = Object.values(factsByKey);

    const upserts = dedupedFacts.map(function (fact) {
      return {
        driver_id: driverId || 'unknown',
        caller_id: callerId,
        category: fact.category,
        fact_key: fact.key,
        fact_value: fact.value,
        source_text: fact.source,
        updated_at: new Date().toISOString(),
      };
    });

    const { error } = await supabase
      .from('driver_facts')
      .upsert(upserts, { onConflict: 'driver_id,fact_key' });

    if (error) {
      log.error({ driverId, err: error.message }, 'Store facts error');
      return;
    }

    // Invalidate cache for this driver
    factsCache.delete(driverId);

    log.info({
      driverId,
      rawFactCount: facts.length,
      storedFactCount: dedupedFacts.length,
      ms: Date.now() - start,
    }, 'Facts stored');
  } catch (err) {
    log.error({ driverId, err: err.message }, 'Store facts error');
  }
}

/**
 * Store extracted memories to Supabase with embeddings
 * @param {string} driverId - Driver ID
 * @param {string} callerId - Caller ID
 * @param {string} tripId - Trip ID
 * @param {Array} memories - Array of memory objects
 * @param {string} rawExchange - Raw conversation text
 * @returns {Promise<void>}
 */
async function storeMemories(driverId, callerId, tripId, memories, rawExchange) {
  if (!supabase || !memories || memories.length === 0) return;

  try {
    const start = Date.now();

    for (const memory of memories) {
      // Generate embedding for the memory summary
      const embedding = await generateEmbedding(memory.summary);

      const record = {
        driver_id: driverId || 'unknown',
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

      if (error) {
        log.error({ driverId, err: error.message }, 'Store memory error');
      }
    }

    // Invalidate memories cache for this driver (all keys starting with driverId)
    for (const key of memoriesCache.keys()) {
      if (key.startsWith(driverId + ':')) {
        memoriesCache.delete(key);
      }
    }

    log.info({ driverId, memoryCount: memories.length, ms: Date.now() - start }, 'Memories stored');
  } catch (err) {
    log.error({ driverId, err: err.message }, 'Store memories error');
  }
}

/**
 * Store both facts and memories from extraction result
 * @param {Object} extraction - Extraction result with facts and memories
 * @param {string} driverId - Driver ID
 * @param {string} callerId - Caller ID
 * @param {string} tripId - Trip ID
 * @param {string} rawExchange - Raw conversation text
 * @returns {Promise<void>}
 */
async function storeExtraction(extraction, driverId, callerId, tripId, rawExchange) {
  if (!supabase || !extraction) return;

  const effectiveDriverId = extraction.driver_id || driverId;

  // Store facts and memories in parallel
  await Promise.all([
    storeFacts(effectiveDriverId, callerId, extraction.facts || []),
    storeMemories(effectiveDriverId, callerId, tripId, extraction.memories || [], rawExchange),
  ]);
}

/**
 * Map fact keys to natural labels for the AI
 * Note: Keys not in this map will be auto-formatted (snake_case → Title Case)
 */
const FACT_LABEL_MAP = {
  // Family
  spouse_name: 'Wife/Husband',
  child_1_name: 'Child',
  child_2_name: 'Child #2',
  child_3_name: 'Child #3',
  child_1_age: 'Child Age',
  child_2_age: 'Child #2 Age',
  child_3_age: 'Child #3 Age',
  parent_mom_name: 'Mother',
  parent_dad_name: 'Father',
  sibling_name: 'Sibling',
  // Pets
  pet_dog_name: 'Dog',
  pet_cat_name: 'Cat',
  pet_other_name: 'Pet',
  // Personal
  home_city: 'Lives in',
  home_state: 'Home State',
  hometown: 'Hometown',
  birthday_date: 'Birthday',
  anniversary_date: 'Anniversary',
  years_married: 'Years Married',
  // Preferences
  diet_type: 'Diet',
  favorite_food: 'Favorite Food',
  favorite_drink: 'Favorite Drink',
  favorite_route: 'Favorite Route',
  favorite_rest_stop: 'Favorite Stop',
  favorite_truck_stop: 'Favorite Truck Stop',
  driving_time_preference: 'Prefers Driving',
  music_preference: 'Music',
  hobbies: 'Hobbies',
  interests: 'Interests',
  // Work
  years_driving: 'Years Driving',
  previous_company: 'Previous Company',
  truck_preference: 'Preferred Truck',
  trailer_preference: 'Preferred Trailer',
};

/**
 * Build personal context string from facts and memories
 * @param {Object} facts - Driver facts object
 * @param {Array} recentMemories - Recent memories array
 * @param {Array} relevantMemories - Semantically relevant memories
 * @returns {string}
 */
function buildPersonalContext(facts, recentMemories, relevantMemories) {
  let context = '';

  // Add structured facts
  if (facts && Object.keys(facts).length > 0) {
    context += '[DRIVER PERSONAL INFO - Use naturally in conversation]\n';
    context += '**IMPORTANT: When driver mentions "my wife/husband", "my daughter/son", "my cat/dog", etc., USE THE NAMES BELOW!**\n';

    // Group by category
    const byCategory = {};
    for (const key in facts) {
      const cat = facts[key].category || 'other';
      if (!byCategory[cat]) byCategory[cat] = [];
      byCategory[cat].push({ key, value: facts[key].value });
    }

    for (const cat in byCategory) {
      for (const fact of byCategory[cat]) {
        // Use mapped label or fallback to formatted key
        const label = FACT_LABEL_MAP[fact.key] || fact.key.replace(/_/g, ' ').replace(/\b\w/g, function (c) {
          return c.toUpperCase();
        });
        context += '- ' + label + ': ' + fact.value + '\n';
      }
    }
    context += '\n';
  }

  // Add recent memories
  if (recentMemories && recentMemories.length > 0) {
    context += '[RECENT CONTEXT - Reference naturally if relevant]\n';
    for (const mem of recentMemories) {
      const daysAgo = Math.floor((Date.now() - new Date(mem.created_at).getTime()) / (24 * 60 * 60 * 1000));
      const timeLabel = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : daysAgo + ' days ago';
      context += '- (' + timeLabel + ') ' + mem.summary + '\n';
    }
    context += '\n';
  }

  // Add semantically relevant memories (if different from recent)
  if (relevantMemories && relevantMemories.length > 0) {
    const recentIds = new Set((recentMemories || []).map(function (m) { return m.id; }));
    const uniqueRelevant = relevantMemories.filter(function (m) { return !recentIds.has(m.id); });

    if (uniqueRelevant.length > 0) {
      context += '[RELATED PAST CONTEXT]\n';
      for (const mem of uniqueRelevant) {
        context += '- ' + mem.summary + '\n';
      }
      context += '\n';
    }
  }

  return context;
}

/**
 * Check Supabase connectivity
 * @returns {Promise<string>}
 */
async function checkHealth() {
  if (!supabase) return 'not_configured';

  try {
    const { error } = await supabase.from('driver_facts').select('id').limit(1);
    if (error) return 'error: ' + error.message;
    return 'ok';
  } catch (err) {
    return 'error: ' + err.message;
  }
}

module.exports = {
  supabase,
  generateEmbedding,
  loadDriverFacts,
  loadCallerFacts,
  loadRecentMemories,
  searchMemories,
  storeFacts,
  storeMemories,
  storeExtraction,
  buildPersonalContext,
  checkHealth,
};
