"""Use the suite's disposable client database. No external push requests."""

import json
from datetime import datetime, timedelta, timezone

import pytest


@pytest.fixture
def scope(client, monkeypatch):
    from app.config import get_settings
    from app.db import SessionLocal
    from app.domain.publication import _RAILWAY
    from app.models.entities import Content, ContentKind, ContentStatus, DeviceToken, Game, Installation
    from app.services import expo_push

    for key in _RAILWAY:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("RAILWAY_PROJECT_ID", "fixture")
    assert not get_settings().is_production
    messages = []

    def send(batch):
        messages.extend(batch)
        return [None] * len(batch)

    monkeypatch.setattr(expo_push, "send_messages", send)
    monkeypatch.setattr(get_settings(), "expo_push_enabled", True)
    with SessionLocal() as db:
        db.add_all([Game(id="g_live", name="정상 테스트 서버 공지"),
                    Game(id="g_test_01", name="시연"), Game(id="g_old", name="중지", is_active=False)])
        installation = Installation(id="fixture", secret_hash="unused",
                                    game_ids_json=json.dumps(["g_test_01", "g_live", "g_old"]))
        db.add(installation)
        db.flush()
        db.add(DeviceToken(id="fixture", installation_id=installation.id,
                           token="ExpoPushToken[fixture]", platform="android"))
        now = datetime.now(timezone.utc)
        entries = [
            ("c_live", "g_live", "https://game.naver.com/lounge/game/board/123"),
            ("c_demo_feed_01", "g_live", "https://publisher.kr/news/3"),
            ("c_test_news_12", "g_live", "https://publisher.kr/news/4"),
            ("c_game", "g_test_01", "https://publisher.kr/news/5"),
            ("c_example", "g_live", "https://News.EXAMPLE.ORG.:443/notice/1"),
            ("c_portal", "g_live", "https://www.naver.com/?from=game"),
            ("c_old", "g_old", "https://publisher.kr/news/6"),
        ]
        rows = []
        for i, (key, game, url) in enumerate(entries):
            content = Content(id=key, game_id=game, title=f"공지 {i}", official_url=url,
                              kind=ContentKind.event, status=ContentStatus.published,
                              published_at=now - timedelta(days=8 - i),
                              ends_at=now + timedelta(hours=1))
            rows.append(content)
            db.add(content)
        db.flush()
        yield db, installation, rows, messages


def test_public_catalog_preferences_and_preview(scope, monkeypatch):
    from app.config import get_settings
    from app.domain.publication import publication_block_reason
    from app.repositories.content_repository import ContentRepository
    from app.repositories.game_repository import GameRepository
    from app.schemas.common import InstallationPreferencesIn
    from app.services.catalog_service import CatalogService
    from app.services.installation_service import InstallationService

    db, installation, rows, _ = scope
    games, contents = GameRepository(db), ContentRepository(db)
    catalog = CatalogService(db)
    assert [g.id for g in catalog.list_games()] == ["g_live"]
    assert [g.game_id for g in catalog.list_rankings()] == ["g_live"]
    assert [r.id for r in contents.list_published(limit=1)] == ["c_live"]
    assert contents.list_published(["g_test_01"]) == []
    assert [r.id for r in contents.list_published(["g_live"])] == ["c_live"]
    assert len(contents.list_all()) == len(rows) and len(games.list_all()) == 3
    prefs = InstallationService(db)
    original = installation.game_ids_json
    assert prefs.get_preferences(installation).game_ids == ["g_live"]
    assert installation.game_ids_json == original
    saved = prefs.update_preferences(installation, InstallationPreferencesIn(
        game_ids=["g_test_01", "g_test_02", "g_test_03", "g_test_04", "g_live", "g_unknown"]
    ))
    assert saved.game_ids == ["g_live"]
    assert catalog.list_rankings()[0].interest_count == 1
    monkeypatch.delenv("RAILWAY_PROJECT_ID")
    assert games.list_active_ids() == {"g_live", "g_test_01"}
    assert len(contents.list_published()) == len(rows) - 1
    monkeypatch.setattr(get_settings(), "env", "prod")
    for url in ("https://example.com/post", "https://sub.example.net/", "https://www.naver.com"):
        assert publication_block_reason("g_live", "c_live", url)
    for url in ("https://example.com.publisher.kr/", "https://www.naver.com/news/1",
                "https://cafe.naver.com/game/12", "https://www.google.com/"):
        assert publication_block_reason("g_test_lab", "c_test_real", url) is None
    assert games.list_active_ids() == {"g_live"}


def test_recheck_group_removes_test_titles_and_rebuilds_count(scope):
    from app.models.entities import PushOutbox
    from app.services.push_service import PushService

    db, installation, rows, messages = scope
    service = PushService(db)
    for blocked in rows[1:]:
        assert service.enqueue_content_published(blocked) == 0
        assert service.enqueue_event_ending(blocked) == 0
    db.add(PushOutbox(
        id="group", installation_id=installation.id, channel="content_published",
        payload_json=json.dumps({
            "game_id": "g_live", "content_id": "c_demo_feed_01",
            "content_ids": ["c_demo_feed_01", "c_example", "c_live", "c_portal", "c_live"],
            "title": "stale", "content_titles": ["stale"], "content_count": 5,
        }),
    ))
    db.flush()
    assert service.enqueue_event_ending(rows[0]) == 1
    result = service.dispatch_pending(ignore_schedule=True)
    assert result.sent == 2 and len(messages) == 2
    assert "stale" not in json.dumps(messages)
    data = next(m["data"] for m in messages if m["data"]["channel"] == "content_published")
    assert data["content_ids"] == ["c_live"] and data["content_count"] == 1
    assert data["content_id"] == "c_live" and data["title"] == rows[0].title


@pytest.mark.parametrize("change", ["revoked", "opt_out", "unpicked", "retracted", "demo", "no_token"])
def test_pending_delivery_uses_current_eligibility(scope, change):
    from app.models.entities import ContentStatus, DeviceToken, PushOutbox
    from app.services.push_service import PushService

    db, installation, rows, messages = scope
    service = PushService(db)
    assert service.enqueue_content_published(rows[0]) == 1
    if change == "revoked":
        installation.revoked_at = datetime.now(timezone.utc)
    elif change == "opt_out":
        installation.notify_selected_game_news = False
    elif change == "unpicked":
        installation.game_ids_json = "[]"
    elif change == "retracted":
        rows[0].status = ContentStatus.reviewed
    elif change == "demo":
        rows[0].official_url = "https://example.net/placeholder"
    else:
        db.delete(db.get(DeviceToken, "fixture"))
    db.flush()
    result = service.dispatch_pending(ignore_schedule=True)
    assert result.failed == 1 and result.sent == 0 and not messages
    assert db.query(PushOutbox).one().last_error in {"delivery no longer eligible", "no device token"}
    assert service.dispatch_pending(ignore_schedule=True).processed == 0


def test_paused_provider_and_expired_notice_do_not_look_delivered(scope, monkeypatch):
    from app.config import get_settings
    from app.models.entities import PushOutbox
    from app.services.push_service import PushService

    db, _, rows, messages = scope
    service = PushService(db)
    assert service.enqueue_content_published(rows[0]) == 1
    monkeypatch.setattr(get_settings(), "expo_push_enabled", False)
    assert service.dispatch_pending(ignore_schedule=True).processed == 0
    assert db.query(PushOutbox).one().attempts == 0
    monkeypatch.setattr(get_settings(), "expo_push_enabled", True)
    rows[0].ends_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.flush()
    result = service.dispatch_pending(ignore_schedule=True)
    assert result.sent == 0 and result.failed == 1 and not messages


def test_group_overflow_and_retry_are_kept_separate(scope, monkeypatch):
    from app.models.entities import Content, ContentKind, ContentStatus, PushOutbox
    from app.services import push_service

    db, _, rows, messages = scope
    monkeypatch.setattr(push_service, "_MAX_GROUPED_CONTENTS", 2)
    service = push_service.PushService(db)
    assert service.enqueue_content_published(rows[0]) == 1
    for i in range(3):
        item = Content(id=f"more{i}", game_id="g_live", title=f"추가 {i}",
                       kind=ContentKind.update, status=ContentStatus.published,
                       published_at=datetime.now(timezone.utc),
                       official_url=f"https://publisher.kr/news/more{i}")
        db.add(item)
        db.flush()
        assert service.enqueue_content_published(item) == int(i != 0)
        if i == 1:
            for queued in db.query(PushOutbox).all():
                queued.attempts = 1
            db.flush()
    rows[0].ends_at = datetime.now(timezone.utc) - timedelta(days=1)
    db.flush()
    result = service.dispatch_pending(ignore_schedule=True)
    assert result.sent == 3 and not result.failed
    assert sorted(m["data"]["content_id"] for m in messages) == ["more0", "more1", "more2"]
    assert all(m["data"]["content_count"] == 1 for m in messages)


def test_provider_uses_error_code_before_free_text(monkeypatch):
    from app.services import expo_push

    class Response:
        def raise_for_status(self):
            pass

        def json(self):
            return {"data": [{"status": "error", "message": "unavailable",
                              "details": {"error": "DeviceNotRegistered"}}, {"status": "ok"}]}

    monkeypatch.setattr(expo_push.httpx.Client, "post", lambda *args, **kwargs: Response())
    assert expo_push.send_messages([{}, {}, {}]) == [
        "DeviceNotRegistered", None, "no ticket returned",
    ]
