'use strict';

const express = require('express');
const cors = require('cors');
const { VERSION_NAME, ENV } = require('./src/config');
const { chatRoutes, healthRoutes } = require('./src/routes');

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Routes
app.use(chatRoutes);
app.use(healthRoutes);

// Start server
const PORT = ENV.PORT;
app.listen(PORT, () => {
  console.log(`${VERSION_NAME} running on ${PORT}`);
});

module.exports = app;
