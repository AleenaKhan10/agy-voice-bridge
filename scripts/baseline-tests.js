'use strict';

require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const OpenAI = require('openai');
const fs = require('fs');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
  db: { schema: 'dev' }
});

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const results = {
  timestamp: new Date().toISOString(),
  tests: []
};

async function measure(name, fn, iterations = 3) {
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const start = Date.now();
    await fn();
    times.push(Date.now() - start);
  }
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
  const min = Math.min(...times);
  const max = Math.max(...times);
  return { name, avg, min, max, times };
}

async function runBaselineTests() {
  console.log('='.repeat(60));
  console.log('BASELINE PERFORMANCE TESTS - ' + new Date().toISOString());
  console.log('='.repeat(60));

  // Test 1: Single embedding generation (current approach)
  console.log('\n[TEST 1] Single Embedding Generation (1536 dims)');
  const emb1 = await measure('single_embedding_1536', async () => {
    await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: 'My daughter Sarah went to the doctor today for a checkup'
    });
  }, 5);
  console.log('  Avg: ' + emb1.avg + 'ms, Min: ' + emb1.min + 'ms, Max: ' + emb1.max + 'ms');
  results.tests.push(emb1);

  // Test 2: Batch embedding generation (3 texts)
  console.log('\n[TEST 2] Batch Embedding (3 texts, 1536 dims)');
  const emb3 = await measure('batch_embedding_3x1536', async () => {
    await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: [
        'My daughter Sarah went to the doctor today',
        'My dog Jack is a golden retriever',
        'I have been driving trucks for 15 years'
      ]
    });
  }, 5);
  console.log('  Avg: ' + emb3.avg + 'ms, Min: ' + emb3.min + 'ms, Max: ' + emb3.max + 'ms');
  console.log('  Per-item (batch): ' + Math.round(emb3.avg / 3) + 'ms vs Single: ' + emb1.avg + 'ms');
  results.tests.push(emb3);

  // Test 3: Embedding with reduced dimensions (512 vs 1536)
  console.log('\n[TEST 3] Single Embedding (512 dims)');
  const emb512 = await measure('single_embedding_512', async () => {
    await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: 'My daughter Sarah went to the doctor today for a checkup',
      dimensions: 512
    });
  }, 5);
  console.log('  512 dims - Avg: ' + emb512.avg + 'ms');
  console.log('  1536 dims - Avg: ' + emb1.avg + 'ms');
  console.log('  API time difference: ' + (emb1.avg - emb512.avg) + 'ms');
  results.tests.push(emb512);

  // Test 4: Batch embedding with 512 dimensions
  console.log('\n[TEST 4] Batch Embedding (3 texts, 512 dims)');
  const emb3_512 = await measure('batch_embedding_3x512', async () => {
    await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: [
        'My daughter Sarah went to the doctor today',
        'My dog Jack is a golden retriever',
        'I have been driving trucks for 15 years'
      ],
      dimensions: 512
    });
  }, 5);
  console.log('  Avg: ' + emb3_512.avg + 'ms');
  console.log('  Per-item: ' + Math.round(emb3_512.avg / 3) + 'ms');
  results.tests.push(emb3_512);

  // Test 5: Supabase queries
  console.log('\n[TEST 5] Supabase Query Performance');
  const factQuery = await measure('load_facts', async () => {
    await supabase.from('driver_facts').select('category, fact_key, fact_value').eq('driver_id', '111WAQARKHAN');
  }, 5);
  console.log('  loadDriverFacts - Avg: ' + factQuery.avg + 'ms');
  results.tests.push(factQuery);

  const memQuery = await measure('load_memories', async () => {
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    await supabase.from('driver_memories').select('category, summary, created_at, importance')
      .eq('driver_id', '111WAQARKHAN').gte('created_at', cutoff).order('created_at', { ascending: false }).limit(5);
  }, 5);
  console.log('  loadRecentMemories - Avg: ' + memQuery.avg + 'ms');
  results.tests.push(memQuery);

  // Test 6: Parallel vs Sequential queries
  console.log('\n[TEST 6] Parallel vs Sequential Queries');
  const seqQuery = await measure('sequential_queries', async () => {
    await supabase.from('driver_facts').select('*').eq('driver_id', '111WAQARKHAN');
    await supabase.from('driver_memories').select('*').eq('driver_id', '111WAQARKHAN').limit(5);
  }, 3);
  console.log('  Sequential - Avg: ' + seqQuery.avg + 'ms');

  const parQuery = await measure('parallel_queries', async () => {
    await Promise.all([
      supabase.from('driver_facts').select('*').eq('driver_id', '111WAQARKHAN'),
      supabase.from('driver_memories').select('*').eq('driver_id', '111WAQARKHAN').limit(5)
    ]);
  }, 3);
  console.log('  Parallel - Avg: ' + parQuery.avg + 'ms');
  console.log('  Savings: ' + (seqQuery.avg - parQuery.avg) + 'ms (' + Math.round((seqQuery.avg - parQuery.avg) / seqQuery.avg * 100) + '%)');
  results.tests.push(seqQuery);
  results.tests.push(parQuery);

  // Test 7: Vector search performance
  console.log('\n[TEST 7] Vector Search Performance');
  const embResp = await openai.embeddings.create({
    model: 'text-embedding-3-small',
    input: 'daughter Sarah doctor'
  });
  const vecSearch = await measure('vector_search_1536', async () => {
    await supabase.rpc('search_driver_memories', {
      p_driver_id: '111WAQARKHAN',
      p_embedding: embResp.data[0].embedding,
      p_limit: 3,
      p_category: null,
      p_days_back: 90
    });
  }, 5);
  console.log('  Vector search (1536 dims) - Avg: ' + vecSearch.avg + 'ms');
  results.tests.push(vecSearch);

  // Test 8: Full extraction simulation (LLM call)
  console.log('\n[TEST 8] LLM Extraction Call (gpt-4o-mini)');
  const llmExtract = await measure('llm_extraction_mini', async () => {
    await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        { role: 'system', content: 'Extract personal facts from conversation. Return JSON with facts array.' },
        { role: 'user', content: 'Driver: My daughter Sarah is turning 5 next week.\nAgent: Happy early birthday to Sarah!' }
      ],
      response_format: { type: 'json_object' },
      max_tokens: 500
    });
  }, 3);
  console.log('  LLM extraction (gpt-4o-mini) - Avg: ' + llmExtract.avg + 'ms');
  results.tests.push(llmExtract);

  // Test 9: Store fact operation
  console.log('\n[TEST 9] Store Fact Performance');
  const storeFact = await measure('store_fact', async () => {
    await supabase.from('driver_facts').upsert({
      driver_id: 'TEST_PERF',
      caller_id: 'TEST',
      category: 'test',
      fact_key: 'test_key_' + Date.now(),
      fact_value: 'test_value',
      updated_at: new Date().toISOString()
    }, { onConflict: 'driver_id,fact_key' });
  }, 3);
  console.log('  Store fact - Avg: ' + storeFact.avg + 'ms');
  results.tests.push(storeFact);

  // Test 10: Store memory with embedding (current sequential approach)
  console.log('\n[TEST 10] Store Memory - Current Sequential Approach');
  const storeMemCurrent = await measure('store_memory_sequential', async () => {
    const embResp = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: 'Test memory summary ' + Date.now()
    });
    await supabase.from('driver_memories').insert({
      driver_id: 'TEST_PERF',
      caller_id: 'TEST',
      category: 'test',
      summary: 'Test memory ' + Date.now(),
      embedding: embResp.data[0].embedding,
      importance: 'normal'
    });
  }, 3);
  console.log('  Store memory (sequential) - Avg: ' + storeMemCurrent.avg + 'ms');
  results.tests.push(storeMemCurrent);

  // Test 11: Store 3 memories with batch embedding
  console.log('\n[TEST 11] Store 3 Memories - Batch vs Sequential');
  const store3Sequential = await measure('store_3_memories_sequential', async () => {
    for (let i = 0; i < 3; i++) {
      const embResp = await openai.embeddings.create({
        model: 'text-embedding-3-small',
        input: 'Test memory ' + i + ' ' + Date.now()
      });
      await supabase.from('driver_memories').insert({
        driver_id: 'TEST_PERF',
        caller_id: 'TEST',
        category: 'test',
        summary: 'Test memory ' + i + ' ' + Date.now(),
        embedding: embResp.data[0].embedding,
        importance: 'normal'
      });
    }
  }, 2);
  console.log('  Sequential (3 memories) - Avg: ' + store3Sequential.avg + 'ms');

  const store3Batch = await measure('store_3_memories_batch', async () => {
    const summaries = [
      'Test memory A ' + Date.now(),
      'Test memory B ' + Date.now(),
      'Test memory C ' + Date.now()
    ];
    const embResp = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: summaries
    });
    const records = summaries.map((summary, i) => ({
      driver_id: 'TEST_PERF',
      caller_id: 'TEST',
      category: 'test',
      summary: summary,
      embedding: embResp.data[i].embedding,
      importance: 'normal'
    }));
    await supabase.from('driver_memories').insert(records);
  }, 2);
  console.log('  Batch (3 memories) - Avg: ' + store3Batch.avg + 'ms');
  console.log('  Savings: ' + (store3Sequential.avg - store3Batch.avg) + 'ms (' + Math.round((store3Sequential.avg - store3Batch.avg) / store3Sequential.avg * 100) + '%)');
  results.tests.push(store3Sequential);
  results.tests.push(store3Batch);

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('BASELINE SUMMARY');
  console.log('='.repeat(60));

  const chatOverhead = emb1.avg + factQuery.avg + memQuery.avg + vecSearch.avg;
  console.log('\nTypical chat request overhead (uncached): ~' + chatOverhead + 'ms');
  console.log('  - Embedding generation: ' + emb1.avg + 'ms');
  console.log('  - Load facts: ' + factQuery.avg + 'ms');
  console.log('  - Load memories: ' + memQuery.avg + 'ms');
  console.log('  - Vector search: ' + vecSearch.avg + 'ms');

  const extractionOverhead = llmExtract.avg + store3Sequential.avg;
  console.log('\nExtraction overhead (3 memories, sequential): ~' + extractionOverhead + 'ms');
  console.log('  - LLM extraction: ' + llmExtract.avg + 'ms');
  console.log('  - Store 3 memories: ' + store3Sequential.avg + 'ms');

  const optimizedExtraction = llmExtract.avg + store3Batch.avg;
  console.log('\nExtraction overhead (3 memories, batch): ~' + optimizedExtraction + 'ms');
  console.log('  - Potential savings: ' + (extractionOverhead - optimizedExtraction) + 'ms');

  // Cleanup test data
  await supabase.from('driver_facts').delete().eq('driver_id', 'TEST_PERF');
  await supabase.from('driver_memories').delete().eq('driver_id', 'TEST_PERF');
  console.log('\nTest data cleaned up.');

  // Save results
  results.summary = {
    chatOverhead,
    extractionOverheadSequential: extractionOverhead,
    extractionOverheadBatch: optimizedExtraction,
    potentialSavings: extractionOverhead - optimizedExtraction
  };

  fs.writeFileSync('scripts/baseline-results.json', JSON.stringify(results, null, 2));
  console.log('\nResults saved to scripts/baseline-results.json');

  return results;
}

runBaselineTests().catch(console.error);
