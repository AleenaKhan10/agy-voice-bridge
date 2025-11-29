'use strict';

const Airtable = require('airtable');
const { ENV } = require('../config');
const { broadcast } = require('./websocket.service');
const { logger } = require('./logger.service');

const airtable = new Airtable({ apiKey: ENV.AIRTABLE_API_KEY });
const memoryBase = airtable.base(ENV.AIRTABLE_BASE_ID);
const memoryTable = memoryBase(ENV.AIRTABLE_TABLE);

/**
 * Save extraction to Airtable with enhanced fields
 * @param {Object} extraction - Extraction result
 * @param {Object} memory - Caller memory
 * @returns {Promise<boolean|null>}
 */
async function saveToAirtable(extraction, memory) {
  if (!extraction || !extraction.is_meaningful) {
    logger.debug({ reason: 'not meaningful' }, 'Airtable save skipped');
    broadcast('airtable_skip', { reason: 'not meaningful' });
    return null;
  }

  try {
    const session = memory.sessions[memory.sessions.length - 1];

    const record = {
      'Driver ID': extraction.driver_id || memory.driver_id || '',
      'Trip ID': extraction.trip_id || (session.trip_ids && session.trip_ids[0]) || '',
      Content: extraction.summary || '',
      Category: extraction.category || '',
      Severity: (extraction.severity || 'info').toLowerCase(),
      Department: extraction.department || '',
      Status: 'open',
      Timestamp: new Date().toISOString(),
      'Interaction Type': 'phone_call',
      'Source System': '11labs',
    };

    if (extraction.truck_id) record['Truck ID'] = extraction.truck_id;
    if (extraction.trailer_id) record['Trailer ID'] = extraction.trailer_id;
    if (extraction.customer_id) record['Customer ID'] = extraction.customer_id;

    const created = await memoryTable.create(record);
    logger.info({
      recordId: created.id,
      category: extraction.category,
      severity: extraction.severity,
    }, 'Airtable record created');

    // Broadcast memory creation
    broadcast('memory_created', {
      record_id: created.id,
      driver_id: extraction.driver_id || memory.driver_id,
      trip_id: extraction.trip_id,
      category: extraction.category,
      severity: extraction.severity,
      summary: extraction.summary,
    });

    return true;
  } catch (err) {
    logger.error({ err: err.message }, 'Airtable save error');
    broadcast('error', { message: 'Airtable save failed: ' + err.message });
    return null;
  }
}

module.exports = {
  airtable,
  memoryBase,
  memoryTable,
  saveToAirtable,
};
