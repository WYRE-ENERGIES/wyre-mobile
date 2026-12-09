import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { isAlarmNotificationAvailable, showAlarmNotification } from '@/lib/alarm-notification';
import { inferAlertSeverity, type AlertSeverity } from '@/lib/alerts';

/**
 * Priority → Android notification channel → tone.
 *
 * On Android 8+ the sound, vibration and Do-Not-Disturb behaviour belong to the
 * channel, not the individual notification. Each priority therefore has its own
 * channel. Background/killed-app pushes are shown by Android itself, using the
 * channel the backend names in `android.notification.channel_id`
 * (see docs/PUSH_PRIORITY_TONES.md); unknown or missing ids fall back to
 * `wyre-alerts` (firebase.json).
 *
 * `critical_alerts` is the id the backend sends for `severity: "critical"` pushes,
 * so the urgent channel uses it as-is.
 *
 * Android never changes the sound/vibration of a channel that already exists on a
 * device. To change a tone, ship it under a NEW channel id (and file name).
 */
export type PushPriority = 'urgent' | 'attention' | 'normal';

export const NOTIFICATION_CHANNELS: Record<PushPriority, string> = {
  urgent: 'critical_alerts',
  attention: 'wyre-attention',
  normal: 'wyre-alerts',
};

/** Channels from earlier test builds, removed on start so Settings shows no leftovers. */
const RETIRED_CHANNELS = ['wyre-urgent'];

/** Sound file names, bundled via the expo-notifications plugin in app.json. */
export const PRIORITY_SOUNDS: Record<PushPriority, string | null> = {
  urgent: 'wyre_urgent.wav',
  attention: 'wyre_attention.wav',
  normal: null,
};

const CHANNEL_CONFIG: Record<PushPriority, Notifications.NotificationChannelInput> = {
  urgent: {
    name: 'Critical alerts',
    description: 'Critical energy alerts. Plays an alarm tone that repeats until you look, even on silent.',
    importance: Notifications.AndroidImportance.MAX,
    sound: PRIORITY_SOUNDS.urgent,
    // Alarm usage: plays at alarm volume, rings through silent/vibrate and passes Do
    // Not Disturb's "Alarms" exception. Android 15/16+ (`restrict_audio_attributes_alarm`)
    // only honours it for CATEGORY_ALARM notifications, which the native alarm module
    // posts (displayPriorityNotification). FCM-displayed notifications on this channel
    // still play the urgent tone, at normal notification volume, until the app
    // replaces them with the alarm (handleBackgroundRemoteMessage).
    audioAttributes: {
      usage: Notifications.AndroidAudioUsage.ALARM,
      contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    },
    bypassDnd: true,
    enableVibrate: true,
    vibrationPattern: [0, 800, 300, 800, 300, 800, 300, 800],
    enableLights: true,
    lightColor: '#E5484D',
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    showBadge: true,
  },
  attention: {
    name: 'Needs attention',
    description: 'Warnings and reminders that need action soon.',
    importance: Notifications.AndroidImportance.HIGH,
    sound: PRIORITY_SOUNDS.attention,
    audioAttributes: {
      usage: Notifications.AndroidAudioUsage.NOTIFICATION,
      contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    },
    enableVibrate: true,
    vibrationPattern: [0, 400, 200, 400],
    enableLights: true,
    lightColor: '#F5A524',
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    showBadge: true,
  },
  // Same settings as the original single channel, so existing installs keep
  // their default sound; only the display name changes.
  normal: {
    name: 'General alerts',
    description: 'Daily summaries and informational updates.',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#5C12A7',
  },
};

const PRIORITIES: PushPriority[] = ['urgent', 'attention', 'normal'];

let channelsReady: Promise<void> | null = null;

/** Creates/updates all Wyre channels (idempotent). Android only. */
export function ensureNotificationChannels(): Promise<void> {
  if (Platform.OS !== 'android') return Promise.resolve();
  if (!channelsReady) {
    channelsReady = Promise.all([
      ...PRIORITIES.map((priority) =>
        Notifications.setNotificationChannelAsync(
          NOTIFICATION_CHANNELS[priority],
          CHANNEL_CONFIG[priority],
        ),
      ),
      ...RETIRED_CHANNELS.map((id) =>
        Notifications.deleteNotificationChannelAsync(id).catch(() => undefined),
      ),
    ])
      .then(() => undefined)
      .catch((error) => {
        channelsReady = null;
        if (__DEV__) {
          console.warn('[Notifications] Channel setup failed', error);
        }
      });
  }
  return channelsReady;
}

export function priorityForSeverity(severity: AlertSeverity): PushPriority {
  if (severity === 'critical') return 'urgent';
  if (severity === 'warning') return 'attention';
  return 'normal';
}

function parseExplicitPriority(value: unknown): PushPriority | null {
  if (typeof value !== 'string') return null;
  switch (value.trim().toLowerCase()) {
    case 'urgent':
    case 'critical':
    case 'emergency':
      return 'urgent';
    case 'attention':
    case 'warning':
      return 'attention';
    case 'normal':
    case 'info':
    case 'success':
      return 'normal';
    default:
      return null;
  }
}

function parsePayload(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  // FCM data values are strings, so a nested payload arrives as JSON text.
  if (typeof value === 'string' && value.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * (`high`/`low` are deliberately not accepted: they usually mean FCM delivery
 * priority, not how important the alert is.)
 *
 * Works out the priority of a push from its data. An explicit `priority` or
 * `severity` (or a known `channel_id`) from the backend wins; otherwise it uses the
 * same severity rules as the in-app alert list.
 */
export function resolvePushPriority(data: Record<string, unknown> | undefined | null): PushPriority {
  const input = data ?? {};

  const explicit =
    parseExplicitPriority(input.priority) ?? parseExplicitPriority(input.severity);
  if (explicit) return explicit;

  const channel = typeof input.channel_id === 'string' ? input.channel_id : null;
  const fromChannel = PRIORITIES.find((p) => NOTIFICATION_CHANNELS[p] === channel);
  if (fromChannel) return fromChannel;

  const payload = parsePayload(input.payload) ?? input;
  const severity = inferAlertSeverity(
    typeof input.type === 'string' ? input.type : undefined,
    typeof input.category === 'string' ? input.category : undefined,
    payload,
  );
  return priorityForSeverity(severity);
}

/** Channel + content fields for showing a local notification at a given priority. */
export function presentationForPriority(priority: PushPriority): {
  channelId: string;
  sound: string | boolean;
  androidPriority: Notifications.AndroidNotificationPriority;
} {
  return {
    channelId: NOTIFICATION_CHANNELS[priority],
    // iOS keeps the default sound until iOS push is live (custom tones there come
    // from the APNs payload; see docs/PUSH_PRIORITY_TONES.md).
    sound: Platform.OS === 'android' ? PRIORITY_SOUNDS[priority] ?? true : true,
    androidPriority:
      priority === 'urgent'
        ? Notifications.AndroidNotificationPriority.MAX
        : Notifications.AndroidNotificationPriority.HIGH,
  };
}

const TEST_COPY: Record<PushPriority, { title: string; body: string; severity: AlertSeverity }> = {
  urgent: {
    title: 'Test: Battery critical',
    body: 'Urgent tone, used for critical alerts that need action now.',
    severity: 'critical',
  },
  attention: {
    title: 'Test: Needs attention',
    body: 'Attention tone, used for warnings and reminders.',
    severity: 'warning',
  },
  normal: {
    title: 'Test: Daily summary',
    body: 'Normal tone, used for informational updates.',
    severity: 'info',
  },
};

export const TEST_TONE_SOURCE = 'tone_test';

/**
 * Shows a notification on the channel/tone for its priority.
 *
 * Urgent alerts on Android go through the native alarm module (CATEGORY_ALARM, tone
 * repeats until seen) so they ring through silent mode and Do Not Disturb on every
 * Android version. Everything else, and urgent where the module is missing, uses
 * expo-notifications on the priority's channel.
 */
export async function displayPriorityNotification(input: {
  title: string;
  body: string;
  data: Record<string, unknown>;
  priority: PushPriority;
  delaySeconds?: number;
  /** Android already showed this push (FCM `notification` block): replace that copy. */
  replaceSystemCopy?: boolean;
}): Promise<void> {
  await ensureNotificationChannels();
  const { priority, delaySeconds = 0 } = input;

  if (priority === 'urgent' && isAlarmNotificationAvailable()) {
    const tag = input.data.notification_id != null ? String(input.data.notification_id) : undefined;
    const shown = await showAlarmNotification({
      title: input.title,
      body: input.body,
      channelId: NOTIFICATION_CHANNELS.urgent,
      soundName: PRIORITY_SOUNDS.urgent?.replace(/\.wav$/, ''),
      data: input.data,
      tag,
      delaySeconds,
      replaceSystemCopies: input.replaceSystemCopy ?? false,
    });
    if (shown) return;
  }
  // Android already showed it on the right channel and tone; don't show it twice.
  if (input.replaceSystemCopy) return;

  const presentation = presentationForPriority(priority);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: input.title,
      body: input.body,
      data: input.data,
      sound: presentation.sound,
      priority: presentation.androidPriority,
    },
    trigger:
      delaySeconds > 0
        ? {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: delaySeconds,
            channelId: presentation.channelId,
          }
        : Platform.OS === 'android'
          ? { channelId: presentation.channelId }
          : null,
  });
}

/**
 * Shows a local test notification at the given priority after a short delay, so
 * the tester can lock the phone or leave the app first. Never saved to the inbox.
 */
export async function scheduleToneTestNotification(
  priority: PushPriority,
  delaySeconds = 5,
): Promise<{ scheduled: boolean; permissionDenied?: boolean }> {
  if (Platform.OS === 'web') return { scheduled: false };

  const current = await Notifications.getPermissionsAsync();
  let status = current.status;
  if (status !== 'granted') {
    status = (await Notifications.requestPermissionsAsync()).status;
  }
  if (status !== 'granted') return { scheduled: false, permissionDenied: true };

  const copy = TEST_COPY[priority];
  await displayPriorityNotification({
    title: copy.title,
    body: copy.body,
    data: { source: TEST_TONE_SOURCE, severity: copy.severity, __inboxSaved: '1' },
    priority,
    delaySeconds,
  });
  return { scheduled: true };
}
