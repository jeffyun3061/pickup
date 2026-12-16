type Net = { requests: number; failures: number; totalMs: number; maxMs: number; statusCounts: Record<string, number> };
type Timing = { stage: string; region: string | null; code: string; elapsedMs: number; attempts: number; rows: number; network?: Net };
type Attempt = { stage: string; region?: string; slug?: string; code: string; at?: string };
type Read = {
  slug: string; region: string; method: string; status: string; conflict: boolean;
  title: string; body: string; url: string; publishedAt?: string; chars: number;
  localRead?: {
    success: boolean; inference: string; review: string; flags?: string[]; error?: string;
    reused?: boolean; latencyMs?: number; scope?: { coveredBodyChars?: number };
    usage?: { inputTokens: number; outputTokens: number };
    draft?: {title: string; points: string[]};
  };
};
type Capture = {
  schema: string; generatedAt: string; coverageAsOf?: string; replay: boolean;
  catalog: { slug: string; name: string }[]; rows: Read[]; stages: Attempt[];
  captureTimings?: Timing[]; localSummary?: { modelSha256: string; elapsedMs: number };
};

const stages = new Map(Object.entries({
  global_store: '스토어 조회', verified_boards: '공식 게시판', nexon: '넥슨 공지',
  publisher_extra: '추가 발행사', strategy_news: '전략 게임', additional_news: '추가 공지',
  remaining_sources: '보완 출처', mobile_notices: '모바일 공지', global_news: '해외 공지',
  edition_sources: '지역별 공지', hoyo: '호요버스', stardive: '공식 소식', ocr: '이미지 판독',
}));
const labels = new Map(Object.entries({
  BOARD_SKIPPED_AFTER_ROBOTS:'출처의 수집 허용 범위를 확인하지 못해 생략',
  BOARD_SKIPPED_AFTER_BACKOFF:'출처가 요청을 제한해 나머지 조회 생략',
  BOARD_SKIPPED_AFTER_TIMEOUT:'단계 제한 시간이 끝나 남은 조회 생략',
  NEXON_DETAIL_RECOVERED:'일시 오류 후 원문 재조회 성공',
  OFFICIAL_BOARD_REQUIRED:'운영자 전용 공지 게시판 여부 미확인',
  SOURCE_ARTICLE_NOT_FOUND:'목록에 있던 글을 찾지 못함 · 삭제·이동 확인',
  SOURCE_DETAIL_BEFORE_LIST_EDIT:'목록 수정 시각보다 이전 원문 · 다음 회차에 재확인',
  PUBLIC_API_MAPPING_REQUIRED:'공식 게시판 글 번호·순서 확인 필요',
  NEXON_GAP_LIMIT:'누락 원문 100건 초과', COLLECTION_ERROR:'수집 오류 · 세부 사유 미기록',
  pointNumbersOrDates: '요약 숫자·날짜 대조', titleNumbersOrDates: '제목 숫자·날짜 대조',
  summaryGrounding: '근거 대조', summaryRepetition: '반복 문장', eventDates: '일정 대조',
  ConnectError: '원문 서버 연결 실패', ConnectTimeout: '연결 시간 초과', ReadTimeout: '응답 시간 초과',
  HTTP_429: '요청 제한', SOURCE_RATE_LIMIT: '요청 제한', ROBOTS_BLOCKED: '수집 제한',
  SOURCE_HTTP_ERROR: '출처 응답 오류', NO_SNAPSHOT: '수집 파일 없음', EMPTY_RESULT: '결과 없음',
  NOT_RETURNED: '스토어 응답 없음', OK: '성공', VERSION_ONLY: '버전만 확인', FAILED: '실패',
  OCR_REVIEW_ONLY: '이미지 대조 필요', NO_RECENT_POST: '최근 공지 없음',
  TIMEOUT: '시간 초과', MODEL_UNAVAILABLE: '모델 연결 불가', OUTSIDE_30_DAY_WINDOW: '최근 30일 외',
  NO_VERIFIED_ARTICLE: '검증된 공지 없음', WATCHING: '변경 대기', PRODUCT_MISMATCH: '다른 상품',
  IMAGE_ONLY_ARTICLE: '이미지로만 게시됨', VIDEO_ONLY_LISTING: '영상만 있음', MEDIA_ONLY: '텍스트 없음',
  TEXT_TOO_SHORT: '본문 길이 부족', OFFICIAL_CAFE_LISTED: '공식 카페 확인', NO_VERIFIED_BOARD: '공식 게시판 미확인',
  NO_PUBLISHER_SITE: '발행사 사이트 미확인', PRIVACY_POLICY_ONLY: '개인정보 안내만 있음',
  FULL_EDITION_LINK_ONLY: '다른 버전 링크만 있음', article:'공식 글',notes:'업데이트 안내',
  version_only:'iOS 버전·공개일만 확인',android_date:'Android 날짜만 확인',watching:'변경 대기',
  not_returned:'결과 없음',archive:'이전 기록',pc_reference:'PC판 참고',undated:'날짜 미확인',ocr_reference:'이미지 참고',
}));
const checkedCode = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,90}$/.test(s);
const short = (s: unknown, max: number) => typeof s === 'string' && s.length <= max;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1e10;
const validTime = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
function check(ok: unknown): asserts ok { if (!ok) throw new Error('INVALID_REPORT'); }
export const stageName = (key: string) => stages.get(key) ?? key;
export const reason = (key: string) => labels.get(key) ?? key;
export const fault = (code: string) => /Error$|Timeout$|^HTTP_[45]|FAIL|TIMEOUT|UNAVAILABLE|BLOCKED|RESTRICTED|LIMIT|NO_SNAPSHOT|INVALID|ERROR|SKIPPED|BEFORE_LIST_EDIT|ARTICLE_NOT_FOUND|REQUIRED/.test(code);
export const ms = (n?: number) => n == null ? '미기록' : n < 1000 ? n + 'ms' : n < 90000
  ? (n / 1000).toFixed(1) + '초' : Math.floor(n / 60000) + '분 ' + Math.floor((n % 60000) / 1000) + '초';
const clock = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const kst = (s?: string | number) => s != null && Number.isFinite(new Date(s).getTime()) ? clock.format(new Date(s)) : '미기록';
export const fileSize = 16 * 1024 * 1024;
const qwen = '755bf5aa39f755bef4e7f325c489630c66e1953b3549bf16010ef0d34c9cc9d6';

const hosts = new Set((
  'www.centurygames.com esports.pubgmobile.kr en.moonton.com www.azurlane.jp monsterhunteroutlanders.com '+
  'www.girlsfrontline.co.kr apps.apple.com game.naver.com forum.netmarble.com forum.nexon.com arknights.jp '+
  'arknights.global www.konami.com zenless.hoyoverse.com nikke-kr.com www.browndust2.com endfield.gryphline.com '+
  'cafe.daum.net teamfighttactics.leagueoflegends.com wildrift.leagueoflegends.com hsr.hoyoverse.com '+
  'honkaiimpact3.hoyoverse.com houkai3rd.hoyoverse.com genshin.hoyoverse.com loveanddeepspace.infoldgames.com store.steampowered.com'
).split(' '));

export function official(url:string) {
  if (/[\s\\\x00-\x1f]/.test(url)) return false;
  if (/^https:\/\/play\.google\.com\/store\/apps\/details\?gl=KR&hl=ko&id=[A-Za-z]\w*(?:\.[A-Za-z]\w*)+$/.test(url) ||
    /^https:\/\/prtimes\.jp\/main\/html\/rd\/p\/\d{9}\.(000050327|000123449)\.html$/.test(url)) return true;
  try {
    const u = new URL(url);
    if (!hosts.has(u.hostname) || !url.startsWith('https://'+u.hostname+'/') ||
        (u.hash && !/^#:~:text=[vV\d.()]{1,40}$/.test(u.hash))) return false;
    let allowed = true;
    u.searchParams.forEach((v,k)=>{
      if (!/^(board|thread|cate|id|content_id|articleid|news_id|lang|category|no|type|seq|idx)$/i.test(k) ||
          !/^[a-zA-Z0-9_-]{1,100}$/.test(v)) allowed = false;
    });
    return allowed;
  } catch {return false;}
}
export function parseReport(text: string) {
  check(text.length <= fileSize);
  const source = JSON.parse(text.replace(/^\uFEFF/, '')) as Capture;
  check(source.schema === 'pickup.reads/1' && validTime(source.generatedAt) && typeof source.replay === 'boolean');
  check(Array.isArray(source.catalog) && source.catalog.length > 0 && source.catalog.length <= 5000);
  check(Array.isArray(source.rows) && source.rows.length <= 50000);
  check(Array.isArray(source.stages) && source.stages.length <= 50000);
  const names = new Map<string, string>();
  for (const g of source.catalog) {
    check(checkedCode(g.slug) && !names.has(g.slug) && short(g.name, 200) && g.name.trim());
    names.set(g.slug, g.name);
  }
  const timings = source.captureTimings ?? [];
  check(Array.isArray(timings) && timings.length <= 512);
  for (const t of timings) {
    check(checkedCode(t.stage) && checkedCode(t.code) && (!t.region || checkedCode(t.region)));
    check([t.elapsedMs, t.attempts, t.rows].every(count));
    const net = t.network;
    if (net != null) {
      check([net.requests,net.failures,net.totalMs,net.maxMs].every(count) && net.failures <= net.requests);
      check(net.statusCounts && !Array.isArray(net.statusCounts) && typeof net.statusCounts === 'object');
      check(Object.entries(net.statusCounts).every(([k, v]) => /^[1-5]\d\d$/.test(k) && count(v)));
      const responses = Object.values(net.statusCounts).reduce((a,b) => a+b,0);
      check(net.requests > 0 && responses <= net.requests && net.requests-responses<=net.failures &&
        net.maxMs<=net.totalMs && net.totalMs<=net.maxMs*net.requests);
    }
  }
  const calls: Read[] = [];
  const previous = new Set<string>();
  const bodies = new Set<string>();
  const dates = new Set<string>();
  const perGame = new Map<string, Read[]>();
  let reused = 0, warnings = 0, covered = 0, input = 0, output = 0;
  for (const row of source.rows) {
    check(names.has(row.slug) && checkedCode(row.region) && checkedCode(row.method) && checkedCode(row.status));
    check(short(row.title, 1500) && short(row.body, 120000) && short(row.url, 1500) && count(row.chars));
    check(row.publishedAt == null || short(row.publishedAt, 64));
    const rows = perGame.get(row.slug) ?? [];
    rows.push(row);
    perGame.set(row.slug, rows);
    check(typeof row.conflict === 'boolean');
    const trusted = !row.conflict && official(row.url);
    if (trusted) {
      if (['article','notes'].includes(row.status) && row.body.trim()) bodies.add(row.slug);
      if (['version_only','android_date'].includes(row.status)) dates.add(row.slug);
    }
    const lr = row.localRead;
    if (!lr) continue;
    check(trusted && ['article','notes'].includes(row.status) && row.body.trim() && row.chars > 0);
    check(['flagged','pending_admin','unavailable'].includes(lr.review));
    check(!previous.has(row.slug) && typeof lr.success === 'boolean' && checkedCode(lr.review));
    check(['not_started','requested','responded'].includes(lr.inference));
    check(lr.reused == null || typeof lr.reused === 'boolean');
    check(lr.error == null || checkedCode(lr.error));
    check(lr.flags == null || (Array.isArray(lr.flags) && lr.flags.length <= 64 && lr.flags.every(checkedCode)));
    check(lr.latencyMs == null || count(lr.latencyMs));
    check(lr.scope?.coveredBodyChars == null || (count(lr.scope.coveredBodyChars) && lr.scope.coveredBodyChars <= row.chars));
    check(!lr.success || lr.inference === 'responded' || lr.reused);
    if (lr.usage) check(count(lr.usage.inputTokens) && count(lr.usage.outputTokens));
    if (lr.draft) check(short(lr.draft.title, 1000) && Array.isArray(lr.draft.points) &&
      lr.draft.points.length <= 20 && lr.draft.points.every(p => short(p, 2000)));
    previous.add(row.slug);
    if (lr.review === 'flagged') warnings++;
    if (lr.reused) reused++;
    else if (lr.inference !== 'not_started') {
      calls.push(row);
      if (lr.usage && lr.success && lr.inference === 'responded') {
        check(count(lr.usage.inputTokens) && count(lr.usage.outputTokens));
        input += lr.usage.inputTokens;
        output += lr.usage.outputTokens;
        covered++;
      }
    }
  }
  for (const slug of bodies) dates.delete(slug);
  const attempts = new Map<string, Attempt[]>();
  for (const e of source.stages) {
    check(checkedCode(e.stage) && checkedCode(e.code) && (!e.region || checkedCode(e.region)) &&
      (!e.slug || names.has(e.slug)) && (!e.at || validTime(e.at)));
    const list = attempts.get(e.stage) ?? [];
    list.push(e);
    attempts.set(e.stage, list);
  }
  const model = source.localSummary;
  if (model) check(count(model.elapsedMs));
  const reviews = source.rows.filter(r => r.localRead).sort((a,b) =>
    Number(!!a.localRead?.reused) - Number(!!b.localRead?.reused) ||
    (b.localRead?.latencyMs ?? 0) - (a.localRead?.latencyMs ?? 0));
  return {
    asOf: validTime(source.coverageAsOf) ? source.coverageAsOf : source.generatedAt,
    replay: source.replay, timings: [...timings].sort((a,b) => b.elapsedMs - a.elapsedMs),
    names, attempts, perGame, bodyGames:bodies, dateGames:dates, bodies: bodies.size, dates: dates.size,
    missing: names.size - bodies.size - dates.size, reviews, reused, warnings, covered, input, output,
    model: model?.modelSha256 === qwen ? 'Qwen3 4B · 로컬' : '로컬 모델',
    elapsed: model?.elapsedMs, calls: calls.length,
  };
}

export type Report = ReturnType<typeof parseReport>;
let current: Report | null = null;
export const currentReport = () => current;
export const chooseReport = (value: Report) => { current = value; };
export const clearReport = () => { current = null; };
