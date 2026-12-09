import { requireOptionalNativeModule, type NativeModule } from 'expo';
import { Platform } from 'react-native';

/**
 * JS side of modules/wyre-alarm-notification (Android only).
 * Posts urgent alerts as CATEGORY_ALARM notifications so that Android 15+ honours
 * the urgent channel's alarm audio (rings through silent / Do Not Disturb).
 * Returns null on iOS, web and builds without the native module.
 */
type AlarmEvents = {
  /** A tapped alarm is waiting; read it with takeTapData(). */
  onAlarmOpened: () => void;
};

type ShowOptions = {
  title: string;
  body: string;
  channelId: string;
  soundName?: string;
  dataJson?: string;
  tag?: string;
  delayMs?: number;
  insistent?: boolean;
  color?: string;
  replaceSystemCopies?: boolean;
};

declare class WyreAlarmNotificationModule extends NativeModule<AlarmEvents> {
  show(options: ShowOptions): Promise<boolean>;
  takeTapData(): string | null;
}

const native =
  Platform.OS === 'android'
    ? requireOptionalNativeModule<WyreAlarmNotificationModule>('WyreAlarmNotification')
    : null;

export function isAlarmNotificationAvailable(): boolean {
  return native != null;
}

export async function showAlarmNotification(input: {
  title: string;
  body: string;
  channelId: string;
  soundName?: string;
  data?: Record<string, unknown>;
  tag?: string;
  delaySeconds?: number;
  /** Remove the copy Android already showed for this FCM push (same channel). */
  replaceSystemCopies?: boolean;
}): Promise<boolean> {
  if (!native) return false;
  return native.show({
    title: input.title,
    body: input.body,
    channelId: input.channelId,
    soundName: input.soundName,
    dataJson: JSON.stringify(input.data ?? {}),
    tag: input.tag,
    delayMs: Math.max(0, Math.round((input.delaySeconds ?? 0) * 1000)),
    insistent: true,
    color: '#E5484D',
    replaceSystemCopies: input.replaceSystemCopies ?? false,
  });
}

function parseData(json: string | null | undefined): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Calls onOpen for a tap that cold-started the app and for taps while it runs. */
export function attachAlarmOpenListener(
  onOpen: (data: Record<string, unknown>) => void,
): () => void {
  const module = native;
  if (!module) return () => undefined;

  const drain = () => {
    const data = parseData(module.takeTapData());
    if (data) onOpen(data);
  };

  drain();
  const subscription = module.addListener('onAlarmOpened', drain);
  return () => subscription.remove();
}
