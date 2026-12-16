import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  parseUtc,
  WriteResultUnknown,
  type Content,
  type Game,
  type ImageRightsStatus,
} from '../api';
import { ImageUploadInput } from '../components/ImageUploadInput';
import { needsAttention, officialLink, privateLink, publicLink, takeReviewDraft } from '../operations/transfer';
import { timingWarning } from '../operations/readiness';
import './review-workflow.css';

type StatusFilter = 'all' | 'draft' | 'reviewed' | 'published' | 'attention' | 'blocked';
type Draft = NonNullable<ReturnType<typeof takeReviewDraft>>;
type Editor = { mode: 'edit'; item: Content } | { mode: 'new'; draft?: Draft } | { mode: 'url' };

const STATUS_LABEL: Record<string, string> = {
  draft: '초안',
  reviewed: '검수 완료',
  published: '발행됨',
};

const KIND_LABEL: Record<string, string> = {
  update: '업데이트',
  event: '이벤트',
  popup: '팝업',
  goods: '굿즈',
};

const SUMMARY_LABEL: Record<string, string> = {
  pending: 'AI 요약 대기',
  done: 'AI 요약 완료',
  failed: 'AI 요약 실패',
};

const IMAGE_RIGHTS_LABEL: Record<ImageRightsStatus, string> = {
  unverified: '미확인 — 게임 대체 이미지 사용',
  official: '공식 사용 허용',
  licensed: '별도 라이선스 확보',
  original: '자체 제작',
};

function date(value?: string | null) {
  return value ? parseUtc(value).toLocaleString('ko-KR') : null;
}

function toLocalInput(value?: string | null) {
  if (!value) return '';
  const d = parseUtc(value);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type Links = Pick<Content, 'official_url' | 'reservation_url' | 'image_url' | 'image_source_url'>;
const privateWarning = '로그인 정보나 인증 키가 담긴 주소는 사용할 수 없습니다. 공개 주소로 바꿔 주세요.';
function hasPrivateLink(row: Links) {
  return [row.official_url, row.reservation_url, row.image_url, row.image_source_url].some(privateLink);
}

function sourceKey(value: string) {
  const href = officialLink(value);
  if (!href) return;
  const url = new URL(href);
  // Keep article IDs, edition/language parameters and hash-based article routes.
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_.*|fbclid|gclid)$/i.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  const apple = url.hostname === 'apps.apple.com' && /\/app\/(?:[^/]+\/)?id\d+\/?$/.test(url.pathname);
  if (apple) url.pathname = url.pathname.replace(/\/app\/(?:[^/]+\/)?(id\d+)\/?$/, '/app/$1');
  const store = apple || (url.hostname === 'play.google.com' &&
    url.pathname === '/store/apps/details' && !!url.searchParams.get('id'));
  return { key: url.href, store };
}

function existingSource(rows: Content[], gameId: string, url: string,
  draft?: Pick<Draft, 'title' | 'points'>, exceptId?: string) {
  const source = sourceKey(url.trim());
  if (!source) return;
  // Store listing URLs span multiple releases. An address alone does not
  // identify a release, so only match identical drafts on those pages.
  return rows.find(row => row.id !== exceptId && row.game_id === gameId &&
    sourceKey(row.official_url)?.key === source.key && (!source.store || (draft &&
      normalize(row.title) === normalize(draft.title) &&
      normalize(row.summary_points.join('\n')) === normalize(draft.points.join('\n')))));
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().trim();
}

function attentionLabels(item: Content) {
  return [
    timingWarning(item) && '일정 확인',
    item.link_broken && '링크 오류',
    !item.official_url?.trim() ? '원문 주소 없음' : !publicLink(item.official_url) && '원문 주소 확인',
    item.needs_review_reason?.trim() && '검수 사유',
    !item.summary_points.some(point => point.trim()) && '요약 없음',
  ].filter(Boolean);
}

function exclusion(item: Content, game?: Game) {
  return item.public_block_reason || game?.public_block_reason || '';
}

export function ContentsPage() {
  const [games, setGames] = useState<Game[]>([]);
  const [contents, setContents] = useState<Content[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [gameFilter, setGameFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<Editor | null>(null);
  const editing = editor?.mode === 'edit' ? editor.item : null;
  const draft = editor?.mode === 'new' ? editor.draft : undefined;
  const quickAdd = editor?.mode === 'url';
  const [sourceLink, setSourceLink] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [checking, setChecking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pendingDraft = useRef<Draft | null>(null);
  const pendingId = useRef('');
  const pendingGame = useRef('');
  const writing = useRef(false);
  const request = useRef(0);
  const fetching = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const lastButton = useRef<HTMLElement | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const [formKey, setFormKey] = useState(0);
  const byGame = useMemo(() => new Map(games.map(game => [game.id, game])), [games]);
  const availableGames = useMemo(() => games.filter(game => !game.public_block_reason), [games]);
  const defaultGame = availableGames.some(game => game.id === gameFilter) ? gameFilter : '';
  const editingReason = editing && exclusion(editing, byGame.get(editing.game_id));
  const mustRecall = !!editingReason && editing?.status === 'published';

  const flash = useCallback((msg: string) => {
    window.clearTimeout(flashTimer.current);
    setNotice(msg);
    setError('');
    flashTimer.current = window.setTimeout(() => setNotice(''), 3500);
  }, []);

  const openEditor = useCallback((next: Editor | null) => {
    setEditor(next);
    const url = next?.mode === 'edit' ? next.item.official_url : next?.mode === 'new' ? next.draft?.url : '';
    setSourceLink(privateLink(url) ? '' : url ?? '');
    setFormKey(key => key + 1);
    setDirty(next?.mode === 'new' && !!next.draft);
    setError('');
    if (!next && lastButton.current?.isConnected) {
      lastButton.current.focus({ preventScroll: true });
      lastButton.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, []);

  const refresh = useCallback(async () => {
    if (fetching.current || writing.current) return;
    fetching.current = true;
    const ticket = ++request.current;
    try {
      const [g, c] = await Promise.all([api.games(), api.contents()]);
      if (ticket !== request.current) return;
      setGames(g);
      setContents(c);
      setLoaded(true);
      setLoadError('');
      const incoming = pendingDraft.current;
      const targetId = pendingId.current;
      const targetGame = pendingGame.current;
      pendingDraft.current = null;
      pendingId.current = '';
      pendingGame.current = '';
      if (targetGame && g.some(game => game.id === targetGame && game.public_block_reason)) {
        setFilter('blocked');
      }
      const openExisting = (item: Content) => {
        if (exclusion(item, g.find(game => game.id === item.game_id))) setFilter('blocked');
        openEditor({ mode: 'edit', item });
      };
      if (incoming) {
        const game = g.find(game => game.id === incoming.gameId);
        if (!game) {
          setGameFilter('all');
          setError('등록된 게임과 일치하지 않아 초안을 열지 않았습니다.');
          return;
        }
        if (!publicLink(incoming.url) || !officialLink(incoming.url)) {
          setError('가져온 소식의 공식 URL을 확인해 주세요.');
          return;
        }
        const existing = existingSource(c, incoming.gameId, incoming.url, incoming);
        if (existing) {
          openExisting(existing);
          flash('같은 원문이 이미 등록돼 있어 기존 소식을 열었습니다.');
        } else if (game.public_block_reason) {
          setError('공개 제외 게임에는 초안을 추가할 수 없습니다. ' + game.public_block_reason);
        } else {
          openEditor({ mode: 'new', draft: incoming });
        }
      } else if (targetId) {
        const target = c.find(item => item.id === targetId);
        if (target) openExisting(target);
        else setError('선택한 소식을 찾지 못했습니다. 목록을 확인해 주세요.');
      }
      return true;
    } catch (e) {
      if (ticket === request.current) setLoadError(e instanceof Error ? e.message : '소식 목록 로드 실패');
    } finally {
      fetching.current = false;
    }
  }, [flash, openEditor]);

  useEffect(() => {
    // StrictMode may repeat this effect. Keep the first handoff until both lists arrive.
    const incoming = takeReviewDraft();
    if (incoming) pendingDraft.current = incoming;
    const targetId = sessionStorage.getItem('piky.admin.editContentId');
    if (targetId) pendingId.current = targetId;
    sessionStorage.removeItem('piky.admin.editContentId');
    const fromDashboard = sessionStorage.getItem('piky.admin.reviewFilter');
    sessionStorage.removeItem('piky.admin.reviewFilter');
    if (fromDashboard === 'draft' || fromDashboard === 'reviewed'
      || fromDashboard === 'published' || fromDashboard === 'attention' || fromDashboard === 'blocked') setFilter(fromDashboard);
    else if (fromDashboard?.startsWith('game:') && fromDashboard.length > 5) {
      pendingGame.current = fromDashboard.slice(5);
      setGameFilter(pendingGame.current);
    }
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(flashTimer.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (!editor || !panel.current) return;
    const pane = panel.current;
    pane.scrollTop = 0;
    pane.focus({ preventScroll: true });
    const { top } = pane.getBoundingClientRect();
    if (top < 0 || top > window.innerHeight / 3) pane.scrollIntoView?.({ block: 'start' });
  }, [editor, formKey]);

  useEffect(() => {
    if ((!error && !uncertain) || !panel.current) return;
    panel.current.querySelector('[role="alert"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [error, uncertain]);

  const canLeave = useCallback(() => {
    if (writing.current) {
      setError('처리가 끝난 뒤 이동해 주세요.');
      return false;
    }
    return !dirty || window.confirm('저장하지 않은 변경 사항을 버리고 이동할까요?');
  }, [dirty]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    const guard = (e: HashChangeEvent) => {
      if (canLeave()) return;
      e.stopImmediatePropagation();
      window.history.replaceState(window.history.state, '', e.oldURL);
    };
    const logout = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('.sidebar .logout') && !canLeave()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('hashchange', guard, true);
    document.addEventListener('click', logout, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('hashchange', guard, true);
      document.removeEventListener('click', logout, true);
    };
  }, [busy, canLeave, dirty]);

  function selectEditor(next: Editor | null) {
    if (next && (next.mode === 'edit' ? editing?.id === next.item.id : next.mode === editor?.mode)) {
      panel.current?.scrollIntoView?.({ block: 'start' });
      panel.current?.focus({ preventScroll: true });
      return;
    }
    if (!canLeave()) return;
    if (next?.mode === 'edit' && exclusion(next.item, byGame.get(next.item.game_id))) setFilter('blocked');
    if (next && document.activeElement instanceof HTMLElement) lastButton.current = document.activeElement;
    openEditor(next);
  }

  const { visible, counts, total } = useMemo(() => {
    const term = normalize(query);
    let total = 0;
    const counts: Record<StatusFilter, number> = { all: 0, draft: 0, reviewed: 0, published: 0, attention: 0, blocked: 0 };
    const visible = contents.filter(item => {
      const reason = exclusion(item, byGame.get(item.game_id));
      if (Boolean(reason) === (filter === 'blocked')) total++;
      if (gameFilter !== 'all' && item.game_id !== gameFilter) return false;
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (term && ![item.title, item.game_name, item.official_url, item.raw_text_excerpt, reason]
        .some(value => value && normalize(value).includes(term))) return false;
      if (reason) {
        counts.blocked++;
        return filter === 'blocked';
      }
      const status = item.status ?? 'draft';
      const attention = needsAttention(item) || Boolean(timingWarning(item));
      counts.all++;
      if (status === 'draft' || status === 'reviewed' || status === 'published') counts[status]++;
      if (attention) counts.attention++;
      return filter === 'all' || (filter === 'attention' ? attention : status === filter);
    });
    return { visible, counts, total };
  }, [byGame, contents, filter, gameFilter, kindFilter, query]);

  const updateRow = (item: Content) => setContents(rows => rows.some(row => row.id === item.id)
    ? rows.map(row => row.id === item.id ? item : row) : [item, ...rows]);

  // A ref closes the synchronous gap before disabled buttons render.
  async function mutate(label: string, action: () => Promise<void>) {
    if (writing.current || uncertain) return;
    writing.current = true;
    ++request.current;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (err) {
      if (err instanceof WriteResultUnknown) setUncertain(true);
      else setError(err instanceof Error ? err.message : '요청을 처리하지 못했습니다.');
    } finally {
      writing.current = false;
      setBusy('');
    }
  }

  async function checkLatest() {
    if (checking) return;
    if (fetching.current) return setError('목록을 불러오는 중입니다. 잠시 후 다시 확인해 주세요.');
    setChecking(true);
    try {
      // Only an explicit, successful read can unlock a write with unknown outcome.
      if (await refresh()) {
        setUncertain(false);
        flash('최신 목록을 불러왔습니다. 이전 요청의 반영 여부를 확인한 뒤 진행하세요.');
      }
    } finally {
      setChecking(false);
    }
  }

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (writing.current || uncertain || changed || mustRecall) return;
    if (form.querySelector('input[type="file"]:disabled')) {
      setError('이미지 업로드가 끝난 뒤 저장해 주세요.');
      return;
    }
    const fd = new FormData(form);
    const points = String(fd.get('summary') || '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    if (points.length > 8 || points.some(point => point.length > 500)) {
      setError('요약은 최대 8줄, 한 줄당 500자까지 입력할 수 있습니다.');
      return;
    }
    const optional = (name: string) => String(fd.get(name) || '').trim() || null;
    const optionalDate = (name: 'starts_at' | 'ends_at' | 'scheduled_publish_at') => {
      const value = String(fd.get(name) || '').trim();
      if (editing && value === toLocalInput(editing[name])) return editing[name] ?? null;
      return value ? new Date(value).toISOString() : null;
    };
    const body = {
      game_id: String(fd.get('game_id')),
      kind: String(fd.get('kind')),
      title: String(fd.get('title')).trim(),
      summary_points: points,
      official_url: String(fd.get('official_url') || '').trim(),
      image_url: optional('image_url'),
      image_source_url: optional('image_source_url'),
      image_rights_status: String(
        fd.get('image_rights_status') || 'unverified',
      ) as ImageRightsStatus,
      place: optional('place'),
      reservation_url: optional('reservation_url'),
      starts_at: optionalDate('starts_at'),
      ends_at: optionalDate('ends_at'),
    };
    if (body.game_id !== editing?.game_id && !availableGames.some(g => g.id === body.game_id)) {
      return setError('공개 가능한 게임을 선택해 주세요.');
    }
    const schedule = editingReason ? null : optionalDate('scheduled_publish_at');
    if (schedule && body.ends_at && parseUtc(schedule).getTime() >= parseUtc(body.ends_at).getTime()) {
      return setError('종료 시각보다 앞선 시각으로 예약하거나 예약을 지워 주세요.');
    }
    if (editing && schedule && schedule !== editing.scheduled_publish_at &&
        parseUtc(schedule).getTime() <= Date.now() && !window.confirm('이미 지난 시각입니다. 검수 완료된 소식은 곧바로 발행될 수 있어요. 계속할까요?')) return;
    if (!body.title) return setError('제목을 입력해 주세요.');
    if (hasPrivateLink(body)) return setError(privateWarning);
    if (body.official_url && !officialLink(body.official_url)) return setError('공식 URL을 확인해 주세요.');
    if (existingSource(contents, body.game_id, body.official_url, { title: body.title, points }, editing?.id)) {
      setError('같은 원문이 이미 등록됐습니다. 목록에서 원문 주소를 검색해 주세요.');
      return;
    }
    if (editing && hasPrivateLink(editing) &&
      !window.confirm('인증 정보가 포함된 기존 URL은 비워 두었습니다. 지금 입력한 공개 주소만 남길까요?')) return;
    if (editing && editing.status === 'published' && !window.confirm('발행된 소식입니다. 변경 내용을 앱에 바로 반영할까요?')) return;
    await mutate('저장 중…', async () => {
      const saved = editing
        ? await api.patchContent(editing.id, { ...body, scheduled_publish_at: schedule })
        : await api.createContent({ ...body, status: 'draft' });
      updateRow(saved);
      openEditor(null);
      if (exclusion(saved, byGame.get(saved.game_id))) {
        clearFilters();
        setFilter('blocked');
        flash('저장했지만 공개 제외 상태입니다. 목록에서 사유를 확인하세요.');
      } else if (editingReason) {
        clearFilters();
        setFilter(saved.status === 'reviewed' ? 'reviewed' : 'draft');
        flash('공개 제외 사유가 해소됐습니다. 예약 없이 저장했습니다. 발행 전에 원문을 확인하세요.');
      } else {
        if (filter === 'blocked') clearFilters();
        flash(editing ? '소식을 수정했습니다.' : '초안을 저장했습니다. 검수 후 발행하세요.');
      }
    });
  };

  const onQuickAdd = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (writing.current || uncertain) return;
    const fd = new FormData(e.currentTarget);
    const url = String(fd.get('url')).trim();
    const game_id = String(fd.get('game_id'));
    if (!availableGames.some(g => g.id === game_id)) return setError('공개 가능한 게임을 선택해 주세요.');
    if (privateLink(url)) return setError(privateWarning);
    if (!officialLink(url)) return setError('공지 URL을 확인해 주세요.');
    const existing = existingSource(contents, game_id, url);
    if (existing) {
      if (window.confirm('이미 등록된 원문입니다. 새로 등록하지 않고 기존 소식을 열까요?')) {
        if (exclusion(existing, byGame.get(existing.game_id))) setFilter('blocked');
        openEditor({ mode: 'edit', item: existing });
      }
      return;
    }
    const store = sourceKey(url);
    const previousRelease = store?.store && contents.some(row =>
      row.game_id === game_id && sourceKey(row.official_url)?.key === store.key);
    const warning = previousRelease ? '이 게임의 같은 스토어 주소에 등록한 소식이 있습니다. 새 버전인지 확인하세요.\n' : '';
    if (!window.confirm(warning + '원문을 가져와 AI 요약을 요청합니다. 설정에 따라 비용이 발생할 수 있습니다. 계속할까요?')) return;
    await mutate('가져오는 중…', async () => {
      const created = await api.createContentFromUrl({ url, game_id, kind: String(fd.get('kind') || 'update') });
      updateRow(created);
      openEditor({ mode: 'edit', item: created });
      if (exclusion(created, byGame.get(created.game_id))) {
        setFilter('blocked');
        flash('가져온 초안의 공개 제외 사유를 확인하세요.');
      } else flash('URL에서 초안을 만들었습니다. 요약을 확인해 주세요.');
    });
  };

  const setStatus = async (item: Content, status: 'reviewed' | 'published' | 'draft') => {
    if (writing.current || dirty) return;
    const reason = exclusion(item, byGame.get(item.game_id));
    const recall = item.status === 'published' && status === 'reviewed';
    if (reason && !recall && !(item.status === 'reviewed' && status === 'draft')) {
      return setError('공개 제외 사유를 해결한 뒤 검수하거나 발행할 수 있습니다.');
    }
    if (status !== 'draft' && item.status !== 'published' && hasPrivateLink(item)) return setError(privateWarning);
    const warning = timingWarning(item);
    if (warning && !recall && status !== 'draft' &&
      !window.confirm(warning + '\n‘' + item.title + '’의 공식 일정과 내용을 다시 확인하셨나요?')) return;
    if (status === 'published' && !window.confirm(`‘${item.title}’ 소식을 발행할까요? 앱에 바로 노출되고 알림이 발송될 수 있습니다.`)) return;
    if (recall && !window.confirm(`‘${item.title}’ 발행을 회수할까요?${reason ? ' 기존 발행 예약도 해제됩니다.' : ''}`)) return;
    if (item.status === 'draft' && status === 'reviewed' && item.scheduled_publish_at
      && !window.confirm(`예약된 소식입니다. 검수 완료 후 ${date(item.scheduled_publish_at)}부터 자동 발행될 수 있습니다. 계속할까요?`)) return;
    await mutate('상태 변경 중…', async () => {
      const saved = await api.patchContent(item.id, reason ? { status, scheduled_publish_at: null } : { status });
      updateRow(saved);
      if (editing?.id === item.id) openEditor({ mode: 'edit', item: saved });
      flash(recall ? '발행을 회수했습니다. 원문과 내용을 확인하세요.'
        : status === 'published' ? '발행했습니다. 앱에 바로 노출됩니다.'
        : status === 'reviewed' ? '검수 완료로 표시했습니다.' : '초안으로 되돌렸습니다.');
    });
  };

  const resummarize = async (item: Content) => {
    if (item.status === 'published') return setError('발행을 회수한 뒤 다시 요약하세요.');
    if (changed || exclusion(item, byGame.get(item.game_id))) return;
    if (privateLink(item.official_url)) return setError(privateWarning);
    if (writing.current || dirty || !window.confirm('저장된 요약을 AI로 다시 작성할까요? 내용이 교체되고 비용이 발생할 수 있습니다.')) return;
    await mutate('요약 중…', async () => {
      const updated = await api.resummarizeContent(item.id);
      updateRow(updated);
      openEditor({ mode: 'edit', item: updated });
      if (updated.summary_status === 'done') flash('AI 요약을 다시 만들었습니다.');
      else setError('요약을 만들지 못했습니다. 원문과 요약 설정을 확인해 주세요.');
    });
  };

  const onDelete = async (item: Content) => {
    if (writing.current || dirty || !window.confirm(`'${item.title}' 소식을 삭제할까요?`)) return;
    await mutate('삭제 중…', async () => {
      await api.deleteContent(item.id);
      setContents(rows => rows.filter(row => row.id !== item.id));
      if (editing?.id === item.id) openEditor(null);
      flash('소식을 삭제했습니다.');
    });
  };

  const currentRow = editing && contents.find(item => item.id === editing.id);
  const changed = !!editing && JSON.stringify(currentRow) !== JSON.stringify(editing);
  const canMutate = !busy && !dirty && !uncertain;
  const feedback = (
    <>
      {uncertain && <div role="alert" className="error">
        서버의 처리 결과를 확인하지 못했습니다. 중복 요청을 피하려면 목록을 다시 확인하세요.{' '}
        <button type="button" className="btn ghost sm" disabled={checking} onClick={() => void checkLatest()}>
          {checking ? '확인 중…' : '목록 다시 확인'}
        </button>
      </div>}
      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
    </>
  );
  const clearFilters = () => {
    setQuery('');
    setFilter('all');
    setGameFilter('all');
    setKindFilter('all');
  };

  return (
    <div className="page review-page">
      <div className="page-head">
        <div>
          <h1>소식 관리</h1>
          <p className="muted">게임별 소식을 원문과 대조하고 검수한 뒤 발행하세요.</p>
        </div>
        <div className="row">
          <button className="btn ghost" type="button" disabled={!loaded || !availableGames.length || !!busy}
            onClick={() => selectEditor({ mode: 'url' })}>URL로 등록</button>
          <button className="btn" type="button" disabled={!loaded || !availableGames.length || !!busy}
            onClick={() => selectEditor({ mode: 'new' })}>+ 새 소식</button>
        </div>
      </div>
      {loadError && <p className="error" role="alert">{loadError}{' '}
        <button className="btn ghost sm" type="button" disabled={!!busy} onClick={() => void refresh()}>다시 시도</button>
      </p>}
      {!editor && feedback}
      {loaded && !availableGames.length && <p className="muted">새 소식을 등록하려면 먼저 공개 가능한 게임을 등록하세요.</p>}

      <div className="chips">
        {(
          [
            ['all', `전체 ${counts.all}`],
            ['draft', `초안 ${counts.draft}`],
            ['reviewed', `검수 완료 ${counts.reviewed}`],
            ['published', `발행 ${counts.published}`],
            ['attention', `확인 필요 ${counts.attention}`],
            ['blocked', `공개 제외 ${counts.blocked}`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`chip ${filter === id ? 'active' : ''}`}
            aria-pressed={filter === id}
            onClick={() => {
              if (id !== 'blocked' && byGame.get(gameFilter)?.public_block_reason) setGameFilter('all');
              setFilter(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {filter === 'blocked' && <p className="review-block-note">
        앱과 기본 검수 목록에서 제외된 소식입니다. 원문과 제외 사유를 확인하세요. 발행된 글은 먼저 회수해야 수정할 수 있습니다.
      </p>}
      <div className="review-tools">
        <input type="search" aria-label="소식 검색" placeholder="제목, 게임, 원문 내용 또는 URL 검색"
          value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="게임 필터" className="chip-select" value={gameFilter} onChange={e => setGameFilter(e.target.value)}>
          <option value="all">모든 게임</option>
          {(filter === 'blocked' ? games : availableGames).map(g =>
            <option key={g.id} value={g.id}>{g.name}{g.public_block_reason ? ' (공개 제외)' : ''}</option>)}
        </select>
        <select aria-label="종류 필터" className="chip-select" value={kindFilter} onChange={e => setKindFilter(e.target.value)}>
          <option value="all">모든 종류</option>
          {Object.entries(KIND_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button className="btn ghost sm" type="button" onClick={clearFilters}>초기화</button>
      </div>
      <div className="review-results muted">
        <span role="status">{loaded ? `검색 결과 ${visible.length}건 · ${filter === 'blocked' ? '공개 제외' : '전체'} ${total}건` : '목록을 불러오는 중…'}</span>
        {busy ? <span>{busy}</span> : dirty && !editingReason ? <span>변경 내용을 저장한 뒤 검수 또는 발행할 수 있습니다.</span> : null}
      </div>

      <div className={`split review-split${editor ? ' has-editor' : ''}`}>
        <div className="card list-card">
          <table>
            <thead>
              <tr>
                <th className="review-status-col">상태</th>
                <th>소식</th>
                <th className="actions-col" />
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={3} className="muted">
                    {!loaded ? (loadError ? '목록을 불러오지 못했습니다.' : '불러오는 중…')
                      : contents.length ? '조건에 맞는 소식이 없습니다. 검색어나 필터를 바꿔 보세요.' : '소식이 없습니다. 첫 소식을 작성하세요.'}
                  </td>
                </tr>
              ) : null}
              {visible.map((item) => (
                <tr key={item.id} className={editing?.id === item.id ? 'selected' : ''}>
                  <td>
                    <span className={`badge ${filter === 'blocked' ? 'failed' : item.status ?? 'draft'}`}>
                      {filter === 'blocked' ? '공개 제외' : STATUS_LABEL[item.status ?? 'draft'] ?? item.status}
                    </span>
                    {filter === 'blocked' && <div className="muted">저장 상태 · {STATUS_LABEL[item.status ?? 'draft'] ?? item.status}</div>}
                    {item.summary_status && item.summary_status !== 'none' ? (
                      <div style={{ marginTop: 4 }}>
                        <span className={`badge summary-${item.summary_status}`}>
                          {SUMMARY_LABEL[item.summary_status]}
                        </span>
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <div className="cell-title">
                      <button type="button" className="review-title" disabled={!!busy}
                        onClick={() => selectEditor({ mode: 'edit', item })}>{item.title}</button>
                      {item.source_id || item.idempotency_key ? (
                        <span className="badge api">자동 수집</span>
                      ) : null}
                      {filter !== 'blocked' && item.scheduled_publish_at && item.status !== 'published' ? (
                        <span className="badge reviewed">예약 {date(item.scheduled_publish_at)}</span>
                      ) : null}
                      {attentionLabels(item).map(label => <span key={String(label)} className="badge failed">{label}</span>)}
                    </div>
                    <div className="muted">
                      {item.game_name} · {KIND_LABEL[item.kind] ?? item.kind}
                      {item.origin_published_at ? ` · 원문 ${date(item.origin_published_at)}` : ''}
                      {item.published_at ? ` · 발행 ${date(item.published_at)}` : ''}
                    </div>
                    {filter === 'blocked' && <div className="review-reason">{exclusion(item, byGame.get(item.game_id))}</div>}
                    {timingWarning(item) && <div className="review-reason">{timingWarning(item)}</div>}
                    {item.needs_review_reason && <div className="review-reason">{item.needs_review_reason}</div>}
                    {item.summary_points.length > 0 ? (
                      <div className="muted summary-preview">{item.summary_points[0]}</div>
                    ) : null}
                    {officialLink(item.official_url) ? (
                      <a href={officialLink(item.official_url)} target="_blank" rel="noreferrer" className="source-link">
                        원문 확인
                      </a>
                    ) : null}
                  </td>
                  <td className="row-actions">
                    {item.status === 'draft' && filter !== 'blocked' ? (
                      <button className="btn ghost sm" type="button" disabled={!canMutate} onClick={() => void setStatus(item, 'reviewed')}>
                        검수 완료
                      </button>
                    ) : null}
                    {item.status === 'reviewed' ? (
                      <>
                        {filter !== 'blocked' && <button className="btn sm" type="button" disabled={!canMutate} onClick={() => void setStatus(item, 'published')}>
                          발행
                        </button>}
                        <button className="btn ghost sm" type="button" disabled={!canMutate} onClick={() => void setStatus(item, 'draft')}>
                          반려
                        </button>
                      </>
                    ) : null}
                    {item.status === 'published' ? (
                      <button className="btn ghost sm" type="button" disabled={!canMutate} onClick={() => void setStatus(item, 'reviewed')}>
                        발행 회수
                      </button>
                    ) : null}
                    <button
                      className="btn ghost sm"
                      type="button"
                      disabled={!!busy}
                      onClick={() => selectEditor({ mode: 'edit', item })}
                    >
                      {filter === 'blocked' && item.status === 'published' ? '원문 보기' : '수정'}
                    </button>
                    <button className="btn danger sm" type="button" disabled={!canMutate} onClick={() => void onDelete(item)}>
                      삭제
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {editor && (
          <div className="review-pane" ref={panel} tabIndex={-1} role="region" aria-label="소식 편집" aria-busy={!!busy}>
            {quickAdd ? (
              <form className="card editor quick-add" onSubmit={onQuickAdd} onChange={() => setDirty(true)}>
                <fieldset className="review-fields" disabled={!!busy}>
                  <div className="editor-head">
                    <strong>URL로 빠른 등록</strong>
                    <button className="btn ghost sm" type="button" onClick={() => selectEditor(null)}>닫기</button>
                  </div>
                  {feedback}
                  <p className="muted">공지 URL을 붙여넣으면 제목·본문을 가져와 AI 요약까지 채운 초안을 만듭니다.</p>
                  <label>
                    공지 URL
                    <input name="url" type="url" required placeholder="https://example.com/news/123" />
                  </label>
                  <div className="row">
                    <label style={{ flex: 1 }}>
                      게임
                      <select name="game_id" required defaultValue={defaultGame}>
                        <option value="" disabled>선택</option>
                        {availableGames.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                      </select>
                    </label>
                    <label style={{ width: 140 }}>
                      종류
                      <select name="kind" defaultValue="update">
                        <option value="update">업데이트</option>
                        <option value="event">이벤트</option>
                        <option value="popup">팝업</option>
                        <option value="goods">굿즈</option>
                      </select>
                    </label>
                  </div>
                  <button className="btn" type="submit" disabled={!!busy || uncertain}>
                    {busy ? '가져오는 중…' : '초안 만들기'}
                  </button>
                </fieldset>
              </form>
            ) : (
              <>
                <form key={formKey} className="card editor" onSubmit={onSubmit} onChange={() => setDirty(true)}
                  onChangeCapture={e => {
                    const input = e.target;
                    if (input instanceof HTMLInputElement && input.name === 'image_url' && privateLink(input.value)) {
                      // Stop the image preview from requesting a signed URL before validation.
                      e.stopPropagation();
                      setDirty(true);
                      setError(privateWarning);
                    }
                  }}>
                  <fieldset disabled={!!busy} className="review-fields">
                    <div className="editor-head">
                      <strong>{mustRecall ? '소식 확인' : editing ? '소식 수정' : '새 소식 (초안)'}</strong>
                      <button
                        className="btn ghost sm"
                        type="button"
                        onClick={() => selectEditor(null)}
                      >
                        닫기
                      </button>
                    </div>
                    {feedback}
                    {editing && editingReason && <div className="review-block-note">
                      <strong>공개 제외</strong>
                      <div>{editingReason}</div>
                      {mustRecall ? <>
                        <div>지금 수정하면 앱에 다시 노출될 수 있습니다. 발행을 회수하고 예약을 해제한 뒤 수정하세요.</div>
                        <button className="btn ghost sm" type="button" disabled={!canMutate || !!changed}
                          onClick={() => void setStatus(editing, 'reviewed')}>발행 회수</button>
                      </> : <div>게임과 공식 원문을 확인해 수정하세요. 저장 시 기존 발행 예약이 해제됩니다.</div>}
                    </div>}
                    {editing && hasPrivateLink(editing) && <p className="review-reason">
                      인증 정보가 포함된 기존 URL은 숨겼습니다. 저장 전에 공개 주소로 교체하세요.
                    </p>}
                    {draft && <p className="review-info">PC에서 가져온 초안입니다. 게임과 원문을 확인한 뒤 직접 저장하세요.</p>}
                    {editing && (
                      <div className="review-meta">
                        <span className={`badge ${editingReason ? 'draft' : editing.status ?? 'draft'}`}>{STATUS_LABEL[editing.status ?? 'draft']}</span>
                        {dirty && <span className="muted">저장 전 변경 있음</span>}
                        {editing.needs_review_reason && <p className="review-reason">{editing.needs_review_reason}</p>}
                      </div>
                    )}
                    {changed && <div role="alert" className="review-reason">
                      {currentRow ? '서버의 소식이 변경됐습니다. 입력한 내용을 별도로 보관한 뒤 최신본을 확인하세요.' : '삭제된 소식입니다. 저장할 수 없습니다.'}
                      {currentRow && <button type="button" className="btn ghost sm" onClick={() => {
                        if (canLeave()) openEditor({ mode: 'edit', item: currentRow });
                      }}>최신본 열기</button>}
                    </div>}
                    <fieldset className="review-fields" disabled={mustRecall}>
                      <div className="row">
                        <label style={{ flex: 1 }}>
                          게임
                          <select name="game_id" required defaultValue={editing?.game_id ?? draft?.gameId ?? defaultGame}>
                            <option value="" disabled>
                              선택
                            </option>
                            {editing && !byGame.has(editing.game_id) &&
                              <option value={editing.game_id}>{editing.game_name} (기존 게임)</option>}
                            {games.filter(g => !g.public_block_reason || g.id === editing?.game_id).map(g =>
                              <option key={g.id} value={g.id}>{g.name}{g.public_block_reason ? ' (공개 제외)' : ''}</option>)}
                          </select>
                        </label>
                        <label style={{ width: 140 }}>
                          종류
                          <select name="kind" defaultValue={editing?.kind ?? 'update'}>
                            <option value="update">업데이트</option>
                            <option value="event">이벤트</option>
                            <option value="popup">팝업</option>
                            <option value="goods">굿즈</option>
                          </select>
                        </label>
                      </div>
                      <label>
                        제목
                        <input name="title" required maxLength={240} defaultValue={editing?.title ?? draft?.title ?? ''} />
                      </label>
                      <label>
                        공식 URL
                        <input name="official_url" type="url" maxLength={500}
                          value={sourceLink} onChange={e => setSourceLink(e.target.value)} placeholder="https://" />
                      </label>
                      {(editing || draft || sourceLink) && (
                        <section className="review-original" aria-label="원문 대조">
                          <div className="editor-head">
                            <strong>원문 대조</strong>
                            {officialLink(sourceLink) && (
                              <a href={officialLink(sourceLink)} target="_blank" rel="noopener noreferrer">원문 열기 ↗</a>
                            )}
                          </div>
                          {editing?.origin_published_at && <div className="muted">원문 게시 {date(editing.origin_published_at)}</div>}
                          {editing?.link_broken && <div className="review-reason">원문 링크 오류가 감지됐습니다.</div>}
                          <p className="raw-text" tabIndex={editing?.raw_text_excerpt ? 0 : undefined}>
                            {editing && editing.official_url !== sourceLink
                              ? '공식 URL을 변경했습니다. 새 링크에서 원문을 확인하세요.'
                              : editing?.raw_text_excerpt || '저장된 발췌문이 없습니다. 공식 원문에서 내용을 확인하세요.'}
                          </p>
                        </section>
                      )}
                      <label>
                        요약 (한 줄에 하나씩 최대 8개)
                        <textarea name="summary" rows={5} defaultValue={(editing?.summary_points ?? draft?.points ?? []).join('\n')} />
                      </label>
                      {editing && !editingReason && timingWarning(editing) && <div className="review-reason">{timingWarning(editing)}</div>}
                      {editing?.status === 'published' && !editingReason && <span className="muted">AI로 다시 요약하려면 먼저 발행을 회수하세요.</span>}
                      {editing && editing.status !== 'published' && !editingReason && (
                        <button className="btn ghost sm" type="button" disabled={!canMutate || !!changed}
                          onClick={() => void resummarize(editing)}>
                          {busy === '요약 중…' ? busy : 'AI 요약 다시 만들기'}
                        </button>
                      )}
                      <label>
                        이미지 (URL 또는 파일 업로드)
                        <ImageUploadInput
                          name="image_url"
                          defaultValue={privateLink(editing?.image_url) ? '' : editing?.image_url}
                          onError={setError}
                        />
                      </label>
                      <label>
                        이미지 출처·허가 근거 URL
                        <input
                          name="image_source_url"
                          type="url"
                          defaultValue={privateLink(editing?.image_source_url) ? '' : editing?.image_source_url ?? ''}
                          placeholder="공식 뉴스·미디어킷·라이선스 페이지"
                        />
                      </label>
                      <label>
                        이미지 사용 권한
                        <select name="image_rights_status" defaultValue={editing?.image_rights_status ?? 'unverified'}>
                          {Object.entries(IMAGE_RIGHTS_LABEL).map(([value, label]) => (
                            <option key={value} value={value}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <p className="muted">
                        미확인 이미지는 발행해도 앱에서 숨기고, 게임 관리에서 지정한 자체 제작 테마 이미지로 대체합니다.
                      </p>
                      <div className="row">
                        <label style={{ flex: 1 }}>
                          시작
                          <input name="starts_at" type="datetime-local" defaultValue={toLocalInput(editing?.starts_at)} />
                        </label>
                        <label style={{ flex: 1 }}>
                          종료
                          <input name="ends_at" type="datetime-local" defaultValue={toLocalInput(editing?.ends_at)} />
                        </label>
                      </div>
                      <label>
                        장소 (팝업·오프라인)
                        <input name="place" defaultValue={editing?.place ?? ''} />
                      </label>
                      <label>
                        예약 URL
                        <input name="reservation_url" defaultValue={privateLink(editing?.reservation_url) ? '' : editing?.reservation_url ?? ''} placeholder="https://" />
                      </label>
                      {editing && !editingReason ? (
                        <label>
                          예약 발행 시각 (검수 완료 상태에서 시각 도달 시 자동 발행)
                          <input
                            name="scheduled_publish_at"
                            type="datetime-local"
                            defaultValue={toLocalInput(editing?.scheduled_publish_at)}
                          />
                        </label>
                      ) : null}
                    </fieldset>
                    {!mustRecall && <div className="review-submit">
                      <button className="btn" type="submit" disabled={!!busy || !!changed || uncertain}>
                        {busy || (editing ? '수정 저장' : '초안 저장')}
                      </button>
                      {editing && <span className="muted">{editingReason ? '저장 후 공개 제외 사유가 남아 있는지 확인하세요.' : '검수와 발행은 목록에서 진행하세요.'}</span>}
                    </div>}
                  </fieldset>
                </form>

                {editing ? (
                  <div className="card timeline-card">
                    <strong>진행 단계</strong>
                    <ol className="timeline">
                      <li className="done">
                        <span>감지·수집</span>
                        <span className="muted">
                          {date(editing.created_at) ?? '—'}
                          {editing.origin_published_at ? ` (원문 게시 ${date(editing.origin_published_at)})` : ''}
                        </span>
                      </li>
                      <li className={editing.summary_status === 'done' ? 'done' : editing.summary_status === 'failed' ? 'failed' : ''}>
                        <span>AI 요약 카드</span>
                        <span className="muted">
                          {editing.summary_status === 'done'
                            ? date(editing.summarized_at)
                            : editing.summary_status === 'failed'
                              ? '실패 — 수동 요약 또는 재실행'
                              : editing.summary_status === 'pending'
                                ? '대기 중'
                                : '규칙 기반 요약 사용'}
                        </span>
                      </li>
                      <li className={!editingReason && editing.status === 'published' ? 'done' : ''}>
                        <span>발행·푸시</span>
                        <span className="muted">
                          {editingReason ? '공개 제외' : editing.status === 'published' ? date(editing.published_at) : '대기'}
                        </span>
                      </li>
                    </ol>
                  </div>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
