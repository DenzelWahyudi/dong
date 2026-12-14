package expo.modules.doorbellengine

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.lang.ref.WeakReference
import java.util.concurrent.CompletableFuture

object DoorbellKioskManager {
  private const val TAG = "DoorbellKioskManager"

  @Volatile
  private var kioskLockActive = false

  @Volatile
  private var backButtonBlocked = false

  @Volatile
  private var lockTaskAttemptedThisForeground = false

  @Volatile
  private var activityStoppedSinceLastCheck = false

  @Volatile
  private var trackedActivityRef: WeakReference<Activity>? = null

  fun isDeviceOwner(context: Context?): Boolean {
    if (context == null) return false
    return try {
      val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager
      dpm?.isDeviceOwnerApp(context.packageName) == true
    } catch (_: Throwable) {
      false
    }
  }

  fun getLockTaskModeState(context: Context?): Int {
    if (context == null) return ActivityManager.LOCK_TASK_MODE_NONE
    return try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      am?.lockTaskModeState ?: ActivityManager.LOCK_TASK_MODE_NONE
    } catch (_: Throwable) {
      ActivityManager.LOCK_TASK_MODE_NONE
    }
  }

  fun lockTaskModeLabel(state: Int): String {
    return when (state) {
      ActivityManager.LOCK_TASK_MODE_LOCKED -> "locked"
      ActivityManager.LOCK_TASK_MODE_PINNED -> "pinned"
      else -> "none"
    }
  }

  fun ensureDeviceOwnerLockTaskPolicies(context: Context) {
    try {
      val dpm = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return
      if (!dpm.isDeviceOwnerApp(context.packageName)) return

      val admin = ComponentName(context, DoorbellDeviceAdminReceiver::class.java)
      dpm.setLockTaskPackages(admin, arrayOf(context.packageName))
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE)
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to apply Device Owner lock task policies: ${t.message}")
    }
  }

  private fun applyImmersiveModeOnUiThread(activity: Activity, enabled: Boolean) {
    if (activity.isFinishing || activity.isDestroyed) return
    val window = activity.window ?: return
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (enabled) {
      controller.systemBarsBehavior =
        WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else {
      controller.show(WindowInsetsCompat.Type.navigationBars())
    }
  }

  private fun startLockTaskIfNeededOnUiThread(activity: Activity, forcePrompt: Boolean) {
    if (activity.isFinishing || activity.isDestroyed) return
    if (getLockTaskModeState(activity) != ActivityManager.LOCK_TASK_MODE_NONE) return

    val deviceOwner = isDeviceOwner(activity)
    if (deviceOwner) {
      ensureDeviceOwnerLockTaskPolicies(activity)
      try {
        activity.startLockTask()
      } catch (t: Throwable) {
        Log.w(TAG, "Device Owner startLockTask failed: ${t.message}")
      }
      return
    }

    if (forcePrompt || !lockTaskAttemptedThisForeground) {
      lockTaskAttemptedThisForeground = true
      try {
        activity.startLockTask()
      } catch (t: Throwable) {
        Log.w(TAG, "Screen Pinning startLockTask failed: ${t.message}")
      }
    }
  }

  fun enterKioskMode(activity: Activity?, forcePrompt: Boolean): CompletableFuture<Map<String, Any>> {
    kioskLockActive = true
    activityStoppedSinceLastCheck = false
    if (activity != null) {
      trackedActivityRef = WeakReference(activity)
    }

    val future = CompletableFuture<Map<String, Any>>()
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      future.complete(getKioskStatus(activity))
      return future
    }

    activity.runOnUiThread {
      try {
        applyImmersiveModeOnUiThread(activity, true)
        startLockTaskIfNeededOnUiThread(activity, forcePrompt)
      } finally {
        future.complete(getKioskStatus(activity))
      }
    }
    return future
  }

  fun exitKioskMode(activity: Activity?): CompletableFuture<Map<String, Any>> {
    kioskLockActive = false
    backButtonBlocked = false
    if (activity != null) {
      trackedActivityRef = WeakReference(activity)
    }

    val future = CompletableFuture<Map<String, Any>>()
    if (activity == null || activity.isFinishing || activity.isDestroyed) {
      future.complete(getKioskStatus(activity))
      return future
    }

    activity.runOnUiThread {
      try {
        if (getLockTaskModeState(activity) != ActivityManager.LOCK_TASK_MODE_NONE) {
          try {
            activity.stopLockTask()
          } catch (t: Throwable) {
            Log.w(TAG, "stopLockTask failed: ${t.message}")
          }
        }
        applyImmersiveModeOnUiThread(activity, false)
      } finally {
        future.complete(getKioskStatus(activity))
      }
    }
    return future
  }

  fun onActivityCreated(activity: Activity) {
    trackedActivityRef = WeakReference(activity)
    if (kioskLockActive) {
      activity.runOnUiThread {
        applyImmersiveModeOnUiThread(activity, true)
      }
    }
  }

  fun onActivityResumed(activity: Activity) {
    trackedActivityRef = WeakReference(activity)
    if (!kioskLockActive) return
    activity.runOnUiThread {
      applyImmersiveModeOnUiThread(activity, true)
      if (isDeviceOwner(activity) && getLockTaskModeState(activity) == ActivityManager.LOCK_TASK_MODE_NONE) {
        startLockTaskIfNeededOnUiThread(activity, forcePrompt = false)
      }
    }
  }

  fun onActivityStopped(activity: Activity) {
    val tracked = trackedActivityRef?.get()
    if ((tracked == null || tracked === activity) && !activity.isChangingConfigurations) {
      lockTaskAttemptedThisForeground = false
      activityStoppedSinceLastCheck = true
    }
  }

  fun consumeActivityStopped(): Boolean {
    val stopped = activityStoppedSinceLastCheck
    activityStoppedSinceLastCheck = false
    return stopped
  }

  fun setBackButtonBlocked(blocked: Boolean) {
    backButtonBlocked = blocked
  }

  fun shouldBlockBackButton(): Boolean {
    return kioskLockActive && backButtonBlocked
  }

  fun getKioskStatus(context: Context?): Map<String, Any> {
    val lockState = getLockTaskModeState(context)
    return mapOf(
      "kioskActive" to kioskLockActive,
      "lockTaskMode" to lockTaskModeLabel(lockState),
      "isDeviceOwner" to isDeviceOwner(context),
      "backBlocked" to shouldBlockBackButton()
    )
  }
}
