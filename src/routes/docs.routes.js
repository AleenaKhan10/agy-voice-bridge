'use strict';

const express = require('express');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yamljs');
const path = require('path');

const router = express.Router();

// Load OpenAPI specification
let swaggerDocument;
try {
  swaggerDocument = YAML.load(path.join(__dirname, '../../docs/openapi.yaml'));
} catch (err) {
  swaggerDocument = {
    openapi: '3.0.3',
    info: { title: 'AGY Voice Bridge', version: '5.9.0' },
    paths: {},
  };
}

/**
 * GET /docs
 * Swagger UI for API documentation
 */
router.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

/**
 * GET /docs/json
 * Raw OpenAPI spec in JSON format
 */
router.get('/docs/json', function (_req, res) {
  res.json(swaggerDocument);
});

module.exports = router;
