/**
 * Custom entry — registers FCM background handler before the app mounts.
 */
import { Platform } from 'react-native';

import { handleBackgroundRemoteMessage } from './lib/push-notifications';

if (Platform.OS !== 'web') {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getMessaging, setBackgroundMessageHandler } = require('@react-native-firebase/messaging');
    setBackgroundMessageHandler(getMessaging(), async (remoteMessage) => {
      // Saves to the inbox; shows data-only messages (urgent alarms) on the right channel.
      await handleBackgroundRemoteMessage(remoteMessage);
      if (__DEV__) {
        console.log('[FCM] Background message received', remoteMessage.data);
      }
    });
  } catch {
    // Native module unavailable until prebuild / native rebuild.
  }
}

import 'expo-router/entry';
