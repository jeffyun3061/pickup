import { parseUtc, type Game, type Content, type IngestSource } from '../api';

const DAY = 86400000;
const timestamp = (value?: string | null) => value ? parseUtc(value).getTime() : NaN;

export function timingWarning(post: Content, now = Date.now()) {
  if (post.status !== 'reviewed' && post.status !== 'draft') return '';
  const end = timestamp(post.ends_at);
  const schedule = timestamp(post.scheduled_publish_at);
  if (end <= now) return '종료 시각이 지났습니다. 원문에서 연장 여부를 확인하세요.';
  if (end <= schedule) return '예약 시각에 이미 종료됩니다. 일정을 수정하세요.';
  const age = Math.floor((now - timestamp(post.origin_published_at || post.created_at)) / DAY);
  if (age >= 30) return (post.origin_published_at ? '원문 게시' : '등록') + ' 후 ' + age + '일 경과. 현재도 유효한지 확인하세요.';
  if (schedule <= now) return '예약 시각이 지났습니다. 검수가 끝나면 곧바로 발행될 수 있어요.';
  return '';
}

export function appCoverage(games: Game[], posts: Content[], sources: IngestSource[], now = Date.now()) {
  const rows = new Map(games.filter(g => !g.public_block_reason).map(game =>
    [game.id, { game, published: 0, waiting: 0, active: 0, failing: 0, latest: 0 }]));
  for (const post of posts) {
    const row = rows.get(post.game_id);
    if (!row || post.public_block_reason) continue;
    if (post.status === 'published') {
      row.published++;
      row.latest = Math.max(row.latest, timestamp(post.published_at) || 0);
    } else if (post.status === 'draft' || post.status === 'reviewed') row.waiting++;
  }
  for (const source of sources) {
    const row = rows.get(source.game_id);
    if (!row || !source.enabled) continue;
    row.active++;
    if (source.consecutive_failures >= 2) row.failing++;
  }
  const list = Array.from(rows.values());
  const gaps = list.filter(r => !r.published).sort((a, b) =>
    b.waiting - a.waiting || b.failing - a.failing || b.game.interest_count - a.game.interest_count ||
    a.game.name.localeCompare(b.game.name, 'ko'));
  return { total: list.length, covered: list.length - gaps.length, gaps,
    recent: list.filter(r => r.latest > 0 && r.latest >= now - 7 * DAY && r.latest <= now).length };
}
