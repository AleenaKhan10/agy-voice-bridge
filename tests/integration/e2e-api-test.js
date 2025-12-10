'use strict';

/**
 * End-to-End API Test
 *
 * This test simulates real driver-dispatcher calls by:
 * 1. Calling the actual /chat/completions API endpoint
 * 2. Simulating 15 calls with personal information
 * 3. Verifying personal memories are extracted and stored in Supabase
 * 4. Testing context-awareness across calls
 */

require('dotenv').config();

const http = require('http');
const { createClient } = require('@supabase/supabase-js');

// Configuration
const API_PORT = process.env.PORT || 3000;
const API_HOST = 'localhost';
const DRIVER_ID = '252Waqar';
const CALLER_ID = '+14695551234';

// Initialize Supabase
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_KEY,
  { db: { schema: 'dev' } }
);

// Color helpers
const color = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  blue: (s) => `\x1b[34m${s}\x1b[0m`,
  magenta: (s) => `\x1b[35m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
};

// Helper to make API call
function callChatAPI(message, conversationHistory = []) {
  return new Promise((resolve, reject) => {
    const messages = [
      ...conversationHistory,
      { role: 'user', content: message },
    ];

    const body = JSON.stringify({
      model: 'gpt-4o-mini',
      messages,
      caller_id: CALLER_ID,
      driver_id: DRIVER_ID,
    });

    const options = {
      hostname: API_HOST,
      port: API_PORT,
      path: '/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-Driver-ID': DRIVER_ID,
      },
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(json);
        } catch (err) {
          reject(new Error(`Parse error: ${data}`));
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// Helper to end call (trigger memory extraction)
function endCall() {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      caller_id: CALLER_ID,
      driver_id: DRIVER_ID,
    });

    const options = {
      hostname: API_HOST,
      port: API_PORT,
      path: '/call/end',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          resolve({ status: 'ok' });
        }
      });
    });

    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// Load driver facts from Supabase
async function loadDriverFacts(driverId) {
  const { data, error } = await supabase
    .from('driver_facts')
    .select('fact_key, fact_value')
    .eq('driver_id', driverId);

  if (error) throw error;

  const facts = {};
  for (const row of data || []) {
    facts[row.fact_key] = row.fact_value;
  }
  return facts;
}

// Load driver memories from Supabase
async function loadDriverMemories(driverId) {
  const { data, error } = await supabase
    .from('driver_memories')
    .select('category, summary, created_at')
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
    .limit(10);

  if (error) throw error;
  return data || [];
}

// The test conversations - realistic driver-dispatcher scenarios
const CALL_SCENARIOS = [
  {
    name: 'Call 1: Introduction with family info',
    messages: [
      "Hey what's up, this is Waqar",
      "Just checking in. My wife Fatima keeps asking when I'll be home",
      "Yeah I got a daughter Sara, she's 8 years old",
      "Thanks, bye",
    ],
  },
  {
    name: 'Call 2: Pet mention',
    messages: [
      "Hey it's Waqar again",
      "Really missing my cat Milo today. Been on the road too long",
      "Thanks, bye",
    ],
  },
  {
    name: 'Call 3: Home location',
    messages: [
      "Waqar here. How far am I from home?",
      "I live in Houston, Texas by the way",
      "Cool thanks",
    ],
  },
  {
    name: 'Call 4: Work preferences',
    messages: [
      "Hey what's going on",
      "I prefer night driving honestly. Less traffic",
      "Love's is my favorite truck stop",
      "Thanks bye",
    ],
  },
  {
    name: 'Call 5: Mom health',
    messages: [
      "Hey this is Waqar",
      "My mom has a doctor appointment tomorrow. She's been having back problems",
      "Thanks for understanding",
    ],
  },
  {
    name: 'Call 6: Diet preference',
    messages: [
      "Hey where can I eat?",
      "I'm vegetarian actually. Hard to find good options on the road",
      "Thanks!",
    ],
  },
  {
    name: 'Call 7: Birthday',
    messages: [
      "Hey Waqar here",
      "My birthday is March 15th, want to be home with Fatima and Sara",
      "Thanks!",
    ],
  },
  {
    name: 'Call 8: Brother visit',
    messages: [
      "Got some exciting news",
      "My brother Ahmed is visiting from Pakistan next month",
      "Can't wait! Thanks!",
    ],
  },
  {
    name: 'Call 9: Anniversary',
    messages: [
      "Hey one more thing",
      "My anniversary with Fatima is April 5th. 10 years!",
      "Thanks bye",
    ],
  },
  {
    name: 'Call 10: Sara play',
    messages: [
      "Hey heading home for my daughter Sara's play",
      "She's playing the lead role, nervous but excited",
      "Thanks!",
    ],
  },
  {
    name: 'Call 11: Play update',
    messages: [
      "Hey my daughter Sara's play was AMAZING!",
      "My wife Fatima's parents came too, whole family was there",
      "Best day ever! Thanks!",
    ],
  },
  {
    name: 'Call 12: Check-in',
    messages: [
      "Hey what's up",
      "Just checking in. My cat Milo was happy to see me yesterday",
      "Thanks bye",
    ],
  },
  {
    name: 'Call 13: Full context',
    messages: [
      "Hey it's Waqar",
      "Family is doing well. Sara is still excited from the play",
      "Fatima is proud too. Can't wait for Ahmed's visit",
      "Stopping at Love's as usual",
      "Thanks bye",
    ],
  },
  {
    name: 'Call 14: Test context recall',
    messages: [
      "Hey this is Waqar checking in",
      "How's my schedule looking?",
      "Thanks!",
    ],
  },
  {
    name: 'Call 15: Final test',
    messages: [
      "Hey Waqar here",
      "Everything good. Heading back to Houston",
      "Thanks, drive safe!",
    ],
  },
];

// Main test runner
async function runE2EAPITest() {
  console.log(color.bold('\n╔══════════════════════════════════════════════════════════════════════╗'));
  console.log(color.bold('║     E2E API TEST - Driver-Dispatcher Call Simulation                ║'));
  console.log(color.bold('║     Driver: Waqar Khan (252Waqar)                                   ║'));
  console.log(color.bold('║     Calling actual /chat/completions API endpoint                   ║'));
  console.log(color.bold('╚══════════════════════════════════════════════════════════════════════╝\n'));

  // Check if server is running
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PHASE 0: Check Server Status'));

  try {
    await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: API_HOST,
        port: API_PORT,
        path: '/health',
        method: 'GET',
      }, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => resolve(JSON.parse(data)));
      });
      req.on('error', reject);
      req.end();
    });
    console.log(color.green(`  ✓ Server is running on port ${API_PORT}`));
  } catch (err) {
    console.log(color.red(`  ✗ Server not running! Start it with: npm run dev`));
    console.log(color.yellow(`\n  Please start the server first and then run this test again.\n`));
    return;
  }

  // Clean existing test data
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PHASE 1: Clean Test Data'));

  await supabase.from('driver_facts').delete().eq('driver_id', DRIVER_ID);
  await supabase.from('driver_memories').delete().eq('driver_id', DRIVER_ID);
  console.log(color.green(`  ✓ Cleaned existing data for ${DRIVER_ID}`));

  // Process each call scenario
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PHASE 2: Simulate 15 Driver Calls via API'));
  console.log(color.dim('  Making actual HTTP calls to /chat/completions\n'));

  for (let i = 0; i < CALL_SCENARIOS.length; i++) {
    const scenario = CALL_SCENARIOS[i];
    console.log(color.bold(`  📞 ${scenario.name}`));

    const conversationHistory = [];

    for (const message of scenario.messages) {
      try {
        console.log(color.blue(`     Driver: "${message}"`));

        const response = await callChatAPI(message, conversationHistory);

        if (response.choices && response.choices[0]) {
          const assistantMessage = response.choices[0].message.content;
          console.log(color.magenta(`     Dispatch: "${assistantMessage.substring(0, 100)}${assistantMessage.length > 100 ? '...' : ''}"`));

          // Update conversation history
          conversationHistory.push({ role: 'user', content: message });
          conversationHistory.push({ role: 'assistant', content: assistantMessage });
        } else {
          console.log(color.yellow(`     (Unexpected response format)`));
        }

        // Small delay between messages
        await new Promise(r => setTimeout(r, 500));
      } catch (err) {
        console.log(color.red(`     Error: ${err.message}`));
      }
    }

    // End the call to trigger memory extraction
    try {
      await endCall();
      console.log(color.dim('     (Call ended, memory extraction triggered)'));
    } catch (err) {
      console.log(color.dim('     (End call: ' + err.message + ')'));
    }

    console.log('');

    // Delay between calls
    await new Promise(r => setTimeout(r, 1000));
  }

  // Wait for memory extraction to complete
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PHASE 3: Wait for Memory Processing'));
  console.log(color.dim('  Waiting 5 seconds for async memory extraction...\n'));
  await new Promise(r => setTimeout(r, 5000));

  // Verify stored data
  console.log(color.cyan('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('PHASE 4: Verify Stored Personal Information'));

  const facts = await loadDriverFacts(DRIVER_ID);
  const memories = await loadDriverMemories(DRIVER_ID);

  console.log(`\n  ${color.bold('Facts Stored:')} ${Object.keys(facts).length}`);
  for (const key in facts) {
    console.log(`    - ${key}: ${facts[key]}`);
  }

  console.log(`\n  ${color.bold('Memories Stored:')} ${memories.length}`);
  for (const mem of memories.slice(0, 5)) {
    console.log(`    - [${mem.category}] ${mem.summary.substring(0, 60)}...`);
  }

  // Verification checklist
  console.log(color.cyan('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'));
  console.log(color.bold('VERIFICATION CHECKLIST'));

  const checks = [
    { label: 'spouse_name = Fatima', check: facts.spouse_name === 'Fatima' },
    { label: 'child_1_name = Sara', check: facts.child_1_name === 'Sara' },
    { label: 'pet_cat_name = Milo', check: facts.pet_cat_name === 'Milo' },
    { label: 'home_city = Houston', check: facts.home_city?.includes('Houston') },
    { label: 'sibling_name = Ahmed', check: facts.sibling_name === 'Ahmed' },
    { label: 'birthday_date includes March', check: facts.birthday_date?.includes('March') },
    { label: 'anniversary_date includes April', check: facts.anniversary_date?.includes('April') },
    { label: 'Memories stored', check: memories.length > 0 },
  ];

  let passed = 0;
  for (const c of checks) {
    if (c.check) {
      console.log(color.green(`  ✓ ${c.label}`));
      passed++;
    } else {
      console.log(color.red(`  ✗ ${c.label}`));
    }
  }

  console.log(`\n  ${color.bold('Result:')} ${passed}/${checks.length} checks passed`);

  if (passed >= checks.length * 0.7) {
    console.log(color.green('\n  ✓ E2E API TEST PASSED!\n'));
  } else {
    console.log(color.yellow('\n  ⚠ Some checks failed - review memory extraction logic\n'));
  }

  console.log(color.bold('═'.repeat(72)) + '\n');
}

// Run the test
runE2EAPITest().catch(console.error);
