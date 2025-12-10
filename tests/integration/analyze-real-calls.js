'use strict';

/**
 * Analyze real call transcriptions from database
 * to understand actual driver-dispatcher conversation patterns
 */

require('dotenv').config();

const { createClient } = require('@supabase/supabase-js');

// Initialize Supabase client
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY,
  { db: { schema: 'dev' } }
);

async function analyzeRealCalls() {
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('  ANALYZING REAL CALL TRANSCRIPTIONS');
  console.log('═══════════════════════════════════════════════════════════════\n');

  // First, list all tables to find call-related tables
  console.log('Looking for call transcription tables...\n');

  // Try different possible table names
  const tableNames = [
    'call_transcriptions',
    'transcriptions',
    'calls',
    'call_logs',
    'conversations',
    'driver_calls',
  ];

  for (const tableName of tableNames) {
    try {
      const { data, error, count } = await supabase
        .from(tableName)
        .select('*', { count: 'exact' })
        .limit(5);

      if (!error && data) {
        console.log(`✓ Found table: ${tableName} (${count || data.length} records)`);
        console.log('  Sample columns:', Object.keys(data[0] || {}).join(', '));
        console.log('  Sample data:', JSON.stringify(data[0], null, 2).substring(0, 500));
        console.log('');
      }
    } catch (err) {
      // Table doesn't exist, skip
    }
  }

  // Also try to query with different schemas
  const publicSupabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_KEY,
    { db: { schema: 'public' } }
  );

  console.log('\nChecking public schema...\n');

  for (const tableName of tableNames) {
    try {
      const { data, error, count } = await publicSupabase
        .from(tableName)
        .select('*', { count: 'exact' })
        .limit(5);

      if (!error && data) {
        console.log(`✓ Found table (public): ${tableName} (${count || data.length} records)`);
        console.log('  Sample columns:', Object.keys(data[0] || {}).join(', '));
        console.log('');

        // If we found transcriptions, display some samples
        if (data.length > 0) {
          console.log('  Sample transcriptions:');
          for (let i = 0; i < Math.min(3, data.length); i++) {
            const record = data[i];
            console.log(`\n  --- Record ${i + 1} ---`);
            for (const key of Object.keys(record)) {
              const value = record[key];
              if (typeof value === 'string' && value.length > 200) {
                console.log(`    ${key}: ${value.substring(0, 200)}...`);
              } else {
                console.log(`    ${key}: ${JSON.stringify(value)}`);
              }
            }
          }
        }
      }
    } catch (err) {
      // Table doesn't exist, skip
    }
  }

  // Check for any tables with 'call' or 'transcript' in the name using information_schema
  console.log('\n\nSearching for all related tables via RPC...');

  try {
    // Try to list tables
    const { data: tables, error } = await supabase.rpc('list_tables');
    if (!error && tables) {
      console.log('Available tables:', tables);
    }
  } catch (err) {
    console.log('RPC not available, trying direct query...');
  }

  console.log('\n═══════════════════════════════════════════════════════════════\n');
}

analyzeRealCalls().catch(console.error);
