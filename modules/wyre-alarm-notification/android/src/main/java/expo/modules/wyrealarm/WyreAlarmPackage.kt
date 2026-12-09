package expo.modules.wyrealarm

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.core.util.Consumer
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/**
 * Holds the data of a tapped alarm notification until JS takes it.
 *
 * Taps are captured from the activity lifecycle (not the JS module) so they survive
 * a cold start, where the intent arrives before React and the module exist.
 */
internal object AlarmTapStore {
  const val ACTION_OPEN = "expo.modules.wyrealarm.OPEN_ALARM"
  const val EXTRA_DATA = "wyreAlarmData"

  @Volatile private var pendingJson: String? = null
  @Volatile var onTap: (() -> Unit)? = null

  fun capture(intent: Intent?): Boolean {
    if (intent?.action != ACTION_OPEN) return false
    val json = intent.getStringExtra(EXTRA_DATA) ?: return false
    intent.removeExtra(EXTRA_DATA)
    pendingJson = json
    onTap?.invoke()
    return true
  }

  fun take(): String? {
    val json = pendingJson
    pendingJson = null
    return json
  }
}

class WyreAlarmPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(AlarmTapLifecycleListener())
}

private class AlarmTapLifecycleListener : ReactActivityLifecycleListener {
  private val newIntentListener = Consumer<Intent> { AlarmTapStore.capture(it) }

  // App started by tapping an alarm notification.
  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    AlarmTapStore.capture(activity.intent)
    // Expo's delegate ignores onNewIntent until the JS app has loaded, which is
    // exactly when a tap that relaunches a killed app (task still in recents)
    // arrives. Those intents fall through to ComponentActivity's listeners.
    (activity as? ComponentActivity)?.addOnNewIntentListener(newIntentListener)
  }

  // MainActivity is singleTask: taps while the app runs arrive here. Return false so
  // other listeners (deep links, expo-notifications) still see the intent.
  override fun onNewIntent(intent: Intent): Boolean {
    AlarmTapStore.capture(intent)
    return false
  }

  override fun onDestroy(activity: Activity) {
    (activity as? ComponentActivity)?.removeOnNewIntentListener(newIntentListener)
  }
}
