type MediaSourceConstructor = typeof MediaSource;

interface WindowWithManagedMediaSource extends Window {
  ManagedMediaSource?: MediaSourceConstructor;
}

function resolveMediaSourceCtor(): {
  ctor: MediaSourceConstructor | null;
  managed: boolean;
} {
  if (typeof window === 'undefined') {
    return { ctor: null, managed: false };
  }
  if (typeof window.MediaSource === 'function') {
    return { ctor: window.MediaSource, managed: false };
  }
  const managedCtor = (window as WindowWithManagedMediaSource).ManagedMediaSource;
  if (typeof managedCtor === 'function') {
    return { ctor: managedCtor, managed: true };
  }
  return { ctor: null, managed: false };
}

const DEFAULT_H264_MIME = 'video/mp4; codecs="avc1.42e01f, mp4a.40.2"';

export function isMseFmp4Supported(mimeType: string = DEFAULT_H264_MIME): boolean {
  const { ctor } = resolveMediaSourceCtor();
  if (!ctor || typeof ctor.isTypeSupported !== 'function') {
    return false;
  }
  return ctor.isTypeSupported(mimeType);
}

export class Fmp4StreamPlayer {
  readonly url: string;
  readonly isManagedMediaSource: boolean;

  private readonly mediaSource: MediaSource;
  private readonly mimeType: string;
  private readonly durationSec: number | null;
  private readonly onFallback: (() => void) | null;
  private sourceBuffer: SourceBuffer | null = null;
  private queue: Uint8Array[] = [];
  private endRequested = false;
  private disposed = false;
  private failed = false;

  private readonly handleSourceOpen = (): void => {
    if (this.disposed || this.failed || this.sourceBuffer) return;
    try {
      const sb = this.mediaSource.addSourceBuffer(this.mimeType);
      sb.mode = 'segments';
      sb.addEventListener('updateend', this.handleUpdateEnd);
      sb.addEventListener('error', this.handleError);
      this.sourceBuffer = sb;

      if (
        this.durationSec !== null &&
        this.durationSec > 0 &&
        Number.isFinite(this.durationSec) &&
        this.mediaSource.readyState === 'open'
      ) {
        try {
          this.mediaSource.duration = this.durationSec;
        } catch {
          // Non-fatal: endOfStream() sets final duration from appended segments.
        }
      }

      this.flush();
    } catch {
      this.fail();
    }
  };

  private readonly handleUpdateEnd = (): void => {
    this.flush();
  };

  private readonly handleError = (): void => {
    this.fail();
  };

  constructor(
    mimeType: string,
    durationMs?: number,
    onFallback?: () => void,
  ) {
    const { ctor, managed } = resolveMediaSourceCtor();
    if (!ctor || !ctor.isTypeSupported(mimeType)) {
      throw new Error(`MSE does not support MIME type: ${mimeType}`);
    }

    this.mimeType = mimeType;
    this.isManagedMediaSource = managed;
    this.durationSec =
      typeof durationMs === 'number' && durationMs > 0
        ? durationMs / 1000
        : null;
    this.onFallback = onFallback ?? null;
    this.mediaSource = new ctor();
    this.mediaSource.addEventListener('sourceopen', this.handleSourceOpen);
    this.url = URL.createObjectURL(this.mediaSource);
  }

  append(chunk: ArrayBuffer): void {
    if (this.disposed || this.failed) return;
    this.queue.push(new Uint8Array(chunk));
    this.flush();
  }

  end(): void {
    this.endRequested = true;
    this.flush();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.queue = [];
    this.mediaSource.removeEventListener('sourceopen', this.handleSourceOpen);

    if (this.sourceBuffer) {
      this.sourceBuffer.removeEventListener('updateend', this.handleUpdateEnd);
      this.sourceBuffer.removeEventListener('error', this.handleError);
      try {
        if (this.sourceBuffer.updating && this.mediaSource.readyState === 'open') {
          this.sourceBuffer.abort();
        }
      } catch {
        // Ignore teardown errors on closed MediaSource
      }
      this.sourceBuffer = null;
    }

    try {
      if (this.mediaSource.readyState === 'open') {
        this.mediaSource.endOfStream();
      }
    } catch {
      // Ignore teardown errors
    }

    URL.revokeObjectURL(this.url);
  }

  private fail(): void {
    if (this.failed || this.disposed) return;
    this.failed = true;
    this.queue = [];
    this.onFallback?.();
  }

  private flush(): void {
    if (this.disposed || this.failed) return;
    const sb = this.sourceBuffer;
    if (!sb || sb.updating || this.mediaSource.readyState !== 'open') {
      return;
    }

    if (this.queue.length === 0) {
      if (this.endRequested) {
        try {
          this.mediaSource.endOfStream();
        } catch {
          // Ignore if already ended or closed
        }
      }
      return;
    }

    const batch = this.coalesceQueue();
    try {
      // Create an explicit ArrayBuffer-backed view for strict DOM BufferSource typing.
      sb.appendBuffer(batch as Uint8Array<ArrayBuffer>);
    } catch {
      this.fail();
    }
  }

  private coalesceQueue(): Uint8Array<ArrayBuffer> {
    if (this.queue.length === 1) {
      const only = this.queue.shift()!;
      return only as Uint8Array<ArrayBuffer>;
    }

    let total = 0;
    for (const part of this.queue) {
      total += part.byteLength;
    }
    const merged = new Uint8Array(new ArrayBuffer(total));
    let offset = 0;
    for (const part of this.queue) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    this.queue = [];
    return merged;
  }
}
