import { useCallback, useEffect, useSyncExternalStore } from 'react';

import { catalogRepository } from '@/src/data/catalog';
import { loadCatalogSnapshot, saveCatalogSnapshot } from '@/src/data/catalogCache';
import type {
  ContentItem,
  Game,
  RankingRow,
  ServiceAnnouncement,
} from '@/src/domain/models';
import { useApp } from '@/src/state/AppProvider';

import { createCatalogStore, selectionKey, visibleCatalog } from './catalogStore';

type CatalogState = {
  loading: boolean;
  refreshing: boolean;
  /** true면 네트워크 실패로 캐시(또는 빈 데이터)를 보여주는 중 */
  offline: boolean;
  /** 마지막으로 데이터를 성공적으로 받은 시각 (캐시 폴백 시 캐시 저장 시각) */
  lastUpdatedAt: number | null;
  games: Game[];
  content: ContentItem[];
  mine: ContentItem[];
  rankings: RankingRow[];
  announcements: ServiceAnnouncement[];
  refresh: () => Promise<void>;
};

// Scope caches to one AppProvider instance. Nothing is shared across providers.
const stores = new WeakMap<() => Promise<void>, ReturnType<typeof createCatalogStore>>();

function storeFor(owner: () => Promise<void>) {
  let store = stores.get(owner);
  if (!store) {
    store = createCatalogStore(catalogRepository, {
      load: loadCatalogSnapshot,
      save: saveCatalogSnapshot,
    });
    stores.set(owner, store);
  }
  return store;
}

export function useCatalog(): CatalogState {
  const { preferences, resetLocalData } = useApp();
  const store = storeFor(resetLocalData);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const key = selectionKey(preferences.gameIds);
  const onboarded = preferences.onboardingCompleted;
  useEffect(() => {
    void store.load(key, onboarded);
  }, [store, key, onboarded]);
  const refresh = useCallback(() => store.load(key, onboarded, true), [store, key, onboarded]);
  const { loading, refreshing, offline, lastUpdatedAt, games, content, mine, rankings, announcements } =
    visibleCatalog(state, key, onboarded);
  return { loading, refreshing, offline, lastUpdatedAt, games, content, mine, rankings, announcements, refresh };
}
