package expo.modules.doorbellengine

import android.app.Application
import android.content.Context
import android.media.AudioAttributes
import android.media.MediaRecorder
import android.util.Log
import com.oney.WebRTCModule.WebRTCModuleOptions
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package
import org.webrtc.audio.JavaAudioDeviceModule

class DoorbellEnginePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> {
    return listOf(object : ApplicationLifecycleListener {
      override fun onCreate(application: Application) {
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
}
