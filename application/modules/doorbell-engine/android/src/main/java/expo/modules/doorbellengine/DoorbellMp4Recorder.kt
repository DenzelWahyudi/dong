package expo.modules.doorbellengine

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.YuvImage
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import org.webrtc.VideoFrame
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.util.ArrayDeque
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class RecordingSummary(
  val mp4Path: String,
  val thumbnailPath: String,
  val trigger: String,
  val durationMs: Long,
  val sizeBytes: Long
)

class DoorbellMp4Recorder {
  companion object {
    private const val TAG = "DoorbellMp4Recorder"
    private const val VIDEO_MIME = MediaFormat.MIMETYPE_VIDEO_AVC
    private const val AUDIO_MIME = MediaFormat.MIMETYPE_AUDIO_AAC
    private const val VIDEO_BITRATE = 1_200_000
    private const val VIDEO_FPS = 20
    private const val AUDIO_BITRATE = 64_000
    private const val AUDIO_WAIT_TIMEOUT_MS = 450L
  }

  private data class PendingPacket(
    val isVideo: Boolean,
    val bytes: ByteArray,
    val info: MediaCodec.BufferInfo
  )

  private val executor = Executors.newSingleThreadExecutor()
  private val active = AtomicBoolean(false)
  private val muxerStarted = AtomicBoolean(false)
  private val thumbnailWritten = AtomicBoolean(false)
  private val pendingVideoFrames = AtomicInteger(0)

  private val pendingPackets = ArrayDeque<PendingPacket>()

  private var mp4Path: String = ""
  private var thumbnailPath: String = ""
  private var triggerName: String = "manual"
  private var startedAtMs: Long = 0L
  private var videoFormatReadyAtMs: Long = 0L
  private var basePtsUs: Long = -1L

  private var videoEncoder: MediaCodec? = null
  private var audioEncoder: MediaCodec? = null
  private var mediaMuxer: MediaMuxer? = null

  private var videoTrackIndex = -1
  private var audioTrackIndex = -1
  private var configuredWidth = 0
  private var configuredHeight = 0
  private var audioSampleRate = 48000
  private var audioChannels = 1

  fun isRecording(): Boolean = active.get()

  fun start(mp4Path: String, thumbnailPath: String, trigger: String) {
    if (!active.compareAndSet(false, true)) {
      throw IllegalStateException("A recording is already in progress.")
    }

    File(mp4Path).parentFile?.mkdirs()
    File(thumbnailPath).parentFile?.mkdirs()

    this.mp4Path = mp4Path
    this.thumbnailPath = thumbnailPath
    this.triggerName = trigger
    this.startedAtMs = System.currentTimeMillis()
    this.videoFormatReadyAtMs = 0L
    this.basePtsUs = -1L
    this.videoTrackIndex = -1
    this.audioTrackIndex = -1
    this.configuredWidth = 0
    this.configuredHeight = 0
    this.muxerStarted.set(false)
    this.thumbnailWritten.set(false)
    this.pendingVideoFrames.set(0)
    this.pendingPackets.clear()

    DoorbellAudioBridge.setSampleListener { data, sampleRate, channels, timestampUs ->
      if (!active.get()) return@setSampleListener
      executor.execute {
        if (!active.get()) return@execute
        handleAudioChunk(data, sampleRate, channels, timestampUs)
      }
    }
  }

  fun submitVideoFrame(frame: VideoFrame) {
    if (!active.get()) return
    if (pendingVideoFrames.get() >= 3) {
      return
    }
    frame.retain()
    pendingVideoFrames.incrementAndGet()

    executor.execute {
      try {
        if (!active.get()) return@execute
        encodeVideoFrame(frame)
      } catch (t: Throwable) {
        Log.e(TAG, "Error encoding video frame: ${t.message}", t)
      } finally {
        pendingVideoFrames.decrementAndGet()
        frame.release()
      }
    }
  }

  fun stop(): RecordingSummary? {
    if (!active.compareAndSet(true, false)) {
      return null
    }
    DoorbellAudioBridge.setSampleListener(null)

    val future = executor.submit<RecordingSummary?> {
      finishEncoding()
    }
    return future.get()
  }

  private fun getRelativePtsUs(nowUs: Long): Long {
    if (basePtsUs < 0L) {
      basePtsUs = nowUs
    }
    return (nowUs - basePtsUs).coerceAtLeast(0L)
  }

  private fun ensureInitialized(width: Int, height: Int, rotation: Int) {
    if (mediaMuxer != null) return

    val evenW = (width and 1.inv()).coerceAtLeast(16)
    val evenH = (height and 1.inv()).coerceAtLeast(16)
    configuredWidth = evenW
    configuredHeight = evenH

    val vFormat = MediaFormat.createVideoFormat(VIDEO_MIME, evenW, evenH).apply {
      setInteger(
        MediaFormat.KEY_COLOR_FORMAT,
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible
      )
      setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE)
      setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
    }

    val vCodec = MediaCodec.createEncoderByType(VIDEO_MIME)
    vCodec.configure(vFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    vCodec.start()
    videoEncoder = vCodec

    val muxer = MediaMuxer(mp4Path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    val normalizedRotation = ((rotation % 360) + 360) % 360
    if (normalizedRotation == 0 || normalizedRotation == 90 || normalizedRotation == 180 || normalizedRotation == 270) {
      muxer.setOrientationHint(normalizedRotation)
    }
    mediaMuxer = muxer
  }

  private fun ensureAudioEncoder(sampleRate: Int, channels: Int) {
    if (audioEncoder != null || mediaMuxer == null || muxerStarted.get()) return
    audioSampleRate = sampleRate
    audioChannels = channels.coerceIn(1, 2)

    val aFormat = MediaFormat.createAudioFormat(AUDIO_MIME, audioSampleRate, audioChannels).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, AUDIO_BITRATE)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
    }

    val aCodec = MediaCodec.createEncoderByType(AUDIO_MIME)
    aCodec.configure(aFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    aCodec.start()
    audioEncoder = aCodec
  }

  private fun maybeStartMuxer(forceStart: Boolean = false) {
    if (muxerStarted.get()) return
    val muxer = mediaMuxer ?: return
    if (videoTrackIndex < 0) return

    val audioReady = audioTrackIndex >= 0
    val timedOutWaitingAudio = videoFormatReadyAtMs > 0L &&
      (System.currentTimeMillis() - videoFormatReadyAtMs >= AUDIO_WAIT_TIMEOUT_MS)

    if (audioReady || (forceStart && audioEncoder == null) || (timedOutWaitingAudio && audioEncoder == null)) {
      muxer.start()
      muxerStarted.set(true)
      flushPendingPackets(muxer)
    }
  }

  private fun flushPendingPackets(muxer: MediaMuxer) {
    while (pendingPackets.isNotEmpty()) {
      val pkt = pendingPackets.removeFirst()
      val trackIdx = if (pkt.isVideo) videoTrackIndex else audioTrackIndex
      if (trackIdx >= 0) {
        val buf = ByteBuffer.wrap(pkt.bytes)
        muxer.writeSampleData(trackIdx, buf, pkt.info)
      }
    }
  }

  private fun writeOrBufferPacket(isVideo: Boolean, outBuf: ByteBuffer, info: MediaCodec.BufferInfo) {
    val muxer = mediaMuxer ?: return
    val bytes = ByteArray(info.size)
    outBuf.position(info.offset)
    outBuf.limit(info.offset + info.size)
    outBuf.get(bytes)

    val clonedInfo = MediaCodec.BufferInfo().apply {
      set(0, bytes.size, info.presentationTimeUs, info.flags)
    }

    if (muxerStarted.get()) {
      val trackIdx = if (isVideo) videoTrackIndex else audioTrackIndex
      if (trackIdx >= 0) {
        muxer.writeSampleData(trackIdx, ByteBuffer.wrap(bytes), clonedInfo)
      }
    } else if (pendingPackets.size < 45) {
      pendingPackets.addLast(PendingPacket(isVideo, bytes, clonedInfo))
    }
  }

  private fun encodeVideoFrame(frame: VideoFrame) {
    val i420 = frame.buffer.toI420() ?: return
    try {
      ensureInitialized(i420.width, i420.height, frame.rotation)

      if (thumbnailWritten.compareAndSet(false, true)) {
        saveJpegThumbnail(i420, frame.rotation, thumbnailPath)
      }

      val encoder = videoEncoder ?: return
      val inputIdx = encoder.dequeueInputBuffer(10_000L)
      if (inputIdx >= 0) {
        val image = encoder.getInputImage(inputIdx)
        if (image != null) {
          copyI420ToImage(i420, image, configuredWidth, configuredHeight)
          image.close()
        } else {
          val buf = encoder.getInputBuffer(inputIdx)
          if (buf != null) {
            copyI420ToBuffer(i420, buf, configuredWidth, configuredHeight)
          }
        }
        val ptsUs = getRelativePtsUs(System.nanoTime() / 1000L)
        encoder.queueInputBuffer(inputIdx, 0, (configuredWidth * configuredHeight * 3) / 2, ptsUs, 0)
      }

      drainVideoEncoder(false)
      maybeStartMuxer()
    } finally {
      i420.release()
    }
  }

  private fun handleAudioChunk(data: ByteArray, sampleRate: Int, channels: Int, timestampUs: Long) {
    if (mediaMuxer == null) return
    if (audioEncoder == null && !muxerStarted.get()) {
      ensureAudioEncoder(sampleRate, channels)
    }
    val encoder = audioEncoder ?: return
    var offset = 0
    while (offset < data.size) {
      val inputIdx = encoder.dequeueInputBuffer(5_000L)
      if (inputIdx < 0) break
      val buf = encoder.getInputBuffer(inputIdx) ?: break
      buf.clear()
      val len = (data.size - offset).coerceAtMost(buf.remaining())
      buf.put(data, offset, len)
      val ptsUs = getRelativePtsUs(timestampUs)
      encoder.queueInputBuffer(inputIdx, 0, len, ptsUs, 0)
      offset += len
    }
    drainAudioEncoder(false)
    maybeStartMuxer()
  }

  private fun drainVideoEncoder(endOfStream: Boolean) {
    val encoder = videoEncoder ?: return
    val muxer = mediaMuxer ?: return
    val info = MediaCodec.BufferInfo()

    if (endOfStream) {
      try {
        val idx = encoder.dequeueInputBuffer(10_000L)
        if (idx >= 0) {
          val ptsUs = getRelativePtsUs(System.nanoTime() / 1000L)
          encoder.queueInputBuffer(idx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        }
      } catch (_: Throwable) {}
    }

    while (true) {
      val outIdx = encoder.dequeueOutputBuffer(info, if (endOfStream) 10_000L else 0L)
      if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
        break
      } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        if (videoTrackIndex < 0) {
          videoTrackIndex = muxer.addTrack(encoder.outputFormat)
          videoFormatReadyAtMs = System.currentTimeMillis()
          maybeStartMuxer()
        }
      } else if (outIdx >= 0) {
        val outBuf = encoder.getOutputBuffer(outIdx)
        if (outBuf != null && info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
          writeOrBufferPacket(true, outBuf, info)
        }
        encoder.releaseOutputBuffer(outIdx, false)
        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
      }
    }
  }

  private fun drainAudioEncoder(endOfStream: Boolean) {
    val encoder = audioEncoder ?: return
    val muxer = mediaMuxer ?: return
    val info = MediaCodec.BufferInfo()

    if (endOfStream) {
      try {
        val idx = encoder.dequeueInputBuffer(10_000L)
        if (idx >= 0) {
          val ptsUs = getRelativePtsUs(System.nanoTime() / 1000L)
          encoder.queueInputBuffer(idx, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
        }
      } catch (_: Throwable) {}
    }

    while (true) {
      val outIdx = encoder.dequeueOutputBuffer(info, if (endOfStream) 10_000L else 0L)
      if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
        break
      } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
        if (audioTrackIndex < 0) {
          audioTrackIndex = muxer.addTrack(encoder.outputFormat)
          maybeStartMuxer()
        }
      } else if (outIdx >= 0) {
        val outBuf = encoder.getOutputBuffer(outIdx)
        if (outBuf != null && info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
          writeOrBufferPacket(false, outBuf, info)
        }
        encoder.releaseOutputBuffer(outIdx, false)
        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
      }
    }
  }

  private fun finishEncoding(): RecordingSummary? {
    val durationMs = (System.currentTimeMillis() - startedAtMs).coerceAtLeast(0L)
    try {
      drainVideoEncoder(true)
      drainAudioEncoder(true)
      maybeStartMuxer(forceStart = true)
    } catch (t: Throwable) {
      Log.w(TAG, "Error draining encoders on stop: ${t.message}")
    }

    try {
      videoEncoder?.stop()
    } catch (_: Throwable) {}
    try {
      videoEncoder?.release()
    } catch (_: Throwable) {}
    videoEncoder = null

    try {
      audioEncoder?.stop()
    } catch (_: Throwable) {}
    try {
      audioEncoder?.release()
    } catch (_: Throwable) {}
    audioEncoder = null

    try {
      if (muxerStarted.get()) {
        mediaMuxer?.stop()
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Error stopping muxer: ${t.message}")
    }
    try {
      mediaMuxer?.release()
    } catch (_: Throwable) {}
    mediaMuxer = null
    pendingPackets.clear()

    val mp4File = File(mp4Path)
    if (!mp4File.exists() || mp4File.length() < 1024L) {
      mp4File.delete()
      File(thumbnailPath).delete()
      return null
    }

    return RecordingSummary(
      mp4Path = mp4Path,
      thumbnailPath = thumbnailPath,
      trigger = triggerName,
      durationMs = durationMs,
      sizeBytes = mp4File.length()
    )
  }

  private fun copyI420ToImage(
    src: VideoFrame.I420Buffer,
    image: android.media.Image,
    width: Int,
    height: Int
  ) {
    val planes = image.planes
    copyPlane(src.dataY, src.strideY, planes[0].buffer, planes[0].rowStride, planes[0].pixelStride, width, height)
    copyPlane(src.dataU, src.strideU, planes[1].buffer, planes[1].rowStride, planes[1].pixelStride, width / 2, height / 2)
    copyPlane(src.dataV, src.strideV, planes[2].buffer, planes[2].rowStride, planes[2].pixelStride, width / 2, height / 2)
  }

  private fun copyPlane(
    srcBuf: ByteBuffer,
    srcStride: Int,
    dstBuf: ByteBuffer,
    dstRowStride: Int,
    dstPixelStride: Int,
    width: Int,
    height: Int
  ) {
    val srcDup = srcBuf.duplicate()
    dstBuf.clear()
    val rowBytes = ByteArray(width)
    for (row in 0 until height) {
      srcDup.position(row * srcStride)
      srcDup.get(rowBytes, 0, width)
      val dstRowBase = row * dstRowStride
      if (dstPixelStride == 1) {
        dstBuf.position(dstRowBase)
        dstBuf.put(rowBytes, 0, width)
      } else {
        for (col in 0 until width) {
          dstBuf.put(dstRowBase + col * dstPixelStride, rowBytes[col])
        }
      }
    }
  }

  private fun copyI420ToBuffer(src: VideoFrame.I420Buffer, dst: ByteBuffer, width: Int, height: Int) {
    dst.clear()
    val yDup = src.dataY.duplicate()
    val uDup = src.dataU.duplicate()
    val vDup = src.dataV.duplicate()
    val row = ByteArray(width)
    for (r in 0 until height) {
      yDup.position(r * src.strideY)
      yDup.get(row, 0, width)
      dst.put(row, 0, width)
    }
    val cw = width / 2
    val ch = height / 2
    for (r in 0 until ch) {
      uDup.position(r * src.strideU)
      uDup.get(row, 0, cw)
      dst.put(row, 0, cw)
    }
    for (r in 0 until ch) {
      vDup.position(r * src.strideV)
      vDup.get(row, 0, cw)
      dst.put(row, 0, cw)
    }
  }

  companion object Utils {
    fun saveJpegThumbnail(i420: VideoFrame.I420Buffer, rotation: Int, outputPath: String): Boolean {
      return try {
        val w = i420.width
        val h = i420.height
        val nv21 = ByteArray(w * h + (w * h) / 2)

        val yBuf = i420.dataY.duplicate()
        val uBuf = i420.dataU.duplicate()
        val vBuf = i420.dataV.duplicate()

        var pos = 0
        for (r in 0 until h) {
          yBuf.position(r * i420.strideY)
          yBuf.get(nv21, pos, w)
          pos += w
        }

        val cw = w / 2
        val ch = h / 2
        for (r in 0 until ch) {
          val uRow = r * i420.strideU
          val vRow = r * i420.strideV
          for (c in 0 until cw) {
            nv21[pos++] = vBuf.get(vRow + c)
            nv21[pos++] = uBuf.get(uRow + c)
          }
        }

        val yuv = YuvImage(nv21, ImageFormat.NV21, w, h, null)
        val rawOut = ByteArrayOutputStream()
        yuv.compressToJpeg(Rect(0, 0, w, h), 78, rawOut)
        val rawBytes = rawOut.toByteArray()

        val decoded = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: return false
        val matrix = Matrix().apply {
          if (rotation != 0) postRotate(rotation.toFloat())
        }
        val rotated = Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)
        if (rotated !== decoded) decoded.recycle()

        val targetW = 360
        val targetH = ((rotated.height.toFloat() / rotated.width.toFloat()) * targetW).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(rotated, targetW, targetH, true)
        if (scaled !== rotated) rotated.recycle()

        File(outputPath).parentFile?.mkdirs()
        FileOutputStream(outputPath).use { fos ->
          scaled.compress(Bitmap.CompressFormat.JPEG, 72, fos)
        }
        scaled.recycle()
        true
      } catch (t: Throwable) {
        Log.w(TAG, "Failed to write thumbnail: ${t.message}")
        false
      }
    }
  }
}
