import { ApiError, apiFetch } from '@/src/data/apiClient';
import {
  credentialStore,
  type InstallationCredential,
} from '@/src/data/credentialStore';
import type { Preferences } from '@/src/domain/models';

type InstallationCreateResponse = {
  installation_id: string;
  secret: string;
};

function authHeaders(credential: InstallationCredential): Record<string, string> {
  return {
    'X-Installation-Id': credential.installationId,
    'X-Installation-Secret': credential.secret,
  };
}

// One writer per installation. A reset invalidates jobs still waiting for OS permission or Expo.
let writes: Promise<void> = Promise.resolve();
let lifetime = new AbortController();
let latest: Preferences | undefined;
let synced: Preferences | undefined;
export const installationSignal = () => lifetime.signal;

function enqueue(job: () => Promise<void>) {
  const result = writes.then(job);
  writes = result.catch(() => {});
  return result;
}

async function register(signal: AbortSignal): Promise<InstallationCredential> {
  const created = await apiFetch<InstallationCreateResponse>('/api/v1/installations', {
    method: 'POST', signal,
  });
  const credential: InstallationCredential = {
    installationId: created.installation_id,
    secret: created.secret,
  };
  if (signal.aborted) throw new Error('INSTALLATION_RESET');
  await credentialStore.save(credential);
  synced = undefined;
  return credential;
}

type DeviceToken = {
  platform: 'android' | 'ios' | 'web';
  token: string;
};

function synchronize(signal: AbortSignal, device?: DeviceToken) {
  return enqueue(async () => {
    if (signal.aborted || !latest) throw new Error('INSTALLATION_RESET');
    let credential = (await credentialStore.load()) ?? await register(signal);
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted || !latest) throw new Error('INSTALLATION_RESET');
      const preferences = latest;
      const init = { method: 'PUT', headers: authHeaders(credential), signal };
      try {
        if (preferences !== synced) {
          await apiFetch('/api/v1/installations/me/preferences', {
            ...init,
            body: JSON.stringify({
              game_ids: preferences.gameIds,
              notifications: {
                selected_game_news: preferences.notifications.selectedGameNews,
                event_ending: preferences.notifications.eventEnding,
                service_notices: preferences.notifications.serviceNotices,
              },
            }),
          });
          if (signal.aborted) throw new Error('INSTALLATION_RESET');
          synced = preferences;
        }
        if (device) {
          await apiFetch('/api/v1/installations/me/device-token', {
            ...init, body: JSON.stringify(device),
          });
        }
        return;
      } catch (error) {
        // A restored backend may no longer know this installation. Never rotate on
        // transport failures, throttling or server errors. Retry exactly once.
        if (signal.aborted || attempt || !(error instanceof ApiError) || error.status !== 401) throw error;
        credential = await register(signal);
      }
    }
  });
}

export function syncInstallationPreferences(preferences: Preferences) {
  latest = preferences;
  return synchronize(installationSignal());
}

export function upsertDeviceToken(params: DeviceToken, preferences: Preferences, signal: AbortSignal) {
  if (!signal.aborted) latest ??= preferences;
  return synchronize(signal, params);
}

/** 앱 데이터 초기화 시 서버의 푸시 토큰·관심 게임도 함께 해지한다. */
export function revokeInstallation() {
  lifetime.abort();
  lifetime = new AbortController();
  latest = synced = undefined;
  return enqueue(revoke);
}

async function revoke(): Promise<void> {
  const credential = await credentialStore.load();
  if (!credential) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);
  try {
    await apiFetch<void>('/api/v1/installations/me', {
      method: 'DELETE',
      headers: authHeaders(credential),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
    await credentialStore.clear();
  }
}
