'use strict';

const express = require('express');
const { CONFIG } = require('../config');
const { logger } = require('../services/logger.service');
const { asyncHandler } = require('../middleware');
const {
  extractDriverContext,
  getCallerId,
  getSessionId,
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
const log = logger.child({ module: 'chat-routes' });

/**
 * POST /chat/completions
 * OpenAI-compatible chat completions endpoint
 */
router.post(
  '/chat/completions',
  asyncHandler(async function (req, res) {
    const messages = req.body.messages;
    const stream = req.body.stream;
    const start = Date.now();
    const callerId = getCallerId(req, req.body); // mobile number of the driver(need to review for inbound)
    const sessionInfo = getSessionId(req, req.body);
    const driverContext = extractDriverContext(req.body); // Extract driver details from request body

    // Extract OpenAI parameters (tools, temperature, max_tokens, etc.)
    const openaiOptions = {};
    if (req.body.tools) openaiOptions.tools = req.body.tools;
    if (req.body.tool_choice) openaiOptions.tool_choice = req.body.tool_choice;
    if (req.body.parallel_tool_calls !== undefined) openaiOptions.parallel_tool_calls = req.body.parallel_tool_calls;
    if (req.body.temperature !== undefined) openaiOptions.temperature = req.body.temperature;
    // Convert max_tokens to max_completion_tokens for newer models
    if (req.body.max_tokens) openaiOptions.max_completion_tokens = req.body.max_tokens;
    if (req.body.max_completion_tokens) openaiOptions.max_completion_tokens = req.body.max_completion_tokens;
    if (req.body.top_p !== undefined) openaiOptions.top_p = req.body.top_p;
    if (req.body.frequency_penalty !== undefined) openaiOptions.frequency_penalty = req.body.frequency_penalty;
    if (req.body.presence_penalty !== undefined) openaiOptions.presence_penalty = req.body.presence_penalty;
    if (req.body.stream_options) openaiOptions.stream_options = req.body.stream_options;

    const t0 = Date.now();
    const memory = await loadMemory(callerId);
    console.log(memory?.sessions, memory?.driver_id, 'memory of the caller');
    // Allow upstream to pass driver id via header `x-driver-id`
    const headerDriverId = req.headers?.['x-driver-id'] || req.headers?.['X-Driver-Id'] || null;
    const driverId = headerDriverId || (memory ? memory.driver_id : null);
    const tripData = driverId ? await loadTripData(driverId) : null;
    console.log(tripData, 'trip data');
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

    log.info(
      {
        caller_id: callerId,
        driver_id: driverId,
        session_id: sessionInfo.session_id,
        session_type: sessionInfo.session_type,
        redis_ms: redisTime,
        message_preview: userMsg.substring(0, 40),
      },
      'Chat request received'
    );

    // Broadcast request with session info and driver details
    broadcast('request', {
      session_id: sessionInfo.session_id,
      session_type: sessionInfo.session_type,
      caller_id: callerId,
      driver_id: driverId,
      driver_name: driverContext?.driverName || null,
      phone_number: driverContext?.phoneNumber || callerId,
      call_type: driverContext?.callType || 'general',
      violations: driverContext?.violations || null,
      custom_rules: driverContext?.customRules || null,
      trip_id: tripId,
      message: userMsg.substring(0, 100),
      redis_ms: redisTime,
      messages: messages,
    });

    // Track active call with session
    trackCall(callerId, driverId, sessionInfo.session_id);

    const shouldSearchVector = needsVectorSearch(userMsg);
    const vectorResults = shouldSearchVector && driverId ? await searchVectorStore(userMsg, driverId) : null;

    console.log(vectorResults, 'vector results');
    const context = buildContext(memory, vectorResults, tripData);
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

      const response = await createChatCompletionStream(gptMessages, openaiOptions);
      let fullResp = '';
      let firstChunk = true;

      for await (const chunk of response) {
        if (firstChunk) {
          log.debug({ caller_id: callerId, ttfb_ms: Date.now() - t2 }, 'LLM first chunk');
          firstChunk = false;
        }
        const content =
          chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content
            ? chunk.choices[0].delta.content
            : '';
        fullResp += content;
        res.write('data: ' + JSON.stringify(chunk) + '\n\n');
      }

      res.write('data: [DONE]\n\n');
      res.end();

      const totalTime = Date.now() - start;
      storeMemory(callerId, userMsg, fullResp, driverId, tripId, memory);

      // Broadcast response with session info and driver details
      broadcast('response', {
        session_id: sessionInfo.session_id,
        session_type: sessionInfo.session_type,
        caller_id: callerId,
        driver_id: driverId,
        driver_name: driverContext?.driverName || null,
        phone_number: driverContext?.phoneNumber || callerId,
        latency_ms: totalTime,
        message: fullResp,
        messages: gptMessages,
      });

      // if (isUserEnding(userMsg)) {
      //   scheduleCallCompletion(callerId, 'user_ended');
      // }
      log.info(
        { caller_id: callerId, driver_id: driverId, session_id: sessionInfo.session_id, total_ms: totalTime, stream: true },
        'Chat completed'
      );
    } else {
      const response = await createChatCompletion(gptMessages, openaiOptions);
      const llmTime = Date.now() - t2;
      log.debug({ caller_id: callerId, llm_ms: llmTime }, 'LLM response');
      const assistantMsg = response.choices[0].message.content;
      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);

      const totalTime = Date.now() - start;

      // Broadcast response with session info
      broadcast('response', {
        session_id: sessionInfo.session_id,
        session_type: sessionInfo.session_type,
        caller_id: callerId,
        driver_id: driverId,
        driver_name: driverContext?.driverName || null,
        phone_number: driverContext?.phoneNumber || callerId,
        latency_ms: totalTime,
        message: assistantMsg,
        messages: gptMessages,
      });

      // if (isUserEnding(userMsg)) {
      //   scheduleCallCompletion(callerId, 'user_ended');
      // }
      log.info(
        { caller_id: callerId, driver_id: driverId, session_id: sessionInfo.session_id, total_ms: totalTime, stream: false },
        'Chat completed'
      );
      res.json({
        id: response.id,
        object: response.object,
        created: response.created,
        model: CONFIG.CHAT_MODEL,
        choices: response.choices,
        usage: response.usage,
      });
    }
  })
);

/**
 * POST /call/end
 * Webhook for call completion
 */
/** phone_call: {
  direction: 'outbound',
  phone_number_id: 'phnum_5601kady6emcepp9y1tzbs86kf4q',
  agent_number: '+12196541054',
  external_number: '+13178006318',
  type: 'twilio',
  stream_sid: 'MZd0db13786c1444b5c3e929706f5a3a92',
  call_sid: 'CA6ed5e4b90f8dbaa0f487e0ceb3268acf'
} */
router.post(
  '/call/end',
  asyncHandler(async function (req, res) {
    console.log(req.body, req.headers, req.body?.data?.metadata?.phone_call?.external_number, 'call end webhook received');
    // used for outbound only
    const callerId = req.body?.data?.metadata?.phone_call?.external_number || getCallerId(req, req.body);
    log.info({ caller_id: callerId }, 'Call end webhook received');
    await handleCallCompletion(callerId, 'webhook');
    res.json({ success: true });
  })
);

module.exports = router;
