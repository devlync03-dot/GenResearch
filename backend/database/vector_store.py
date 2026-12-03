"""Supabase pgvector storage and retrieval for document and session chunks."""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Literal

from database.supabase_client import get_supabase

ScopeType = Literal["user", "session"]
_PAGE_SIZE = 500
_UPSERT_BATCH_SIZE = 100
_EMBEDDING_DIMENSIONS = 768


def _validate_scope(scope_type: ScopeType, scope_id: str) -> None:
    if scope_type not in {"user", "session"}:
        raise ValueError(f"Unsupported vector scope: {scope_type}")
    if not scope_id.strip():
        raise ValueError("Vector scope ID must not be empty.")


def _format_embedding(embedding: Iterable[float]) -> str:
    values = list(embedding)
    if len(values) != _EMBEDDING_DIMENSIONS:
        raise ValueError(
            f"Embedding must contain {_EMBEDDING_DIMENSIONS} dimensions; received {len(values)}."
        )
    if any(not isinstance(value, (int, float)) for value in values):
        raise ValueError("Embedding must contain numeric values.")
    return "[" + ",".join(repr(float(value)) for value in values) + "]"


def upsert_vectors(
    scope_type: ScopeType,
    scope_id: str,
    vectors: list[dict[str, Any]],
) -> int:
    """Insert or replace embedded chunks under a user or research-session scope."""
    _validate_scope(scope_type, scope_id)
    if not vectors:
        return 0

    client = get_supabase()
    for offset in range(0, len(vectors), _UPSERT_BATCH_SIZE):
        rows = [
            {
                "scope_type": scope_type,
                "scope_id": scope_id,
                "id": item["id"],
                "content": item["content"],
                "embedding": _format_embedding(item["embedding"]),
                "metadata": item.get("metadata") or {},
            }
            for item in vectors[offset : offset + _UPSERT_BATCH_SIZE]
        ]
        client.table("document_chunks").upsert(
            rows,
            on_conflict="scope_type,scope_id,id",
        ).execute()
    return len(vectors)


def search_vectors(
    scope_type: ScopeType,
    scope_id: str,
    query_embedding: list[float],
    limit: int,
    *,
    query_text: str,
    filters: dict[str, Any] | None = None,
    source_ids: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Cosine-search chunks through the pgvector RPC, preserving scoped filters."""
    _validate_scope(scope_type, scope_id)
    if limit <= 0 or source_ids == []:
        return []

    response = get_supabase().rpc(
        "search_document_chunks",
        {
            "p_scope_type": scope_type,
            "p_scope_id": scope_id,
            "p_query_embedding": _format_embedding(query_embedding),
            "p_match_count": limit,
            "p_query_text": query_text[:2000],
            "p_filter": filters or {},
            "p_source_ids": source_ids,
        },
    ).execute()
    return response.data or []


def count_paper_chunks(user_id: str, paper_ids: list[str]) -> dict[str, int]:
    """Return chunk counts for a user's requested papers in one database call."""
    _validate_scope("user", user_id)
    if not paper_ids:
        return {}

    response = get_supabase().rpc(
        "count_user_paper_chunks",
        {"p_user_id": user_id, "p_paper_ids": paper_ids},
    ).execute()
    return {
        str(row["paper_id"]): int(row["chunk_count"])
        for row in response.data or []
    }


def list_vectors(
    scope_type: ScopeType,
    scope_id: str,
    *,
    filters: dict[str, Any] | None = None,
    ids: list[str] | None = None,
    limit: int | None = None,
    offset: int = 0,
    include_content: bool = True,
) -> list[dict[str, Any]]:
    """Read chunk text and metadata, transparently paging large result sets."""
    _validate_scope(scope_type, scope_id)
    if ids == [] or limit == 0:
        return []

    client = get_supabase()
    records: list[dict[str, Any]] = []
    current_offset = offset
    while limit is None or len(records) < limit:
        page_size = min(_PAGE_SIZE, limit - len(records)) if limit is not None else _PAGE_SIZE
        query = (
            client.table("document_chunks")
            .select("id, content, metadata" if include_content else "id, metadata")
            .eq("scope_type", scope_type)
            .eq("scope_id", scope_id)
        )
        if filters:
            query = query.contains("metadata", filters)
        if ids is not None:
            query = query.in_("id", ids)
        query = query.order("id").range(current_offset, current_offset + page_size - 1)
        page = query.execute().data or []
        records.extend(page)
        if len(page) < page_size:
            break
        current_offset += len(page)
    return records


def delete_vectors(
    scope_type: ScopeType,
    scope_id: str,
    *,
    filters: dict[str, Any] | None = None,
    ids: list[str] | None = None,
) -> int:
    """Delete chunks only when a scope and a specific filter or ID set are given."""
    _validate_scope(scope_type, scope_id)
    if ids == []:
        return 0
    if ids is None and not filters:
        raise ValueError("Deleting vectors requires IDs or a metadata filter.")

    query = (
        get_supabase()
        .table("document_chunks")
        .delete()
        .eq("scope_type", scope_type)
        .eq("scope_id", scope_id)
    )
    if filters:
        query = query.contains("metadata", filters)
    if ids is not None:
        query = query.in_("id", ids)
    response = query.select("id").execute()
    return len(response.data or [])
