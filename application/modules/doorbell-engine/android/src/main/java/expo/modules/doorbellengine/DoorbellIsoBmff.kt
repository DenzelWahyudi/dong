package expo.modules.doorbellengine

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.Locale

data class Fmp4Sample(
  val bytes: ByteArray,
  val ptsUs: Long,
  val isSync: Boolean
)

data class MfraEntry(
  val time: Long,
  val moofOffset: Long,
  val trafNumber: Int
)

data class BuiltMediaSegment(
  val bytes: ByteArray,
  val videoStartDtsTicks: Long,
  val audioStartDtsTicks: Long,
  val nextVideoDtsTicks: Long,
  val nextAudioDtsTicks: Long,
  val lastVideoDurationTicks: Long,
  val lastAudioDurationTicks: Long,
  val hasVideo: Boolean,
  val hasAudio: Boolean
)

object DoorbellIsoBmff {
  const val VIDEO_TIMESCALE = 90_000L
  const val AAC_SAMPLES_PER_FRAME = 1024L
  private const val SAMPLE_FLAG_SYNC = 0x02000000
  private const val SAMPLE_FLAG_NON_SYNC = 0x01010000

  fun splitAnnexBNalus(data: ByteArray): List<ByteArray> {
    val results = ArrayList<ByteArray>()
    var i = 0
    val len = data.size
    var naluStart = -1

    fun flushNalu(end: Int) {
      if (naluStart >= 0 && end > naluStart) {
        results.add(data.copyOfRange(naluStart, end))
      }
    }

    while (i < len) {
      val startCodeLen = annexBStartCodeLength(data, i)
      if (startCodeLen > 0) {
        flushNalu(i)
        i += startCodeLen
        naluStart = i
      } else {
        i += 1
      }
    }
    if (naluStart >= 0) {
      flushNalu(len)
    } else if (data.isNotEmpty()) {
      results.add(data)
    }
    return results
  }

  private fun annexBStartCodeLength(data: ByteArray, pos: Int): Int {
    if (pos + 3 <= data.size &&
      data[pos] == 0.toByte() &&
      data[pos + 1] == 0.toByte() &&
      data[pos + 2] == 1.toByte()
    ) {
      return 3
    }
    if (pos + 4 <= data.size &&
      data[pos] == 0.toByte() &&
      data[pos + 1] == 0.toByte() &&
      data[pos + 2] == 0.toByte() &&
      data[pos + 3] == 1.toByte()
    ) {
      return 4
    }
    return 0
  }

  fun normalizeVideoSampleToAvcc(raw: ByteArray): ByteArray {
    if (raw.isEmpty()) return raw
    if (annexBStartCodeLength(raw, 0) > 0) {
      val nalus = splitAnnexBNalus(raw)
      if (nalus.isEmpty()) return ByteArray(0)
      var total = 0
      for (nalu in nalus) {
        total += 4 + nalu.size
      }
      val out = ByteArray(total)
      var pos = 0
      for (nalu in nalus) {
        writeInt32BE(out, pos, nalu.size)
        pos += 4
        System.arraycopy(nalu, 0, out, pos, nalu.size)
        pos += nalu.size
      }
      return out
    }
    // Pass through if already 4-byte length-prefixed AVCC.
    var pos = 0
    while (pos + 4 <= raw.size) {
      val naluLen =
        ((raw[pos].toInt() and 0xFF) shl 24) or
          ((raw[pos + 1].toInt() and 0xFF) shl 16) or
          ((raw[pos + 2].toInt() and 0xFF) shl 8) or
          (raw[pos + 3].toInt() and 0xFF)
      if (naluLen <= 0 || pos + 4 + naluLen > raw.size) {
        return ByteArray(0)
      }
      pos += 4 + naluLen
    }
    return if (pos == raw.size) raw else ByteArray(0)
  }

  fun stripAdtsHeaderIfPresent(raw: ByteArray): ByteArray {
    if (raw.size > 7 &&
      (raw[0].toInt() and 0xFF) == 0xFF &&
      (raw[1].toInt() and 0xF6) == 0xF0
    ) {
      val protectionAbsent = raw[1].toInt() and 0x01
      val headerSize = if (protectionAbsent == 1) 7 else 9
      val frameLen =
        ((raw[3].toInt() and 0x03) shl 11) or
          ((raw[4].toInt() and 0xFF) shl 3) or
          ((raw[5].toInt() and 0xE0) ushr 5)
      if (frameLen == raw.size && headerSize < raw.size) {
        return raw.copyOfRange(headerSize, raw.size)
      }
    }
    return raw
  }

  fun buildMimeType(spsList: List<ByteArray>, audioAsc: ByteArray?): String {
    val sps0 = spsList.firstOrNull() ?: return "video/mp4"
    if (sps0.size < 4) return "video/mp4"
    val videoCodec = String.format(
      Locale.US,
      "avc1.%02x%02x%02x",
      sps0[1].toInt() and 0xFF,
      sps0[2].toInt() and 0xFF,
      sps0[3].toInt() and 0xFF
    )
    return if (audioAsc != null && audioAsc.isNotEmpty()) {
      "video/mp4; codecs=\"$videoCodec, ${buildAudioCodecString(audioAsc)}\""
    } else {
      "video/mp4; codecs=\"$videoCodec\""
    }
  }

  private fun buildAudioCodecString(asc: ByteArray): String {
    var aot = (asc[0].toInt() and 0xF8) ushr 3
    if (aot == 31 && asc.size >= 2) {
      aot = 32 + (((asc[0].toInt() and 0x07) shl 3) or ((asc[1].toInt() and 0xE0) ushr 5))
    }
    return "mp4a.40.$aot"
  }

  fun buildInitSegment(
    width: Int,
    height: Int,
    rotation: Int,
    spsList: List<ByteArray>,
    ppsList: List<ByteArray>,
    audioSampleRate: Int,
    audioChannels: Int,
    audioBitrate: Int,
    audioAsc: ByteArray?
  ): ByteArray {
    val hasAudio = audioAsc != null && audioAsc.isNotEmpty()
    val ftyp = box("ftyp") { out ->
      writeAscii(out, "isom")
      writeInt32(out, 0x00000200)
      writeAscii(out, "isom")
      writeAscii(out, "iso6")
      writeAscii(out, "avc1")
      writeAscii(out, "mp41")
    }

    val mvhd = fullBox("mvhd", 0, 0) { out ->
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, 1000)
      writeInt32(out, 0)
      writeInt32(out, 0x00010000)
      writeInt16(out, 0x0100)
      writeZeros(out, 10)
      writeMatrix(out, 0)
      writeZeros(out, 24)
      writeInt32(out, if (hasAudio) 3 else 2)
    }

    val videoTrak = buildVideoTrak(width, height, rotation, spsList, ppsList)
    val audioTrak = if (hasAudio && audioAsc != null) {
      buildAudioTrak(audioSampleRate, audioChannels, audioBitrate, audioAsc)
    } else {
      null
    }

    val mvex = box("mvex") { out ->
      out.write(buildTrex(1, 0))
      if (audioTrak != null) {
        out.write(buildTrex(2, SAMPLE_FLAG_SYNC))
      }
    }

    val moov = box("moov") { out ->
      out.write(mvhd)
      out.write(videoTrak)
      if (audioTrak != null) out.write(audioTrak)
      out.write(mvex)
    }

    return concat(ftyp, moov)
  }

  fun buildMediaSegment(
    seqNumber: Int,
    originUs: Long,
    videoSamples: List<Fmp4Sample>,
    audioSamples: List<Fmp4Sample>,
    videoBaseDtsTicks: Long,
    audioBaseDtsTicks: Long,
    nextVideoPtsUs: Long?,
    fallbackVideoDurationTicks: Long,
    audioSampleRate: Int,
    fallbackAudioDurationTicks: Long
  ): BuiltMediaSegment {
    val vStartDts = if (seqNumber == 1 && videoSamples.isNotEmpty()) {
      ((videoSamples.first().ptsUs - originUs).coerceAtLeast(0L) * VIDEO_TIMESCALE) / 1_000_000L
    } else {
      videoBaseDtsTicks
    }
    val vDurations = LongArray(videoSamples.size)
    val vCtsOffsets = IntArray(videoSamples.size)
    var hasNonZeroCts = false
    var vCursor = vStartDts
    var lastVideoDur = fallbackVideoDurationTicks

    for (i in videoSamples.indices) {
      val sample = videoSamples[i]
      val samplePtsTicks = ((sample.ptsUs - originUs).coerceAtLeast(0L) * VIDEO_TIMESCALE) / 1_000_000L
      val dur = if (i + 1 < videoSamples.size) {
        val nextPts = ((videoSamples[i + 1].ptsUs - originUs).coerceAtLeast(0L) * VIDEO_TIMESCALE) / 1_000_000L
        (nextPts - samplePtsTicks).coerceAtLeast(1L)
      } else if (nextVideoPtsUs != null) {
        val nextPts = ((nextVideoPtsUs - originUs).coerceAtLeast(0L) * VIDEO_TIMESCALE) / 1_000_000L
        (nextPts - samplePtsTicks).coerceAtLeast(1L)
      } else {
        lastVideoDur
      }
      vDurations[i] = dur
      lastVideoDur = dur
      val ctsDiff = (samplePtsTicks - vCursor)
        .coerceIn(Int.MIN_VALUE.toLong(), Int.MAX_VALUE.toLong())
        .toInt()
      if (ctsDiff != 0) hasNonZeroCts = true
      vCtsOffsets[i] = ctsDiff
      vCursor += dur
    }

    val aStartDts = if (seqNumber == 1 && audioSamples.isNotEmpty()) {
      ((audioSamples.first().ptsUs - originUs).coerceAtLeast(0L) * audioSampleRate.toLong()) / 1_000_000L
    } else {
      audioBaseDtsTicks
    }
    val aDurations = LongArray(audioSamples.size)
    var aCursor = aStartDts
    var lastAudioDur = fallbackAudioDurationTicks

    for (i in audioSamples.indices) {
      val sample = audioSamples[i]
      val samplePtsTicks = ((sample.ptsUs - originUs).coerceAtLeast(0L) * audioSampleRate.toLong()) / 1_000_000L
      val dur = if (i + 1 < audioSamples.size) {
        val nextPts = ((audioSamples[i + 1].ptsUs - originUs).coerceAtLeast(0L) * audioSampleRate.toLong()) / 1_000_000L
        val rawDelta = (nextPts - samplePtsTicks).coerceAtLeast(1L)
        if (rawDelta in 960L..1088L) AAC_SAMPLES_PER_FRAME else rawDelta
      } else {
        lastAudioDur
      }
      aDurations[i] = dur
      lastAudioDur = dur
      aCursor += dur
    }

    var videoPayloadSize = 0
    for (s in videoSamples) videoPayloadSize += s.bytes.size
    var audioPayloadSize = 0
    for (s in audioSamples) audioPayloadSize += s.bytes.size

    val mfhd = fullBox("mfhd", 0, 0) { writeInt32(it, seqNumber) }
    var videoDataOffsetPatchPos = -1
    var audioDataOffsetPatchPos = -1

    val moofBody = ByteArrayOutputStream()
    moofBody.write(mfhd)

    if (videoSamples.isNotEmpty()) {
      val tfhd = fullBox("tfhd", 0, 0x020000) { writeInt32(it, 1) }
      val tfdt = fullBox("tfdt", 1, 0) { writeInt64(it, vStartDts) }
      val trunFlags = if (hasNonZeroCts) 0x000F01 else 0x000701
      val trunVersion = if (hasNonZeroCts) 1 else 0
      videoDataOffsetPatchPos = moofBody.size() + 8 + tfhd.size + tfdt.size + 16
      val trun = fullBox("trun", trunVersion, trunFlags) { out ->
        writeInt32(out, videoSamples.size)
        writeInt32(out, 0)
        for (i in videoSamples.indices) {
          writeInt32(out, vDurations[i].toInt())
          writeInt32(out, videoSamples[i].bytes.size)
          writeInt32(out, if (videoSamples[i].isSync) SAMPLE_FLAG_SYNC else SAMPLE_FLAG_NON_SYNC)
          if (hasNonZeroCts) {
            writeInt32(out, vCtsOffsets[i])
          }
        }
      }
      moofBody.write(
        box("traf") { out ->
          out.write(tfhd)
          out.write(tfdt)
          out.write(trun)
        }
      )
    }

    if (audioSamples.isNotEmpty()) {
      val tfhd = fullBox("tfhd", 0, 0x020000) { writeInt32(it, 2) }
      val tfdt = fullBox("tfdt", 1, 0) { writeInt64(it, aStartDts) }
      audioDataOffsetPatchPos = moofBody.size() + 8 + tfhd.size + tfdt.size + 16
      val trun = fullBox("trun", 0, 0x000301) { out ->
        writeInt32(out, audioSamples.size)
        writeInt32(out, 0)
        for (i in audioSamples.indices) {
          writeInt32(out, aDurations[i].toInt())
          writeInt32(out, audioSamples[i].bytes.size)
        }
      }
      moofBody.write(
        box("traf") { out ->
          out.write(tfhd)
          out.write(tfdt)
          out.write(trun)
        }
      )
    }

    val moofBodyBytes = moofBody.toByteArray()
    val moofSize = 8 + moofBodyBytes.size
    val moofOut = ByteArrayOutputStream(moofSize)
    writeInt32(moofOut, moofSize)
    writeAscii(moofOut, "moof")
    moofOut.write(moofBodyBytes)
    val moofBytes = moofOut.toByteArray()

    if (videoDataOffsetPatchPos >= 0) {
      writeInt32BE(moofBytes, 8 + videoDataOffsetPatchPos, moofSize + 8)
    }
    if (audioDataOffsetPatchPos >= 0) {
      writeInt32BE(moofBytes, 8 + audioDataOffsetPatchPos, moofSize + 8 + videoPayloadSize)
    }

    val mdatSize = 8 + videoPayloadSize + audioPayloadSize
    val segment = ByteArray(moofSize + mdatSize)
    var pos = 0
    System.arraycopy(moofBytes, 0, segment, pos, moofSize)
    pos += moofSize
    writeInt32BE(segment, pos, mdatSize)
    pos += 4
    segment[pos++] = 'm'.code.toByte()
    segment[pos++] = 'd'.code.toByte()
    segment[pos++] = 'a'.code.toByte()
    segment[pos++] = 't'.code.toByte()

    for (s in videoSamples) {
      System.arraycopy(s.bytes, 0, segment, pos, s.bytes.size)
      pos += s.bytes.size
    }
    for (s in audioSamples) {
      System.arraycopy(s.bytes, 0, segment, pos, s.bytes.size)
      pos += s.bytes.size
    }

    return BuiltMediaSegment(
      bytes = segment,
      videoStartDtsTicks = vStartDts,
      audioStartDtsTicks = aStartDts,
      nextVideoDtsTicks = vCursor,
      nextAudioDtsTicks = aCursor,
      lastVideoDurationTicks = lastVideoDur,
      lastAudioDurationTicks = lastAudioDur,
      hasVideo = videoSamples.isNotEmpty(),
      hasAudio = audioSamples.isNotEmpty()
    )
  }

  fun buildMfraBox(videoEntries: List<MfraEntry>, audioEntries: List<MfraEntry>): ByteArray {
    val body = ByteArrayOutputStream()
    if (videoEntries.isNotEmpty()) {
      body.write(buildTfraBox(1, videoEntries))
    }
    if (audioEntries.isNotEmpty()) {
      body.write(buildTfraBox(2, audioEntries))
    }
    val payloadWithoutMfro = body.toByteArray()
    val mfraSize = 8 + payloadWithoutMfro.size + 16
    val mfro = fullBox("mfro", 0, 0) { out ->
      writeInt32(out, mfraSize)
    }
    val out = ByteArrayOutputStream(mfraSize)
    writeInt32(out, mfraSize)
    writeAscii(out, "mfra")
    out.write(payloadWithoutMfro)
    out.write(mfro)
    return out.toByteArray()
  }

  private fun buildTfraBox(trackId: Int, entries: List<MfraEntry>): ByteArray {
    return fullBox("tfra", 1, 0) { out ->
      writeInt32(out, trackId)
      writeInt32(out, 0) // 1-byte traf/trun/sample numbers
      writeInt32(out, entries.size)
      for (entry in entries) {
        writeInt64(out, entry.time)
        writeInt64(out, entry.moofOffset)
        out.write(entry.trafNumber and 0xFF)
        out.write(1)
        out.write(1)
      }
    }
  }

  private fun buildVideoTrak(
    width: Int,
    height: Int,
    rotation: Int,
    spsList: List<ByteArray>,
    ppsList: List<ByteArray>
  ): ByteArray {
    val tkhd = fullBox("tkhd", 0, 0x000003) { out ->
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, 1)
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeZeros(out, 8)
      writeInt16(out, 0)
      writeInt16(out, 0)
      writeInt16(out, 0)
      writeInt16(out, 0)
      writeMatrix(out, rotation)
      writeInt32(out, width shl 16)
      writeInt32(out, height shl 16)
    }

    val mdhd = fullBox("mdhd", 0, 0) { out ->
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, VIDEO_TIMESCALE.toInt())
      writeInt32(out, 0)
      writeInt16(out, 0x55C4)
      writeInt16(out, 0)
    }

    val hdlr = fullBox("hdlr", 0, 0) { out ->
      writeInt32(out, 0)
      writeAscii(out, "vide")
      writeZeros(out, 12)
      writeAscii(out, "VideoHandler")
      out.write(0)
    }

    val vmhd = fullBox("vmhd", 0, 1) { out ->
      writeInt16(out, 0)
      writeZeros(out, 6)
    }

    val avcC = box("avcC") { out ->
      val sps0 = spsList.first()
      out.write(1)
      out.write(sps0[1].toInt() and 0xFF)
      out.write(sps0[2].toInt() and 0xFF)
      out.write(sps0[3].toInt() and 0xFF)
      out.write(0xFF)
      out.write(0xE0 or (spsList.size and 0x1F))
      for (sps in spsList) {
        writeInt16(out, sps.size)
        out.write(sps)
      }
      out.write(ppsList.size and 0xFF)
      for (pps in ppsList) {
        writeInt16(out, pps.size)
        out.write(pps)
      }
    }

    val avc1 = box("avc1") { out ->
      writeZeros(out, 6)
      writeInt16(out, 1)
      writeZeros(out, 16)
      writeInt16(out, width)
      writeInt16(out, height)
      writeInt32(out, 0x00480000)
      writeInt32(out, 0x00480000)
      writeInt32(out, 0)
      writeInt16(out, 1)
      writeZeros(out, 32)
      writeInt16(out, 0x0018)
      writeInt16(out, 0xFFFF)
      out.write(avcC)
    }

    val stsd = fullBox("stsd", 0, 0) { out ->
      writeInt32(out, 1)
      out.write(avc1)
    }

    val stbl = box("stbl") { out ->
      out.write(stsd)
      out.write(emptyStts())
      out.write(emptyStsc())
      out.write(emptyStsz())
      out.write(emptyStco())
    }

    val minf = box("minf") { out ->
      out.write(vmhd)
      out.write(buildDinf())
      out.write(stbl)
    }

    val mdia = box("mdia") { out ->
      out.write(mdhd)
      out.write(hdlr)
      out.write(minf)
    }

    return box("trak") { out ->
      out.write(tkhd)
      out.write(mdia)
    }
  }

  private fun buildAudioTrak(
    sampleRate: Int,
    channels: Int,
    bitrate: Int,
    asc: ByteArray
  ): ByteArray {
    val tkhd = fullBox("tkhd", 0, 0x000003) { out ->
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, 2)
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeZeros(out, 8)
      writeInt16(out, 0)
      writeInt16(out, 0)
      writeInt16(out, 0x0100)
      writeInt16(out, 0)
      writeMatrix(out, 0)
      writeInt32(out, 0)
      writeInt32(out, 0)
    }

    val mdhd = fullBox("mdhd", 0, 0) { out ->
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, sampleRate)
      writeInt32(out, 0)
      writeInt16(out, 0x55C4)
      writeInt16(out, 0)
    }

    val hdlr = fullBox("hdlr", 0, 0) { out ->
      writeInt32(out, 0)
      writeAscii(out, "soun")
      writeZeros(out, 12)
      writeAscii(out, "SoundHandler")
      out.write(0)
    }

    val smhd = fullBox("smhd", 0, 0) { out ->
      writeInt16(out, 0)
      writeInt16(out, 0)
    }

    val esds = fullBox("esds", 0, 0) { out ->
      val dsi = ByteArrayOutputStream().apply {
        write(0x05)
        writeDescriptorLength(this, asc.size)
        write(asc)
      }.toByteArray()

      val dcd = ByteArrayOutputStream().apply {
        write(0x04)
        writeDescriptorLength(this, 13 + dsi.size)
        write(0x40)
        write(0x15)
        write(0); write(0); write(0)
        writeInt32(this, bitrate.coerceAtLeast(16_000))
        writeInt32(this, bitrate.coerceAtLeast(16_000))
        write(dsi)
      }.toByteArray()

      val sl = byteArrayOf(0x06, 0x01, 0x02)

      out.write(0x03)
      writeDescriptorLength(out, 3 + dcd.size + sl.size)
      writeInt16(out, 2)
      out.write(0)
      out.write(dcd)
      out.write(sl)
    }

    val mp4a = box("mp4a") { out ->
      writeZeros(out, 6)
      writeInt16(out, 1)
      writeZeros(out, 8)
      writeInt16(out, channels)
      writeInt16(out, 16)
      writeInt16(out, 0)
      writeInt16(out, 0)
      writeInt32(out, sampleRate shl 16)
      out.write(esds)
    }

    val stsd = fullBox("stsd", 0, 0) { out ->
      writeInt32(out, 1)
      out.write(mp4a)
    }

    val stbl = box("stbl") { out ->
      out.write(stsd)
      out.write(emptyStts())
      out.write(emptyStsc())
      out.write(emptyStsz())
      out.write(emptyStco())
    }

    val minf = box("minf") { out ->
      out.write(smhd)
      out.write(buildDinf())
      out.write(stbl)
    }

    val mdia = box("mdia") { out ->
      out.write(mdhd)
      out.write(hdlr)
      out.write(minf)
    }

    return box("trak") { out ->
      out.write(tkhd)
      out.write(mdia)
    }
  }

  private fun buildDinf(): ByteArray {
    val url = fullBox("url ", 0, 1) {}
    val dref = fullBox("dref", 0, 0) { out ->
      writeInt32(out, 1)
      out.write(url)
    }
    return box("dinf") { out -> out.write(dref) }
  }

  private fun buildTrex(trackId: Int, defaultSampleFlags: Int): ByteArray {
    return fullBox("trex", 0, 0) { out ->
      writeInt32(out, trackId)
      writeInt32(out, 1)
      writeInt32(out, 0)
      writeInt32(out, 0)
      writeInt32(out, defaultSampleFlags)
    }
  }

  private fun emptyStts() = fullBox("stts", 0, 0) { writeInt32(it, 0) }
  private fun emptyStsc() = fullBox("stsc", 0, 0) { writeInt32(it, 0) }
  private fun emptyStsz() = fullBox("stsz", 0, 0) { writeInt32(it, 0); writeInt32(it, 0) }
  private fun emptyStco() = fullBox("stco", 0, 0) { writeInt32(it, 0) }

  private fun box(type: String, writer: (ByteArrayOutputStream) -> Unit): ByteArray {
    val body = ByteArrayOutputStream()
    writer(body)
    val payload = body.toByteArray()
    val out = ByteArrayOutputStream(8 + payload.size)
    writeInt32(out, 8 + payload.size)
    writeAscii(out, type)
    out.write(payload)
    return out.toByteArray()
  }

  private fun fullBox(
    type: String,
    version: Int,
    flags: Int,
    writer: (ByteArrayOutputStream) -> Unit
  ): ByteArray {
    return box(type) { out ->
      out.write(version and 0xFF)
      out.write((flags ushr 16) and 0xFF)
      out.write((flags ushr 8) and 0xFF)
      out.write(flags and 0xFF)
      writer(out)
    }
  }

  private fun concat(a: ByteArray, b: ByteArray): ByteArray {
    val out = ByteArray(a.size + b.size)
    System.arraycopy(a, 0, out, 0, a.size)
    System.arraycopy(b, 0, out, a.size, b.size)
    return out
  }

  private fun writeAscii(out: ByteArrayOutputStream, text: String) {
    out.write(text.toByteArray(StandardCharsets.US_ASCII))
  }

  private fun writeInt16(out: ByteArrayOutputStream, value: Int) {
    out.write((value ushr 8) and 0xFF)
    out.write(value and 0xFF)
  }

  private fun writeInt32(out: ByteArrayOutputStream, value: Int) {
    out.write((value ushr 24) and 0xFF)
    out.write((value ushr 16) and 0xFF)
    out.write((value ushr 8) and 0xFF)
    out.write(value and 0xFF)
  }

  private fun writeInt64(out: ByteArrayOutputStream, value: Long) {
    writeInt32(out, (value ushr 32).toInt())
    writeInt32(out, value.toInt())
  }

  private fun writeZeros(out: ByteArrayOutputStream, count: Int) {
    for (i in 0 until count) out.write(0)
  }

  private fun writeDescriptorLength(out: ByteArrayOutputStream, length: Int) {
    if (length < 0x80) {
      out.write(length)
      return
    }
    out.write(0x80 or ((length ushr 21) and 0x7F))
    out.write(0x80 or ((length ushr 14) and 0x7F))
    out.write(0x80 or ((length ushr 7) and 0x7F))
    out.write(length and 0x7F)
  }

  private fun writeMatrix(out: ByteArrayOutputStream, rotation: Int) {
    val (a, b, c, d) = when (rotation) {
      90 -> intArrayOf(0, 0x00010000, -0x00010000, 0)
      180 -> intArrayOf(-0x00010000, 0, 0, -0x00010000)
      270 -> intArrayOf(0, -0x00010000, 0x00010000, 0)
      else -> intArrayOf(0x00010000, 0, 0, 0x00010000)
    }
    writeInt32(out, a)
    writeInt32(out, b)
    writeInt32(out, 0)
    writeInt32(out, c)
    writeInt32(out, d)
    writeInt32(out, 0)
    writeInt32(out, 0)
    writeInt32(out, 0)
    writeInt32(out, 0x40000000)
  }

  private fun writeInt32BE(dst: ByteArray, offset: Int, value: Int) {
    dst[offset] = ((value ushr 24) and 0xFF).toByte()
    dst[offset + 1] = ((value ushr 16) and 0xFF).toByte()
    dst[offset + 2] = ((value ushr 8) and 0xFF).toByte()
    dst[offset + 3] = (value and 0xFF).toByte()
  }
}
