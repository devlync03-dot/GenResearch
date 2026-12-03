-- Supabase pgvector storage for uploaded-paper and pipeline-session chunks.
-- nomic-embed-text produces 768-dimensional embeddings.
-- HNSW iterative scans require pgvector 0.8.0 or newer.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.document_chunks (
    scope_type TEXT NOT NULL CHECK (scope_type IN ('user', 'session')),
    scope_id TEXT NOT NULL,
    id TEXT NOT NULL,
    content TEXT NOT NULL,
    embedding extensions.vector(768) NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(content, '')), 'A')
        || setweight(to_tsvector('english', coalesce(metadata->>'title', '')), 'B')
        || setweight(to_tsvector('english', coalesce(metadata->>'section_heading', '')), 'B')
    ) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (scope_type, scope_id, id)
);

ALTER TABLE public.document_chunks
    ADD COLUMN IF NOT EXISTS search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(content, '')), 'A')
        || setweight(to_tsvector('english', coalesce(metadata->>'title', '')), 'B')
        || setweight(to_tsvector('english', coalesce(metadata->>'section_heading', '')), 'B')
    ) STORED;

CREATE INDEX IF NOT EXISTS document_chunks_scope_idx
    ON public.document_chunks (scope_type, scope_id);

CREATE INDEX IF NOT EXISTS document_chunks_metadata_idx
    ON public.document_chunks USING GIN (metadata jsonb_path_ops);

CREATE INDEX IF NOT EXISTS document_chunks_embedding_hnsw_idx
    ON public.document_chunks
    USING hnsw (embedding extensions.vector_cosine_ops);

CREATE INDEX IF NOT EXISTS document_chunks_search_vector_idx
    ON public.document_chunks USING GIN (search_vector);

ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.document_chunks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.document_chunks TO service_role;
GRANT USAGE ON SCHEMA extensions TO service_role;

DROP FUNCTION IF EXISTS public.search_document_chunks(
    TEXT, TEXT, extensions.vector, INTEGER, JSONB, TEXT[]
);

CREATE FUNCTION public.search_document_chunks(
    p_scope_type TEXT,
    p_scope_id TEXT,
    p_query_embedding extensions.vector(768),
    p_match_count INTEGER,
    p_query_text TEXT DEFAULT '',
    p_filter JSONB DEFAULT '{}'::jsonb,
    p_source_ids TEXT[] DEFAULT NULL
)
RETURNS TABLE (
    id TEXT,
    content TEXT,
    metadata JSONB,
    distance DOUBLE PRECISION,
    hybrid_score DOUBLE PRECISION
)
LANGUAGE SQL
STABLE
SET search_path = public, extensions
SET hnsw.iterative_scan = strict_order
AS $$
    WITH query_terms AS (
        SELECT websearch_to_tsquery('english', coalesce(p_query_text, '')) AS tsquery
    ),
    vector_candidates AS (
        SELECT
            chunk.id,
            row_number() OVER (
                ORDER BY chunk.embedding <=> p_query_embedding
            ) AS vector_rank
        FROM public.document_chunks AS chunk
        WHERE chunk.scope_type = p_scope_type
          AND chunk.scope_id = p_scope_id
          AND (p_filter IS NULL OR chunk.metadata @> p_filter)
          AND (
              p_source_ids IS NULL
              OR chunk.metadata->>'source_id' = ANY (p_source_ids)
          )
        ORDER BY chunk.embedding <=> p_query_embedding
        LIMIT LEAST(GREATEST(coalesce(p_match_count, 1) * 4, 50), 2000)
    ),
    lexical_candidates AS (
        SELECT
            chunk.id,
            row_number() OVER (
                ORDER BY ts_rank_cd(chunk.search_vector, query_terms.tsquery) DESC, chunk.id
            ) AS lexical_rank
        FROM public.document_chunks AS chunk
        CROSS JOIN query_terms
        WHERE chunk.scope_type = p_scope_type
          AND chunk.scope_id = p_scope_id
          AND (p_filter IS NULL OR chunk.metadata @> p_filter)
          AND (
              p_source_ids IS NULL
              OR chunk.metadata->>'source_id' = ANY (p_source_ids)
          )
          AND numnode(query_terms.tsquery) > 0
          AND chunk.search_vector @@ query_terms.tsquery
        ORDER BY ts_rank_cd(chunk.search_vector, query_terms.tsquery) DESC, chunk.id
        LIMIT LEAST(GREATEST(coalesce(p_match_count, 1) * 4, 50), 2000)
    ),
    candidate_ranks AS (
        SELECT
            coalesce(vector_candidates.id, lexical_candidates.id) AS id,
            vector_candidates.vector_rank,
            lexical_candidates.lexical_rank
        FROM vector_candidates
        FULL OUTER JOIN lexical_candidates USING (id)
    )
    SELECT
        chunk.id,
        chunk.content,
        chunk.metadata,
        (chunk.embedding <=> p_query_embedding)::DOUBLE PRECISION AS distance,
        (
            coalesce(60.0 / (60.0 + candidate_ranks.vector_rank), 0.0)
            + coalesce(60.0 / (60.0 + candidate_ranks.lexical_rank), 0.0)
        )::DOUBLE PRECISION AS hybrid_score
    FROM candidate_ranks
    JOIN public.document_chunks AS chunk
      ON chunk.id = candidate_ranks.id
     AND chunk.scope_type = p_scope_type
     AND chunk.scope_id = p_scope_id
    ORDER BY hybrid_score DESC, distance ASC
    LIMIT LEAST(GREATEST(coalesce(p_match_count, 1), 1), 1000);
$$;

REVOKE ALL ON FUNCTION public.search_document_chunks(
    TEXT, TEXT, extensions.vector, INTEGER, TEXT, JSONB, TEXT[]
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_document_chunks(
    TEXT, TEXT, extensions.vector, INTEGER, TEXT, JSONB, TEXT[]
) TO service_role;

CREATE OR REPLACE FUNCTION public.count_user_paper_chunks(
    p_user_id TEXT,
    p_paper_ids TEXT[]
)
RETURNS TABLE (
    paper_id TEXT,
    chunk_count BIGINT
)
LANGUAGE SQL
STABLE
SET search_path = public, extensions
AS $$
    SELECT
        chunk.metadata->>'paper_id' AS paper_id,
        COUNT(*) AS chunk_count
    FROM public.document_chunks AS chunk
    WHERE chunk.scope_type = 'user'
      AND chunk.scope_id = p_user_id
      AND chunk.metadata->>'paper_id' = ANY (p_paper_ids)
    GROUP BY chunk.metadata->>'paper_id';
$$;

REVOKE ALL ON FUNCTION public.count_user_paper_chunks(TEXT, TEXT[])
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_user_paper_chunks(TEXT, TEXT[])
    TO service_role;