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
import android.util.Log
import org.webrtc.VideoFrame
import org.webrtc.YuvHelper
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
  val sizeBytes: Long,
  val mimeType: String
)

class DoorbellMp4Recorder {
  companion object {
    private const val TAG = "DoorbellMp4Recorder"
    private const val VIDEO_MIME = MediaFormat.MIMETYPE_VIDEO_AVC
    private const val AUDIO_MIME = MediaFormat.MIMETYPE_AUDIO_AAC
    private const val VIDEO_BITRATE = 1_200_000
    private const val VIDEO_FPS = 20
    private const val VIDEO_KEYFRAME_INTERVAL_SEC = 1
    private const val AUDIO_BITRATE = 64_000
    private const val AUDIO_WAIT_TIMEOUT_MS = 450L
    private const val MAX_PENDING_PACKETS = 120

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

  private data class PendingPacket(
    val isVideo: Boolean,
    val bytes: ByteArray,
    val ptsUs: Long,
    val isSync: Boolean
  )

  private val executor = Executors.newSingleThreadExecutor()
  private val active = AtomicBoolean(false)
  private val thumbnailWritten = AtomicBoolean(false)
  private val pendingVideoFrames = AtomicInteger(0)

  private val pendingPackets = ArrayDeque<PendingPacket>()
  private val currentVideoSamples = ArrayList<Fmp4Sample>()
  private val currentAudioSamples = ArrayList<Fmp4Sample>()
  private val videoMfraEntries = ArrayList<MfraEntry>()
  private val audioMfraEntries = ArrayList<MfraEntry>()

  private var mp4Path: String = ""
  private var thumbnailPath: String = ""
  private var triggerName: String = "manual"
  private var startedAtMs: Long = 0L
  private var videoFormatReadyAtMs: Long = 0L
  private var basePtsUs: Long = -1L

  private var videoEncoder: MediaCodec? = null
  private var audioEncoder: MediaCodec? = null
  private var outputStream: FileOutputStream? = null

  private var configuredSrcWidth = 0
  private var configuredSrcHeight = 0
  private var configuredWidth = 0
  private var configuredHeight = 0
  private var configuredRotation = 0
  private var rotatedI420Buffer: ByteBuffer? = null
  private var audioSampleRate = 48000
  private var audioChannels = 1

  private var videoSpsList: List<ByteArray> = emptyList()
  private var videoPpsList: List<ByteArray> = emptyList()
  private var audioAsc: ByteArray? = null
  private var audioDisabled = false
  private var initWritten = false
  private var hasAudioTrack = false
  private var codecMimeType = "video/mp4"

  private var originUs = Long.MIN_VALUE
  private var seqNumber = 1
  private var fileOffset = 0L
  private var videoBaseDtsTicks = 0L
  private var audioBaseDtsTicks = 0L
  private var lastVideoDurationTicks = (DoorbellIsoBmff.VIDEO_TIMESCALE / VIDEO_FPS.toLong()).coerceAtLeast(1L)
  private var lastAudioDurationTicks = DoorbellIsoBmff.AAC_SAMPLES_PER_FRAME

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
    this.configuredSrcWidth = 0
    this.configuredSrcHeight = 0
    this.configuredWidth = 0
    this.configuredHeight = 0
    this.configuredRotation = 0
    this.rotatedI420Buffer = null
    this.audioSampleRate = 48000
    this.audioChannels = 1
    this.videoSpsList = emptyList()
    this.videoPpsList = emptyList()
    this.audioAsc = null
    this.audioDisabled = false
    this.initWritten = false
    this.hasAudioTrack = false
    this.codecMimeType = "video/mp4"
    this.originUs = Long.MIN_VALUE
    this.seqNumber = 1
    this.fileOffset = 0L
    this.videoBaseDtsTicks = 0L
    this.audioBaseDtsTicks = 0L
    this.lastVideoDurationTicks = (DoorbellIsoBmff.VIDEO_TIMESCALE / VIDEO_FPS.toLong()).coerceAtLeast(1L)
    this.lastAudioDurationTicks = DoorbellIsoBmff.AAC_SAMPLES_PER_FRAME
    this.thumbnailWritten.set(false)
    this.pendingVideoFrames.set(0)
    this.pendingPackets.clear()
    this.currentVideoSamples.clear()
    this.currentAudioSamples.clear()
    this.videoMfraEntries.clear()
    this.audioMfraEntries.clear()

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

  private fun normalizeRotation(rotation: Int): Int {
    val normalized = ((rotation % 360) + 360) % 360
    return when (normalized) {
      90, 180, 270 -> normalized
      else -> 0
    }
  }

  private fun ensureInitialized(srcWidth: Int, srcHeight: Int, normalizedRotation: Int) {
    if (videoEncoder != null) return

    val evenSrcW = (srcWidth and 1.inv()).coerceAtLeast(16)
    val evenSrcH = (srcHeight and 1.inv()).coerceAtLeast(16)
    val swapDimensions = normalizedRotation == 90 || normalizedRotation == 270

    configuredSrcWidth = evenSrcW
    configuredSrcHeight = evenSrcH
    configuredRotation = normalizedRotation
    configuredWidth = if (swapDimensions) evenSrcH else evenSrcW
    configuredHeight = if (swapDimensions) evenSrcW else evenSrcH

    val vFormat = MediaFormat.createVideoFormat(VIDEO_MIME, configuredWidth, configuredHeight).apply {
      setInteger(
        MediaFormat.KEY_COLOR_FORMAT,
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible
      )
      setInteger(MediaFormat.KEY_BIT_RATE, VIDEO_BITRATE)
      setInteger(MediaFormat.KEY_FRAME_RATE, VIDEO_FPS)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, VIDEO_KEYFRAME_INTERVAL_SEC)
    }

    val vCodec = MediaCodec.createEncoderByType(VIDEO_MIME)
    vCodec.configure(vFormat, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    vCodec.start()
    videoEncoder = vCodec

    if (normalizedRotation != 0) {
      rotatedI420Buffer = ByteBuffer.allocateDirect((configuredWidth * configuredHeight * 3) / 2)
    }
  }

  private fun ensureAudioEncoder(sampleRate: Int, channels: Int) {
    if (audioEncoder != null || videoEncoder == null || initWritten || audioDisabled) return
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

  private fun readFormatBuffer(format: MediaFormat, key: String): ByteArray? {
    if (!format.containsKey(key)) return null
    val buf = format.getByteBuffer(key) ?: return null
    val dup = buf.duplicate()
    val bytes = ByteArray(dup.remaining())
    dup.get(bytes)
    return bytes
  }

  private fun captureVideoCsd(bytes: ByteArray) {
    if (videoSpsList.isNotEmpty() && videoPpsList.isNotEmpty()) return
    val nalus = DoorbellIsoBmff.splitAnnexBNalus(bytes)
    val sps = nalus.filter { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 7 }
    val pps = nalus.filter { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 8 }
    if (sps.isNotEmpty()) videoSpsList = sps
    if (pps.isNotEmpty()) videoPpsList = pps
    if (videoSpsList.isNotEmpty() && videoPpsList.isNotEmpty() && videoFormatReadyAtMs == 0L) {
      videoFormatReadyAtMs = System.currentTimeMillis()
    }
  }

  private fun captureVideoFormat(format: MediaFormat) {
    val csd0 = readFormatBuffer(format, "csd-0")
    val csd1 = readFormatBuffer(format, "csd-1")
    val combined = ArrayList<ByteArray>()
    if (csd0 != null) combined.addAll(DoorbellIsoBmff.splitAnnexBNalus(csd0))
    if (csd1 != null) combined.addAll(DoorbellIsoBmff.splitAnnexBNalus(csd1))
    val sps = combined.filter { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 7 }
    val pps = combined.filter { it.isNotEmpty() && (it[0].toInt() and 0x1F) == 8 }
    if (sps.isNotEmpty()) videoSpsList = sps
    if (pps.isNotEmpty()) videoPpsList = pps
    if (videoSpsList.isNotEmpty() && videoPpsList.isNotEmpty() && videoFormatReadyAtMs == 0L) {
      videoFormatReadyAtMs = System.currentTimeMillis()
    }
  }

  private fun captureAudioFormat(format: MediaFormat) {
    if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
      audioSampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    }
    if (format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
      audioChannels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    }
    val asc = readFormatBuffer(format, "csd-0")
    if (asc != null && asc.isNotEmpty()) {
      audioAsc = asc
    }
  }

  private fun maybeWriteInitSegment(forceStart: Boolean = false) {
    if (initWritten) return
    if (videoSpsList.isEmpty() || videoPpsList.isEmpty()) return

    val currentAsc = audioAsc
    val timedOutWaitingAudio = videoFormatReadyAtMs > 0L &&
      (System.currentTimeMillis() - videoFormatReadyAtMs >= AUDIO_WAIT_TIMEOUT_MS)

    val readyWithoutAudio = (forceStart || timedOutWaitingAudio) && currentAsc == null
    if (currentAsc == null && !readyWithoutAudio) {
      return
    }
    if (readyWithoutAudio) {
      audioDisabled = true
    }

    val finalAsc = if (audioDisabled) null else currentAsc
    hasAudioTrack = finalAsc != null && finalAsc.isNotEmpty()
    codecMimeType = DoorbellIsoBmff.buildMimeType(videoSpsList, finalAsc)

    val initBytes = DoorbellIsoBmff.buildInitSegment(
      width = configuredWidth,
      height = configuredHeight,
      spsList = videoSpsList,
      ppsList = videoPpsList,
      audioSampleRate = audioSampleRate,
      audioChannels = audioChannels,
      audioBitrate = AUDIO_BITRATE,
      audioAsc = finalAsc
    )

    val fos = FileOutputStream(mp4Path, false)
    fos.write(initBytes)
    fos.flush()
    outputStream = fos
    fileOffset = initBytes.size.toLong()
    initWritten = true

    while (pendingPackets.isNotEmpty()) {
      val pkt = pendingPackets.removeFirst()
      if (pkt.isVideo) {
        appendVideoSample(pkt.bytes, pkt.ptsUs, pkt.isSync)
      } else {
        appendAudioSample(pkt.bytes, pkt.ptsUs)
      }
    }
  }

  private fun bufferOrAppendPacket(
    isVideo: Boolean,
    outBuf: ByteBuffer,
    info: MediaCodec.BufferInfo
  ) {
    val raw = ByteArray(info.size)
    outBuf.position(info.offset)
    outBuf.limit(info.offset + info.size)
    outBuf.get(raw)

    val isSync = isVideo && (info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0
    val ptsUs = info.presentationTimeUs.coerceAtLeast(0L)

    if (initWritten) {
      if (isVideo) {
        appendVideoSample(raw, ptsUs, isSync)
      } else {
        appendAudioSample(raw, ptsUs)
      }
    } else if (pendingPackets.size < MAX_PENDING_PACKETS) {
      pendingPackets.addLast(PendingPacket(isVideo, raw, ptsUs, isSync))
    }
  }

  private fun appendVideoSample(raw: ByteArray, ptsUs: Long, isSync: Boolean) {
    val avcc = DoorbellIsoBmff.normalizeVideoSampleToAvcc(raw)
    if (avcc.isEmpty()) return

    if (originUs == Long.MIN_VALUE) {
      if (!isSync) return
      originUs = ptsUs
      currentAudioSamples.removeAll { it.ptsUs < originUs }
    } else if (isSync && currentVideoSamples.isNotEmpty()) {
      flushCurrentFragment(nextVideoPtsUs = ptsUs)
    }

    currentVideoSamples.add(Fmp4Sample(avcc, ptsUs, isSync))
  }

  private fun appendAudioSample(raw: ByteArray, ptsUs: Long) {
    if (!hasAudioTrack) return
    val aac = DoorbellIsoBmff.stripAdtsHeaderIfPresent(raw)
    if (aac.isEmpty()) return
    if (originUs != Long.MIN_VALUE && ptsUs < originUs) return
    currentAudioSamples.add(Fmp4Sample(aac, ptsUs, true))
  }

  private fun flushCurrentFragment(nextVideoPtsUs: Long?) {
    val fos = outputStream ?: return
    if (originUs == Long.MIN_VALUE) return
    if (currentVideoSamples.isEmpty() && currentAudioSamples.isEmpty()) return

    val frag = DoorbellIsoBmff.buildMediaSegment(
      seqNumber = seqNumber,
      originUs = originUs,
      videoSamples = currentVideoSamples,
      audioSamples = currentAudioSamples,
      videoBaseDtsTicks = videoBaseDtsTicks,
      audioBaseDtsTicks = audioBaseDtsTicks,
      nextVideoPtsUs = nextVideoPtsUs,
      fallbackVideoDurationTicks = lastVideoDurationTicks,
      audioSampleRate = audioSampleRate,
      fallbackAudioDurationTicks = lastAudioDurationTicks
    )

    val moofOffset = fileOffset
    if (frag.hasVideo) {
      videoMfraEntries.add(MfraEntry(frag.videoStartDtsTicks, moofOffset, trafNumber = 1))
    }
    if (frag.hasAudio) {
      audioMfraEntries.add(
        MfraEntry(frag.audioStartDtsTicks, moofOffset, trafNumber = if (frag.hasVideo) 2 else 1)
      )
    }

    // Flush once per ~1s fragment so power loss preserves all completed segments.
    fos.write(frag.bytes)
    fos.flush()
    fileOffset += frag.bytes.size.toLong()

    seqNumber += 1
    videoBaseDtsTicks = frag.nextVideoDtsTicks
    audioBaseDtsTicks = frag.nextAudioDtsTicks
    lastVideoDurationTicks = frag.lastVideoDurationTicks
    lastAudioDurationTicks = frag.lastAudioDurationTicks
    currentVideoSamples.clear()
    currentAudioSamples.clear()
  }

  private fun encodeVideoFrame(frame: VideoFrame) {
    val i420 = frame.buffer.toI420() ?: return
    try {
      val normalizedRotation = normalizeRotation(frame.rotation)
      ensureInitialized(i420.width, i420.height, normalizedRotation)

      if (thumbnailWritten.compareAndSet(false, true)) {
        saveJpegThumbnail(i420, normalizedRotation, thumbnailPath)
      }

      val encoder = videoEncoder ?: return
      val evenSrcW = i420.width and 1.inv()
      val evenSrcH = i420.height and 1.inv()
      if (
        normalizedRotation != configuredRotation ||
        evenSrcW != configuredSrcWidth ||
        evenSrcH != configuredSrcHeight
      ) {
        drainVideoEncoder(false)
        maybeWriteInitSegment()
        return
      }

      val rotatedDst = if (configuredRotation != 0) {
        rotatedI420Buffer ?: return
      } else {
        null
      }

      val inputIdx = encoder.dequeueInputBuffer(10_000L)
      if (inputIdx >= 0) {
        val ySrc: ByteBuffer
        val uSrc: ByteBuffer
        val vSrc: ByteBuffer
        val yStride: Int
        val uStride: Int
        val vStride: Int

        if (rotatedDst != null) {
          rotatedDst.clear()
          YuvHelper.I420Rotate(
            i420.dataY,
            i420.strideY,
            i420.dataU,
            i420.strideU,
            i420.dataV,
            i420.strideV,
            rotatedDst,
            configuredSrcWidth,
            configuredSrcHeight,
            configuredRotation
          )
          val ySize = configuredWidth * configuredHeight
          val uvSize = (configuredWidth / 2) * (configuredHeight / 2)
          rotatedDst.position(0)
          ySrc = rotatedDst.slice()
          rotatedDst.position(ySize)
          uSrc = rotatedDst.slice()
          rotatedDst.position(ySize + uvSize)
          vSrc = rotatedDst.slice()
          yStride = configuredWidth
          uStride = configuredWidth / 2
          vStride = configuredWidth / 2
        } else {
          ySrc = i420.dataY
          uSrc = i420.dataU
          vSrc = i420.dataV
          yStride = i420.strideY
          uStride = i420.strideU
          vStride = i420.strideV
        }

        val image = encoder.getInputImage(inputIdx)
        if (image != null) {
          copyPlanesToImage(
            ySrc, yStride,
            uSrc, uStride,
            vSrc, vStride,
            image,
            configuredWidth,
            configuredHeight
          )
          image.close()
        } else {
          val buf = encoder.getInputBuffer(inputIdx)
          if (buf != null) {
            if (rotatedDst != null) {
              rotatedDst.clear()
              buf.clear()
              buf.put(rotatedDst)
            } else {
              copyI420ToBuffer(i420, buf, configuredWidth, configuredHeight)
            }
          }
        }
        val ptsUs = getRelativePtsUs(System.nanoTime() / 1000L)
        encoder.queueInputBuffer(inputIdx, 0, (configuredWidth * configuredHeight * 3) / 2, ptsUs, 0)
      }

      drainVideoEncoder(false)
      maybeWriteInitSegment()
    } finally {
      i420.release()
    }
  }

  private fun handleAudioChunk(data: ByteArray, sampleRate: Int, channels: Int, timestampUs: Long) {
    if (videoEncoder == null || audioDisabled) return
    if (audioEncoder == null && !initWritten) {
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
    maybeWriteInitSegment()
  }

  private fun drainVideoEncoder(endOfStream: Boolean) {
    val encoder = videoEncoder ?: return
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
        captureVideoFormat(encoder.outputFormat)
        maybeWriteInitSegment()
      } else if (outIdx >= 0) {
        val outBuf = encoder.getOutputBuffer(outIdx)
        if (outBuf != null && info.size > 0) {
          if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
            val csd = ByteArray(info.size)
            outBuf.position(info.offset)
            outBuf.limit(info.offset + info.size)
            outBuf.get(csd)
            captureVideoCsd(csd)
            maybeWriteInitSegment()
          } else {
            bufferOrAppendPacket(true, outBuf, info)
          }
        }
        encoder.releaseOutputBuffer(outIdx, false)
        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
      }
    }
  }

  private fun drainAudioEncoder(endOfStream: Boolean) {
    val encoder = audioEncoder ?: return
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
        captureAudioFormat(encoder.outputFormat)
        maybeWriteInitSegment()
      } else if (outIdx >= 0) {
        val outBuf = encoder.getOutputBuffer(outIdx)
        if (outBuf != null && info.size > 0) {
          if ((info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0) {
            if (audioAsc == null) {
              val csd = ByteArray(info.size)
              outBuf.position(info.offset)
              outBuf.limit(info.offset + info.size)
              outBuf.get(csd)
              if (csd.isNotEmpty()) audioAsc = csd
            }
            maybeWriteInitSegment()
          } else {
            bufferOrAppendPacket(false, outBuf, info)
          }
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
      maybeWriteInitSegment(forceStart = true)
      if (initWritten) {
        flushCurrentFragment(nextVideoPtsUs = null)
        val mfra = DoorbellIsoBmff.buildMfraBox(videoMfraEntries, audioMfraEntries)
        outputStream?.write(mfra)
        outputStream?.flush()
        fileOffset += mfra.size.toLong()
      }
    } catch (t: Throwable) {
      Log.w(TAG, "Error finalizing fMP4 recording: ${t.message}")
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
      outputStream?.close()
    } catch (_: Throwable) {}
    outputStream = null
    rotatedI420Buffer = null
    pendingPackets.clear()
    currentVideoSamples.clear()
    currentAudioSamples.clear()
    videoMfraEntries.clear()
    audioMfraEntries.clear()

    val mp4File = File(mp4Path)
    if (!initWritten || !mp4File.exists() || mp4File.length() < 1024L) {
      mp4File.delete()
      File(thumbnailPath).delete()
      return null
    }

    return RecordingSummary(
      mp4Path = mp4Path,
      thumbnailPath = thumbnailPath,
      trigger = triggerName,
      durationMs = durationMs,
      sizeBytes = mp4File.length(),
      mimeType = codecMimeType
    )
  }

  private fun copyPlanesToImage(
    srcY: ByteBuffer,
    srcStrideY: Int,
    srcU: ByteBuffer,
    srcStrideU: Int,
    srcV: ByteBuffer,
    srcStrideV: Int,
    image: android.media.Image,
    width: Int,
    height: Int
  ) {
    val planes = image.planes
    copyPlane(srcY, srcStrideY, planes[0].buffer, planes[0].rowStride, planes[0].pixelStride, width, height)
    copyPlane(srcU, srcStrideU, planes[1].buffer, planes[1].rowStride, planes[1].pixelStride, width / 2, height / 2)
    copyPlane(srcV, srcStrideV, planes[2].buffer, planes[2].rowStride, planes[2].pixelStride, width / 2, height / 2)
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
}
