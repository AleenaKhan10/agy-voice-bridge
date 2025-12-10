# Copilot Instructions for AGY Voice Bridge

## Project Overview
- **Purpose:** Voice-enabled AI bridge for AGY Logistics driver communication. Provides OpenAI-compatible chat completions, Redis-backed session memory, real-time trip context, violation tracking, AI-powered memory extraction to Airtable, and WebSocket dashboard streaming.
- **Stack:** Node.js (Express), WebSocket, Redis, Airtable, OpenAI API.

## Architecture & Key Components
- `index.js`: Main entry. Sets up Express, HTTP server, and WebSocket.
- `src/config/index.js`: Loads config, environment variables, and model settings.
- `src/middleware/`: Auth, error handling, async wrappers.
- `src/routes/`: 
  - `chat.routes.js`: POST `/chat/completions` (OpenAI-compatible), POST `/call/end`.
  - `health.routes.js`: Health/debug endpoints.
  - `docs.routes.js`: Swagger UI at `/docs`.
- `src/services/`:
  - `redis.service.js`: Dual Redis (session memory, trip data).
  - `openai.service.js`: Chat completions, vector search, memory extraction.
  - `airtable.service.js`: Stores extracted memory.
  - `call.service.js`: Call lifecycle, inactivity timers.
  - `websocket.service.js`: Dashboard event broadcasting.
  - `logger.service.js`: Pino logger.
- `src/utils/`: Regex patterns, driver/context extraction, context building for LLMs.
- `src/utils/__tests__/`: Jest unit tests for utilities.

## Developer Workflows
- **Install:** `npm install`
- **Start:** `npm start`
- **Dev mode (auto-reload):** `npm run dev`
- **Lint:** `npm run lint` / `npm run lint:fix`
- **Format:** `npm run format`
- **Test:** `npm test` / `npm run test:watch` / `npm run test:coverage`

## Patterns & Conventions
- **Session Memory:** All chat sessions use Redis for context/memory. See `redis.service.js` and `openai.service.js`.
- **Context Injection:** Trip/violation context is injected into LLM prompts. See `context.js`, `driver.js`, and `patterns.js`.
- **Error Handling:** Centralized in `middleware/errorHandler.js`.
- **Logging:** Use `logger.service.js` (Pino) for all logs.
- **Testing:** Utilities are tested with Jest in `src/utils/__tests__/`.
- **API Compatibility:** `/chat/completions` mimics OpenAI API, but adds AGY-specific context.

## Integration Points
- **Redis:** Two connections (session memory, trip data). URLs via env vars.
- **OpenAI:** Used for chat completions, vector search, and memory extraction.
- **Airtable:** Stores extracted conversation memory.
- **WebSocket:** Real-time dashboard event streaming.

## Examples
- To add a new context feature, update `context.js` and ensure it is injected in `openai.service.js`.
- To add a new dashboard event, extend `websocket.service.js` and update the frontend dashboard.

## References
- See `README.md` and `CLAUDE.md` for more details and command examples.
- For API docs, see `docs/openapi.yaml` and `/docs` route.
