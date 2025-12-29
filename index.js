
require('dotenv').config();
'use strict';

const express = require('express');
const cors = require('cors');
const http = require('http');
const pinoHttp = require('pino-http');
const { VERSION_NAME, ENV } = require('./src/config');
const { chatRoutes, healthRoutes, docsRoutes, directoryRoutes } = require('./src/routes');
const { initWebSocket, logger } = require('./src/services');
const { errorHandler, notFoundHandler, apiKeyAuth } = require('./src/middleware');

const app = express();

// Create HTTP server
const server = http.createServer(app);

// Initialize WebSocket
initWebSocket(server);

// Request logging (skip health checks to reduce noise)
app.use(
  pinoHttp({
    logger: logger,
    autoLogging: {
      ignore: function (req) {
        return req.url === '/health' || req.url === '/';
      },
    },
  })
);

// Middleware
app.use(cors());
app.use(express.json());

// Handle double-encoded JSON from some providers (e.g., ElevenLabs)
app.use(function (req, res, next) {
  if (typeof req.body === 'string') {
    try {
      req.body = JSON.parse(req.body);
      logger.debug({ url: req.url }, 'Parsed double-encoded JSON body');
    } catch (err) {
      logger.warn({ url: req.url, error: err.message }, 'Failed to parse string body as JSON');
    }
  }
  next();
});

// API Key authentication (skipped if API_KEY not set)
// app.use(apiKeyAuth);

// Routes
app.use(chatRoutes);
app.use(healthRoutes);
app.use(docsRoutes);
app.use('/directory', directoryRoutes);

// Error handling
app.use(notFoundHandler);
app.use(errorHandler);

// Start server
const PORT = ENV.PORT;
server.listen(PORT, function () {
  logger.info({ port: PORT, version: VERSION_NAME }, 'Server started');
  logger.info({ endpoint: 'ws://localhost:' + PORT + '/stream' }, 'WebSocket ready');
});

module.exports = app;
