"""Tests for Supabase pgvector query and row serialization."""
import pytest

from database import vector_store


class _Response:
    def __init__(self, data):
        self.data = data


class _FakeRPC:
    def __init__(self, data):
        self.response = _Response(data)

    def execute(self):
        return self.response


class _FakeClient:
    def __init__(self):
        self.upserts = []
        self.rpc_calls = []
        self.rows = []

    def table(self, _name):
        return _FakeTable(self)

    def rpc(self, name, params):
        self.rpc_calls.append((name, params))
        if name == "count_user_paper_chunks":
            return _FakeRPC([
                {"paper_id": "paper-1", "chunk_count": 3}
            ])
        return _FakeRPC([
            {
                "id": "chunk-1",
                "content": "Evidence",
                "metadata": {"paper_id": "paper-1"},
                "distance": 0.1,
                "hybrid_score": 1.5,
            }
        ])


class _FakeTable:
    def __init__(self, client):
        self.client = client
        self.filters = {}
        self._ids = None
        self._range = None

    def upsert(self, rows, *, on_conflict):
        self.client.upserts.append((rows, on_conflict))
        return self

    def select(self, _columns):
        return self

    def eq(self, key, value):
        self.filters[key] = value
        return self

    def contains(self, _key, value):
        self.filters["metadata"] = value
        return self

    def in_(self, key, values):
        self._ids = (key, values)
        return self

    def order(self, _key):
        return self

    def range(self, start, end):
        self._range = (start, end)
        return self

    def execute(self):
        if self.client.upserts and not self.filters:
            return _Response([])
        rows = [
            row for row in self.client.rows
            if all(row.get(key) == value for key, value in self.filters.items() if key != "metadata")
            and all(
                row["metadata"].get(key) == value
                for key, value in self.filters.get("metadata", {}).items()
            )
        ]
        if self._ids is not None:
            key, values = self._ids
            rows = [row for row in rows if row.get(key) in values]
        if self._range is not None:
            start, end = self._range
            rows = rows[start : end + 1]
        return _Response(rows)


def test_upsert_batches_rows_and_serializes_embedding(monkeypatch):
    client = _FakeClient()
    monkeypatch.setattr(vector_store, "get_supabase", lambda: client)
    vectors = [
        {
            "id": f"chunk-{index}",
            "content": "text",
            "embedding": [0.25] * 768,
            "metadata": {"paper_id": "paper-1"},
        }
        for index in range(101)
    ]

    assert vector_store.upsert_vectors("user", "user-1", vectors) == 101
    assert [len(rows) for rows, _ in client.upserts] == [100, 1]
    assert all(
        conflict == "scope_type,scope_id,id"
        for _, conflict in client.upserts
    )
    assert client.upserts[0][0][0]["embedding"] == "[" + ",".join(["0.25"] * 768) + "]"


def test_search_uses_scoped_rpc_and_preserves_filters(monkeypatch):
    client = _FakeClient()
    monkeypatch.setattr(vector_store, "get_supabase", lambda: client)

    rows = vector_store.search_vectors(
        "session",
        "session-1",
        [0.5] * 768,
        8,
        query_text="find irrigation percentage",
        filters={"tag": "user"},
        source_ids=["CR-001"],
    )

    assert rows[0]["id"] == "chunk-1"
    rpc_name, params = client.rpc_calls[0]
    assert rpc_name == "search_document_chunks"
    assert params["p_scope_type"] == "session"
    assert params["p_scope_id"] == "session-1"
    assert params["p_match_count"] == 8
    assert params["p_query_text"] == "find irrigation percentage"
    assert params["p_filter"] == {"tag": "user"}
    assert params["p_source_ids"] == ["CR-001"]
    assert params["p_query_embedding"].startswith("[0.5,0.5,")


def test_list_vectors_pages_and_applies_scope_metadata_and_id_filters(monkeypatch):
    client = _FakeClient()
    client.rows = [
        {
            "scope_type": "user",
            "scope_id": "user-1",
            "id": f"chunk-{index}",
            "content": f"content-{index}",
            "metadata": {"paper_id": "paper-1"},
        }
        for index in range(5)
    ] + [{
        "scope_type": "session",
        "scope_id": "user-1",
        "id": "other-scope",
        "content": "ignore",
        "metadata": {"paper_id": "paper-1"},
    }]
    monkeypatch.setattr(vector_store, "get_supabase", lambda: client)
    monkeypatch.setattr(vector_store, "_PAGE_SIZE", 2)

    rows = vector_store.list_vectors(
        "user",
        "user-1",
        filters={"paper_id": "paper-1"},
        ids=["chunk-1", "chunk-2", "chunk-3"],
    )

    assert [row["id"] for row in rows] == ["chunk-1", "chunk-2", "chunk-3"]


def test_count_paper_chunks_uses_one_scoped_rpc(monkeypatch):
    client = _FakeClient()
    monkeypatch.setattr(vector_store, "get_supabase", lambda: client)

    assert vector_store.count_paper_chunks("user-1", ["paper-1"]) == {
        "paper-1": 3
    }
    assert client.rpc_calls == [(
        "count_user_paper_chunks",
        {"p_user_id": "user-1", "p_paper_ids": ["paper-1"]},
    )]


def test_delete_vectors_requires_a_target(monkeypatch):
    monkeypatch.setattr(vector_store, "get_supabase", lambda: pytest.fail("unexpected database call"))

    with pytest.raises(ValueError, match="requires IDs or a metadata filter"):
        vector_store.delete_vectors("user", "user-1")
