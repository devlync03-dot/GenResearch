from fastapi.testclient import TestClient

from config import settings
import main


def test_readiness_returns_success_when_generation_and_embedding_are_available(monkeypatch):
    async def ready():
        return {
            "status": "ok",
            "available_models": [
                "modal:deepseek-ai/DeepSeek-V4.1-Flash-1017",
                "ollama:nomic-embed-text",
            ],
            "missing_models": [],
            "errors": [],
        }

    monkeypatch.setattr(main, "check_provider_readiness", ready)

    response = TestClient(main.app).get("/health/ready")

    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_readiness_returns_unavailable_when_a_configured_provider_is_missing(monkeypatch):
    async def not_ready():
        return {
            "status": "not_ready",
            "available_models": ["modal:deepseek-ai/DeepSeek-V4.1-Flash-1017"],
            "missing_models": ["ollama:nomic-embed-text"],
            "errors": [],
        }

    monkeypatch.setattr(main, "check_provider_readiness", not_ready)

    response = TestClient(main.app).get("/health/ready")

    assert response.status_code == 503
    assert response.json()["missing_models"] == ["ollama:nomic-embed-text"]


def test_cors_allows_configured_frontend_origin():
    origin = settings.CORS_ORIGINS[0]

    response = TestClient(main.app).options(
        "/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_cors_does_not_allow_unconfigured_frontend_origin():
    response = TestClient(main.app).options(
        "/health",
        headers={
            "Origin": "https://not-configured.example",
            "Access-Control-Request-Method": "GET",
        },
    )

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers
