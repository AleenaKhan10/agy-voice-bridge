'use strict';

require('dotenv').config();
const fs = require('fs');

// Load the optimized modules
const {
  generateEmbedding,
  generateEmbeddingsBatch,
  loadDriverFacts,
  loadRecentMemories,
  searchMemories,
  storeMemories,
  preWarmCache,
  getCacheStats,
  EMBEDDING_DIMENSIONS
} = require('../src/services/supabase.service');

const { extractPersonalMemories } = require('../src/services/openai.service');
const { createClient } = require('@supabase/supabase-js');
const OpenAI = require('openai');

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
  db: { schema: 'dev' }
});

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const results = {
  timestamp: new Date().toISOString(),
  embeddingDimensions: EMBEDDING_DIMENSIONS,
  tests: [],
  comparison: {}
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

async function runPostOptimizationTests() {
  console.log('='.repeat(60));
  console.log('POST-OPTIMIZATION PERFORMANCE TESTS');
  console.log('Embedding Dimensions: ' + EMBEDDING_DIMENSIONS);
  console.log('Timestamp: ' + new Date().toISOString());
  console.log('='.repeat(60));

  // Test 1: Single embedding with caching (optimized)
  console.log('\n[TEST 1] Single Embedding Generation (WITH CACHING)');
  const emb512 = await measure('single_embedding_cached_optimized', async () => {
    await generateEmbedding('My daughter Sarah went to the doctor today for a checkup');
  }, 5);
  console.log('  Avg: ' + emb512.avg + 'ms, Min: ' + emb512.min + 'ms, Max: ' + emb512.max + 'ms');
  results.tests.push(emb512);

  // Test 2: Batch embedding (3 texts)
  console.log('\n[TEST 2] Batch Embedding (3 texts - OPTIMIZED)');
  const emb3Batch = await measure('batch_embedding_3x512_optimized', async () => {
    await generateEmbeddingsBatch([
      'My daughter Sarah went to the doctor today',
      'My dog Jack is a golden retriever',
      'I have been driving trucks for 15 years'
    ]);
  }, 5);
  console.log('  Avg: ' + emb3Batch.avg + 'ms, Min: ' + emb3Batch.min + 'ms, Max: ' + emb3Batch.max + 'ms');
  console.log('  Per-item: ' + Math.round(emb3Batch.avg / 3) + 'ms');
  results.tests.push(emb3Batch);

  // Test 3: Load facts (should use cache after first call)
  console.log('\n[TEST 3] Load Driver Facts (with caching)');
  const factsCold = await measure('load_facts_cold', async () => {
    await loadDriverFacts('111WAQARKHAN');
  }, 1);
  console.log('  Cold: ' + factsCold.avg + 'ms');

  const factsWarm = await measure('load_facts_warm', async () => {
    await loadDriverFacts('111WAQARKHAN');
  }, 3);
  console.log('  Warm (cached): ' + factsWarm.avg + 'ms');
  results.tests.push(factsCold);
  results.tests.push(factsWarm);

  // Test 4: Load recent memories (with caching)
  console.log('\n[TEST 4] Load Recent Memories (with caching)');
  const memsCold = await measure('load_memories_cold', async () => {
    await loadRecentMemories('111WAQARKHAN', 30, 5);
  }, 1);
  console.log('  Cold: ' + memsCold.avg + 'ms');

  const memsWarm = await measure('load_memories_warm', async () => {
    await loadRecentMemories('111WAQARKHAN', 30, 5);
  }, 3);
  console.log('  Warm (cached): ' + memsWarm.avg + 'ms');
  results.tests.push(memsCold);
  results.tests.push(memsWarm);

  // Test 5: Vector search with caching
  console.log('\n[TEST 5] Vector Search (WITH CACHING)');
  const vecSearch = await measure('vector_search_512_optimized', async () => {
    await searchMemories('111WAQARKHAN', 'daughter Sarah doctor', { limit: 3, daysBack: 90 });
  }, 3);
  console.log('  Avg: ' + vecSearch.avg + 'ms');
  results.tests.push(vecSearch);

  // Test 6: Store 3 memories batch (optimized)
  console.log('\n[TEST 6] Store 3 Memories (BATCH OPTIMIZED)');
  const store3Batch = await measure('store_3_memories_batch_optimized', async () => {
    await storeMemories('TEST_OPT', 'TEST', null, [
      { category: 'test', summary: 'Test memory A ' + Date.now(), importance: 'normal' },
      { category: 'test', summary: 'Test memory B ' + Date.now(), importance: 'normal' },
      { category: 'test', summary: 'Test memory C ' + Date.now(), importance: 'normal' }
    ], 'Test exchange');
  }, 2);
  console.log('  Avg: ' + store3Batch.avg + 'ms');
  results.tests.push(store3Batch);

  // Test 7: Enhanced extraction (measure quality improvement)
  console.log('\n[TEST 7] Enhanced Personal Extraction');
  const extractTest = await measure('enhanced_extraction', async () => {
    await extractPersonalMemories([
      {
        user: "Hey, I need to take tomorrow off. My daughter Emma has a soccer tournament and my wife Sarah really wants me there. We have been married 15 years next month.",
        assistant: "I understand. I'll note that you need tomorrow off for Emma's soccer tournament. Congratulations on almost 15 years of marriage with Sarah!"
      }
    ]);
  }, 2);
  console.log('  Avg: ' + extractTest.avg + 'ms');
  results.tests.push(extractTest);

  // Test 8: Extraction quality check
  console.log('\n[TEST 8] Extraction Quality Verification');
  const extraction = await extractPersonalMemories([
    {
      user: "My son Anderson is turning 5 next week and my dog Max has a vet appointment tomorrow.",
      assistant: "That's exciting! Happy early birthday to Anderson. I hope Max's vet appointment goes well."
    }
  ]);
  console.log('  Facts extracted: ' + (extraction?.facts?.length || 0));
  console.log('  Memories extracted: ' + (extraction?.memories?.length || 0));
  if (extraction?.facts) {
    extraction.facts.forEach(f => {
      console.log('    - ' + f.key + ': ' + f.value);
    });
  }
  results.extractionQuality = extraction;

  // Cache stats
  console.log('\n[TEST 9] Cache Statistics');
  const cacheStats = getCacheStats();
  console.log('  Facts cache size: ' + cacheStats.facts.size);
  console.log('  Memories cache size: ' + cacheStats.memories.size);
  console.log('  Embedding cache size: ' + cacheStats.embeddings.size);
  console.log('  Embedding dimensions: ' + cacheStats.embeddingDimensions);
  results.cacheStats = cacheStats;

  // Cleanup
  await supabase.from('driver_memories').delete().eq('driver_id', 'TEST_OPT');

  // Load baseline results for comparison
  let baseline = null;
  try {
    baseline = JSON.parse(fs.readFileSync('scripts/baseline-results.json', 'utf8'));
  } catch (e) {
    console.log('\nWarning: Could not load baseline results for comparison');
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('OPTIMIZATION SUMMARY');
  console.log('='.repeat(60));

  if (baseline) {
    const baselineSingleEmb = baseline.tests.find(t => t.name === 'single_embedding_1536');
    const baselineBatch3 = baseline.tests.find(t => t.name === 'store_3_memories_sequential');

    console.log('\n--- EMBEDDING GENERATION ---');
    if (baselineSingleEmb) {
      const improvement = baselineSingleEmb.avg - emb512.avg;
      const pct = Math.round((improvement / baselineSingleEmb.avg) * 100);
      console.log('Single embedding: ' + baselineSingleEmb.avg + 'ms → ' + emb512.avg + 'ms (' + pct + '% faster)');
      results.comparison.singleEmbedding = { baseline: baselineSingleEmb.avg, optimized: emb512.avg, improvement, pct };
    }

    console.log('\n--- BATCH MEMORY STORAGE ---');
    if (baselineBatch3) {
      const improvement = baselineBatch3.avg - store3Batch.avg;
      const pct = Math.round((improvement / baselineBatch3.avg) * 100);
      console.log('Store 3 memories: ' + baselineBatch3.avg + 'ms → ' + store3Batch.avg + 'ms (' + pct + '% faster)');
      results.comparison.storeMemories = { baseline: baselineBatch3.avg, optimized: store3Batch.avg, improvement, pct };
    }

    console.log('\n--- CACHING IMPACT ---');
    console.log('Facts query: ' + factsCold.avg + 'ms (cold) → ' + factsWarm.avg + 'ms (cached)');
    console.log('Memories query: ' + memsCold.avg + 'ms (cold) → ' + memsWarm.avg + 'ms (cached)');

    // Calculate total request overhead
    const optimizedOverhead = emb512.avg + factsWarm.avg + memsWarm.avg + (vecSearch.avg - emb512.avg);
    const baselineOverhead = baseline.summary?.chatOverhead || 2512;
    const overheadImprovement = baselineOverhead - optimizedOverhead;
    const overheadPct = Math.round((overheadImprovement / baselineOverhead) * 100);

    console.log('\n--- TOTAL CHAT REQUEST OVERHEAD ---');
    console.log('Baseline (uncached): ~' + baselineOverhead + 'ms');
    console.log('Optimized (cached): ~' + optimizedOverhead + 'ms');
    console.log('Improvement: ' + overheadImprovement + 'ms (' + overheadPct + '% faster)');
    results.comparison.totalOverhead = { baseline: baselineOverhead, optimized: optimizedOverhead, improvement: overheadImprovement, pct: overheadPct };
  }

  // Save results
  fs.writeFileSync('scripts/post-optimization-results.json', JSON.stringify(results, null, 2));
  console.log('\nResults saved to scripts/post-optimization-results.json');

  console.log('\n' + '='.repeat(60));
  console.log('TESTS COMPLETED');
  console.log('='.repeat(60));

  return results;
}

runPostOptimizationTests().catch(console.error);
