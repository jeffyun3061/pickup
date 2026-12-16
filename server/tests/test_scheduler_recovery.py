"""No PostgreSQL fixture, outbound HTTP, real model or push provider."""

import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session


@pytest.fixture
def db(monkeypatch):
    from app.config import get_settings
    from app.db import Base
    from app.models.entities import Game
    from app.services import expo_push, summarize_service

    def offline(*args, **kwargs):
        pytest.fail("external calls are forbidden")

    monkeypatch.setattr(httpx.Client, "send", offline)
    monkeypatch.setattr(expo_push, "send_messages", offline)
    monkeypatch.setattr(summarize_service, "call_llm", offline)
    monkeypatch.setattr(get_settings(), "openai_api_key", "offline-fixture")
    monkeypatch.setattr(get_settings(), "summarize_daily_limit", 100)
    engine = create_engine("sqlite+pysqlite:///:memory:")
    try:
        Base.metadata.create_all(engine)
        with Session(engine, autoflush=False) as session:
            session.add(Game(id="game", name="합성 게임"))
            session.flush()
            yield session
    finally:
        engine.dispose()


def add(db, key, *, kind="event", state="reviewed", **fields):
    from app.models.entities import Content, ContentKind, ContentStatus

    row = Content(
        id=key, game_id="game", title="합성 소식", status=ContentStatus(state), kind=ContentKind(kind),
        official_url="https://game.naver.com/lounge/fixture/board/detail/1",
        summary_points_json=json.dumps(["직접 작성한 요약"], ensure_ascii=False), **fields,
    )
    db.add(row)
    db.flush()
    return row


def test_expired_and_invalid_schedules_do_not_stop_valid_publications(db):
    from app.models.entities import Content, ContentStatus
    from app.services.scheduler_service import SchedulerService

    now = datetime.now(timezone.utc)
    due = now - timedelta(minutes=1)
    for kind in ("event", "popup", "goods"):
        add(db, kind, kind=kind, ends_at=now, scheduled_publish_at=due)
    add(db, "bad", scheduled_publish_at=due, reservation_url="not-an-http-url")
    add(db, "future", scheduled_publish_at=now + timedelta(hours=1))
    add(db, "update", kind="update", scheduled_publish_at=due, ends_at=due)
    add(db, "active", scheduled_publish_at=due, ends_at=now + timedelta(hours=1))
    db.expire_all()
    scheduler = SchedulerService(db)
    assert scheduler.publish_scheduled(now) == 2
    db.commit()
    for key in ("event", "popup", "goods", "bad"):
        row = db.get(Content, key)
        assert row.status == ContentStatus.draft and row.published_at is None
        assert row.scheduled_publish_at is None and row.needs_review_reason
    assert db.get(Content, "future").status == ContentStatus.reviewed
    assert db.get(Content, "future").scheduled_publish_at is not None
    assert db.get(Content, "active").status == ContentStatus.published
    assert db.get(Content, "update").status == ContentStatus.published
    assert scheduler.publish_scheduled(now) == 0


def test_enqueue_failure_rolls_back_one_schedule_then_retries(db, monkeypatch, caplog):
    from app.models.entities import Content, ContentStatus, DeviceToken, Installation, PushOutbox
    from app.services.push_service import PushService
    from app.services.scheduler_service import SchedulerService

    now = datetime.now(timezone.utc)
    db.add(Installation(id="fixture", secret_hash="unused", game_ids_json='["game"]'))
    db.flush()
    db.add(DeviceToken(id="f", installation_id="fixture", token="fake-device", platform="android"))
    add(db, "retry", scheduled_publish_at=now)
    add(db, "normal", scheduled_publish_at=now)
    enqueue = PushService.enqueue_content_published

    def fail_once(self, content):
        count = enqueue(self, content)
        if content.id == "retry":
            raise RuntimeError("private-error")
        return count

    monkeypatch.setattr(PushService, "enqueue_content_published", fail_once)
    scheduler = SchedulerService(db)
    assert scheduler.publish_scheduled(now) == 1
    db.commit()
    assert "private-error" not in caplog.text
    assert db.get(Content, "retry").status == ContentStatus.reviewed
    assert db.get(Content, "retry").scheduled_publish_at is not None
    assert db.get(Content, "normal").status == ContentStatus.published
    pending = db.scalars(select(PushOutbox)).one()
    assert json.loads(pending.payload_json)["content_ids"] == ["normal"]
    monkeypatch.setattr(PushService, "enqueue_content_published", enqueue)
    assert scheduler.publish_scheduled(now) == 1
    assert scheduler.publish_scheduled(now) == 0


def test_published_content_rejects_generation_without_mutation(db):
    from app.schemas.common import ContentUpdate
    from app.services.admin_service import AdminService
    from app.services.summarize_service import SummarizeService

    post = add(db, "public", state="published", raw_text="원문", summary_status="done")
    before = post.summary_points_json
    with pytest.raises(HTTPException) as denied:
        AdminService(db).resummarize_content(post.id)
    assert denied.value.status_code == 409
    with pytest.raises(HTTPException) as denied:
        AdminService(db).update_content(post.id, ContentUpdate(
            official_url="https://game.naver.com/lounge/fixture/board/detail/2",
        ))
    assert denied.value.status_code == 409
    assert post.official_url.endswith("/1") and post.raw_text == "원문"
    assert not SummarizeService(db).summarize(post)
    assert post.summary_points_json == before and post.summary_status == "done"


def test_late_job_cannot_bypass_expiration_hold(db):
    from app.models.entities import ContentStatus
    from app.services.scheduler_service import SchedulerService
    from app.services.summarize_service import SummarizeService

    now = datetime.now(timezone.utc)
    post = add(db, "ended", raw_text="원문", summary_status="pending", ends_at=now,
               scheduled_publish_at=now)
    assert SchedulerService(db).publish_scheduled(now) == 0
    SummarizeService(db).post_ingest(post.id)
    assert post.needs_review_reason and post.status == ContentStatus.draft
    assert post.summary_status == "pending" and post.scheduled_publish_at is None


def test_source_replacement_clears_evidence_and_disarms_pending_jobs(db):
    from app.models.entities import ContentStatus
    from app.schemas.common import ContentUpdate
    from app.services.admin_service import AdminService
    from app.services.summarize_service import SummarizeService

    now = datetime.now(timezone.utc)
    post = add(db, "old", raw_text="이전 원문", summary_status="done", link_broken=True,
               analysis_json='{"importance":3}', origin_published_at=now, summarized_at=now,
               scheduled_publish_at=now)
    admin = AdminService(db)
    admin.update_content(post.id, ContentUpdate(official_url=post.official_url))
    assert post.raw_text == "이전 원문" and post.scheduled_publish_at
    admin.update_content(post.id, ContentUpdate(
        official_url="https://game.naver.com/lounge/fixture/board/detail/2",
        summary_points=["새 원문 대조 중"],
    ))
    db.refresh(post)
    assert post.raw_text is None and post.origin_published_at is None and post.summarized_at is None
    assert post.analysis_json == "{}" and not post.link_broken and post.summary_status == "none"
    assert post.status == ContentStatus.draft and post.scheduled_publish_at is None
    assert post.needs_review_reason and json.loads(post.summary_points_json) == ["새 원문 대조 중"]
    with pytest.raises(HTTPException) as denied:
        admin.resummarize_content(post.id)
    assert denied.value.status_code == 409
    SummarizeService(db).post_ingest(post.id)
    assert post.status == ContentStatus.draft and not post.raw_text


@pytest.mark.parametrize("state", ["draft", "reviewed"])
def test_unmodified_manual_draft_can_still_be_summarized(db, monkeypatch, state):
    from app.services import summarize_service
    from app.services.admin_service import AdminService

    seen = []

    def fake(_settings, _title, text):
        seen.append(text)
        return {"summary_points": ["다시 작성한 요약입니다."]}

    monkeypatch.setattr(summarize_service, "call_llm", fake)
    post = add(db, "manual", state=state,
               scheduled_publish_at=datetime.now(timezone.utc) if state == "reviewed" else None)
    out = AdminService(db).resummarize_content(post.id)
    assert seen == ["직접 작성한 요약"]
    assert out.summary_points == ["다시 작성한 요약입니다."]
    assert out.status == "draft" and post.scheduled_publish_at is None
