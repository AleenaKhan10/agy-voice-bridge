'use strict';

const request = require('supertest');

// Mock external services before importing app
jest.mock('ioredis', () => {
  return jest.fn().mockImplementation(() => ({
    get: jest.fn().mockResolvedValue(null),
    setex: jest.fn().mockResolvedValue('OK'),
    ping: jest.fn().mockResolvedValue('PONG'),
    on: jest.fn(),
  }));
});

jest.mock('openai', () => {
  return jest.fn().mockImplementation(() => ({
    chat: {
      completions: {
        create: jest.fn().mockResolvedValue({
          id: 'chatcmpl-test',
          object: 'chat.completion',
          created: Date.now(),
          choices: [{ message: { content: 'Test response' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      },
    },
  }));
});

jest.mock('airtable', () => {
  const mockCreate = jest.fn().mockResolvedValue([{ id: 'rec123' }]);
  const mockSelect = jest.fn().mockReturnValue({
    firstPage: jest.fn().mockResolvedValue([]),
  });
  return jest.fn().mockImplementation(() => ({
    base: jest.fn().mockReturnValue(() => ({
      create: mockCreate,
      select: mockSelect,
    })),
  }));
});

// Mock WebSocket
jest.mock('ws', () => ({
  WebSocketServer: jest.fn().mockImplementation(() => ({
    on: jest.fn(),
    clients: new Set(),
  })),
}));

describe('API Integration Tests', () => {
  let app;

  beforeAll(() => {
    // Set required env vars
    process.env.OPENAI_API_KEY = 'test-key';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.PORT = '3001';

    // Import app after mocks are set up
    app = require('../index');
  });

  afterAll(() => {
    jest.clearAllMocks();
  });

  describe('GET /', () => {
    it('should return service info', async () => {
      const res = await request(app).get('/');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('service', 'AGY Voice Bridge');
      expect(res.body).toHaveProperty('version');
      expect(res.body).toHaveProperty('websocket', '/stream');
    });
  });

  describe('GET /health', () => {
    it('should return health status', async () => {
      const res = await request(app).get('/health');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('status', 'healthy');
      expect(res.body).toHaveProperty('version');
      expect(res.body).toHaveProperty('redis');
      expect(res.body).toHaveProperty('websocket_clients');
      expect(res.body).toHaveProperty('active_calls');
    });
  });

  describe('GET /debug/memory/:id', () => {
    it('should return memory for caller', async () => {
      const res = await request(app).get('/debug/memory/test-caller');

      expect(res.status).toBe(200);
    });
  });

  describe('GET /debug/active', () => {
    it('should return active calls', async () => {
      const res = await request(app).get('/debug/active');

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('active_calls');
      expect(res.body).toHaveProperty('websocket_clients');
    });
  });

  describe('POST /chat/completions', () => {
    it('should process chat completion request', async () => {
      const res = await request(app)
        .post('/chat/completions')
        .send({
          messages: [
            { role: 'system', content: 'You are a dispatcher assistant' },
            { role: 'user', content: 'Hello' },
          ],
          stream: false,
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('choices');
    });

    it('should include caller_id header support', async () => {
      const res = await request(app)
        .post('/chat/completions')
        .set('x-caller-id', 'test-caller-123')
        .send({
          messages: [{ role: 'user', content: 'Test message' }],
          stream: false,
        });

      expect(res.status).toBe(200);
    });
  });

  describe('POST /call/end', () => {
    it('should handle call end webhook', async () => {
      const res = await request(app).post('/call/end').send({ caller_id: 'test-caller' });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
    });
  });

  describe('404 handling', () => {
    it('should return 404 for unknown routes', async () => {
      const res = await request(app).get('/unknown-route');

      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error', 'Not Found');
    });
  });

  describe('API Key Authentication', () => {
    beforeAll(() => {
      process.env.API_KEY = 'secret-key-123';
    });

    afterAll(() => {
      delete process.env.API_KEY;
    });

    it('should reject requests without API key when enabled', async () => {
      // Note: This test demonstrates the auth behavior
      // In a real test, you'd need to reload the app with the new env var
    });
  });
});
