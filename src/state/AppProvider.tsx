import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import type { DevicePushToken } from 'expo-notifications';

import { bootstrapInstallationChannel, listenForTokenChanges } from '@/src/data/pushBootstrap';
import {
  defaultPreferences,
  preferencesStore,
} from '@/src/data/preferencesStore';
import {
  revokeInstallation,
  syncInstallationPreferences,
} from '@/src/data/installationApi';
import { clearCatalogSnapshot } from '@/src/data/catalogCache';
import { normalizeGameIds, type Preferences } from '@/src/domain/models';
import { bookmarkStore, readStore } from '@/src/state/idSetStore';

type AppContextValue = {
  ready: boolean;
  preferences: Preferences;
  completeOnboarding: (gameIds: string[]) => Promise<void>;
  setGameIds: (gameIds: string[]) => Promise<void>;
  setNotifications: (notifications: Preferences['notifications']) => Promise<void>;
  resetLocalData: () => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

/**
 * 설치 단위 로컬 상태.
 * - 비민감 환경설정만 담당 → preferencesStore (AsyncStorage)
 * - 설치 secret은 credentialStore (SecureStore) — 별도 계층, 여기 섞지 않음
 */
export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [preferences, setPreferences] = useState<Preferences>(defaultPreferences);
  const current = useRef(defaultPreferences);
  const resetting = useRef(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const loaded = await preferencesStore.load();
        if (!mounted) return;
        current.current = loaded;
        setPreferences(loaded);

        // 앱 화면은 네트워크를 기다리지 않는다.
        // API 미기동·오프라인이어도 먼저 진입하고 설치/푸시 동기화는 백그라운드에서 수행한다.
        void bootstrapInstallationChannel(loaded);
      } finally {
        if (mounted) setReady(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const refresh = (device?: DevicePushToken) => {
      if (!resetting.current && current.current.onboardingCompleted) {
        void bootstrapInstallationChannel(current.current, false, device);
      }
    };
    const foreground = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    const stop = listenForTokenChanges(refresh);
    return () => { foreground.remove(); stop(); };
  }, [ready]);

  const persistAndSync = useCallback(async (next: Preferences, prompt = false) => {
    if (resetting.current) return;
    current.current = next;
    setPreferences(next);
    await preferencesStore.save(next);
    if (current.current !== next || resetting.current) return;
    if (prompt) void bootstrapInstallationChannel(next, true);
    else void syncInstallationPreferences(next).catch(() => { /* 앱 복귀 시 재시도 */ });
  }, []);

  const completeOnboarding = useCallback(async (gameIds: string[]) => {
    const next = {
      ...current.current,
      onboardingCompleted: true,
      gameIds: normalizeGameIds(gameIds),
    };
    await persistAndSync(next, true);
  }, [persistAndSync]);

  const setGameIds = useCallback(async (gameIds: string[]) => {
    const next = { ...current.current, gameIds: normalizeGameIds(gameIds) };
    await persistAndSync(next, next.gameIds.length > 0);
  }, [persistAndSync]);

  const setNotifications = useCallback(
    async (notifications: Preferences['notifications']) => {
      await persistAndSync({ ...current.current, notifications });
    },
    [persistAndSync],
  );

  const resetLocalData = useCallback(async () => {
    // 네트워크가 끊겨도 revokeInstallation 내부 1.5초 타임아웃 뒤에는
    // 로컬 데이터를 항상 삭제한다. 해지 함수가 credential도 정리한다.
    if (resetting.current) return;
    resetting.current = true;
    try {
      await revokeInstallation().catch(() => undefined);
      current.current = defaultPreferences;
      setPreferences(defaultPreferences);
      await preferencesStore.clear();
      bookmarkStore.clear();
      readStore.clear();
      await clearCatalogSnapshot();
    } finally {
      resetting.current = false;
    }
  }, []);

  const value = useMemo(
    () => ({
      ready,
      preferences,
      completeOnboarding,
      setGameIds,
      setNotifications,
      resetLocalData,
    }),
    [ready, preferences, completeOnboarding, setGameIds, setNotifications, resetLocalData],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
