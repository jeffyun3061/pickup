import { describe, expect, it, vi } from 'vitest';

import type { CatalogSnapshot } from '@/src/data/catalogCache';
import type { ContentItem, Game } from '@/src/domain/models';

import { createCatalogStore, selectionKey, visibleCatalog } from './catalogStore';

const item = (gameId: string) => ({ id: gameId, gameId } as ContentItem);
const a = selectionKey(['a']);
const b = selectionKey(['b']);
const empty = selectionKey([]);

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  let time = 100_000;
  const repo = {
    listGames: vi.fn(async (): Promise<Game[]> => [{ id: 'a' } as Game]),
    listContent: vi.fn(async (scope: 'mine' | 'all', ids: string[]) =>
      scope === 'all' ? [item('a'), item('b')] : ids.map(item)),
    listRankings: vi.fn(async () => []),
    listAnnouncements: vi.fn(async () => []),
  };
  const storage = {
    load: vi.fn(async (): Promise<CatalogSnapshot | null> => null),
    save: vi.fn(async (_snapshot: Omit<CatalogSnapshot, 'savedAt'>) => {}),
  };
  const store = createCatalogStore(repo, storage, () => time);
  return { repo, storage, store, advance: (ms: number) => { time += ms; } };
}

describe('앱 세션 카탈로그', () => {
  it('동시 화면·탭 재진입·선택 순서 변경은 같은 작업과 메모리를 사용한다', async () => {
    const { repo, storage, store, advance } = setup();
    const key = selectionKey(['b', 'a']);
    const first = store.load(key, true);
    expect(store.load(selectionKey(['a', 'b', 'b']), true)).toBe(first);
    await first;
    const hit = store.getSnapshot();
    await store.load(key, true);
    expect(store.getSnapshot()).toBe(hit);
    expect(hit.loading).toBe(false);
    expect(repo.listContent).toHaveBeenCalledTimes(2);
    expect(storage.save).toHaveBeenCalledTimes(1);
    expect(Object.keys(storage.save.mock.calls[0]![0]).sort())
      .toEqual(['announcements', 'content', 'games', 'rankings']);
    advance(30_001);
    const expired = store.load(key, true);
    expect(store.getSnapshot().loading).toBe(false);
    await expired;
    expect(repo.listGames).toHaveBeenCalledTimes(2);
  });

  it('빈 마이픽은 생략하고 선택 변경 시 해당 목록만 새로 요청한다', async () => {
    const { store, repo } = setup();
    await store.load(empty, true);
    expect(repo.listContent.mock.calls).toEqual([['all', []]]);
    await store.load(a, true);
    expect(visibleCatalog(store.getSnapshot(), b, true).mine).toEqual([item('b')]);
    await store.load(b, true);
    await store.load(empty, true);
    expect(repo.listGames).toHaveBeenCalledTimes(1);
    expect(repo.listContent.mock.calls).toEqual([['all', []], ['mine', ['a']], ['mine', ['b']]]);
    expect(store.getSnapshot().mine).toEqual([]);
  });

  it('이전 선택이 늦게 완료돼도 현재 선택을 덮지 않고 필터 밖 게임을 숨긴다', async () => {
    const { store, repo } = setup();
    const old = pending<ContentItem[]>();
    repo.listContent.mockImplementation(async (scope, ids) =>
      scope === 'mine' && ids[0] === 'a' ? old.promise : [item('a'), item('b')]);
    const first = store.load(a, true);
    await store.load(b, true);
    old.resolve([item('a')]);
    await first;
    expect(store.getSnapshot().mine).toEqual([item('b')]);
    expect(repo.listGames).toHaveBeenCalledTimes(1);
    await store.load(a, true, true);
    expect(store.getSnapshot().selection).toBe(b);
  });

  it('수동 새로고침은 이전 요청보다 우선하고 연속 제스처는 한 번만 처리한다', async () => {
    const { store, repo, storage } = setup();
    const slow = pending<Game[]>();
    repo.listGames.mockReturnValueOnce(slow.promise);
    const old = store.load(a, true);
    const fresh = store.load(a, true, true);
    expect(store.load(a, true, true)).toBe(fresh);
    await fresh;
    slow.resolve([{ id: 'stale' } as Game]);
    await old;
    expect(store.getSnapshot().games).toEqual([{ id: 'a' }]);
    expect(storage.save).toHaveBeenCalledTimes(1);
    await store.load(a, true, true);
    expect(repo.listGames).toHaveBeenCalledTimes(3);
  });

  it('초기화 후 늦은 응답을 저장하지 않고 이전 마이픽과 디스크를 읽지 않는다', async () => {
    const { store, repo, storage } = setup();
    const old = pending<Game[]>();
    repo.listGames.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error());
    const first = store.load(a, true);
    expect(visibleCatalog(store.getSnapshot(), empty, false).mine).toEqual([]);
    await store.load(empty, false);
    old.resolve([{ id: 'old' } as Game]);
    await first;
    expect(store.getSnapshot().games).toEqual([]);
    expect(store.getSnapshot().mine).toEqual([]);
    expect(storage.save).not.toHaveBeenCalled();
    expect(storage.load).not.toHaveBeenCalled();
  });

  it('일부 실패 시 성공 데이터와 공개 백업을 조합하고 실패 결과는 저장하지 않는다', async () => {
    const { store, repo, storage } = setup();
    storage.load.mockResolvedValue({
      games: [{ id: 'cached' } as Game], content: [], rankings: [], announcements: [], savedAt: 42,
    });
    repo.listGames.mockRejectedValueOnce(new Error());
    repo.listContent.mockResolvedValueOnce([item('b'), item('a')]).mockRejectedValueOnce(new Error());
    await store.load(a, true);
    expect(store.getSnapshot()).toMatchObject({
      loading: false, offline: true, lastUpdatedAt: 42, games: [{ id: 'cached' }], mine: [item('a')],
    });
    expect(storage.save).not.toHaveBeenCalled();
    await store.load(a, true, true);
    expect(store.getSnapshot().offline).toBe(false);
  });
});
