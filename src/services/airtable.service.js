'use strict';

const Airtable = require('airtable');
const { ENV } = require('../config');

const airtable = new Airtable({ apiKey: ENV.AIRTABLE_API_KEY });
const memoryBase = airtable.base(ENV.AIRTABLE_BASE_ID);
const memoryTable = memoryBase(ENV.AIRTABLE_TABLE);

/**
 * Save extraction to Airtable
 * @param {Object} extraction - Extraction result
 * @param {Object} memory - Caller memory
 * @returns {Promise<Object|null>}
 */
async function saveToAirtable(extraction, memory) {
  if (!extraction?.is_meaningful) return null;

  try {
    const session = memory.sessions[memory.sessions.length - 1];
    let text = '';
    for (const ex of session.exchanges) {
      text += `Driver: ${ex.user}\nAgent: ${ex.assistant}\n\n`;
    }

    const record = await memoryTable.create({
      'Driver ID': extraction.entities?.driver_id || memory.driver_id || '',
      'Trip ID': extraction.entities?.trip_id || session.trip_ids?.[0] || '',
      'Full Conversation': text.substring(0, 10000),
      Created: new Date().toISOString(),
    });

    console.log('[AIRTABLE] Record created');
    return record;
  } catch (err) {
    console.error('[AIRTABLE ERR]', err.message);
    return null;
  }
}

module.exports = {
  airtable,
  memoryBase,
  memoryTable,
  saveToAirtable,
};
