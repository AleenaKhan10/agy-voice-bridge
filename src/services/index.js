'use strict';

const loggerService = require('./logger.service');
const redisService = require('./redis.service');
const openaiService = require('./openai.service');
const airtableService = require('./airtable.service');
const callService = require('./call.service');
const websocketService = require('./websocket.service');
const supabaseService = require('./supabase.service');

module.exports = {
  ...loggerService,
  ...redisService,
  ...openaiService,
  ...airtableService,
  ...callService,
  ...websocketService,
  ...supabaseService,
};
