package expo.modules.doorbellengine

import com.oney.WebRTCModule.WebRTCModule
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.charset.StandardCharsets
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class ClipStreamFinishedEvent(
  val event: String,
  val transferId: String,
  val clipId: String,
  val error: String = ""
)

class DoorbellFmp4Streamer(
  private val onFinished: (ClipStreamFinishedEvent) -> Unit
) {
  companion object {
    private const val DEFAULT_CHUNK_SIZE = 64 * 1024
    private const val HIGH_WATERMARK_BYTES = 1024L * 1024L
    private const val BACKPRESSURE_SLEEP_MS = 3L
  }

  private val executor = Executors.newSingleThreadExecutor()
  private val cancelledFlags = ConcurrentHashMap<String, AtomicBoolean>()
  private val runningFutures = ConcurrentHashMap<String, Future<*>>()

  fun startStream(
    webrtc: WebRTCModule,
    pcId: Int,
    dcReactTag: String,
    mp4Path: String,
    transferId: String,
    clipId: String,
    mimeType: String,
    durationMs: Long,
    requestedChunkSize: Int
  ) {
    val chunkSize = (if (requestedChunkSize > 0) requestedChunkSize else DEFAULT_CHUNK_SIZE)
      .coerceIn(16 * 1024, 64 * 1024)
    val cancelled = AtomicBoolean(false)
    cancelledFlags[transferId] = cancelled

    val future = executor.submit {
      val sender = NativeDcSender(webrtc, pcId, dcReactTag, cancelled)
      try {
        val file = File(mp4Path)
        if (!file.exists() || !file.isFile) {
          emitError(sender, transferId, clipId, "Clip file not found on device.")
          return@submit
        }

        val resolvedMime = mimeType.ifBlank { "video/mp4" }
        val isFmp4 = resolvedMime.contains("codecs=")
        val startJson = JSONObject().apply {
          put("type", "clip_stream_start")
          put("transferId", transferId)
          put("clipId", clipId)
          put("totalBytes", file.length())
          put("mimeType", resolvedMime)
          put("format", if (isFmp4) "fmp4" else "mp4")
          if (durationMs > 0L) {
            put("durationMs", durationMs)
          }
        }
        // Send stream markers on the same ordered channel so start precedes chunk 0 and end follows the last chunk.
        if (!sender.sendControlJson(startJson)) {
          onFinished(ClipStreamFinishedEvent("cancelled", transferId, clipId))
          return@submit
        }

        val readBuf = ByteArray(chunkSize)
        RandomAccessFile(file, "r").use { raf ->
          while (!cancelled.get()) {
            val read = raf.read(readBuf)
            if (read <= 0) break
            val payload = if (read == readBuf.size) readBuf else readBuf.copyOf(read)
            if (!sender.sendBinaryChunk(payload)) {
              onFinished(ClipStreamFinishedEvent("cancelled", transferId, clipId))
              return@submit
            }
          }
        }

        if (!cancelled.get()) {
          sender.sendControlJson(JSONObject().apply {
            put("type", "clip_stream_end")
            put("transferId", transferId)
            put("clipId", clipId)
          })
          onFinished(ClipStreamFinishedEvent("end", transferId, clipId))
        } else {
          onFinished(ClipStreamFinishedEvent("cancelled", transferId, clipId))
        }
      } catch (t: Throwable) {
        if (!cancelled.get()) {
          emitError(sender, transferId, clipId, t.message ?: "Failed reading clip.")
        } else {
          onFinished(ClipStreamFinishedEvent("cancelled", transferId, clipId))
        }
      } finally {
        cancelledFlags.remove(transferId)
        runningFutures.remove(transferId)
      }
    }
    runningFutures[transferId] = future
  }

  fun cancel(transferId: String) {
    cancelledFlags[transferId]?.set(true)
  }

  fun cancelAll() {
    for (flag in cancelledFlags.values) {
      flag.set(true)
    }
    for (future in runningFutures.values) {
      try {
        future.get(1500L, TimeUnit.MILLISECONDS)
      } catch (_: Throwable) {
        // Proceed with teardown if task is already exiting
      }
    }
  }

  private fun emitError(
    sender: NativeDcSender,
    transferId: String,
    clipId: String,
    message: String
  ) {
    sender.sendControlJson(JSONObject().apply {
      put("type", "clip_stream_error")
      put("transferId", transferId)
      put("clipId", clipId)
      put("error", message)
    })
    onFinished(ClipStreamFinishedEvent("error", transferId, clipId, message))
  }

  private class NativeDcSender(
    private val webrtc: WebRTCModule,
    private val pcId: Int,
    private val dcReactTag: String,
    private val cancelled: AtomicBoolean
  ) {
    fun sendControlJson(json: JSONObject): Boolean {
      val bytes = json.toString().toByteArray(StandardCharsets.UTF_8)
      return sendFrame(bytes, isBinary = false, highWatermark = 0L)
    }

    fun sendBinaryChunk(chunk: ByteArray): Boolean {
      return sendFrame(chunk, isBinary = true, highWatermark = HIGH_WATERMARK_BYTES)
    }

    private fun sendFrame(data: ByteArray, isBinary: Boolean, highWatermark: Long): Boolean {
      while (!cancelled.get()) {
        val status = webrtc.sendDataChannelMessage(pcId, dcReactTag, data, isBinary, highWatermark)
        when (status) {
          1 -> return true
          0 -> {
            try {
              Thread.sleep(BACKPRESSURE_SLEEP_MS)
            } catch (_: InterruptedException) {
              return false
            }
          }
          else -> return false
        }
      }
      return false
    }
  }
}
