"""Proxy configuration for outbound Ollama HTTP clients."""

import httpx

from config import settings
from services.ollama_http import create_ollama_client


def test_ollama_client_uses_configured_proxy(monkeypatch):
    captured_options = {}

    class FakeClient:
        def __init__(self, **options):
            captured_options.update(options)

    monkeypatch.setattr(settings, "OLLAMA_HTTP_PROXY", "http://127.0.0.1:1055")
    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    timeout = httpx.Timeout(5.0)

    create_ollama_client(timeout=timeout)

    assert captured_options == {
        "timeout": timeout,
        "proxy": "http://127.0.0.1:1055",
        "trust_env": False,
    }


def test_ollama_client_is_direct_when_proxy_is_not_configured(monkeypatch):
    captured_options = {}

    class FakeClient:
        def __init__(self, **options):
            captured_options.update(options)

    monkeypatch.setattr(settings, "OLLAMA_HTTP_PROXY", "")
    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    timeout = httpx.Timeout(5.0)

    create_ollama_client(timeout=timeout)

    assert captured_options == {"timeout": timeout}
