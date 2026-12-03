"""Regression coverage for Supabase vector indexing and structured metadata."""
import asyncio

import pytest

from models.schemas import ChunkMetadata
from services import vector_service


def test_structured_chunks_keep_native_metadata_and_verify_persistence(monkeypatch):
    stored = {}

    async def fake_embed_texts(texts):
        return [[1.0, 0.0] for _ in texts]

    def fake_upsert(scope_type, scope_id, vectors):
        assert (scope_type, scope_id) == ("user", "user-1")
        stored.update({vector["id"]: vector for vector in vectors})
        return len(vectors)

    def fake_list(scope_type, scope_id, *, filters=None, **_kwargs):
        assert (scope_type, scope_id) == ("user", "user-1")
        return [
            {"id": vector["id"], "metadata": vector["metadata"]}
            for vector in stored.values()
            if not filters
            or all(vector["metadata"].get(key) == value for key, value in filters.items())
        ]

    monkeypatch.setattr(vector_service, "embed_texts", fake_embed_texts)
    monkeypatch.setattr(vector_service, "upsert_vectors", fake_upsert)
    monkeypatch.setattr(vector_service, "list_vectors", fake_list)
    chunks = [
        (
            ChunkMetadata(
                chunk_id="plain-chunk",
                paper_id="paper-1",
                title="Metadata defaults",
                chunk_index=0,
            ),
            "Plain structured content.",
        ),
        (
            ChunkMetadata(
                chunk_id="table-chunk",
                paper_id="paper-1",
                title="Metadata table",
                authors=["Alice Author", "Bob Writer"],
                chunk_index=1,
                page=4,
                is_table=True,
                table_data={"rows": [["Measure", "Value"], ["Accuracy", "92%"]]},
            ),
            "Table content.",
        ),
    ]

    stored_count = asyncio.run(
        vector_service.store_structured_chunks(
            user_id="user-1",
            chunks=chunks,
            collection_name="research",
        )
    )

    assert stored_count == 2
    metadata = stored["table-chunk"]["metadata"]
    assert metadata["authors"] == ["Alice Author", "Bob Writer"]
    assert metadata["table_data"] == {
        "rows": [["Measure", "Value"], ["Accuracy", "92%"]]
    }


def test_store_chunks_fails_if_supabase_does_not_persist_upsert(monkeypatch):
    async def fake_embed_texts(texts):
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(vector_service, "embed_texts", fake_embed_texts)
    monkeypatch.setattr(vector_service, "upsert_vectors", lambda *_args: 1)
    monkeypatch.setattr(vector_service, "list_vectors", lambda *_args, **_kwargs: [])

    with pytest.raises(RuntimeError, match="Supabase did not persist 1 of 1 chunks"):
        asyncio.run(vector_service.store_chunks(
            user_id="user-1",
            paper_id="paper-1",
            chunks=["A searchable test chunk."],
            title="Test paper",
            collection_name="Library",
        ))
