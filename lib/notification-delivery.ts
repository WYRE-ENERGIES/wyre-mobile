import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { attachAlarmOpenListener } from '@/lib/alarm-notification';
import { ensureNotificationChannels, TEST_TONE_SOURCE } from '@/lib/notification-channels';
import { saveNotificationToInbox } from '@/lib/notification-inbox';
import { handleNotificationOpen } from '@/lib/notification-routing';
import { parseNotificationId } from '@/lib/notifications-api';

type Unsubscribe = () => void;

let attached = false;
const unsubscribers: Unsubscribe[] = [];

export function configureNotificationPresentation(): void {
  // Web has no native notification delivery (web push is not implemented yet).
  if (Platform.OS === 'web') return;
  // Create the priority channels up front so background pushes that name them
  // (android.notification.channel_id) get the right tone from the first alert.
  ensureNotificationChannels().catch(() => undefined);
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

function contentFromNotification(
  notification: Notifications.Notification,
): { title: string; body: string; data: Record<string, unknown> } {
  const { title, body, data } = notification.request.content;
  return {
    title: title ?? 'Wyre alert',
    body: body ?? '',
    data: (data ?? {}) as Record<string, unknown>,
  };
}

/**
 * Saves delivered local notifications (iOS tests) to the inbox.
 * Server-backed FCM messages refresh from the API instead of being stored locally.
 */
export function attachExpoNotificationInboxListeners(): Unsubscribe {
  if (attached || Platform.OS === 'web') {
    return () => undefined;
  }

  attached = true;

  const receivedSub = Notifications.addNotificationReceivedListener(async (notification) => {
    const { title, body, data } = contentFromNotification(notification);
    if (data.__inboxSaved === '1') return;
    await saveNotificationToInbox({ title, body, data });
  });
  unsubscribers.push(() => receivedSub.remove());

  const responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
    const { title, body, data } = contentFromNotification(response.notification);
    if (data.source === TEST_TONE_SOURCE) return;
    const serverId = parseNotificationId(data.notification_id);
    if (serverId == null) {
      saveNotificationToInbox({ title, body, data }).catch(() => undefined);
    }
    handleNotificationOpen(data);
  });
  unsubscribers.push(() => responseSub.remove());

  // Urgent alerts posted by the native alarm module (Android) report taps here,
  // including the tap that cold-started the app.
  unsubscribers.push(
    attachAlarmOpenListener((data) => {
      if (data.source === TEST_TONE_SOURCE) return;
      handleNotificationOpen(data);
    }),
  );

  return () => {
    unsubscribers.splice(0).forEach((unsub) => {
      try {
        unsub();
      } catch {
        // ignore
      }
    });
    attached = false;
  };
}
