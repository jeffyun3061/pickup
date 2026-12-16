"""Public delivery rules. Keep all source records available to administrators."""

import os
from urllib.parse import urlsplit

from app.config import get_settings

# Only seed IDs, never game names, article titles or generic "test" substrings.
RESERVED_GAME_IDS = frozenset({
    *(f"g_test_{i:02d}" for i in range(1, 5)),
    *(f"g_demo_{i:02d}" for i in range(1, 11)),
    "g_733a59c0d9a8",
})
RESERVED_CONTENT_IDS = frozenset(
    f"{prefix}{i:02d}"
    for prefix in ("c_demo_feed_", "c_test_news_")
    for i in range(1, 17)
)
_EXAMPLES = ("example.com", "example.org", "example.net")
_RAILWAY = (
    "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID", "RAILWAY_ENVIRONMENT_ID",
    "RAILWAY_DEPLOYMENT_ID", "RAILWAY_PUBLIC_DOMAIN", "RAILWAY_PRIVATE_DOMAIN",
)


def publication_scope_enabled() -> bool:
    return get_settings().is_production or any(os.getenv(key) for key in _RAILWAY)


def publication_block_reason(
    game_id: str, content_id: str | None = None, official_url: str | None = None,
) -> str | None:
    """Return a fixed safe reason, never a URL, article text or identifier."""
    if not publication_scope_enabled():
        return None
    if game_id in RESERVED_GAME_IDS:
        return "발표용 또는 테스트 게임"
    if content_id in RESERVED_CONTENT_IDS:
        return "발표용 또는 테스트 소식"
    if official_url is None:
        return None
    try:
        parsed = urlsplit(official_url.strip())
        host = (parsed.hostname or "").lower().rstrip(".")
    except ValueError:
        return "공식 원문 주소 확인 필요"
    if not host or parsed.scheme not in {"http", "https"}:
        return "공식 원문 주소 확인 필요"
    if any(host == domain or host.endswith("." + domain) for domain in _EXAMPLES):
        return "예시 도메인"
    if host == "www.naver.com" and not parsed.path.strip("/"):
        return "개별 공지 대신 포털 홈으로 연결됨"
    return None
