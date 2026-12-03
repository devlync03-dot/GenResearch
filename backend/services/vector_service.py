# ============================================================
# GenResearch — Supabase Vector Service
# Store, retrieve, and delete embedded paper/session chunks
# ============================================================
from database.vector_store import delete_vectors, list_vectors, upsert_vectors
from models.schemas import ChunkMetadata
from services.embedder import embed_texts


def _verify_chunks_stored(
    scope_type: str,
    scope_id: str,
    chunk_ids: list[str],
    filter_key: str,
    filter_value: str,
) -> None:
    """Fail indexing if Supabase did not persist every submitted chunk."""
    stored = list_vectors(
        scope_type,
        scope_id,
        filters={filter_key: filter_value},
        include_content=False,
    )
    stored_ids = {row["id"] for row in stored}
    missing_ids = set(chunk_ids).difference(stored_ids)
    if missing_ids:
        raise RuntimeError(
            f"Supabase did not persist {len(missing_ids)} of {len(chunk_ids)} chunks."
        )


async def store_chunks(
    user_id: str,
    paper_id: str,
    chunks: list[str],
    title: str,
    collection_name: str,
    metadata: list[ChunkMetadata] | None = None,
) -> int:
    """
    Embed and store text chunks in the user's Supabase vector scope.
    Used by the legacy paper-upload pipeline (papers router).
    Returns the number of chunks stored.
    """
    if not chunks:
        return 0

    # Generate embeddings for all chunks
    embeddings = await embed_texts(chunks)

    # Build IDs, documents, metadata, and embeddings lists
    ids = [item.chunk_id for item in metadata] if metadata else [f"{paper_id}_chunk_{i}" for i in range(len(chunks))]
    metadatas = [
        {
            "paper_id": paper_id,
            "user_id": user_id,
            "chunk_index": i,
            "title": title,
            "collection": collection_name,
            **(metadata[i].model_dump(exclude_none=True) if metadata else {}),
        }
        for i in range(len(chunks))
    ]

    upsert_vectors(
        "user",
        user_id,
        [
            {"id": chunk_id, "content": text, "embedding": embedding, "metadata": meta}
            for chunk_id, text, embedding, meta
            in zip(ids, chunks, embeddings, metadatas, strict=True)
        ],
    )
    _verify_chunks_stored("user", user_id, ids, "paper_id", paper_id)

    return len(chunks)


async def store_structured_chunks(
    user_id: str,
    chunks: list[tuple[ChunkMetadata, str]],
    collection_name: str,
) -> int:
    """Store provenance-aware chunks produced by ``ingestion.chunk_document``."""
    if not chunks:
        return 0
    metadata, documents = zip(*chunks)
    return await store_chunks(
        user_id=user_id,
        paper_id=metadata[0].paper_id,
        chunks=list(documents),
        title=metadata[0].title or "Unknown Document",
        collection_name=collection_name,
        metadata=list(metadata),
    )


async def store_chunks_session(
    session_id: str,
    source_id: str,
    chunks: list[str],
    title: str,
    tag: str = "scraped",
) -> int:
    """
    Embed and store text chunks in a session-scoped Supabase vector scope.
    Used by the pipeline ingestion node — guarantees topic isolation.
    Returns the number of chunks stored.
    """
    if not chunks:
        return 0

    embeddings = await embed_texts(chunks)

    ids = [f"{source_id}_chunk_{i}" for i in range(len(chunks))]
    metadatas = [
        {
            "source_id": source_id,
            "session_id": session_id,
            "chunk_index": i,
            "title": title,
            "tag": tag,
        }
        for i in range(len(chunks))
    ]

    upsert_vectors(
        "session",
        session_id,
        [
            {"id": chunk_id, "content": text, "embedding": embedding, "metadata": meta}
            for chunk_id, text, embedding, meta
            in zip(ids, chunks, embeddings, metadatas, strict=True)
        ],
    )
    _verify_chunks_stored("session", session_id, ids, "source_id", source_id)

    return len(chunks)


def delete_paper_chunks(user_id: str, paper_id: str) -> int:
    """
    Delete all chunks belonging to a paper from the user's collection.
    Returns the number of chunks deleted.
    """
    chunks = list_vectors(
        "user",
        user_id,
        filters={"paper_id": paper_id},
        include_content=False,
    )
    chunk_ids = [chunk["id"] for chunk in chunks]
    return sum(
        delete_vectors("user", user_id, ids=chunk_ids[index:index + 500])
        for index in range(0, len(chunk_ids), 500)
    )
