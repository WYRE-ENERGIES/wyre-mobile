# Priority alert tones (Android)

Wyre alerts play a different sound depending on how urgent they are. The backend
sets `severity` on every notification (`"critical"` or `"info"`); the app maps it
to a channel and tone.

| Priority | When | Android channel id | Tone | Behaviour |
|---|---|---|---|---|
| **Urgent** | backend `severity: "critical"` (battery / solar over-usage, demand window breach, battery SOC at or below threshold, energy target ≥ 100%) | `critical_alerts` (the id the backend sends) | `wyre_urgent.wav`: 4.5 s two-tone alarm | Upgraded by the app to an **alarm notification**: plays at alarm volume, **rings through silent/vibrate and Do Not Disturb** (its default "Alarms" exception), and **repeats until the user opens, dismisses or pulls down the notification**. Max importance, heads-up, long vibration, shown in full on the lock screen. |
| **Normal** | backend `severity: "info"` (daily/weekly digests, reminders, soiling, weather) | `wyre-alerts` (the original channel) | Phone's default notification sound | Same as before this change. |
| *Attention* | not sent by the backend today; only for pushes with `severity: "warning"` or no severity at all (inferred warning) | `wyre-attention` | `wyre_attention.wav`: 1.6 s rising chime | High importance, normal notification volume. Kept so the backend can add a middle level later without an app release. |

Code locations:
- mapping, channels and display: `lib/notification-channels.ts`
- push handlers (foreground / background): `lib/push-notifications.ts`, `index.js`
- native alarm poster: `modules/wyre-alarm-notification/` (local Expo module, Android only)
- JS wrapper: `lib/alarm-notification.ts`
- notification centre colours: `resolveAlertSeverity()` in `lib/alerts.ts` (server `critical` wins; for `info` the app's own rules still pick warning / success / info colours)

Users can still change or mute each channel themselves (Settings → Apps → Wyre → Notifications). Android always lets them do that; an app cannot prevent it.

## Why urgent alerts need native code

On Android 8+ the sound belongs to the **notification channel**. `critical_alerts` asks for alarm audio (`USAGE_ALARM`). Since Android 15/16 (`restrict_audio_attributes_alarm`), though, Android only honours alarm audio for notifications whose **category is `alarm`**. Anything else is quietly downgraded to normal notification audio, which silent mode mutes. Neither expo-notifications nor FCM-displayed notifications can set a category.

So `modules/wyre-alarm-notification` posts urgent alerts itself, with `CATEGORY_ALARM` and `FLAG_INSISTENT` on `critical_alerts`. Tapping opens the alert's screen, the same as other pushes.

Verified on an Android 17 emulator: with the phone on silent, the urgent tone played through the alarm stream until the shade was opened.

## How each push is shown

The backend sends critical pushes **with** a `notification` block and `android.notification.channel_id: "critical_alerts"` (and `android.priority: HIGH`). React Native Firebase still runs the app's background handler for those, so:

| Push | App state | What happens | Tone |
|---|---|---|---|
| Critical | background / killed* | 1. Android shows it on `critical_alerts` straight away.<br>2. `handleBackgroundRemoteMessage` (a second or two later) posts the native alarm with the same content and removes Android's copy. | 1. urgent tone once, normal notification volume<br>2. alarm: repeats, rings through silent + DND |
| Critical | open | `onMessage` posts the native alarm | alarm |
| Info | background / killed* | Android, on `wyre-alerts` (no channel id sent) | default sound |
| Info | open | `onMessage`, on `wyre-alerts` | default sound |
| Data-only (any severity) | any | the app, on the channel for its priority | channel's tone (alarm for critical) |

\* If the user **force-stops** the app, Android doesn't deliver any FCM messages until it is opened again. That applies to every app. If the app's code can't run for any other reason, step 1 still gives an urgent-sounding alert, it just doesn't repeat or ring on silent.

When the app shows a push itself, it picks the priority in this order:
1. explicit `data.priority` or `data.severity` (`urgent`/`critical`/`emergency` → urgent, `attention`/`warning` → attention, `normal`/`info`/`success` → normal)
2. `data.channel_id`, if it is one of the three ids above
3. otherwise inferred from `data.type`, `data.category` and `data.payload` (JSON string or flat fields)

`priority: "high"`/`"low"` are ignored, because those usually mean FCM delivery priority.

## Backend contract

Agreed with backend (their reference: `notifications/FRONTEND_NOTIFICATIONS_API.md` §4.1):

- `data.severity` on every push: `"critical"` or `"info"`. All `data` values are strings.
- Critical pushes: `android.priority: "HIGH"` and `android.notification.channel_id: "critical_alerts"`. **`HIGH` matters**: without it Android may not run the app's handler, and the alert stays a one-off tone instead of the alarm.
- `severity` is also on the notification object from `GET /notifications/…`, used for the notification centre colours.
- Staff can send a test: `POST /notifications/test-push/` with `{"user_id": …, "type": "daily_battery_soc", "branch_id": …, "severity": "critical"}`.

Optional improvement for the backend (not required): for **Android tokens only**, send critical pushes data-only (no top-level `notification`, no `android.notification`, `title`/`body` in `data`). The alarm then starts straight away instead of after Android's one-off tone. iOS and web can keep their display fields in `apns.payload.aps.alert` and `webpush.notification`.

Google Play note: `CATEGORY_ALARM` and repeating sound are meant for genuinely time-critical alerts. Keep `critical` severity for alerts that really need action now.

### iOS (later, when iOS push goes live)

iOS has no channels. The sound comes from the APNs payload, and the tone files are already bundled into the iOS app by the expo-notifications plugin:

```json
"apns": { "payload": { "aps": { "alert": { "title": "…", "body": "…" }, "sound": "wyre_urgent.wav", "interruption-level": "time-sensitive" } } }
```

`time-sensitive` breaks through Focus modes, but it needs the *Time Sensitive Notifications* capability. Truly ignoring the mute switch needs Apple's **Critical Alerts** entitlement, which Apple must approve separately.

## Testing on Android

**In the app (no backend needed):** Settings → Energy & alerts → **Test alert sounds** → pick Urgent / Attention / Normal. The test alert arrives after 5 seconds, so you can lock the phone, switch to silent or leave the app first. Urgent uses the same native alarm path as real urgent pushes. Test alerts are not saved to the inbox.

**Real critical push:** backend's staff endpoint `POST /notifications/test-push/` with `"severity": "critical"`. Try it with the app open, in the background, swiped away, and with the phone locked on silent.

**Firebase console:** Messaging → *New campaign* → *Notifications* → *Send test message* to the device's FCM token (logged in dev builds as `FCM DEVICE TOKEN`). Add custom data `severity` = `critical` and set **Android Notification Channel** to `critical_alerts` to mimic the backend. (The console sends normal delivery priority, so the alarm upgrade may not run; the backend endpoint is the better test.)

**Emulator:** use a *Google Play* system image (needed for FCM tokens). Useful checks:

```bash
adb shell dumpsys notification | grep -E "NotificationChannel\{mId='(wyre|critical)"
```

```bash
adb shell cmd audio set-ringer-mode SILENT
```

## Changing a tone later

Android **never updates** the sound or vibration of a channel that already exists on a phone. To change a tone:

1. edit `scripts/generate-alert-tones.js` and run `node scripts/generate-alert-tones.js` (or drop in a new `.wav`, max ~30 s, lowercase name)
2. give the file **and** the channel a new id (e.g. `wyre_urgent_v2.wav` / `critical_alerts_v2`) in `lib/notification-channels.ts` and `app.json` → `expo-notifications.sounds`, and add the old channel id to `RETIRED_CHANNELS`
3. ask the backend to send the new channel id
4. ship a new native build (sounds are bundled at build time, so an OTA/JS update is not enough)
