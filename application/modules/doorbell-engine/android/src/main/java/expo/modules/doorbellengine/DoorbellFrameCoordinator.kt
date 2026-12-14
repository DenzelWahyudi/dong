package expo.modules.doorbellengine

import com.oney.WebRTCModule.videoEffects.ProcessorProvider
import com.oney.WebRTCModule.videoEffects.VideoFrameProcessor
import com.oney.WebRTCModule.videoEffects.VideoFrameProcessorFactoryInterface
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import org.webrtc.VideoSink
import org.webrtc.VideoTrack
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object DoorbellFrameCoordinator {
  const val PROCESSOR_NAME = "dong_doorbell"

  private val registered = AtomicBoolean(false)
  private val recorder = DoorbellMp4Recorder()
  @Volatile
  private var motionDetector: DoorbellMotionDetector? = null

  private val sinkLock = Any()
  private var attachedVideoTrack: VideoTrack? = null
  // Keeps WebRTC VideoBroadcaster.frame_wanted() true in standby so VideoSource does not drop frames before VideoEffectProcessor runs.
  private val keepAliveSink = VideoSink { _ -> }

  private data class SnapshotRequest(val path: String, val future: CompletableFuture<Boolean>)
  private val pendingSnapshot = AtomicReference<SnapshotRequest?>(null)

  fun registerProcessor() {
    if (registered.compareAndSet(false, true)) {
      ProcessorProvider.addProcessor(PROCESSOR_NAME, object : VideoFrameProcessorFactoryInterface {
        override fun build(): VideoFrameProcessor {
          return object : VideoFrameProcessor {
            override fun process(frame: VideoFrame, textureHelper: SurfaceTextureHelper): VideoFrame {
              onFrame(frame)
              frame.retain()
              return frame
            }
          }
        }
      })
    }
  }

  fun attachMotionDetector(detector: DoorbellMotionDetector) {
    motionDetector = detector
  }

  fun attachVideoTrack(track: VideoTrack): Boolean {
    synchronized(sinkLock) {
      if (attachedVideoTrack === track) {
        return true
      }
      detachVideoTrackLocked()
      return try {
        track.addSink(keepAliveSink)
        attachedVideoTrack = track
        true
      } catch (_: Throwable) {
        false
      }
    }
  }

  fun detachVideoTrack() {
    synchronized(sinkLock) {
      detachVideoTrackLocked()
    }
  }

  private fun detachVideoTrackLocked() {
    val prev = attachedVideoTrack ?: return
    attachedVideoTrack = null
    try {
      prev.removeSink(keepAliveSink)
    } catch (_: Throwable) {
      // Ignore if track was already disposed by WebRTCModule
    }
  }

  fun setMotionConfig(enabled: Boolean, sensitivity: Double, intervalMs: Int) {
    motionDetector?.let {
      it.enabled = enabled
      it.sensitivity = sensitivity
      it.intervalMs = intervalMs
      if (!enabled) it.reset()
    }
  }

  fun startRecording(mp4Path: String, thumbnailPath: String, trigger: String) {
    recorder.start(mp4Path, thumbnailPath, trigger)
  }

  fun stopRecording(): RecordingSummary? {
    return recorder.stop()
  }

  fun isRecording(): Boolean = recorder.isRecording()

  fun requestSnapshot(jpegPath: String): CompletableFuture<Boolean> {
    val future = CompletableFuture<Boolean>()
    val prev = pendingSnapshot.getAndSet(SnapshotRequest(jpegPath, future))
    prev?.future?.complete(false)
    return future
  }

  private fun onFrame(frame: VideoFrame) {
    motionDetector?.processFrame(frame)
    recorder.submitVideoFrame(frame)

    val snap = pendingSnapshot.getAndSet(null)
    if (snap != null) {
      val i420 = frame.buffer.toI420()
      if (i420 != null) {
        try {
          val ok = DoorbellMp4Recorder.saveJpegThumbnail(i420, frame.rotation, snap.path)
          snap.future.complete(ok)
        } finally {
          i420.release()
        }
      } else {
        snap.future.complete(false)
      }
    }
  }
}
