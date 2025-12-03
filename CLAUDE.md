# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AGY Voice Bridge is a voice-enabled AI bridge for AGY Logistics driver communication. It provides OpenAI-compatible chat completions with Redis-backed session memory, real-time trip context injection, violation tracking, AI-powered memory extraction to Airtable, and WebSocket dashboard streaming.

## Commands

```bash
# Install dependencies
npm install

# Start server
npm start

# Development with auto-reload and pretty logs
npm run dev

# Linting
npm run lint
npm run lint:fix

# Formatting
npm run format

# Testing
npm test
npm run test:watch
npm run test:coverage
```

## Architecture

The application is a Node.js/Express server with WebSocket support:

```
index.js                    # Entry point - Express + HTTP server + WebSocket init
src/
├── config/index.js         # CONFIG (model settings, timeouts) and ENV (env vars)
├── middleware/             # Auth, error handling, async wrapper
├── routes/
│   ├── chat.routes.js      # POST /chat/completions, POST /call/end
│   ├── health.routes.js    # GET /health, GET /debug/*
│   └── docs.routes.js      # Swagger UI at /docs
├── services/
│   ├── redis.service.js    # Dual Redis: memory (session) + trip data
│   ├── openai.service.js   # Chat completions, vector search, memory extraction
│   ├── airtable.service.js # Extracted memory storage
│   ├── call.service.js     # Call lifecycle, inactivity timers
│   ├── websocket.service.js # Dashboard event broadcasting
│   └── logger.service.js   # Pino logger
└── utils/
    ├── patterns.js         # Regex patterns, detection functions
    ├── driver.js           # Driver context extraction from request
    ├── context.js          # Context building for LLM
    └── __tests__/          # Jest unit tests
```

## Key Data Flows

**Chat Request Flow** (`POST /chat/completions`):
1. Extract driver context and caller ID from request body
2. Load caller memory from Redis (`memory:{callerId}`)
3. Load trip data from secondary Redis (`driver_trip:{driverId}`)
4. Optional vector search via OpenAI Assistants API
5. Build context and inject into system prompt
6. Call OpenAI (streaming or non-streaming)
7. Store updated memory to Redis
8. Broadcast events to WebSocket clients
9. Check for call ending phrases to trigger completion

**Call Completion Flow**:
1. Triggered by: user ending phrase, inactivity timeout, or `/call/end` webhook
2. Extract memories from session using AI (JSON response format)
3. If meaningful, save to Airtable with category/severity/department
4. Broadcast extraction results to dashboard

## Environment Variables

Required: `REDIS_URL`, `OPENAI_API_KEY`, `AIRTABLE_API_KEY`, `AIRTABLE_BASE_ID`, `AIRTABLE_TABLE`

Optional: `PORT` (8080), `REDIS_TRIP_URL`, `AGY_ASSISTANT_ID`, `API_KEY`

## Redis Keys

- `memory:{callerId}` - Session memory with exchanges (TTL: 7 days)
- `driver_trip:{driverId}` - Trip data from secondary Redis
- `vector_cache:{driverId}:{query}` - Vector search cache (TTL: 10 min)

## Testing

Tests are in `src/utils/__tests__/`. Run a single test file:
```bash
npx jest src/utils/__tests__/patterns.test.js
```

## Code Style

- ESLint with Prettier integration
- Use `function` declarations (not arrow functions for module-level)
- Unused args prefixed with `_` are allowed
- No `var`, prefer `const`
- Strict equality (`===`) required
