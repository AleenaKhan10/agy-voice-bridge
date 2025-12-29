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
  isSimpleMessage,
  buildContext,
  formatDirectoryContext,
  isUserEnding,
} = require('../utils');
const {
  loadMemory,
  storeMemory,
  loadTripData,
  loadDriverProfile,
  loadAssignedTrips,
  loadRcDirectory,
  searchVectorStore,
  createChatCompletionStream,
  createChatCompletion,
  handleCallCompletion,
  resetInactivityTimer,
  scheduleCallCompletion,
  runPeriodicExtraction,
  broadcast,
  trackCall,
  loadRecentMemories,
  searchMemories,
  buildProfileContext,
  preWarmCache,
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

    const callerId = getCallerId(req, req.body);
    const sessionInfo = getSessionId(req, req.body);
    const driverContext = extractDriverContext(req.body);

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

    // Allow upstream to pass driver id via header `x-driver-id`
    const headerDriverId = req.headers?.['x-driver-id'] || req.headers?.['X-Driver-Id'] || null;

    // Run Redis + Supabase calls in parallel when headerDriverId is available
    const dataStart = Date.now();
    let memory, tripData, assignedTrips, driverProfile, recentMemories, directory;

    if (headerDriverId) {
      // Parallel fetch - saves ~270ms
      const [memoryResult, tripResult, assignedResult, profileResult, memoriesResult, directoryResult] = await Promise.all([
        loadMemory(callerId),
        loadTripData(headerDriverId),
        loadAssignedTrips(headerDriverId),
        loadDriverProfile(headerDriverId),
        loadRecentMemories(headerDriverId, 30, 5),
        loadRcDirectory(),
      ]);
      memory = memoryResult;
      tripData = tripResult;
      assignedTrips = assignedResult;
      driverProfile = profileResult;
      recentMemories = memoriesResult;
      directory = directoryResult;
    } else {
      // Sequential fetch - need memory first to get driverId
      memory = await loadMemory(callerId);
      const memoryDriverId = memory ? memory.driver_id : null;

      if (memoryDriverId) {
        const [tripResult, assignedResult, profileResult, memoriesResult, directoryResult] = await Promise.all([
          loadTripData(memoryDriverId),
          loadAssignedTrips(memoryDriverId),
          loadDriverProfile(memoryDriverId),
          loadRecentMemories(memoryDriverId, 30, 5),
          loadRcDirectory(),
        ]);
        tripData = tripResult;
        assignedTrips = assignedResult;
        driverProfile = profileResult;
        recentMemories = memoriesResult;
        directory = directoryResult;
      } else {
        tripData = null;
        assignedTrips = [];
        driverProfile = null;
        recentMemories = [];
        directory = await loadRcDirectory();
      }
    }
    const dataTime = Date.now() - dataStart;

    const driverId = headerDriverId || (memory ? memory.driver_id : null);

    // OPTIMIZATION: Pre-warm cache for future requests if driver ID is known
    if (driverId) {
      preWarmCache(driverId);
    }

    let userMsg = '';
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        userMsg = messages[i].content || '';
        break;
      }
    }

    let tripId = detectTripId(messages);

    // Fallback 1: Get tripId from tripData (driver's current active trip)
    if (!tripId && tripData?.tripId) {
      tripId = tripData.tripId;
    }

    // Fallback 2: Get tripId from memory's last session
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
        data_fetch_ms: dataTime,
        has_profile: !!driverProfile,
        memories_count: recentMemories.length,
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
      data_fetch_ms: dataTime,
      has_profile: !!driverProfile,
      recent_memories: recentMemories.length,
      messages: messages,
    });

    // Track active call with session
    trackCall(callerId, driverId, sessionInfo.session_id);

    // Run vector search and memory search in parallel (saves ~1.7s)
    // Skip both for simple messages (greetings, yes/no, etc.)
    const isSimple = isSimpleMessage(userMsg);
    const shouldSearchVector = !isSimple && needsVectorSearch(userMsg);
    const shouldSearchMemories = !isSimple && driverId && userMsg.length > 20 && recentMemories.length > 0;

    const [vectorResults, relevantMemories] = await Promise.all([
      shouldSearchVector && driverId ? searchVectorStore(userMsg, driverId) : Promise.resolve(null),
      shouldSearchMemories ? searchMemories(driverId, userMsg, { limit: 3, daysBack: 90 }) : Promise.resolve([]),
    ]);

    // Build personal context from Redis profile
    const personalContext = buildProfileContext(driverProfile, recentMemories, relevantMemories);

    // Build directory context for call transfers
    log.info({
      directoryLoaded: !!directory,
      directoryCount: directory ? directory.length : 0,
      callerId: callerId
    }, '[RC_DIRECTORY] Building directory context for chat request');

    const directoryContext = formatDirectoryContext(directory);

    log.info({
      directoryContextLength: directoryContext.length,
      hasDirectoryContext: directoryContext.length > 0,
      preview: directoryContext.substring(0, 200)
    }, '[RC_DIRECTORY] Directory context built');

    // Build operational context (trip, session memory, vector search, assigned trips)
    const operationalContext = buildContext(memory, vectorResults, tripData, assignedTrips);

    // Combine contexts: personal + directory + operational
    const context = personalContext + directoryContext + operationalContext;

    log.info({
      personalContextLen: personalContext.length,
      directoryContextLen: directoryContext.length,
      operationalContextLen: operationalContext.length,
      totalContextLen: context.length
    }, '[CONTEXT] Combined context lengths');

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

    // Log the final system prompt
    const finalSystemPrompt = gptMessages.find(m => m.role === 'system');
    if (finalSystemPrompt) {
      log.debug({
        callerId: callerId,
        systemPromptLength: finalSystemPrompt.content.length,
        systemPrompt: finalSystemPrompt.content,
      }, 'Final system prompt');
    }

    resetInactivityTimer(callerId);

    if (stream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.flushHeaders();

      const response = await createChatCompletionStream(gptMessages, openaiOptions);

      let fullResp = '';
      let firstChunk = true;
      const t2 = Date.now();

      for await (const chunk of response) {
        if (firstChunk) {
          const ttfb = Date.now() - t2;
          log.debug({ caller_id: callerId, ttfb_ms: ttfb }, 'LLM first chunk');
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

      // Run periodic extraction in background (non-blocking)
      if (driverId && memory) {
        const exchangeCount = (memory.sessions && memory.sessions.length > 0)
          ? (memory.sessions[memory.sessions.length - 1].exchanges?.length || 0) + 1
          : 1;
        runPeriodicExtraction(callerId, driverId, memory, exchangeCount);
      }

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

      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }
      log.info(
        { caller_id: callerId, driver_id: driverId, session_id: sessionInfo.session_id, total_ms: totalTime, stream: true },
        'Chat completed'
      );
    } else {
      const response = await createChatCompletion(gptMessages, openaiOptions);
      const assistantMsg = response.choices[0].message.content;

      const totalTime = Date.now() - start;

      storeMemory(callerId, userMsg, assistantMsg, driverId, tripId, memory);

      // Run periodic extraction in background (non-blocking)
      if (driverId && memory) {
        const exchangeCount = (memory.sessions && memory.sessions.length > 0)
          ? (memory.sessions[memory.sessions.length - 1].exchanges?.length || 0) + 1
          : 1;
        runPeriodicExtraction(callerId, driverId, memory, exchangeCount);
      }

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

      if (isUserEnding(userMsg)) {
        scheduleCallCompletion(callerId, 'user_ended');
      }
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
    // Priority: x-driver-id header > external_number > getCallerId fallback
    // This ensures we use the same caller ID as the chat requests
    const headerDriverId = req.headers?.['x-driver-id'] || req.headers?.['X-Driver-Id'] || null;
    const externalNumber = req.body?.data?.metadata?.phone_call?.external_number;
    const callerId = headerDriverId || externalNumber || getCallerId(req, req.body);

    log.info({ caller_id: callerId, header_driver_id: headerDriverId, external_number: externalNumber }, 'Call end webhook received');

    // Respond immediately, run extraction in background
    res.json({ success: true });

    // Run extraction async (non-blocking)
    handleCallCompletion(callerId, 'webhook').catch(function (err) {
      log.error({ caller_id: callerId, err: err.message }, 'Background call completion failed');
    });
  })
);

module.exports = router;
