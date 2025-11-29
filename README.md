# AGY Voice Bridge

Voice-enabled AI bridge for AGY Logistics driver communication system. Provides real-time chat completions with memory, trip context, and violation tracking.

**Version:** 5.8.7 (Performance Optimized)

## Features

- **Chat Completions API** - OpenAI-compatible endpoint with streaming support
- **Session Memory** - Redis-backed conversation memory with automatic session management
- **Trip Context** - Real-time driver trip data injection from secondary Redis
- **Violation Handling** - Driver violation context for targeted calls
- **Vector Search** - OpenAI Assistants API integration for knowledge base queries
- **Memory Extraction** - AI-powered extraction of meaningful conversations to Airtable
- **Call Lifecycle** - Automatic call completion detection and processing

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

# Development mode (if nodemon configured)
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

Returns service health status including Redis connectivity.

**Response:**
```json
{
  "status": "healthy",
  "version": "5.8.7",
  "redis": {
    "memory": "ok",
    "trip": "ok"
  }
}
```

### Debug Endpoints

```
GET /debug/memory/:callerId  - View caller memory
GET /debug/trip/:driverId    - View driver trip data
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
│                     AGY Voice Bridge                        │
├─────────────────────────────────────────────────────────────┤
│  POST /chat/completions                                     │
│    ├── Extract driver context                               │
│    ├── Load memory (Redis)                                  │
│    ├── Load trip data (Redis Trip)                          │
│    ├── Vector search (if needed)                            │
│    ├── Build context                                        │
│    ├── OpenAI completion (stream/non-stream)                │
│    ├── Store memory                                         │
│    └── Check call ending                                    │
├─────────────────────────────────────────────────────────────┤
│  Call Completion                                            │
│    ├── Extract memories (AI)                                │
│    └── Save to Airtable (if meaningful)                     │
└─────────────────────────────────────────────────────────────┘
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

## Trip Data Format

Expected format in Redis (key: `driver_trip:{driverId}`):

```json
{
  "pickupCity": "Chicago",
  "deliveryCity": "Detroit",
  "shipperName": "ABC Corp",
  "destinationName": "XYZ Inc",
  "status": "in_transit",
  "location": "I-94 Mile 45",
  "currentSpeed": 65,
  "milesLeft": 150,
  "truckId": "12345",
  "fuelPercent": 75,
  "trailerCheck": "🟢",
  "dispatcher": "John",
  "etaBuffer": "On Time",
  "deliveryEarliest": "14:00",
  "deliveryLatest": "16:00",
  "tempSetPoint": 35,
  "reeferMode": "Continuous",
  "customer": "Customer ABC",
  "loadedMiles": 280
}
```

## License

Proprietary - AGY Logistics
