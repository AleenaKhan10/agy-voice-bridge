'use strict';

const express = require('express');
const cors = require('cors');
const http = require('http');
const { VERSION_NAME, ENV } = require('./src/config');
const { chatRoutes, healthRoutes } = require('./src/routes');
const { initWebSocket } = require('./src/services');

const app = express();

// Create HTTP server
const server = http.createServer(app);

// Initialize WebSocket
initWebSocket(server);

// Middleware
app.use(cors());
app.use(express.json());

// Routes
app.use(chatRoutes);
app.use(healthRoutes);

// Start server
const PORT = ENV.PORT;
server.listen(PORT, function () {
  console.log(VERSION_NAME + ' running on ' + PORT);
  console.log('WebSocket endpoint: ws://localhost:' + PORT + '/stream');
});

module.exports = app;
