package expo.modules.doorbellengine

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.util.Log
import org.webrtc.audio.JavaAudioDeviceModule
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.concurrent.thread

object DoorbellAudioBridge {
  private const val TAG = "DoorbellAudioBridge"
  private const val FALLBACK_SAMPLE_RATE = 48000

  @Volatile
  private var sampleListener: ((ByteArray, Int, Int, Long) -> Unit)? = null

  private val lastWebRtcSampleAtMs = AtomicLong(0L)
  private val fallbackRunning = AtomicBoolean(false)
  private var fallbackThread: Thread? = null

  fun onWebRtcSamples(samples: JavaAudioDeviceModule.AudioSamples) {
    val nowMs = System.currentTimeMillis()
    lastWebRtcSampleAtMs.set(nowMs)

    if (fallbackRunning.get()) {
      stopFallbackCapture()
    }

    val listener = sampleListener ?: return
    val dataCopy = samples.data.copyOf()
    listener(dataCopy, samples.sampleRate, samples.channelCount, System.nanoTime() / 1000L)
  }

  fun setSampleListener(listener: ((ByteArray, Int, Int, Long) -> Unit)?) {
    sampleListener = listener
    if (listener == null) {
      stopFallbackCapture()
    } else {
      val sinceWebRtc = System.currentTimeMillis() - lastWebRtcSampleAtMs.get()
      if (sinceWebRtc > 400L) {
        startFallbackCapture()
      }
    }
  }

  fun hasRecentWebRtcSamples(): Boolean {
    return System.currentTimeMillis() - lastWebRtcSampleAtMs.get() <= 450L
  }

  @SuppressLint("MissingPermission")
  private fun startFallbackCapture() {
    if (!fallbackRunning.compareAndSet(false, true)) return

    fallbackThread = thread(start = true, isDaemon = true, name = "DongFallbackAudio") {
      var recorder: AudioRecord? = null
      try {
        val minBuf = AudioRecord.getMinBufferSize(
          FALLBACK_SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(3840)

        recorder = AudioRecord(
          MediaRecorder.AudioSource.MIC,
          FALLBACK_SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          minBuf * 2
        )

        if (recorder.state != AudioRecord.STATE_INITIALIZED) {
          Log.w(TAG, "Fallback AudioRecord failed to initialize")
          return@thread
        }

        recorder.startRecording()
        val readBuf = ByteArray(1920) // 20ms at 48kHz mono 16-bit

        while (fallbackRunning.get() && sampleListener != null) {
          if (hasRecentWebRtcSamples()) {
            break
          }
          val bytesRead = recorder.read(readBuf, 0, readBuf.size)
          if (bytesRead > 0) {
            val copy = readBuf.copyOf(bytesRead)
            sampleListener?.invoke(copy, FALLBACK_SAMPLE_RATE, 1, System.nanoTime() / 1000L)
          } else if (bytesRead < 0) {
            break
          }
        }
      } catch (t: Throwable) {
        Log.w(TAG, "Fallback audio capture stopped: ${t.message}")
      } finally {
        try {
          recorder?.stop()
        } catch (_: Throwable) {}
        try {
          recorder?.release()
        } catch (_: Throwable) {}
        fallbackRunning.set(false)
      }
    }
  }

  fun stopFallbackCapture() {
    fallbackRunning.set(false)
    fallbackThread = null
  }

  @Suppress("DEPRECATION")
  fun setSpeakerphoneEnabled(context: Context, enabled: Boolean) {
    val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    try {
      audioManager.mode = if (enabled) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (enabled) {
          val speaker = audioManager.availableCommunicationDevices.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
          }
          if (speaker != null) {
            audioManager.setCommunicationDevice(speaker)
          } else {
            audioManager.isSpeakerphoneOn = true
          }
        } else {
          audioManager.clearCommunicationDevice()
        }
      } else {
        audioManager.isSpeakerphoneOn = enabled
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Failed to update speakerphone state: ${t.message}")
    }
  }
}
