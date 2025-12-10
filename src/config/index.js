'use strict';

const VERSION = '5.9.0';
const VERSION_NAME = 'AGY Voice Bridge v5.9.0 - WebSocket Dashboard';

/**
 * Application configuration with defaults
 */
const CONFIG = {
  // Models
  CHAT_MODEL: process.env.CHAT_MODEL || 'gpt-5.1',
  EXTRACTION_MODEL: process.env.EXTRACTION_MODEL || 'gpt-5.1',

  // Timeouts and TTLs (in milliseconds unless noted)
  MEMORY_TTL: parseInt(process.env.MEMORY_TTL, 10) || 604800, // 7 days in seconds
  SESSION_GAP_MS: parseInt(process.env.SESSION_GAP_MS, 10) || 600000, // 10 minutes
  VECTOR_CACHE_TTL: parseInt(process.env.VECTOR_CACHE_TTL, 10) || 600, // 10 minutes in seconds
  VECTOR_TIMEOUT_MS: parseInt(process.env.VECTOR_TIMEOUT_MS, 10) || 3000, // 3 seconds
  COMPLETION_DELAY_MS: parseInt(process.env.COMPLETION_DELAY_MS, 10) || 5000, // 5 seconds
  INACTIVITY_TIMEOUT_MS: parseInt(process.env.INACTIVITY_TIMEOUT_MS, 10) || 30000, // 30 seconds

  // Thresholds
  MIN_EXCHANGES_FOR_EXTRACTION: parseInt(process.env.MIN_EXCHANGES_FOR_EXTRACTION, 10) || 2,
  PERIODIC_EXTRACTION_INTERVAL: parseInt(process.env.PERIODIC_EXTRACTION_INTERVAL, 10) || 5, // Every N exchanges
};

/**
 * Environment configuration
 */
const ENV = {
  PORT: parseInt(process.env.PORT, 10) || 8080,

  // Redis
  REDIS_URL: process.env.REDIS_URL,
  REDIS_TRIP_URL: process.env.REDIS_TRIP_URL,

  // OpenAI
  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  AGY_ASSISTANT_ID: process.env.AGY_ASSISTANT_ID,

  // Airtable
  AIRTABLE_API_KEY: process.env.AIRTABLE_API_KEY,
  AIRTABLE_BASE_ID: process.env.AIRTABLE_BASE_ID,
  AIRTABLE_TABLE: process.env.AIRTABLE_TABLE,

  // Supabase (personal memory)
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_KEY: process.env.SUPABASE_KEY,
};

/**
 * Validate required environment variables
 * @returns {string[]} Array of missing variable names
 */
function validateEnv() {
  const required = ['REDIS_URL', 'OPENAI_API_KEY', 'AIRTABLE_API_KEY', 'AIRTABLE_BASE_ID', 'AIRTABLE_TABLE'];
  const missing = required.filter((key) => !ENV[key]);
  return missing;
}

/**
 * Check if all required environment variables are set
 * @throws {Error} If required variables are missing
 */
function requireEnv() {
  const missing = validateEnv();
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

module.exports = {
  VERSION,
  VERSION_NAME,
  CONFIG,
  ENV,
  validateEnv,
  requireEnv,
};
