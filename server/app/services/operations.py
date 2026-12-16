"""Small in-process diagnostics for the authenticated operator. No request bodies or identities."""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict, deque
from contextvars import ContextVar
from datetime import datetime, timezone
from threading import Lock
from time import monotonic

from app.config import get_settings

_started = datetime.now(timezone.utc)
_lock = Lock()
_http = deque(maxlen=500)
_ai = deque(maxlen=100)
_usage: ContextVar[tuple[int, int] | None] = ContextVar("summary_usage", default=None)

_GROUPS = {
    "games": "게임 조회", "contents": "소식 조회", "rankings": "인기 순위",
    "announcements": "서비스 공지", "installations": "설치 등록", "inquiries": "문의 접수",
    "ingest": "서버 수집",
}
_ADMIN = {
    "games": "게임 관리", "contents": "소식 관리", "ingest-runs": "수집 이력",
    "ingest-sources": "수집 출처", "inquiries": "문의 관리", "push": "알림 관리",
    "stats": "설치 통계", "audit-logs": "작업 이력", "uploads": "이미지 등록",
}


def record_http(path: str, method: str, status: int, start: float) -> None:
    if not path.startswith("/api/v1/") or method not in {"GET", "PUT", "POST", "PATCH", "DELETE"}:
        return
    parts = path.split("/", 5)
    main = parts[3]
    if main == "admin" and len(parts) > 4:
        label = _ADMIN.get(parts[4])
    elif main == "installations" and path.endswith("/device-token"):
        label = "푸시 기기 등록"
    elif main == "installations" and path.endswith("/preferences"):
        label = "관심 게임 동기화"
    else:
        label = _GROUPS.get(main)
    if not label:
        return
    duration = max(0, round(1000 * (monotonic() - start)))
    with _lock:
        _http.append((label, method, duration, status, datetime.now(timezone.utc)))


def capture_usage(value) -> None:
    if isinstance(value, dict):
        a, b = value.get("prompt_tokens"), value.get("completion_tokens")
        if all(type(x) is int and 0 <= x <= 1_000_000_000 for x in (a, b)):
            _usage.set((a, b))


class SummaryCall:
    """Use a task-local slot. A generated response cannot supply its own usage."""

    def __enter__(self):
        self.start = monotonic()
        self.key = _usage.set(None)
        self.outcome = "오류"
        self.http_status = None
        return self

    def __exit__(self, exc_type, exc, tb):
        usage = _usage.get()
        _usage.reset(self.key)
        if self.outcome not in {"완료", "응답 형식 오류", "시간 초과", "연결 실패", "오류 응답"}:
            self.outcome = "오류"
        with _lock:
            _ai.append({
                "at": datetime.now(timezone.utc),
                "result": self.outcome,
                "status": self.http_status,
                "ms": round((monotonic() - self.start) * 1000),
                "input_tokens": usage[0] if usage else None,
                "output_tokens": usage[1] if usage else None,
            })


def snapshot() -> dict:
    settings = get_settings()
    with _lock:
        calls, summaries = tuple(_http), list(reversed(_ai))
    grouped = defaultdict(list)
    for group, method, ms, status, at in calls:
        grouped[group, method].append((ms, status, at))
    rows = []
    for (group, method), samples in grouped.items():
        times = sorted(x[0] for x in samples)
        statuses = Counter(x[1] for x in samples)
        rows.append({
            "group": group, "method": method, "count": len(times),
            "errors": sum(n for code, n in statuses.items() if code >= 400),
            "status_counts": {str(k): v for k, v in statuses.items()},
            "max_ms": times[-1], "p95_ms": times[math.ceil(len(times) * .95) - 1],
            "last_at": samples[-1][2],
        })
    model = settings.openai_model
    allowed = re.fullmatch(r"(?:gpt-[345](?:\.\d+)?[a-z]?|o[134])(?:-(?:mini|nano|pro|preview|\d{4}-\d\d-\d\d))?", model)
    return {
        "since": _started, "model": model if allowed else "사용자 지정 모델",
        "configured": bool(settings.openai_api_key), "limit": settings.summarize_daily_limit,
        "requests": sorted(rows, key=lambda r: (-r["p95_ms"], -r["max_ms"], r["group"])),
        "ai": summaries,
    }
