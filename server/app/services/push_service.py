from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.domain.ids import new_id
from app.domain.publication import publication_block_reason, publication_scope_enabled
from app.domain.push_targeting import (
    NotificationPrefs,
    should_notify_content_publish,
    should_notify_event_ending,
    should_notify_service_announcement,
)
from app.domain.quiet_hours import resolve_available_at
from app.models.entities import (
    Announcement, Content, ContentKind, ContentStatus, DeviceToken, Game, Installation,
    PushOutbox, PushOutboxStatus,
)
from app.repositories.installation_repository import InstallationRepository
from app.repositories.push_outbox_repository import PushOutboxRepository
from app.schemas.common import PushDispatchOut
from app.services import expo_push

logger = logging.getLogger(__name__)

_MAX_ATTEMPTS = 3
_MAX_GROUPED_CONTENTS = 20
_ANDROID_PUSH_CHANNEL_ID = "game-news"

# Expo는 HTTP 200이어도 메시지별 ticket 오류를 반환할 수 있다. 토큰 오류는
# 해당 토큰만 삭제하고, 페이로드·자격증명 오류는 영구 실패로 보관한다.
_EXPO_TOKEN_ERRORS = (
    "devicenotregistered",
    "deviceisnotregistered",
    "invaliddevicetoken",
)
_EXPO_HARD_TICKET_ERRORS = (
    "messagetoobig",
    "invalidcredentials",
    "mismatchsenderid",
    "invalidprovidertoken",
)

_CHANNEL_TITLE = {
    "content_published": "피키의 새로운 소식 ~♬",
    "event_ending": "피키의 이벤트 알림",
    "service_notice": "피키 공지",
}


def _short_notification_text(value: object, *, fallback: str) -> str:
    """알림 미리보기에서만 쓸 짧은 텍스트를 만든다."""
    if not isinstance(value, str):
        return fallback
    text = " ".join(value.split()).strip()
    return text[:120] if text else fallback


def _notification_copy(channel: str, payload: dict) -> tuple[str, str]:
    """채널별 공통 브랜드 제목과 사용자에게 보일 한 줄 본문."""
    title = _CHANNEL_TITLE.get(channel, "피키 알림")
    game_name = _short_notification_text(payload.get("game_name"), fallback="내 게임")

    if channel == "content_published":
        count = payload.get("content_count")
        if isinstance(count, int) and count > 1:
            return title, f"{game_name}에 새 소식 {count}건이 올라왔어요"
        content_title = _short_notification_text(payload.get("title"), fallback="새 소식")
        return title, f"{game_name} · {content_title}"

    if channel == "event_ending":
        content_title = _short_notification_text(payload.get("title"), fallback="기간 콘텐츠")
        return title, f"{game_name} · {content_title} 종료가 가까워요"

    notice_title = _short_notification_text(payload.get("title"), fallback="서비스 공지가 도착했어요")
    return title, notice_title


def _is_invalid_expo_token_error(error: str | None) -> bool:
    """Expo의 영구 토큰 오류만 삭제 대상으로 분류한다."""
    normalized = (error or "").replace(" ", "").lower()
    return any(marker in normalized for marker in _EXPO_TOKEN_ERRORS)


def _is_transient_expo_ticket_error(error: str | None) -> bool:
    """HTTP 200 ticket 오류 중 다음 주기에 재시도할 오류를 판별한다."""
    normalized = (error or "").replace(" ", "").lower()
    if not normalized:
        return False
    return not any(
        marker in normalized for marker in (*_EXPO_TOKEN_ERRORS, *_EXPO_HARD_TICKET_ERRORS)
    )


def _prefs_from_installation(item: Installation) -> NotificationPrefs:
    try:
        raw = json.loads(item.game_ids_json or "[]")
        game_ids = tuple(x for x in raw if isinstance(x, str)) if isinstance(raw, list) else ()
    except json.JSONDecodeError:
        game_ids = ()
    return NotificationPrefs(
        game_ids=game_ids,
        selected_game_news=item.notify_selected_game_news,
        event_ending=item.notify_event_ending,
        service_notices=item.notify_service_notices,
    )


def _can_enqueue(content: Content) -> bool:
    if not publication_scope_enabled():
        return True
    return (
        content.status == ContentStatus.published
        and content.game is not None
        and content.game.is_active
        and publication_block_reason(content.game_id, content.id, content.official_url) is None
    )


class PushService:
    """발행 시 outbox enqueue + 디스패치 (EXPO_PUSH_ENABLED면 실발송, 아니면 스텁)."""

    def __init__(self, db: Session) -> None:
        self.db = db
        self.installations = InstallationRepository(db)
        self.outbox = PushOutboxRepository(db)

    def _available_at(self) -> datetime:
        settings = get_settings()
        return resolve_available_at(
            datetime.now(timezone.utc),
            start_hour=settings.quiet_hours_start,
            end_hour=settings.quiet_hours_end,
            utc_offset_hours=settings.quiet_hours_utc_offset,
        )

    def _enqueue(self, installation_id: str, channel: str, payload: dict) -> None:
        self.outbox.add(
            PushOutbox(
                id=new_id("po"),
                installation_id=installation_id,
                channel=channel,
                payload_json=json.dumps(payload, ensure_ascii=False),
                status=PushOutboxStatus.pending,
                available_at=self._available_at(),
            )
        )

    def enqueue_content_published(self, content: Content) -> int:
        if not _can_enqueue(content):
            return 0
        game_name = content.game.name if content.game is not None else content.game_id
        payload = {
            "channel": "content_published",
            "content_id": content.id,
            "content_ids": [content.id],
            "content_count": 1,
            "game_id": content.game_id,
            "game_name": game_name,
            "kind": content.kind.value,
            "title": content.title,
        }
        count = 0
        for installation in self.installations.list_active_with_tokens():
            if not installation.device_tokens:
                continue
            prefs = _prefs_from_installation(installation)
            if not should_notify_content_publish(
                prefs,
                game_id=content.game_id,
                kind=content.kind.value,
            ):
                continue
            if self._merge_pending_content(installation.id, payload):
                continue
            self._enqueue(installation.id, "content_published", payload)
            count += 1
        return count

    def _merge_pending_content(self, installation_id: str, payload: dict) -> bool:
        """같은 게임의 대기 중 새 소식을 한 건의 알림으로 묶는다.

        발행 요청은 콘텐츠별로 들어오지만, 짧은 시간에 여러 공지가 올라오면
        기기에는 ``게임명 새 소식 N건`` 한 번만 보낸다. 이미 발송된 행은
        건드리지 않아 재시도·감사 이력은 그대로 유지한다.
        """
        game_id = payload.get("game_id")
        content_id = payload.get("content_id")
        if not isinstance(game_id, str) or not isinstance(content_id, str):
            return False

        rows = self.db.scalars(
            select(PushOutbox).where(
                PushOutbox.installation_id == installation_id,
                PushOutbox.channel == "content_published",
                PushOutbox.status == PushOutboxStatus.pending,
                PushOutbox.attempts == 0,
            )
            .order_by(PushOutbox.created_at, PushOutbox.id)
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        ).all()
        for row in rows:
            try:
                existing = json.loads(row.payload_json)
            except json.JSONDecodeError:
                continue
            if not isinstance(existing, dict) or existing.get("game_id") != game_id:
                continue

            old_ids = existing.get("content_ids")
            if not isinstance(old_ids, list):
                old_id = existing.get("content_id")
                old_ids = [old_id] if isinstance(old_id, str) else []
            ids = [item for item in old_ids if isinstance(item, str)]
            if content_id in ids:
                return True
            if len(ids) >= _MAX_GROUPED_CONTENTS:
                # Start a new group. Truncating would silently lose this notification.
                continue
            ids.append(content_id)

            old_titles = existing.get("content_titles")
            if not isinstance(old_titles, list):
                old_title = existing.get("title")
                old_titles = [old_title] if isinstance(old_title, str) else []
            titles = [item for item in old_titles if isinstance(item, str)]
            incoming_title = payload.get("title")
            if isinstance(incoming_title, str) and incoming_title not in titles:
                titles.append(incoming_title)

            old_count = existing.get("content_count")
            count = max(old_count if isinstance(old_count, int) else 0, len(ids))
            game_name = existing.get("game_name") or payload.get("game_name") or game_id
            single_title = titles[0] if titles else "새 소식"
            existing.update(
                {
                    "content_id": ids[0] if ids else content_id,
                    "content_ids": ids[:_MAX_GROUPED_CONTENTS],
                    "content_titles": titles[:_MAX_GROUPED_CONTENTS],
                    "content_count": count,
                    "game_name": game_name,
                    "title": f"{game_name} 새 소식 {count}건" if count > 1 else single_title,
                }
            )
            row.payload_json = json.dumps(existing, ensure_ascii=False)
            self.outbox.save(row)
            return True
        return False

    def enqueue_event_ending(self, content: Content) -> int:
        """이벤트 마감 임박 리마인더 (주기 러너에서 호출)."""
        if not _can_enqueue(content):
            return 0
        game_name = content.game.name if content.game is not None else content.game_id
        payload = {
            "channel": "event_ending",
            "content_id": content.id,
            "game_id": content.game_id,
            "game_name": game_name,
            "kind": content.kind.value,
            "title": content.title,
        }
        count = 0
        for installation in self.installations.list_active_with_tokens():
            if not installation.device_tokens:
                continue
            prefs = _prefs_from_installation(installation)
            if not should_notify_event_ending(prefs, game_id=content.game_id):
                continue
            self._enqueue(installation.id, "event_ending", payload)
            count += 1
        return count

    def enqueue_announcement_published(self, announcement: Announcement) -> int:
        payload = {
            "channel": "service_notice",
            "announcement_id": announcement.id,
            "title": announcement.title,
        }
        count = 0
        for installation in self.installations.list_active_with_tokens():
            if not installation.device_tokens:
                continue
            prefs = _prefs_from_installation(installation)
            if not should_notify_service_announcement(prefs):
                continue
            self._enqueue(installation.id, "service_notice", payload)
            count += 1
        return count

    def _current_payload(self, row: PushOutbox, prefs: NotificationPrefs) -> dict | None:
        """Rebuild a queued notification from current, public records only."""
        try:
            old = json.loads(row.payload_json)
        except (json.JSONDecodeError, RecursionError):
            return None
        if not isinstance(old, dict):
            return None
        if row.channel == "service_notice":
            key = old.get("announcement_id")
            if not isinstance(key, str) or not should_notify_service_announcement(prefs):
                return None
            title = self.db.scalar(select(Announcement.title).where(
                Announcement.id == key, Announcement.is_published.is_(True)
            ))
            return {"channel": row.channel, "announcement_id": key, "title": title} if title else None

        game_id = old.get("game_id")
        if not isinstance(game_id, str) or game_id not in prefs.game_ids:
            return None
        ending = row.channel == "event_ending"
        if ending:
            if not should_notify_event_ending(prefs, game_id=game_id):
                return None
        elif row.channel != "content_published" or not prefs.selected_game_news:
            return None

        group = old.get("content_ids")
        keys = [old.get("content_id")]
        if not ending and isinstance(group, list):
            keys.extend(group[:_MAX_GROUPED_CONTENTS])
        ids = list(dict.fromkeys(k for k in keys if isinstance(k, str) and 0 < len(k) <= 64))
        if not ids:
            return None
        stmt = select(Content.id, Content.title, Content.kind, Content.official_url, Game.name).join(
            Game, Game.id == Content.game_id
        ).where(
            Content.id.in_(ids), Content.game_id == game_id,
            Content.status == ContentStatus.published, Game.is_active.is_(True),
        )
        now = datetime.now(timezone.utc)
        timed = (ContentKind.event, ContentKind.popup, ContentKind.goods)
        if ending:
            stmt = stmt.where(
                Content.kind.in_(timed),
                Content.ends_at > now, Content.ends_at <= now + timedelta(hours=24),
            )
        else:
            # Quiet hours, an outage or a retry may push delivery past the end.
            stmt = stmt.where(or_(
                Content.kind.not_in(timed), Content.ends_at.is_(None), Content.ends_at > now,
            ))
        allowed = {
            item.id: item for item in self.db.execute(stmt)
            if publication_block_reason(game_id, item.id, item.official_url) is None
        }
        ids = [key for key in ids if key in allowed]
        if not ids:
            return None
        first = allowed[ids[0]]
        payload = {
            "channel": row.channel, "game_id": game_id, "game_name": first.name,
            "content_id": first.id, "title": first.title, "kind": first.kind.value,
        }
        if not ending:
            if not should_notify_content_publish(prefs, game_id=game_id, kind=first.kind.value):
                return None
            payload.update(content_ids=ids, content_count=len(ids))
            if len(ids) > 1:
                payload.update(content_titles=[allowed[key].title for key in ids],
                               title=f"{first.name} 새 소식 {len(ids)}건")
        return payload

    def dispatch_pending(
        self, *, limit: int = 100, ignore_schedule: bool = False
    ) -> PushDispatchOut:
        settings = get_settings()
        recheck = publication_scope_enabled()
        if recheck and not settings.expo_push_enabled:
            # A paused live provider must not turn unsent rows into accepted tickets.
            return PushDispatchOut(processed=0, sent=0, failed=0)
        pending = self.outbox.list_pending(limit=limit, ignore_schedule=ignore_schedule)
        sent = 0
        failed = 0
        for row in pending:
            row.attempts += 1
            payload = None
            if recheck:
                # Read token ownership and opt-ins together, including forced and
                # retried delivery. Do not trust an earlier ORM identity map.
                recipients = self.db.execute(
                    select(Installation, DeviceToken.token)
                    .join(DeviceToken, DeviceToken.installation_id == Installation.id)
                    .where(Installation.id == row.installation_id, Installation.revoked_at.is_(None))
                    .execution_options(populate_existing=True)
                ).all()
                tokens = [token for _, token in recipients]
                if recipients:
                    payload = self._current_payload(row, _prefs_from_installation(recipients[0][0]))
            else:
                tokens = [item.token for item in self.installations.list_tokens(row.installation_id)]
            if not tokens:
                row.status = PushOutboxStatus.failed
                row.last_error = "no device token"
                failed += 1
            elif recheck and payload is None:
                row.status = PushOutboxStatus.failed
                row.last_error = "delivery no longer eligible"
                failed += 1
            elif not settings.expo_push_enabled:
                logger.info("push_stub_send recipients=%d", len(tokens))
                row.status = PushOutboxStatus.sent
                row.last_error = None
                sent += 1
            else:
                if self._send_via_expo(row, tokens, payload):
                    sent += 1
                else:
                    failed += 1
            self.outbox.save(row)
        return PushDispatchOut(processed=len(pending), sent=sent, failed=failed)

    def _send_via_expo(self, row: PushOutbox, tokens: list[str], payload: dict | None = None) -> bool:
        """토큰 중 하나라도 성공하면 sent. 전송 예외는 최대 3회까지 pending 유지."""
        if payload is None:
            try:
                payload = json.loads(row.payload_json)
            except json.JSONDecodeError:
                payload = {}
        title, body = _notification_copy(row.channel, payload)

        expo_tokens = [t for t in tokens if expo_push.is_expo_token(t)]
        if not expo_tokens:
            row.status = PushOutboxStatus.failed
            row.last_error = "no expo push token"
            return False

        messages = [
            {
                "to": token,
                "title": title,
                "body": body,
                "data": payload,
                "sound": "default",
                # Android 채널이 HIGH여도 기기별 기본 우선순위가 낮으면
                # 상단 헤드업 표시가 늦어질 수 있어 Expo에도 명시한다.
                "priority": "high",
                "channelId": _ANDROID_PUSH_CHANNEL_ID,
            }
            for token in expo_tokens
        ]
        try:
            errors = expo_push.send_messages(messages)
        except Exception:  # 네트워크/Expo 5xx — 재시도 대상
            if row.attempts >= _MAX_ATTEMPTS:
                row.status = PushOutboxStatus.failed
                row.last_error = "provider request failed"
                return False
            row.status = PushOutboxStatus.pending
            row.last_error = "retrying: provider request failed"
            return False

        # 앱 삭제·토큰 만료로 영구 폐기된 주소는 다음 발송부터 제외한다.
        for token, error in zip(expo_tokens, errors):
            if not _is_invalid_expo_token_error(error):
                continue
            token_row = self.installations.get_token_by_value(token)
            if token_row is not None:
                self.installations.delete_token(token_row)

        delivered = [e for e in errors if e is None]
        if delivered:
            row.status = PushOutboxStatus.sent
            row.last_error = None
            return True

        # Expo의 rate limit·일시 장애·미완성 ticket 응답은 HTTP 예외가
        # 아니므로 여기까지 도달한다. 영구 오류만 섞인 경우는 실패로
        # 보관하고, 일시 오류만 남은 경우에는 최대 시도 횟수까지 재시도한다.
        ticket_errors = [e for e in errors if e]
        transient_errors = [
            error for error in ticket_errors if _is_transient_expo_ticket_error(error)
        ]
        hard_errors = [
            error
            for error in ticket_errors
            if not _is_transient_expo_ticket_error(error)
            and not _is_invalid_expo_token_error(error)
        ]
        if transient_errors and not hard_errors and row.attempts < _MAX_ATTEMPTS:
            row.status = PushOutboxStatus.pending
            row.last_error = "retrying: transient provider ticket error"
            return False
        row.status = PushOutboxStatus.failed
        row.last_error = "provider rejected notification"
        return False
