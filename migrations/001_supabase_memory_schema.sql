-- Migration: Create driver facts and memories tables for AGY Voice Bridge
-- Run this in Supabase SQL Editor: https://supabase.com/dashboard/project/dedzbuasdoiuachnvxyt/sql
-- Schema: dev

-- Enable vector extension (if not already enabled)
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Structured facts table (instant lookup for personal info)
CREATE TABLE IF NOT EXISTS dev.driver_facts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id TEXT NOT NULL,
  caller_id TEXT,
  category TEXT NOT NULL,      -- 'family', 'pet', 'preference', 'personal', 'work'
  fact_key TEXT NOT NULL,      -- 'wife_name', 'dog_name', 'home_city', 'favorite_route'
  fact_value TEXT NOT NULL,    -- 'L', 'Jack', 'Dallas', 'I-95'
  source_text TEXT,            -- Original conversation snippet
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),

  UNIQUE(driver_id, fact_key)
);

-- Index for fast driver lookup
CREATE INDEX IF NOT EXISTS idx_driver_facts_driver ON dev.driver_facts(driver_id);
CREATE INDEX IF NOT EXISTS idx_driver_facts_caller ON dev.driver_facts(caller_id);

-- 2. Contextual memories with vectors (semantic search)
CREATE TABLE IF NOT EXISTS dev.driver_memories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id TEXT NOT NULL,
  caller_id TEXT,
  trip_id TEXT,
  category TEXT,               -- 'health', 'family', 'incident', 'preference', 'work', 'personal'
  summary TEXT NOT NULL,       -- "Wife L had surgery, recovering at home"
  raw_exchange TEXT,           -- Full conversation snippet for context
  embedding VECTOR(1536),      -- text-embedding-3-small dimension
  importance TEXT DEFAULT 'normal',  -- 'low', 'normal', 'high', 'critical'
  created_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ       -- Some memories expire (e.g., "feeling sick today")
);

-- Indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_memories_driver ON dev.driver_memories(driver_id);
CREATE INDEX IF NOT EXISTS idx_memories_caller ON dev.driver_memories(caller_id);
CREATE INDEX IF NOT EXISTS idx_memories_category ON dev.driver_memories(category);
CREATE INDEX IF NOT EXISTS idx_memories_created ON dev.driver_memories(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_importance ON dev.driver_memories(importance);

-- HNSW index for fast vector similarity search
CREATE INDEX IF NOT EXISTS idx_memories_embedding ON dev.driver_memories
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- 3. Function for vector similarity search with filters
CREATE OR REPLACE FUNCTION dev.search_driver_memories(
  p_driver_id TEXT,
  p_embedding VECTOR(1536),
  p_limit INT DEFAULT 5,
  p_category TEXT DEFAULT NULL,
  p_days_back INT DEFAULT NULL,
  p_min_importance TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  driver_id TEXT,
  category TEXT,
  summary TEXT,
  importance TEXT,
  created_at TIMESTAMPTZ,
  similarity FLOAT
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    m.id,
    m.driver_id,
    m.category,
    m.summary,
    m.importance,
    m.created_at,
    1 - (m.embedding <=> p_embedding) AS similarity
  FROM dev.driver_memories m
  WHERE m.driver_id = p_driver_id
    AND (p_category IS NULL OR m.category = p_category)
    AND (p_days_back IS NULL OR m.created_at > NOW() - (p_days_back || ' days')::INTERVAL)
    AND (m.expires_at IS NULL OR m.expires_at > NOW())
    AND (p_min_importance IS NULL OR
         m.importance IN ('critical', 'high', 'normal') OR
         (p_min_importance = 'normal' AND m.importance IN ('critical', 'high', 'normal')) OR
         (p_min_importance = 'high' AND m.importance IN ('critical', 'high')) OR
         (p_min_importance = 'critical' AND m.importance = 'critical'))
  ORDER BY m.embedding <=> p_embedding
  LIMIT p_limit;
END;
$$;

-- 4. Function to search memories by caller_id (for cases where driver_id is unknown)
CREATE OR REPLACE FUNCTION dev.search_caller_memories(
  p_caller_id TEXT,
  p_embedding VECTOR(1536),
  p_limit INT DEFAULT 5
)
RETURNS TABLE (
  id UUID,
  driver_id TEXT,
  category TEXT,
  summary TEXT,
  importance TEXT,
  created_at TIMESTAMPTZ,
  similarity FLOAT
)
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN QUERY
  SELECT
    m.id,
    m.driver_id,
    m.category,
    m.summary,
    m.importance,
    m.created_at,
    1 - (m.embedding <=> p_embedding) AS similarity
  FROM dev.driver_memories m
  WHERE m.caller_id = p_caller_id
    AND (m.expires_at IS NULL OR m.expires_at > NOW())
  ORDER BY m.embedding <=> p_embedding
  LIMIT p_limit;
END;
$$;

-- Grant permissions (adjust as needed)
GRANT ALL ON dev.driver_facts TO authenticated;
GRANT ALL ON dev.driver_facts TO service_role;
GRANT ALL ON dev.driver_memories TO authenticated;
GRANT ALL ON dev.driver_memories TO service_role;
GRANT EXECUTE ON FUNCTION dev.search_driver_memories TO authenticated;
GRANT EXECUTE ON FUNCTION dev.search_driver_memories TO service_role;
GRANT EXECUTE ON FUNCTION dev.search_caller_memories TO authenticated;
GRANT EXECUTE ON FUNCTION dev.search_caller_memories TO service_role;
