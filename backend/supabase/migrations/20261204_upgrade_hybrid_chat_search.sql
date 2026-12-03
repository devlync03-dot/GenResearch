-- Upgrade an existing pgvector installation to hybrid paper search for chat retrieval.
-- Safe to re-run after the initial pgvector migration has already been applied.
ALTER TABLE public.document_chunks
    ADD COLUMN IF NOT EXISTS search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(content, '')), 'A')
        || setweight(to_tsvector('english', coalesce(metadata->>'title', '')), 'B')
        || setweight(to_tsvector('english', coalesce(metadata->>'section_heading', '')), 'B')
    ) STORED;

CREATE INDEX IF NOT EXISTS document_chunks_search_vector_idx
    ON public.document_chunks USING GIN (search_vector);

DROP FUNCTION IF EXISTS public.search_document_chunks(
    TEXT, TEXT, extensions.vector, INTEGER, JSONB, TEXT[]
);
DROP FUNCTION IF EXISTS public.search_document_chunks(
    TEXT, TEXT, extensions.vector, INTEGER, TEXT, JSONB, TEXT[]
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

NOTIFY pgrst, 'reload schema';
