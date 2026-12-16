import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Preferences } from '@/src/domain/models';
import { ApiError } from './apiClient';
import { bootstrapInstallationChannel, requestPushAccess, setupNotificationNavigation } from './pushBootstrap';

const mocks = vi.hoisted(() => ({
  permission: vi.fn(), request: vi.fn(), channel: vi.fn(), token: vi.fn(),
  save: vi.fn(), sync: vi.fn(), lifetime: new AbortController(),
  listen: vi.fn(), last: vi.fn(), clear: vi.fn(), push: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-constants', () => ({ default: { easConfig: { projectId: 'test' } } }));
vi.mock('expo-router', () => ({ router: { push: mocks.push } }));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4, NONE: 0 },
  setNotificationChannelAsync: vi.fn(),
  getNotificationChannelAsync: mocks.channel,
  getPermissionsAsync: mocks.permission,
  requestPermissionsAsync: mocks.request,
  getExpoPushTokenAsync: mocks.token,
  setNotificationHandler: vi.fn(),
  addNotificationResponseReceivedListener: mocks.listen,
  getLastNotificationResponse: mocks.last,
  clearLastNotificationResponse: mocks.clear,
}));
vi.mock('./installationApi', () => ({
  installationSignal: () => mocks.lifetime.signal,
  upsertDeviceToken: mocks.save,
  syncInstallationPreferences: mocks.sync,
}));

const prefs: Preferences = {
  onboardingCompleted: true, gameIds: ['active'],
  notifications: { selectedGameNews: true, eventEnding: true, serviceNotices: false },
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.lifetime = new AbortController();
  mocks.permission.mockResolvedValue({ status: 'granted' });
  mocks.channel.mockResolvedValue({ importance: 4 });
  mocks.token.mockResolvedValue({ data: 'ExpoPushToken[fixture]' });
});

describe('기기 알림 등록', () => {
  it('앱 실행 시 탭 응답이 다시 들어와도 한 번만 열고 구독을 해제한다', async () => {
    const response = { notification: { request: { identifier: 'sample', content: { data: { content_id: 'note' } } } } };
    const remove = vi.fn();
    mocks.listen.mockReturnValue({ remove });
    mocks.last.mockReturnValue(response);
    const stop = await setupNotificationNavigation();
    mocks.listen.mock.calls[0][0](response);
    expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/content/note');
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    stop();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('게임이 없는 첫 실행과 서버 동기화 실패에는 권한 요청을 생략한다', async () => {
    await bootstrapInstallationChannel({ ...prefs, gameIds: [] });
    mocks.sync.mockRejectedValueOnce(new ApiError('offline', 0));
    await bootstrapInstallationChannel(prefs, true);
    expect(mocks.sync).toHaveBeenCalledTimes(2);
    expect(mocks.permission).not.toHaveBeenCalled();
  });

  it('앱 복귀는 권한을 확인만 하고 직접 요청할 때만 대화상자를 연다', async () => {
    mocks.permission.mockResolvedValue({ status: 'denied', canAskAgain: true });
    mocks.request.mockResolvedValue({ status: 'granted' });
    await bootstrapInstallationChannel(prefs);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    await expect(requestPushAccess(prefs)).resolves.toBe('registered');
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });

  it('거부된 권한과 꺼진 Android 채널을 구분한다', async () => {
    mocks.permission.mockResolvedValueOnce({ status: 'denied', canAskAgain: false });
    await expect(requestPushAccess(prefs)).resolves.toBe('permission');
    mocks.channel.mockResolvedValueOnce({ importance: 0 });
    await expect(requestPushAccess(prefs)).resolves.toBe('channel');
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it('토큰 변경과 중복 확인이 겹쳐도 변환한 Expo 토큰만 한 번 보낸다', async () => {
    const rotated = { type: 'android' as const, data: 'native-fixture' };
    await Promise.all([requestPushAccess(prefs, false, rotated), requestPushAccess(prefs)]);
    expect(mocks.token).toHaveBeenCalledExactlyOnceWith({ projectId: 'test', devicePushToken: rotated });
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      { platform: 'android', token: 'ExpoPushToken[fixture]' }, prefs, mocks.lifetime.signal,
    );
  });

  it('기기 설정 오류와 발급 실패를 서버 오류와 구분한다', async () => {
    mocks.token.mockRejectedValueOnce(new Error('Default FirebaseApp is not initialized'));
    await expect(requestPushAccess(prefs)).resolves.toBe('setup');
    mocks.token.mockResolvedValueOnce({ data: 'not-an-expo-token' });
    await expect(requestPushAccess(prefs)).resolves.toBe('token');
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockRejectedValueOnce(new ApiError('offline', 0));
    await expect(requestPushAccess(prefs)).resolves.toBe('server');
    mocks.save.mockRejectedValueOnce(new ApiError('many', 429));
    await expect(requestPushAccess(prefs)).resolves.toBe('limited');
  });

  it('기기 주소를 무한 대기하지 않고 다음 시도를 허용한다', async () => {
    vi.useFakeTimers();
    try {
      mocks.token.mockImplementationOnce(() => new Promise(() => {}));
      const registration = requestPushAccess(prefs);
      await vi.waitFor(() => expect(mocks.token).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(15000);
      await expect(registration).resolves.toBe('token');
      await expect(requestPushAccess(prefs)).resolves.toBe('registered');
      expect(mocks.save).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
