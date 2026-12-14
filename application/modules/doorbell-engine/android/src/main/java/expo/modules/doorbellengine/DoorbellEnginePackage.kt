package expo.modules.doorbellengine

import android.app.Activity
import android.app.Application
import android.content.Context
import android.media.AudioAttributes
import android.media.MediaRecorder
import android.os.Bundle
import android.util.Log
import com.oney.WebRTCModule.WebRTCModuleOptions
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import org.webrtc.audio.JavaAudioDeviceModule

class DoorbellEnginePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> {
    return listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
        DoorbellKioskManager.ensureDeviceOwnerLockTaskPolicies(application)
        application.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
          override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
          override fun onActivityStarted(activity: Activity) {}
          override fun onActivityResumed(activity: Activity) {}
          override fun onActivityPaused(activity: Activity) {}
          override fun onActivityStopped(activity: Activity) {
            DoorbellKioskManager.onActivityStopped(activity)
          }
          override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
          override fun onActivityDestroyed(activity: Activity) {}
        })
        try {
          val options = WebRTCModuleOptions.getInstance()
          if (options.audioDeviceModule == null) {
            val audioAttributes = AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()

            options.audioDeviceModule = JavaAudioDeviceModule.builder(application)
              .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
              .setAudioAttributes(audioAttributes)
              .setUseHardwareAcousticEchoCanceler(
                JavaAudioDeviceModule.isBuiltInAcousticEchoCancelerSupported()
              )
              .setUseHardwareNoiseSuppressor(
                JavaAudioDeviceModule.isBuiltInNoiseSuppressorSupported()
              )
              .setEnableVolumeLogger(false)
              .setSamplesReadyCallback { samples ->
                DoorbellAudioBridge.onWebRtcSamples(samples)
              }
              .createAudioDeviceModule()
          }
          DoorbellFrameCoordinator.registerProcessor()
        } catch (t: Throwable) {
          Log.w("DoorbellEnginePackage", "WebRTC pre-init skipped: ${t.message}")
        }
      }
    })
  }

  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> {
    return listOf(object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        DoorbellKioskManager.onActivityCreated(activity)
      }

      override fun onResume(activity: Activity) {
        DoorbellKioskManager.onActivityResumed(activity)
      }

      override fun onBackPressed(): Boolean {
        return DoorbellKioskManager.shouldBlockBackButton()
      }
    })
  }
}
