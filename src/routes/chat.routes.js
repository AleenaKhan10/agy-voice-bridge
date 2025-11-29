'use strict';

const express = require('express');
const { CONFIG } = require('../config');
const {
  extractDriverContext,
  getCallerId,
  detectTripId,
  needsVectorSearch,
  buildContext,
  isUserEnding,
} = require('../utils');
const {
  loadMemory,
  storeMemory,
  loadTripData,
  searchVectorStore,
  createChatCompletionStream,
  createChatCompletion,
  handleCallCompletion,
  resetInactivityTimer,
  scheduleCallCompletion,
} = require('../services');

const router = express.Router();

/**
 * POST /chat/completions
 * OpenAI-compatible chat completions endpoint
 */
router.post('/chat/completions', async (req, res) => {
  const { messages, stream } = req.body;
  const start = Date.now();
  const callerId = getCallerId(req, req.body);
  const driverContext = extractDriverContext(req.body);

  try {
    // Load memory and trip data
    const t0 = Date.now();
    const memoryPromise = loadMemory(callerId);
    const driverIdFromContext = driverContext?.driverId;

    const memory = await memoryPromise;
    const driverId = driverIdFromContext || memory?.driver_id;

    const tripData = driverId ? await loadTripData(driverId) : null;
    const t1 = Date.now();

    const userMsg = messages?.filter((m) => m.role === 'user').slice(-1)[0]?.content || '';
    const tripId = detectTripId(messages) || memory?.sessions?.slice(-1)[0]?.trip_ids?.slice(-1)[0];

    console.log(`[REQ] ${userMsg.substring(0, 40)} ${driverId ? '✓' + driverId : ''} [redis:${t1 - t0}ms]`);

    // Vector search only if needed
    const shouldSearchVector = needsVectorSearch(userMsg);
    const vectorResults = shouldSearchVector && driverId ? await searchVectorStore(userMsg, driverId) : null;

    // Build context and messages
    const context = buildContext(memory, vectorResults, tripData, driverContext);
    const gptMessages = [...messages];
    const sysIdx = gptMessages.findIndex((m) => m.role === 'system');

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

      const response = await createChatCompletionStream(gptMessages);
      let fullResp = '';
      let firstChunk = true;

      for await (const chunk of response) {
        if (firstChunk) {
          console.log(`[LLM FIRST] ${Date.now() - t2}ms`);
          firstChunk = false;
        }
        const content = chunk.choices[0]?.delta?.content || '';
        fullResp += content;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      }

      res.write('data: [DONE]\n\n');
      res.end();

      // Fire and forget
      storeMemory(callerId, userMsg, fullResp, driverId, tripId, memory);
      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }

      console.log(`[DONE] ${Date.now() - start}ms total`);
    } else {
      const response = await createChatCompletion(gptMessages);
      console.log(`[LLM] ${Date.now() - t2}ms`);

      const assistantMsg = response.choices[0].message.content;
      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);

      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }

      console.log(`[DONE] ${Date.now() - start}ms total`);
      res.json({ ...response, model: CONFIG.CHAT_MODEL });
    }
  } catch (err) {
    console.error('[CHAT ERR]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /call/end
 * Webhook for call completion
 */
router.post('/call/end', async (req, res) => {
  await handleCallCompletion(getCallerId(req, req.body), 'webhook');
  res.json({ success: true });
});

module.exports = router;
