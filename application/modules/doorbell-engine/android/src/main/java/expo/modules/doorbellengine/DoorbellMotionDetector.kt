package expo.modules.doorbellengine

import org.webrtc.VideoFrame
import kotlin.math.abs

class DoorbellMotionDetector(
  private val onMotionDetected: (Double, Long) -> Unit
) {
  companion object {
    private const val GRID_COLS = 16
    private const val GRID_ROWS = 12
    private const val COOLDOWN_MS = 1600L
  }

  @Volatile var enabled: Boolean = false
  @Volatile var sensitivity: Double = 60.0
  @Volatile var intervalMs: Int = 450

  private var prevGrid: IntArray? = null
  private var lastCheckedAtMs: Long = 0L
  private var lastTriggeredAtMs: Long = 0L

  fun reset() {
    prevGrid = null
  }

  fun processFrame(frame: VideoFrame) {
    if (!enabled) {
      prevGrid = null
      return
    }

    val now = System.currentTimeMillis()
    if (now - lastCheckedAtMs < intervalMs.coerceAtLeast(150)) {
      return
    }
    lastCheckedAtMs = now

    val i420 = frame.buffer.toI420() ?: return
    try {
      val width = i420.width
      val height = i420.height
      if (width < GRID_COLS || height < GRID_ROWS) return

      val yBuf = i420.dataY
      val yStride = i420.strideY
      val current = IntArray(GRID_COLS * GRID_ROWS)

      var idx = 0
      for (r in 0 until GRID_ROWS) {
        val py = (r * height) / GRID_ROWS
        val rowOffset = py * yStride
        for (c in 0 until GRID_COLS) {
          val px = (c * width) / GRID_COLS
          val sample = yBuf.get(rowOffset + px).toInt() and 0xFF
          current[idx++] = sample
        }
      }

      val previous = prevGrid
      prevGrid = current
      if (previous == null) return

      var totalDiff = 0
      var activeCells = 0
      for (i in current.indices) {
        val diff = abs(current[i] - previous[i])
        totalDiff += diff
        if (diff > 18) {
          activeCells++
        }
      }

      val meanDiff = totalDiff.toDouble() / current.size.toDouble()
      val clampedSens = sensitivity.coerceIn(5.0, 100.0)
      val diffThreshold = 26.0 - (clampedSens * 0.21)
      val minChangedCells = if (clampedSens > 75.0) 8 else 14

      if ((meanDiff >= diffThreshold || activeCells >= minChangedCells) &&
          (now - lastTriggeredAtMs >= COOLDOWN_MS)) {
        lastTriggeredAtMs = now
        onMotionDetected(meanDiff, now)
      }
    } finally {
      i420.release()
    }
  }
}
