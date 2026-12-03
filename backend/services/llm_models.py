from __future__ import annotations

from dataclasses import dataclass

from config import settings


@dataclass(frozen=True)
class ModelSpec:
    key: str
    model_id: str
    max_concurrent: int
    num_ctx: int = 4096
    provider: str = "modal"


MODEL_REGISTRY: dict[str, ModelSpec] = {
    "modal": ModelSpec(
        "modal",
        settings.MODAL_MODEL,
        max_concurrent=settings.MODAL_MAX_CONCURRENT,
        num_ctx=settings.MODAL_CONTEXT,
        provider="modal",
    ),
    "ollama_chat": ModelSpec(
        "ollama_chat",
        settings.OLLAMA_CHAT_MODEL,
        max_concurrent=settings.OLLAMA_CHAT_MAX_CONCURRENT,
        num_ctx=settings.OLLAMA_CHAT_CONTEXT,
        provider="ollama",
    ),
    "ollama_agent": ModelSpec(
        "ollama_agent",
        settings.OLLAMA_AGENT_MODEL,
        max_concurrent=settings.OLLAMA_AGENT_MAX_CONCURRENT,
        num_ctx=settings.OLLAMA_AGENT_CONTEXT,
        provider="ollama",
    ),
}


ROLE_MODEL_CHAINS: dict[str, list[str]] = {
    "chat": ["modal", "ollama_chat"],
    "chat_map": ["modal", "ollama_chat"],
    "chat_reduce": ["modal", "ollama_chat"],
    "topic_analysis": ["modal", "ollama_agent"],
    "summarization": ["modal", "ollama_agent"],
    "summarization_final": ["modal", "ollama_agent"],
    "citation_extraction": ["modal", "ollama_agent"],
    "literature_review": ["modal", "ollama_agent"],
    "proposal_composition": ["modal", "ollama_agent"],
    "composer": ["modal", "ollama_agent"],
    "proposal_review": ["modal", "ollama_agent"],
    "draft": ["modal", "ollama_agent"],
    "citation_verification": ["modal", "ollama_agent"],
    "verification": ["modal", "ollama_agent"],
    "sufficiency_evaluator": ["modal", "ollama_agent"],
    "gap_report": ["modal", "ollama_agent"],
    "outline_plan": ["modal", "ollama_agent"],
    "source_quality_evaluator": ["modal", "ollama_agent"],
    "user_doc_quality_eval": ["modal", "ollama_agent"],
    "questionnaire": ["modal", "ollama_agent"],
    "section_critic": ["modal", "ollama_agent"],
    "final_qa": ["modal", "ollama_agent"],
}


def get_chain_for_role(agent_role: str) -> list[ModelSpec]:
    keys = ROLE_MODEL_CHAINS.get(agent_role)
    if not keys:
        raise ValueError(
            f"Unknown agent role '{agent_role}'. "
            f"Valid roles: {sorted(ROLE_MODEL_CHAINS.keys())}"
        )
    return [MODEL_REGISTRY[key] for key in keys]


def list_registry() -> dict[str, dict]:
    return {
        key: {
            "model_id": spec.model_id,
            "max_concurrent": spec.max_concurrent,
        }
        for key, spec in MODEL_REGISTRY.items()
    }
