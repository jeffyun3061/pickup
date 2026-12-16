import type { CatalogSnapshot } from '@/src/data/catalogCache';
import type { CatalogRepository } from '@/src/data/types';
import type { ContentItem } from '@/src/domain/models';

type PublicData = Omit<CatalogSnapshot, 'savedAt'>;
type StoreState = PublicData & {
  selection: string;
  onboarded: boolean;
  mine: ContentItem[];
  loading: boolean;
  refreshing: boolean;
  offline: boolean;
  lastUpdatedAt: number | null;
};
type Storage = {
  load: () => Promise<CatalogSnapshot | null>;
  save: (data: PublicData) => Promise<void>;
};

const FRESH_MS = 30_000;
const RETRY_MS = 3_000;
const initial: StoreState = {
  selection: '', onboarded: false, games: [], content: [], rankings: [], announcements: [],
  mine: [], loading: true, refreshing: false, offline: false, lastUpdatedAt: null,
};

export function selectionKey(ids: string[]) {
  return JSON.stringify([...new Set(ids)].sort());
}

function selected(rows: ContentItem[], ids: string[]) {
  return rows.filter(item => ids.includes(item.gameId));
}

// Do not expose a previous selection, even for the render before the effect runs.
export function visibleCatalog(state: StoreState, key: string, onboarded: boolean) {
  if (state.onboarded !== onboarded) return initial;
  if (state.selection === key) return state;
  return { ...state, mine: selected(state.content, JSON.parse(key)) };
}

export function createCatalogStore(repo: CatalogRepository, storage: Storage, now = Date.now) {
  let state = initial;
  let latest: CatalogSnapshot | null = null;
  let freshUntil = 0;
  let active: { manual: boolean; promise: Promise<void> } | undefined;
  let shared: Promise<{ snapshot: CatalogSnapshot; offline: boolean }> | undefined;
  const listeners = new Set<() => void>();
  function publish(next: StoreState) {
    state = next;
    listeners.forEach(notify => notify());
  }

  async function readPublic(onboarded: boolean, previous: CatalogSnapshot | null) {
    const [games, content, rankings, announcements] = await Promise.allSettled([
      repo.listGames(), repo.listContent('all', []), repo.listRankings(), repo.listAnnouncements(),
    ]);
    const offline = [games, content, rankings, announcements].some(r => r.status === 'rejected');
    const fallback = offline && onboarded
      ? previous ?? await storage.load().catch(() => null)
      : previous;
    return {
      offline,
      snapshot: {
        games: games.status === 'fulfilled' ? games.value : fallback?.games ?? [],
        content: content.status === 'fulfilled' ? content.value : fallback?.content ?? [],
        rankings: rankings.status === 'fulfilled' ? rankings.value : fallback?.rankings ?? [],
        announcements: announcements.status === 'fulfilled' ? announcements.value : fallback?.announcements ?? [],
        savedAt: offline ? fallback?.savedAt ?? 0 : now(),
      },
    };
  }

  function reset() {
    active = undefined;
    shared = undefined;
    latest = null;
    freshUntil = 0;
    publish(initial);
  }

  function load(key: string, onboarded: boolean, manual = false): Promise<void> {
    const same = state.onboarded === onboarded && state.selection === key;
    if (manual && !same) return Promise.resolve(); // stale gesture after a preference change
    if (same && active && (!manual || active.manual)) return active.promise;
    if (same && !manual && now() < freshUntil) return Promise.resolve();
    if (state.onboarded !== onboarded) reset();
    const ids: string[] = JSON.parse(key);
    const previous = visibleCatalog(state, key, onboarded);
    const cached = latest && now() - latest.savedAt < FRESH_MS ? latest : null;
    if (manual) shared = undefined;
    const request = shared ?? (!manual && cached
      ? Promise.resolve({ snapshot: cached, offline: false })
      : readPublic(onboarded, latest));
    shared = request;
    const mine = ids.length ? repo.listContent('mine', ids) : Promise.resolve<ContentItem[]>([]);
    const job = { manual, promise: Promise.resolve() };
    active = job;
    job.promise = Promise.allSettled([request, mine]).then(([result, mineResult]) => {
      if (active !== job) return;
      active = undefined;
      if (shared === request) shared = undefined;
      const failed = result.status === 'rejected' || result.value.offline;
      const snapshot = result.status === 'fulfilled' ? result.value.snapshot : latest;
      if (!failed && snapshot && snapshot !== latest) {
        latest = snapshot;
        if (onboarded) {
          const { games, content, rankings, announcements } = snapshot;
          void storage.save({ games, content, rankings, announcements }).catch(() => undefined);
        }
      }
      const offline = failed || mineResult.status === 'rejected';
      freshUntil = offline ? now() + RETRY_MS : (snapshot?.savedAt ?? 0) + FRESH_MS;
      const data = snapshot ?? previous;
      publish({
        selection: key, onboarded, games: data.games, content: data.content, rankings: data.rankings,
        announcements: data.announcements, loading: false, refreshing: false, offline,
        lastUpdatedAt: snapshot?.savedAt || null,
        mine: selected(mineResult.status === 'fulfilled' ? mineResult.value : data.content, ids),
      });
    });
    publish({ ...previous, selection: key, onboarded, refreshing: manual });
    return job.promise;
  }

  return {
    load, reset,
    getSnapshot: () => state,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
  };
}
