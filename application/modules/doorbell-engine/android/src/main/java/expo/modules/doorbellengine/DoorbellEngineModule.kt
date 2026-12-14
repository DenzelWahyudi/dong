package expo.modules.doorbellengine

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.StatFs
import com.facebook.react.bridge.ReactContext
import com.oney.WebRTCModule.WebRTCModule
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.webrtc.VideoTrack
import java.util.concurrent.TimeUnit

class DoorbellEngineModule : Module() {
  private val motionDetector = DoorbellMotionDetector { score, timestamp ->
    try {
      sendEvent(
        "onMotionDetected",
        mapOf(
          "score" to score,
          "timestamp" to timestamp
        )
      )
    } catch (_: Throwable) {
      // Ignore event emission if the React runtime is reloading or unavailable
    }
  }

  override fun definition() = ModuleDefinition {
    Name("DoorbellEngine")

    Events("onMotionDetected")

    OnCreate {
      DoorbellFrameCoordinator.registerProcessor()
      DoorbellFrameCoordinator.attachMotionDetector(motionDetector)
    }

    OnDestroy {
      DoorbellFrameCoordinator.detachVideoTrack()
    }

    Function("ensureInitialized") {
      DoorbellFrameCoordinator.registerProcessor()
      DoorbellFrameCoordinator.attachMotionDetector(motionDetector)
    }

    Function("attachVideoTrack") { trackId: String ->
      try {
        val reactCtx = appContext.reactContext as? ReactContext ?: return@Function false
        val webrtc = reactCtx.getNativeModule(WebRTCModule::class.java) ?: return@Function false
        val track = webrtc.getTrack(-1, trackId) as? VideoTrack ?: return@Function false
        DoorbellFrameCoordinator.attachVideoTrack(track)
      } catch (_: Throwable) {
        false
      }
    }

    Function("detachVideoTrack") {
      DoorbellFrameCoordinator.detachVideoTrack()
    }

    Function("setMotionConfig") { enabled: Boolean, sensitivity: Double, intervalMs: Int ->
      DoorbellFrameCoordinator.setMotionConfig(enabled, sensitivity, intervalMs)
    }

    Function("setSpeakerphoneEnabled") { enabled: Boolean ->
      val ctx = appContext.reactContext ?: return@Function
      DoorbellAudioBridge.setSpeakerphoneEnabled(ctx, enabled)
    }

    AsyncFunction("startRecording") { mp4Path: String, thumbnailPath: String, trigger: String ->
      DoorbellFrameCoordinator.startRecording(mp4Path, thumbnailPath, trigger)
    }

    AsyncFunction("stopRecording") {
      val result = DoorbellFrameCoordinator.stopRecording() ?: return@AsyncFunction null
      return@AsyncFunction mapOf(
        "mp4Path" to result.mp4Path,
        "thumbnailPath" to result.thumbnailPath,
        "trigger" to result.trigger,
        "durationMs" to result.durationMs,
        "sizeBytes" to result.sizeBytes
      )
    }

    Function("isRecording") {
      return@Function DoorbellFrameCoordinator.isRecording()
    }

    AsyncFunction("captureSnapshot") { jpegPath: String ->
      val future = DoorbellFrameCoordinator.requestSnapshot(jpegPath)
      return@AsyncFunction try {
        future.get(2500L, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("getDeviceTelemetry") {
      val ctx = appContext.reactContext
      readTelemetry(ctx)
    }

    AsyncFunction("enterKioskMode") { forcePrompt: Boolean ->
      val future = DoorbellKioskManager.enterKioskMode(appContext.currentActivity, forcePrompt)
      return@AsyncFunction try {
        future.get(2500L, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
        DoorbellKioskManager.getKioskStatus(appContext.reactContext)
      }
    }

    AsyncFunction("exitKioskMode") {
      val future = DoorbellKioskManager.exitKioskMode(appContext.currentActivity)
      return@AsyncFunction try {
        future.get(2500L, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
        DoorbellKioskManager.getKioskStatus(appContext.reactContext)
      }
    }

    Function("setBackButtonBlocked") { blocked: Boolean ->
      DoorbellKioskManager.setBackButtonBlocked(blocked)
    }

    Function("consumeActivityStopped") {
      DoorbellKioskManager.consumeActivityStopped()
    }

    Function("getKioskStatus") {
      DoorbellKioskManager.getKioskStatus(appContext.reactContext)
    }
  }

  private fun readTelemetry(context: Context?): Map<String, Any> {
    var batteryLevel = 100
    var isCharging = false

    if (context != null) {
      val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
      if (intent != null) {
        val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        if (level >= 0 && scale > 0) {
          batteryLevel = ((level * 100f) / scale).toInt().coerceIn(0, 100)
        }
        val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
          status == BatteryManager.BATTERY_STATUS_FULL
      }
    }

    var freeBytes = 0L
    var totalBytes = 0L
    val filesDir = context?.filesDir
    if (filesDir != null) {
      try {
        val stat = StatFs(filesDir.absolutePath)
        freeBytes = stat.availableBytes
        totalBytes = stat.totalBytes
      } catch (_: Throwable) {}
    }

    return mapOf(
      "batteryLevel" to batteryLevel,
      "isCharging" to isCharging,
      "freeStorageBytes" to freeBytes,
      "totalStorageBytes" to totalBytes
    )
  }
}
