package expo.modules.doorbellengine

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.StatFs
import com.facebook.react.bridge.ReactContext
import com.oney.WebRTCModule.WebRTCModule
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.webrtc.VideoTrack
import java.util.concurrent.TimeUnit

class DoorbellEngineModule : Module() {
  private val networkLock = Any()
  private var connectivityManager: ConnectivityManager? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var lastNetworkSnapshot: Triple<Boolean, String, Boolean>? = null

  private val clipStreamer = DoorbellFmp4Streamer { event ->
    try {
      sendEvent(
        "onClipStreamFinished",
        mapOf(
          "event" to event.event,
          "transferId" to event.transferId,
          "clipId" to event.clipId,
          "error" to event.error
        )
      )
    } catch (_: Throwable) {
      // Ignore event emission if the React runtime is reloading or unavailable
    }
  }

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

    Events("onMotionDetected", "onNetworkChanged", "onClipStreamFinished")

    OnCreate {
      DoorbellFrameCoordinator.registerProcessor()
      DoorbellFrameCoordinator.attachMotionDetector(motionDetector)
      registerNetworkCallback()
    }

    OnDestroy {
      clipStreamer.cancelAll()
      unregisterNetworkCallback()
      DoorbellFrameCoordinator.detachVideoTrack()
    }

    Function("ensureInitialized") {
      DoorbellFrameCoordinator.registerProcessor()
      DoorbellFrameCoordinator.attachMotionDetector(motionDetector)
      registerNetworkCallback()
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
        "sizeBytes" to result.sizeBytes,
        "mimeType" to result.mimeType
      )
    }

    Function("startClipStream") { pcId: Int, dcReactTag: String, mp4Path: String, transferId: String, clipId: String, mimeType: String, durationMs: Double, chunkSizeBytes: Int ->
      val reactCtx = appContext.reactContext as? ReactContext ?: return@Function false
      val webrtc = reactCtx.getNativeModule(WebRTCModule::class.java) ?: return@Function false
      clipStreamer.startStream(
        webrtc = webrtc,
        pcId = pcId,
        dcReactTag = dcReactTag,
        mp4Path = mp4Path,
        transferId = transferId,
        clipId = clipId,
        mimeType = mimeType,
        durationMs = durationMs.toLong().coerceAtLeast(0L),
        requestedChunkSize = chunkSizeBytes
      )
      true
    }

    Function("cancelClipStream") { transferId: String ->
      clipStreamer.cancel(transferId)
    }

    AsyncFunction("cancelAllClipStreams") {
      clipStreamer.cancelAll()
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

  private fun emitNetworkChanged(connected: Boolean, networkId: String, validated: Boolean) {
    val snapshot = Triple(connected, networkId, validated)
    synchronized(networkLock) {
      if (lastNetworkSnapshot == snapshot) return
      lastNetworkSnapshot = snapshot
    }
    try {
      sendEvent(
        "onNetworkChanged",
        mapOf(
          "connected" to connected,
          "networkId" to networkId,
          "validated" to validated
        )
      )
    } catch (_: Throwable) {
      // Ignore event emission if the React runtime is reloading or unavailable
    }
  }

  private fun registerNetworkCallback() {
    val ctx = appContext.reactContext ?: return
    val cm = ctx.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
      ?: return

    synchronized(networkLock) {
      if (networkCallback != null) return
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
          val caps = cm.getNetworkCapabilities(network) ?: return
          val hasInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
          val validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
          emitNetworkChanged(hasInternet, network.networkHandle.toString(), validated)
        }

        override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
          val hasInternet = networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
          val validated = networkCapabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
          emitNetworkChanged(hasInternet, network.networkHandle.toString(), validated)
        }

        override fun onLost(network: Network) {
          val active = cm.activeNetwork
          if (active == null || active == network) {
            emitNetworkChanged(false, "", false)
          }
        }
      }

      try {
        cm.registerDefaultNetworkCallback(callback)
        connectivityManager = cm
        networkCallback = callback
      } catch (_: Throwable) {
        connectivityManager = null
        networkCallback = null
      }
    }
  }

  private fun unregisterNetworkCallback() {
    val cm: ConnectivityManager?
    val cb: ConnectivityManager.NetworkCallback?
    synchronized(networkLock) {
      cm = connectivityManager
      cb = networkCallback
      connectivityManager = null
      networkCallback = null
      lastNetworkSnapshot = null
    }
    if (cm != null && cb != null) {
      try {
        cm.unregisterNetworkCallback(cb)
      } catch (_: Throwable) {
        // Ignore if already unregistered
      }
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
