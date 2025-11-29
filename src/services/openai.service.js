'use strict';

const OpenAI = require('openai');
const { ENV, CONFIG } = require('../config');
const { redis } = require('./redis.service');

const openai = new OpenAI({ apiKey: ENV.OPENAI_API_KEY });

/**
 * Search vector store using OpenAI Assistants API
 * @param {string} query - Search query
 * @param {string} driverId - Driver ID
 * @returns {Promise<string|null>}
 */
async function searchVectorStore(query, driverId) {
  if (!ENV.AGY_ASSISTANT_ID || !query) return null;

  try {
    const cacheKey = `vector_cache:${driverId || ''}:${query.substring(0, 50)}`;
    const cached = await redis.get(cacheKey);
    if (cached) return JSON.parse(cached);

    const thread = await openai.beta.threads.create();
    await openai.beta.threads.messages.create(thread.id, {
      role: 'user',
      content: `Search driver ${driverId}: ${query}`,
    });
    const run = await openai.beta.threads.runs.create(thread.id, {
      assistant_id: ENV.AGY_ASSISTANT_ID,
    });

    let runStatus = run;
    const startTime = Date.now();

    while (runStatus.status !== 'completed' && runStatus.status !== 'failed') {
      if (Date.now() - startTime > CONFIG.VECTOR_TIMEOUT_MS) return null;
      await new Promise((r) => setTimeout(r, 300));
      runStatus = await openai.beta.threads.runs.retrieve(thread.id, run.id);
    }

    if (runStatus.status === 'failed') return null;

    const messages = await openai.beta.threads.messages.list(thread.id);
    const result = messages.data.find((m) => m.role === 'assistant')?.content?.[0]?.text?.value;

    if (result) {
      redis.set(cacheKey, JSON.stringify(result), 'EX', CONFIG.VECTOR_CACHE_TTL).catch(() => {});
    }

    return result;
  } catch (err) {
    console.error('[VECTOR ERR]', err.message);
    return null;
  }
}

/**
 * Create chat completion (streaming)
 * @param {Array} messages - Chat messages
 * @returns {AsyncIterator}
 */
async function createChatCompletionStream(messages) {
  return openai.chat.completions.create({
    model: CONFIG.CHAT_MODEL,
    messages,
    stream: true,
  });
}

/**
 * Create chat completion (non-streaming)
 * @param {Array} messages - Chat messages
 * @returns {Promise<Object>}
 */
async function createChatCompletion(messages) {
  return openai.chat.completions.create({
    model: CONFIG.CHAT_MODEL,
    messages,
  });
}

/**
 * Extract memories from session using AI
 * @param {Object} memory - Caller memory
 * @returns {Promise<Object|null>}
 */
async function extractMemories(memory) {
  if (!memory?.sessions?.length) return null;

  const session = memory.sessions[memory.sessions.length - 1];
  if (!session.exchanges || session.exchanges.length < CONFIG.MIN_EXCHANGES_FOR_EXTRACTION) {
    return null;
  }

  const EXTRACTION_PROMPT = `You are a memory extraction system for AGY Logistics. Extract MEANINGFUL information.
CATEGORIES: 1.TRIP-IMPACTING 2.SAFETY 3.EQUIPMENT 4.LOAD PROBLEMS 5.CUSTOMER IMPACT 6.DRIVER AVAILABILITY 7.ENTITY CHANGES
SEVERITY: critical|high|medium|low|info
OUTPUT JSON: {"is_meaningful":true/false,"summary":"...","category":"...","severity":"...","entities":{"driver_id":null,"trip_id":null},"reason":"..."}`;

  try {
    let text = '';
    for (const ex of session.exchanges) {
      text += `Driver: ${ex.user}\nAgent: ${ex.assistant}\n\n`;
    }

    const response = await openai.chat.completions.create({
      model: CONFIG.EXTRACTION_MODEL,
      messages: [
        { role: 'system', content: EXTRACTION_PROMPT },
        { role: 'user', content: text },
      ],
      response_format: { type: 'json_object' },
    });

    return JSON.parse(response.choices[0].message.content);
  } catch (err) {
    console.error('[EXTRACT ERR]', err.message);
    return null;
  }
}

module.exports = {
  openai,
  searchVectorStore,
  createChatCompletionStream,
  createChatCompletion,
  extractMemories,
};
