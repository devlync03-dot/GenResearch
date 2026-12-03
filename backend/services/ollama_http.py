"""HTTP client construction for Ollama requests, including optional Tailscale routing."""

import httpx

from config import settings


def create_ollama_client(*, timeout: httpx.Timeout) -> httpx.AsyncClient:
    """Create an Ollama client and apply only its explicitly configured proxy."""
    if settings.OLLAMA_HTTP_PROXY:
        return httpx.AsyncClient(
            timeout=timeout,
            proxy=settings.OLLAMA_HTTP_PROXY,
            trust_env=False,
        )
    return httpx.AsyncClient(timeout=timeout)
