# AGY Voice Bridge

Voice-enabled AI bridge for AGY Logistics driver communication system. Provides real-time chat completions with memory, trip context, violation tracking, and WebSocket dashboard.

**Version:** 5.9.0 (WebSocket Dashboard)

## Features

- **Chat Completions API** - OpenAI-compatible endpoint with streaming support
- **Session Memory** - Redis-backed conversation memory with automatic session management
- **Trip Context** - Real-time driver trip data injection from secondary Redis
- **Violation Handling** - Driver violation context for targeted calls
- **Vector Search** - OpenAI Assistants API integration for knowledge base queries
- **Memory Extraction** - AI-powered extraction of meaningful conversations to Airtable
- **Call Lifecycle** - Automatic call completion detection and processing
- **WebSocket Dashboard** - Real-time event streaming for frontend dashboards

## Prerequisites

- Node.js 18+
- Redis instance (for session memory)
- OpenAI API key
- Airtable account (for memory storage)

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Server port (default: 8080) |
| `REDIS_URL` | Yes | Redis connection URL for session memory |
| `REDIS_TRIP_URL` | No | Secondary Redis URL for trip data |
| `OPENAI_API_KEY` | Yes | OpenAI API key |
| `AGY_ASSISTANT_ID` | No | OpenAI Assistant ID for vector search |
| `AIRTABLE_API_KEY` | Yes | Airtable API key |
| `AIRTABLE_BASE_ID` | Yes | Airtable base ID |
| `AIRTABLE_TABLE` | Yes | Airtable table name |

## Installation

```bash
# Install dependencies
npm install

# Start the server
npm start

# Development mode (with auto-reload)
npm run dev
```

## API Endpoints

### Chat Completions

```
POST /chat/completions
```

OpenAI-compatible chat completions endpoint with memory and context injection.

**Request Body:**
```json
{
  "messages": [
    {"role": "system", "content": "You are AGY assistant..."},
    {"role": "user", "content": "Hello"}
  ],
  "stream": true,
  "driver_id": "123Andy",
  "driver_name": "Andy Smith",
  "call_type": "general",
  "violations": [],
  "custom_rules": ""
}
```

**Alternative driver format:**
```json
{
  "messages": [...],
  "drivers": [{
    "driverId": "123Andy",
    "driverName": "Andy Smith",
    "phoneNumber": "+1234567890",
    "violations": {
      "violationDetails": [
        {"type": "VIOLATION", "description": "Speeding"}
      ]
    },
    "customRules": "Special handling instructions"
  }]
}
```

### Call End Webhook

```
POST /call/end
```

Trigger call completion processing (memory extraction).

### Health Check

```
GET /health
```

Returns service health status including Redis connectivity and WebSocket clients.

**Response:**
```json
{
  "status": "healthy",
  "version": "5.9.0",
  "redis": {
    "memory": "ok",
    "trip": "ok"
  },
  "websocket_clients": 2,
  "active_calls": 1
}
```

### Debug Endpoints

```
GET /debug/memory/:callerId  - View caller memory
GET /debug/trip/:driverId    - View driver trip data
GET /debug/active            - View active calls and WebSocket clients
```

## WebSocket Dashboard

Connect to `ws://localhost:8080/stream` for real-time event streaming.

### Event Types

| Event | Description |
|-------|-------------|
| `connected` | Connection established |
| `request` | New chat request received |
| `response` | Chat response sent |
| `call_complete` | Call ended |
| `extract` | Memory extraction completed |
| `memory_created` | Airtable record created |
| `airtable_skip` | Extraction skipped (not meaningful) |
| `error` | Error occurred |

### Example Events

**Connection:**
```json
{
  "type": "connected",
  "version": "5.9.0",
  "timestamp": "2024-01-01T00:00:00.000Z"
}
```

**Request:**
```json
{
  "type": "request",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "caller_id": "1234567890",
  "driver_id": "123Andy",
  "message": "I'm running late...",
  "redis_ms": 5
}
```

**Memory Created:**
```json
{
  "type": "memory_created",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "record_id": "rec123...",
  "driver_id": "123Andy",
  "trip_id": "TR-1234567890-01",
  "category": "InTransit",
  "severity": "medium",
  "summary": "Driver running 30 minutes late due to traffic."
}
```

## Configuration

Default configuration values (in `CONFIG` object):

| Setting | Value | Description |
|---------|-------|-------------|
| `CHAT_MODEL` | gpt-5.1 | Model for chat completions |
| `EXTRACTION_MODEL` | gpt-5.1 | Model for memory extraction |
| `MEMORY_TTL` | 604800 | Memory TTL in seconds (7 days) |
| `SESSION_GAP_MS` | 600000 | New session threshold (10 min) |
| `VECTOR_CACHE_TTL` | 600 | Vector search cache TTL (10 min) |
| `VECTOR_TIMEOUT_MS` | 3000 | Vector search timeout (3 sec) |
| `COMPLETION_DELAY_MS` | 5000 | Delay before call completion (5 sec) |
| `INACTIVITY_TIMEOUT_MS` | 30000 | Inactivity timeout (30 sec) |
| `MIN_EXCHANGES_FOR_EXTRACTION` | 2 | Min exchanges for extraction |

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                AGY Voice Bridge v5.9.0                      │
├─────────────────────────────────────────────────────────────┤
│  WebSocket /stream                                          │
│    └── Real-time event broadcasting to dashboards           │
├─────────────────────────────────────────────────────────────┤
│  POST /chat/completions                                     │
│    ├── Extract driver context                               │
│    ├── Load memory (Redis)                                  │
│    ├── Load trip data (Redis Trip)                          │
│    ├── Vector search (if needed)                            │
│    ├── Build context                                        │
│    ├── OpenAI completion (stream/non-stream)                │
│    ├── Store memory                                         │
│    ├── Broadcast events                                     │
│    └── Check call ending                                    │
├─────────────────────────────────────────────────────────────┤
│  Call Completion                                            │
│    ├── Extract memories (AI)                                │
│    ├── Broadcast extraction result                          │
│    └── Save to Airtable (if meaningful)                     │
└─────────────────────────────────────────────────────────────┘
```

## Project Structure

```
agy-voice-bridge/
├── index.js              # Entry point (32 lines)
├── package.json
├── README.md
├── .eslintrc.json
├── .prettierrc
└── src/
    ├── config/
    │   └── index.js      # Configuration and env validation
    ├── utils/
    │   ├── patterns.js   # Regex patterns, detection functions
    │   ├── driver.js     # Driver context extraction
    │   ├── context.js    # Context formatting
    │   └── index.js
    ├── services/
    │   ├── redis.service.js     # Memory and trip data
    │   ├── openai.service.js    # Chat and extraction
    │   ├── airtable.service.js  # Record storage
    │   ├── call.service.js      # Call lifecycle
    │   ├── websocket.service.js # Dashboard broadcasting
    │   └── index.js
    └── routes/
        ├── chat.routes.js    # /chat/completions, /call/end
        ├── health.routes.js  # /, /health, /debug/*
        └── index.js
```

## Memory Structure

```json
{
  "caller_id": "1234567890",
  "driver_id": "123Andy",
  "sessions": [
    {
      "session_id": "session_1234567890",
      "started_at": "2024-01-01T00:00:00.000Z",
      "last_activity": 1234567890,
      "trip_ids": ["TR-1234567890-01"],
      "exchanges": [
        {
          "timestamp": "2024-01-01T00:00:00.000Z",
          "user": "Hello",
          "assistant": "Hi, how can I help?"
        }
      ]
    }
  ],
  "created_at": "2024-01-01T00:00:00.000Z",
  "updated_at": "2024-01-01T00:00:00.000Z"
}
```

## Airtable Record Fields

| Field | Description |
|-------|-------------|
| `Driver ID` | Driver identifier (e.g., 123Andy) |
| `Trip ID` | Trip identifier (e.g., TR-1234567890-01) |
| `Truck ID` | Truck number (optional) |
| `Trailer ID` | Trailer ID (optional) |
| `Customer ID` | Customer ID (optional) |
| `Content` | Summary of the call |
| `Category` | Delivery, Pickup, Complaint, Inquiry, InTransit, Accident |
| `Severity` | info, low, medium, high, critical |
| `Department` | dispatch, safety, maintenance, billing, recruiting, general |
| `Status` | open (default) |
| `Timestamp` | ISO timestamp |
| `Interaction Type` | phone_call |
| `Source System` | 11labs |

## License

Proprietary - AGY Logistics
