import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preferences } from '@/src/domain/models';
import type { InstallationCredential } from './credentialStore';
import { ApiError, apiFetch } from './apiClient';
import { installationSignal, revokeInstallation, syncInstallationPreferences, upsertDeviceToken } from './installationApi';

const store = vi.hoisted(() => ({ value: null as InstallationCredential | null }));
vi.mock('./credentialStore', () => ({
  credentialStore: {
    load: async () => store.value,
    save: async (value: InstallationCredential) => { store.value = value; },
    clear: async () => { store.value = null; },
  },
}));
vi.mock('./apiClient', async original => ({
  ...await original<typeof import('./apiClient')>(),
  apiFetch: vi.fn(),
}));
const request = vi.mocked(apiFetch);
const device = { platform: 'android' as const, token: 'fixture' };
const prefs: Preferences = {
  onboardingCompleted: true, gameIds: ['active'],
  notifications: { selectedGameNews: true, eventEnding: false, serviceNotices: true },
};
const create = '/api/v1/installations';
const save = create + '/me/preferences';
const bind = create + '/me/device-token';
const issued = { installation_id: 'new', secret: 'fixture' };

beforeEach(async () => {
  request.mockReset().mockResolvedValue(undefined);
  await revokeInstallation();
  request.mockClear();
  store.value = { installationId: 'previous', secret: 'fixture' };
});

describe('설치 인증 복구', () => {
  it('토큰 등록 401 때에만 재발급 후 설정을 먼저 복원한다', async () => {
    request.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new ApiError('denied', 401))
      .mockResolvedValueOnce(issued);
    await upsertDeviceToken(device, prefs, installationSignal());
    expect(request.mock.calls.map(([url]) => url)).toEqual([save, bind, create, save, bind]);
    expect(request.mock.calls[3][1]?.headers).toMatchObject({ 'X-Installation-Id': 'new' });
    expect(JSON.parse(String(request.mock.calls[3][1]?.body)).game_ids).toEqual(prefs.gameIds);
  });

  it('인증 거부가 반복되면 한 번만 복구한다', async () => {
    request.mockRejectedValueOnce(new ApiError('denied', 401)).mockResolvedValueOnce(issued)
      .mockRejectedValueOnce(new ApiError('denied', 401));
    await expect(syncInstallationPreferences(prefs)).rejects.toMatchObject({ status: 401 });
    expect(request.mock.calls.map(([url]) => url)).toEqual([save, create, save]);
  });

  it.each([0, 403, 422, 429, 503])('%i 오류에는 인증을 바꾸지 않고 재시도를 허용한다', async status => {
    request.mockRejectedValueOnce(new ApiError('unavailable', status));
    await expect(syncInstallationPreferences(prefs)).rejects.toMatchObject({ status });
    await syncInstallationPreferences(prefs);
    expect(request.mock.calls.map(([url]) => url)).toEqual([save, save]);
    expect(store.value?.installationId).toBe('previous');
  });

  it('최신 설정을 한 번 저장하고 병렬 요청의 설치 발급을 합친다', async () => {
    store.value = null;
    request.mockResolvedValueOnce(issued);
    await Promise.all([
      syncInstallationPreferences(prefs),
      syncInstallationPreferences({ ...prefs, gameIds: ['new'] }),
      upsertDeviceToken(device, prefs, installationSignal()),
    ]);
    expect(request.mock.calls.map(([url]) => url)).toEqual([create, save, bind]);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).game_ids).toEqual(['new']);
  });

  it('초기화 전에 시작된 권한 요청으로 재등록하지 않는다', async () => {
    const signal = installationSignal();
    await revokeInstallation();
    await expect(upsertDeviceToken(device, prefs, signal)).rejects.toThrow('INSTALLATION_RESET');
    expect(request.mock.calls.map(([url]) => url)).toEqual([create + '/me']);
    expect(store.value).toBeNull();
  });
});
