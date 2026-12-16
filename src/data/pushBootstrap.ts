import Constants from 'expo-constants';
import type { DevicePushToken, NotificationResponse } from 'expo-notifications';
import { router, type Href } from 'expo-router';
import { Linking, Platform } from 'react-native';

import {
  installationSignal,
  syncInstallationPreferences,
  upsertDeviceToken,
} from '@/src/data/installationApi';
import { ApiError } from '@/src/data/apiClient';
import type { Preferences } from '@/src/domain/models';

export const ANDROID_PUSH_CHANNEL_ID = 'game-news';

/**
 * 설치 credential + preference 동기 + (가능 시) device token 등록.
 * Expo 프로젝트 연결/네이티브 빌드가 없으면 토큰 단계는 건너뛰고 서버 계약만 유지한다.
 */
export async function bootstrapInstallationChannel(
  preferences: Preferences, prompt = false, device?: DevicePushToken,
): Promise<void> {
  const signal = installationSignal();
  try {
    await syncInstallationPreferences(preferences);
  } catch {
    // API 미기동·오프라인 시 앱 사용은 계속 (preview 모드 포함)
    return;
  }

  // 첫 실행에서 바로 권한을 묻지 않는다. 사용자가 관심 게임을 고른 뒤
  // 알림의 가치를 이해한 시점에만 네이티브 권한 대화상자를 연다.
  if (!signal.aborted && preferences.gameIds.length) await requestPushAccess(preferences, prompt, device);
}

async function configureNotificationChannel(Notifications: typeof import('expo-notifications')) {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(ANDROID_PUSH_CHANNEL_ID, {
    name: '게임 소식',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    sound: 'default',
    lightColor: '#FFD700',
  });
}

export const pushMessages = {
  registered: '이 기기의 알림 등록을 완료했습니다. 받고 싶은 소식의 설정을 확인해 주세요.',
  permission: '휴대폰 설정에서 앱 알림을 허용한 뒤 다시 확인해 주세요.',
  channel: '휴대폰 설정에서 ‘게임 소식’ 알림 채널을 켜 주세요.',
  unsupported: '설치한 Android 또는 iOS 앱에서 확인해 주세요.',
  setup: '이 앱에서는 푸시를 준비할 수 없습니다. 최신 버전으로 업데이트해 주세요.',
  token: '기기 알림 주소를 받지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.',
  server: '서버에 등록하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
  credentials: '기기 인증을 복구하지 못했습니다. 잠시 후 다시 확인해 주세요.',
  limited: '요청이 많습니다. 잠시 후 다시 확인해 주세요.',
  reset: '초기화로 알림 등록이 취소됐습니다.',
};
type PushResult = keyof typeof pushMessages;

async function register(
  preferences: Preferences, signal: AbortSignal, prompt: boolean, device?: DevicePushToken,
): Promise<PushResult> {
  if (Constants.appOwnership === 'expo' || Platform.OS === 'web') return 'unsupported';
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return 'setup';
  let stage: PushResult = 'setup';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const notifications = await import('expo-notifications');
    await configureNotificationChannel(notifications);
    let permission = await notifications.getPermissionsAsync();
    if (signal.aborted) return 'reset';
    if (permission.status !== 'granted' && prompt && permission.canAskAgain) {
      permission = await notifications.requestPermissionsAsync();
    }
    if (permission.status !== 'granted') return 'permission';
    if (Platform.OS === 'android') {
      const channel = await notifications.getNotificationChannelAsync(ANDROID_PUSH_CHANNEL_ID);
      if (channel?.importance === notifications.AndroidImportance.NONE) return 'channel';
    }
    if (signal.aborted) return 'reset';
    stage = 'token';
    const expoToken = await Promise.race([
      // A rotation callback already has the native token. Do not request it recursively.
      notifications.getExpoPushTokenAsync({ projectId, devicePushToken: device }),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 15000); }),
    ]);
    if (signal.aborted) return 'reset';
    if (!expoToken || !/^(Expo|Exponent)PushToken\[[^\s\]]+\]$/.test(expoToken.data)) return 'token';
    stage = 'server';
    await upsertDeviceToken({
      platform: Platform.OS === 'ios' ? 'ios' : 'android', token: expoToken.data,
    }, preferences, signal);
    return signal.aborted ? 'reset' : 'registered';
  } catch (error) {
    if (signal.aborted) return 'reset';
    if (error instanceof ApiError && error.status === 401) return 'credentials';
    if (error instanceof ApiError && error.status === 429) return 'limited';
    if (error instanceof Error && /firebaseapp.*not initialized|missing google.services/i.test(error.message)) return 'setup';
    return stage;
  } finally {
    clearTimeout(timer);
  }
}

let pending: { signal: AbortSignal; prompt: boolean; result: Promise<PushResult> } | undefined;
export function requestPushAccess(
  preferences: Preferences, prompt = true, device?: DevicePushToken,
): Promise<PushResult> {
  const signal = installationSignal();
  if (pending?.signal === signal) {
    if (prompt && !pending.prompt) {
      return pending.result.then(result => result === 'permission' && !signal.aborted
        ? requestPushAccess(preferences) : result);
    }
    return pending.result;
  }
  const result = register(preferences, signal, prompt, device).finally(() => {
    if (pending?.signal === signal) pending = undefined;
  });
  pending = { signal, prompt, result };
  return result;
}

export async function openNotificationSettings(): Promise<void> {
  await Linking.openSettings();
}

export function listenForTokenChanges(refresh: (device: DevicePushToken) => void) {
  let closed = false;
  let subscription: { remove(): void } | undefined;
  if (Constants.appOwnership !== 'expo' && Platform.OS !== 'web') {
    void import('expo-notifications').then(notifications => {
      // The listener receives the native token. Only send the fresh Expo token to our API.
      if (!closed) subscription = notifications.addPushTokenListener(refresh);
    }).catch(() => { /* 재실행 및 앱 복귀 때 다시 등록 */ });
  }
  return () => { closed = true; subscription?.remove(); };
}

type NotificationData = Record<string, unknown> | undefined;

function routeFromNotification(data: NotificationData): void {
  if (!data) return;
  const contentId = typeof data.content_id === 'string' ? data.content_id : null;
  const announcementId =
    typeof data.announcement_id === 'string' ? data.announcement_id : null;
  const contentCount = typeof data.content_count === 'number' ? data.content_count : 1;
  if (contentId && contentCount > 1) router.push('/(tabs)/news' as Href);
  else if (contentId) {
    // Keep the article ID in one path segment. It must not supply its own query.
    if (/[/\\?#%\s\x00-\x1f\x7f]/.test(contentId) || contentId === '.' || contentId === '..') return;
    const gameId = data.game_id;
    // The mine endpoint splits game IDs on commas. Forward exactly one ID or none.
    const query = typeof gameId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(gameId)
      ? `?gameId=${encodeURIComponent(gameId)}` : '';
    router.push(`/content/${contentId}${query}`);
  } else if (announcementId) router.push(`/announcement/${announcementId}`);
}

/**
 * 알림 탭 딥링크: 포그라운드 표시 정책 + 탭 리스너 + cold start 알림 처리.
 * 내비게이션이 준비된 뒤(루트 레이아웃)에서 호출한다. 해제 함수를 돌려준다.
 */
export async function setupNotificationNavigation(): Promise<() => void> {
  if (Constants.appOwnership === 'expo') return () => {};

  const Notifications = await import('expo-notifications');

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      // 앱을 보고 있는 중에도 새 소식 알림을 놓치지 않도록 기본음을 사용한다.
      // 백그라운드 알림은 서버 payload의 sound와 Android 채널 설정을 따른다.
      shouldPlaySound: true,
      shouldSetBadge: false,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });

  let handled: string | undefined;
  function open(response: NotificationResponse) {
    const { request, date } = response.notification;
    const id = JSON.stringify([request.identifier, date, response.actionIdentifier]);
    if (id === handled) return;
    routeFromNotification(request.content.data as NotificationData);
    handled = id;
    // A live listener and cold-start retrieval can deliver the same interaction.
    Notifications.clearLastNotificationResponse();
  }
  const subscription = Notifications.addNotificationResponseReceivedListener(open);
  try {
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last);
  } catch {
    // A missing native last-response implementation must not disable future taps.
  }
  return () => subscription.remove();
}
