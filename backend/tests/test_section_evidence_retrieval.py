"""Integration coverage for section-level evidence retrieval."""
import asyncio

from services import rag_service, vector_service
from services.agents.nodes import context_build as context_module
from services.agents.nodes import draft as draft_module


def test_synthesis_sections_receive_sources_with_retrievable_chunks(
    monkeypatch,
):
    stored = {}

    async def fake_embed_texts(texts):
        return [[1.0, 0.0] for _ in texts]

    async def fake_embed_single(text):
        return [1.0, 0.0]

    def fake_upsert(scope_type, scope_id, vectors):
        scoped_rows = stored.setdefault((scope_type, scope_id), {})
        scoped_rows.update({vector["id"]: vector for vector in vectors})
        return len(vectors)

    def fake_list(scope_type, scope_id, *, filters=None, ids=None, **_kwargs):
        rows = list(stored.get((scope_type, scope_id), {}).values())
        if filters:
            rows = [
                row for row in rows
                if all(row["metadata"].get(key) == value for key, value in filters.items())
            ]
        if ids is not None:
            rows = [row for row in rows if row["id"] in ids]
        return rows

    def fake_search(scope_type, scope_id, _embedding, limit, *, source_ids=None, **_kwargs):
        rows = list(stored.get((scope_type, scope_id), {}).values())
        if source_ids is not None:
            rows = [row for row in rows if row["metadata"].get("source_id") in source_ids]
        return [
            {
                "id": row["id"],
                "content": row["content"],
                "metadata": row["metadata"],
                "distance": 0.1,
            }
            for row in rows[:limit]
        ]

    monkeypatch.setattr(vector_service, "embed_texts", fake_embed_texts)
    monkeypatch.setattr(vector_service, "upsert_vectors", fake_upsert)
    monkeypatch.setattr(vector_service, "list_vectors", fake_list)
    monkeypatch.setattr(rag_service, "search_vectors", fake_search)
    monkeypatch.setattr(rag_service, "embed_single", fake_embed_single)

    session_id = "section-evidence-test"
    source_ids = ["CR-001", "CR-002", "CR-003"]
    chunks = [
        "AI research source one provides evidence for synthesis sections.",
        "AI research source two provides evidence for synthesis sections.",
        "AI research source three provides evidence for synthesis sections.",
    ]
    registry = [
        {
            "id": source_id,
            "title": f"Study {index}",
            "abstract_snippet": chunk,
            "evidence_level": "full_text",
        }
        for index, (source_id, chunk) in enumerate(zip(source_ids, chunks), 1)
    ]

    async def seed_collection():
        await vector_service.store_chunks_session(
            session_id=session_id,
            source_id=source_ids[0],
            chunks=[chunks[0]],
            title="Study 1",
        )
        await vector_service.store_chunks_session(
            session_id=session_id,
            source_id=source_ids[1],
            chunks=[chunks[1]],
            title="Study 2",
        )
        await vector_service.store_chunks_session(
            session_id=session_id,
            source_id=source_ids[2],
            chunks=[chunks[2]],
            title="Study 3",
        )

    asyncio.run(seed_collection())
    outline = {
        "sections": [
            {"name": name, "guidance": "Organize the argument clearly."}
            for name in ["Abstract", "Introduction", "Literature Review", "Methodology", "Discussion", "Conclusion"]
        ]
    }
    base_state = {
        "topic": "AI research",
        "session_id": session_id,
        "outline": outline,
        "citation_registry": registry,
    }

    context_result = asyncio.run(context_module.context_build_node(base_state))
    assigned_by_section = {
        context["section_name"]: {source["id"] for source in context["assigned_sources"]}
        for context in context_result["section_contexts"]
    }

    captured_evidence = {}

    async def fake_llm(**kwargs):
        return "The evidence supports synthesis [CR-001]."

    async def capture_verification(section, excerpt_map, session_id="", topic=""):
        captured_evidence[section.section_name] = set(excerpt_map)
        return section

    monkeypatch.setattr(draft_module, "call_llm", fake_llm)
    monkeypatch.setattr(draft_module, "verify_section", capture_verification)
    asyncio.run(
        draft_module.draft_node(
            {**base_state, **context_result}
        )
    )

    assert all(assigned_by_section.values())
    for section_name, assigned_ids in assigned_by_section.items():
        assert assigned_ids <= captured_evidence[section_name]

    restricted_hits = asyncio.run(
        rag_service.semantic_search_session(
            session_id=session_id,
            query="AI research",
            top_k=8,
            source_ids=["CR-002"],
        )
    )
    assert {hit["source_id"] for hit in restricted_hits} == {"CR-002"}


def test_synthesis_sections_use_global_sources_and_other_sections_use_specific_query(monkeypatch):
    calls = []
    registry = [
        {"id": "CR-001", "title": "Global source one", "evidence_level": "abstract"},
        {"id": "CR-002", "title": "Global source two", "evidence_level": "abstract"},
        {"id": "CR-003", "title": "Methods-specific source", "evidence_level": "abstract"},
    ]

    async def fake_search(session_id, query, top_k=5, source_ids=None):
        calls.append(query)
        source_ids_for_query = ["CR-001", "CR-002"] if query == "research topic" else ["CR-003"]
        return [
            {
                "source_id": source_id,
                "text": "Evidence for the requested section.",
                "distance": index / 10,
            }
            for index, source_id in enumerate(source_ids_for_query)
        ]

    monkeypatch.setattr(context_module, "semantic_search_session", fake_search)
    result = asyncio.run(
        context_module.context_build_node({
            "topic": "research topic",
            "session_id": "synthesis-global",
            "outline": {"sections": [
                {"name": "Introduction", "guidance": "Set the context."},
                {"name": "Methods", "guidance": "Describe the method."},
            ]},
            "citation_registry": registry,
        })
    )

    assert {source["id"] for source in result["section_contexts"][0]["assigned_sources"]} == {"CR-001", "CR-002"}
    assert {source["id"] for source in result["section_contexts"][1]["assigned_sources"]} == {"CR-003"}
    assert "research topic Introduction Set the context." not in calls