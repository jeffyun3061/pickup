from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException


def test_status_counters_never_count_tokens_as_installations(client, monkeypatch):
    from app.db import SessionLocal
    from app.models.entities import (
        DeviceToken, Game, Installation, InstallationGame, PushOutbox, PushOutboxStatus,
    )
    from app.services.admin_service import AdminService

    monkeypatch.setenv("RAILWAY_PROJECT_ID", "test")
    now = datetime.now(timezone.utc)
    with SessionLocal() as db:
        for name in ("g_ok", "g_test_01"):
            db.add(Game(id=name, name=name))
        for i in range(4):
            db.add(Installation(id=f"i{i}", secret_hash="unused",
                                revoked_at=now if i == 3 else None,
                                notify_selected_game_news=i != 2))
        db.flush()
        for i in range(4):
            db.add(InstallationGame(installation_id=f"i{i}", game_id="g_test_01"))
            if i != 1:
                db.add(InstallationGame(installation_id=f"i{i}", game_id="g_ok"))
            for j in range(2):
                db.add(DeviceToken(id=f"t{i}{j}", installation_id=f"i{i}", platform="android",
                                   token=f"ExpoPushToken[synthetic{i}{j}]"))
        for i in range(3):
            db.add(PushOutbox(id=f"o{i}", installation_id="i0", channel="content_published",
                              status=PushOutboxStatus.failed if i==2 else PushOutboxStatus.pending,
                              payload_json="{}", available_at=now+timedelta(hours=i*2-1),
                              last_error="delivery no longer eligible" if i==2 else None))
        db.flush()
        service = AdminService(db)
        users = service.user_stats()
        assert users.installations == users.with_device_token == 3
        assert users.notify_selected_game_news == 2
        assert users.news_with_selection == users.news_with_expo_token == 1
        assert [(g.game_id, g.pick_count) for g in users.top_games] == [("g_ok", 2)]
        assert "synthetic" not in users.model_dump_json()
        stats = service.push_stats()
        assert stats.pending == 2 and stats.scheduled == stats.excluded == stats.failed == 1
        assert stats.oldest_due_at < now < stats.next_scheduled_at
        assert not stats.provider_enabled


def test_hidden_posts_require_retraction_before_correction(client, monkeypatch):
    from app.db import SessionLocal
    from app.models.entities import Content, ContentKind, ContentStatus, Game
    from app.schemas.common import ContentCreate, ContentUpdate, ContentFromUrlIn
    from app.services.admin_service import AdminService
    from app.services.scheduler_service import SchedulerService
    from app.services.catalog_service import CatalogService

    monkeypatch.setenv("RAILWAY_PROJECT_ID", "test")
    now = datetime.now(timezone.utc)
    good = "https://game.naver.com/lounge/fiction/board/detail/1"
    bad = "https://www.naver.com/"
    with SessionLocal() as db:
        db.add_all([Game(id="g_ok", name="보통"), Game(id="g_test_01", name="숨김")])
        db.flush()
        for i, url in enumerate([bad, bad, good]):
            db.add(Content(id=f"c{i}", game_id="g_ok", kind=ContentKind.update,
                           official_url=url, title="검수", status=ContentStatus.reviewed if i else ContentStatus.published,
                           scheduled_publish_at=now-timedelta(minutes=1) if i else None))
        db.flush()
        service = AdminService(db)
        assert SchedulerService(db).publish_scheduled(now) == 1
        assert {r.id for r in service.list_contents(None) if r.public_block_reason} == {"c0", "c1"}
        assert {g.id for g in service.list_games() if g.public_block_reason} == {"g_test_01"}
        assert [p.id for p in CatalogService(db).list_contents("all", [])] == ["c2"]
        assert not CatalogService(db).list_contents("all", [])[0].public_block_reason
        with pytest.raises(HTTPException) as rejected:
            service.create_content(ContentCreate(game_id="g_ok", title="숨김", kind="update",
                                                status="published", official_url=bad))
        assert rejected.value.status_code == 422
        with pytest.raises(HTTPException):
            service.create_content_from_url(ContentFromUrlIn(game_id="g_ok", url=bad, kind="update"))
        with pytest.raises(HTTPException):
            service.resummarize_content("c1")
        service.update_content("c1", ContentUpdate(official_url=good))
        assert db.get(Content, "c1").scheduled_publish_at is None
        service.update_content("c0", ContentUpdate(status="reviewed"))
        assert service.update_content("c0", ContentUpdate(official_url=good)).status == "reviewed"
        with pytest.raises(HTTPException):
            service.update_content("c2", ContentUpdate(official_url=bad))
