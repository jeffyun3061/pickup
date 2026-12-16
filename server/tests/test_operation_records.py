import json
import time

import httpx


def test_operations_are_private_and_bounded(client):
    from app.services.operations import record_http

    c, password = client
    url = "/api/v1/admin/operations"
    assert c.get(url).status_code in (401, 403)
    token = c.post("/api/v1/admin/login", json={"username":"admin","password":password}).json()
    auth = {"Authorization": "Bearer " + token["access_token"]}
    c.get("/api/v1/contents?scope=all&private_marker=private_fixture")
    assert c.put("/api/v1/installations/me/device-token", json={}).status_code >= 400
    r = c.get(url, headers=auth)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    details = c.get("/api/v1/admin/push/stats?diagnostics=true", headers=auth).json()
    assert details["scheduled"] == details["excluded"] == 0 and not details["provider_enabled"]
    assert all(x not in r.text for x in ["private_fixture", "private_marker", token["access_token"], "login"])
    rows = {e["group"]:e for e in r.json()["requests"]}
    assert rows["소식 조회"]["count"] == 1
    assert rows["푸시 기기 등록"]["errors"] == 1
    start = time.monotonic()
    for _ in range(520):
        record_http("/api/v1/admin/contents/private_fixture", "PATCH", 503, start)
    r = c.get(url, headers=auth)
    assert "private_fixture" not in r.text
    assert sum(e["count"] for e in r.json()["requests"]) == 500


def test_only_provider_usage_is_counted_and_invalid_responses_are_safe(client, monkeypatch):
    from app.config import get_settings
    from app.db import SessionLocal
    from app.models.entities import Content, ContentKind
    from app.services.operations import snapshot
    from app.services.summarize_service import SummarizeService

    settings = get_settings()
    monkeypatch.setattr(settings, "openai_api_key", "fixture-only")
    request = httpx.Request("POST", "https://provider.invalid")
    answers = iter([
        httpx.Response(200, request=request, json={
            "usage":{"prompt_tokens":41, "completion_tokens":16},
            "choices":[{"message":{"content":json.dumps({"summary_points":["mock result"]})}}],
        }),
        httpx.Response(200, request=request, json={
            "choices":[{"message":{"content":json.dumps({"summary_points":"not a list"})}}],
        }),
        httpx.Response(429, request=request, json={"error":"private_fixture"}),
    ])
    monkeypatch.setattr(httpx, "post", lambda *a, **kw: next(answers))
    with SessionLocal() as db:
        service = SummarizeService(db)
        item = Content(id="private_fixture", game_id="g_fixture", kind=ContentKind.update,
                       official_url="https://publisher.kr/article/1", title="private_fixture",
                       raw_text="private_fixture")
        assert service.summarize(item)
        assert not service.summarize(item)
        assert not service.summarize(item)
        data = snapshot()["ai"]
        assert all(value not in str(data) for value in ["private_fixture","fixture-only","mock result"])
        assert data[0]["status"] == 429 and data[0]["input_tokens"] is None
        assert data[1]["result"] == "응답 형식 오류" and data[1]["output_tokens"] is None
        assert data[2]["input_tokens"] == 41 and data[2]["output_tokens"] == 16
