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
  broadcast,
  trackCall,
} = require('../services');

const router = express.Router();

/**
 * POST /chat/completions
 * OpenAI-compatible chat completions endpoint
 */
router.post('/chat/completions', async function (req, res) {
  const messages = req.body.messages;
  const stream = req.body.stream;
  const start = Date.now();
  const callerId = getCallerId(req, req.body);
  const driverContext = extractDriverContext(req.body);

  try {
    const t0 = Date.now();
    const memory = await loadMemory(callerId);
    const driverIdFromContext = driverContext ? driverContext.driverId : null;
    const driverId = driverIdFromContext || (memory ? memory.driver_id : null);
    const tripData = driverId ? await loadTripData(driverId) : null;
    const redisTime = Date.now() - t0;

    let userMsg = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        userMsg = messages[i].content || '';
        break;
      }
    }

    let tripId = detectTripId(messages);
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
      redis_ms: redisTime,
    });

    // Track active call
    trackCall(callerId, driverId);

    const shouldSearchVector = needsVectorSearch(userMsg);
    const vectorResults = shouldSearchVector && driverId ? await searchVectorStore(userMsg, driverId) : null;

    const context = buildContext(memory, vectorResults, tripData, driverContext);
    const gptMessages = messages.slice();
    let sysIdx = -1;
    for (let i = 0; i < gptMessages.length; i++) {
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

      const response = await createChatCompletionStream(gptMessages);
      let fullResp = '';
      let firstChunk = true;

      for await (const chunk of response) {
        if (firstChunk) {
          console.log('[LLM FIRST] ' + (Date.now() - t2) + 'ms');
          firstChunk = false;
        }
        const content =
          chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content
            ? chunk.choices[0].delta.content
            : '';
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
        latency_ms: totalTime,
      });

      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }
      console.log('[DONE] ' + totalTime + 'ms');
    } else {
      const response = await createChatCompletion(gptMessages);
      console.log('[LLM] ' + (Date.now() - t2) + 'ms');
      const assistantMsg = response.choices[0].message.content;
      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);

      const totalTime = Date.now() - start;

      // Broadcast response
      broadcast('response', {
        caller_id: callerId,
        driver_id: driverId,
        latency_ms: totalTime,
      });

      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }
      console.log('[DONE] ' + totalTime + 'ms');
      res.json({
        id: response.id,
        object: response.object,
        created: response.created,
        model: CONFIG.CHAT_MODEL,
        choices: response.choices,
        usage: response.usage,
      });
    }
  } catch (err) {
    console.error('[CHAT ERR]', err.message);
    broadcast('error', { caller_id: callerId, message: err.message });
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /call/end
 * Webhook for call completion
 */
router.post('/call/end', async function (req, res) {
  await handleCallCompletion(getCallerId(req, req.body), 'webhook');
  res.json({ success: true });
});

module.exports = router;
