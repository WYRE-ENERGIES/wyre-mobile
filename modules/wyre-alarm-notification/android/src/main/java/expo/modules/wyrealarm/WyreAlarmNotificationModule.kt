package expo.modules.wyrealarm

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class AlarmNotificationOptions : Record {
  @Field val title: String = ""
  @Field val body: String = ""
  @Field val channelId: String = "critical_alerts"
  /** Raw resource name of the tone (no extension). Only used below Android 8; on 8+ the channel's sound plays. */
  @Field val soundName: String? = null
  /** JSON string handed back to JS when the notification is tapped. */
  @Field val dataJson: String = "{}"
  /** Same tag replaces the previous notification instead of stacking. */
  @Field val tag: String? = null
  @Field val delayMs: Int = 0
  /** Repeat the tone until the notification is opened, dismissed or the shade is pulled down. */
  @Field val insistent: Boolean = true
  @Field val color: String? = null
  /**
   * Remove the copy of this push that Android itself showed from the FCM
   * `notification` block (same channel, not posted by this module), so the user
   * sees and hears only the alarm.
   */
  @Field val replaceSystemCopies: Boolean = false
}

/**
 * Posts urgent alerts as CATEGORY_ALARM notifications.
 *
 * Android 15+ only lets a notification use the channel's USAGE_ALARM audio (rings at
 * alarm volume through silent/vibrate, passes Do Not Disturb's "Alarms" exception)
 * when its category is CATEGORY_ALARM. expo-notifications and FCM-displayed
 * notifications cannot set a category, hence this module.
 */
class WyreAlarmNotificationModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("WyreAlarmNotification")

    Events(OPENED_EVENT)

    OnCreate {
      AlarmTapStore.onTap = { sendEvent(OPENED_EVENT, emptyMap<String, Any>()) }
    }

    OnDestroy {
      AlarmTapStore.onTap = null
    }

    AsyncFunction("show") { options: AlarmNotificationOptions ->
      val ctx = context.applicationContext
      if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) {
        return@AsyncFunction false
      }
      if (options.delayMs > 0) {
        Handler(Looper.getMainLooper()).postDelayed({ post(ctx, options) }, options.delayMs.toLong())
      } else {
        post(ctx, options)
      }
      true
    }

    /** Data of the last tapped alarm notification (cold start or running), consumed once. */
    Function("takeTapData") {
      AlarmTapStore.capture(appContext.currentActivity?.intent)
      AlarmTapStore.take()
    }
  }

  private fun post(ctx: Context, options: AlarmNotificationOptions) {
    val tag = options.tag ?: System.currentTimeMillis().toString()
    val id = tag.hashCode()

    // Own action (not the launcher intent): Android would otherwise just bring an
    // existing task to the front and drop the extras.
    val launchIntent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.component?.let {
      Intent(AlarmTapStore.ACTION_OPEN).apply {
        component = it
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        putExtra(AlarmTapStore.EXTRA_DATA, options.dataJson)
      }
    }
    val contentIntent = launchIntent?.let {
      PendingIntent.getActivity(
        ctx,
        id,
        it,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }

    val iconRes = ctx.resources
      .getIdentifier("notification_icon", "drawable", ctx.packageName)
      .takeIf { it != 0 } ?: ctx.applicationInfo.icon

    val builder = NotificationCompat.Builder(ctx, options.channelId)
      .setSmallIcon(iconRes)
      .setContentTitle(options.title)
      .setContentText(options.body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(options.body))
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(contentIntent)

    options.color?.let { runCatching { builder.setColor(Color.parseColor(it)) } }

    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      options.soundName?.let { name ->
        @Suppress("DEPRECATION")
        builder.setSound(
          Uri.parse("android.resource://${ctx.packageName}/raw/$name"),
          AudioManager.STREAM_ALARM,
        )
      }
      builder.setVibrate(longArrayOf(0, 800, 300, 800, 300, 800, 300, 800))
    }

    val notification = builder.build()
    if (options.insistent) {
      notification.flags = notification.flags or Notification.FLAG_INSISTENT
    }

    try {
      NotificationManagerCompat.from(ctx).notify(NOTIFICATION_TAG_PREFIX + tag, id, notification)
    } catch (error: SecurityException) {
      Log.w(LOG_TAG, "POST_NOTIFICATIONS not granted", error)
      return
    }

    if (options.replaceSystemCopies) {
      // FCM normally shows its copy before the JS handler runs; check again shortly
      // after in case it lands later.
      cancelSystemCopies(ctx, options.channelId)
      val handler = Handler(Looper.getMainLooper())
      SYSTEM_COPY_RECHECK_MS.forEach { delay ->
        handler.postDelayed({ cancelSystemCopies(ctx, options.channelId) }, delay)
      }
    }
  }

  /** Cancels notifications on [channelId] that this module did not post (recent ones only). */
  private fun cancelSystemCopies(ctx: Context, channelId: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
    val cutoff = System.currentTimeMillis() - SYSTEM_COPY_MAX_AGE_MS
    runCatching {
      manager.activeNotifications
        .filter { record ->
          record.notification.channelId == channelId &&
            record.tag?.startsWith(NOTIFICATION_TAG_PREFIX) != true &&
            record.postTime >= cutoff
        }
        .forEach { record -> manager.cancel(record.tag, record.id) }
    }.onFailure { Log.w(LOG_TAG, "Could not clear system copy", it) }
  }

  companion object {
    private const val LOG_TAG = "WyreAlarmNotification"
    private const val OPENED_EVENT = "onAlarmOpened"
    private const val NOTIFICATION_TAG_PREFIX = "wyre-alarm:"
    private const val SYSTEM_COPY_MAX_AGE_MS = 2 * 60 * 1000L
    private val SYSTEM_COPY_RECHECK_MS = listOf(1_500L, 5_000L)
  }
}
