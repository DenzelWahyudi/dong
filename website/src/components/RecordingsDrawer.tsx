import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Film,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { ViewerSnapshot } from '../services/webrtcViewer';
import type { ClipFilter, ClipMetadata, RecordingTrigger } from '../types/doorbell';

interface RecordingsDrawerProps {
  snapshot: ViewerSnapshot;
  onConnect: () => void;
  onRefresh: () => void;
  onFilterChange: (filter: ClipFilter) => void;
  onLoadMore: () => void;
  onRequestThumbnails: (clipIds: string[]) => void;
  onSelectClip: (clipId: string) => void;
  onReleaseStreamingClip: (clipId: string) => void;
  onDeleteClip: (clipId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function triggerBadgeStyles(trigger: RecordingTrigger): string {
  switch (trigger) {
    case 'ring':
      return 'border-[#D4FF00]/40 bg-[#D4FF00]/10 text-[#D4FF00]';
    case 'motion':
      return 'border-sky-400/35 bg-sky-400/10 text-sky-300';
    case 'manual':
      return 'border-rose-400/35 bg-rose-400/10 text-rose-300';
  }
}

interface ClipRowProps {
  clip: ClipMetadata;
  thumbUrl: string | undefined;
  cachedUrl: string | undefined;
  isTransferring: boolean;
  progressPct: number;
  registerRow: (clipId: string, el: HTMLElement | null) => void;
  onOpenClip: (clip: ClipMetadata) => void;
  onDeleteClip: (clipId: string) => void;
}

const ClipRow = memo(function ClipRow({
  clip,
  thumbUrl,
  cachedUrl,
  isTransferring,
  progressPct,
  registerRow,
  onOpenClip,
  onDeleteClip,
}: ClipRowProps) {
  const rowRef = useCallback(
    (el: HTMLDivElement | null) => {
      registerRow(clip.id, el);
    },
    [clip.id, registerRow],
  );

  return (
    <div
      ref={rowRef}
      data-clip-id={clip.id}
      className="group rounded-2xl border border-zinc-800/80 bg-[#08090c] p-2.5 transition hover:border-zinc-700">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onOpenClip(clip)}
          className="relative h-20 w-12 shrink-0 overflow-hidden rounded-xl bg-zinc-900">
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt="Clip thumbnail"
              className="h-full w-full object-cover transition group-hover:scale-105"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-[10px] font-bold text-zinc-600">
              MP4
            </div>
          )}
          <span className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-90 transition group-hover:bg-black/20">
            {isTransferring ? (
              <Loader2 className="h-4 w-4 animate-spin text-[#D4FF00]" />
            ) : (
              <Play className="h-4 w-4 fill-white text-white" />
            )}
          </span>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className={`font-mono-tech rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${triggerBadgeStyles(clip.trigger)}`}>
              {clip.trigger}
            </span>
            {cachedUrl && (
              <span className="font-mono-tech text-[10px] text-emerald-400">
                READY
              </span>
            )}
          </div>
          <p className="mt-1 truncate text-xs font-semibold text-zinc-100">
            {new Date(clip.createdAt).toLocaleString()}
          </p>
          <p className="font-mono-tech text-[11px] text-zinc-500">
            {formatDuration(clip.durationMs)} · {formatBytes(clip.sizeBytes)}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onDeleteClip(clip.id)}
          className="rounded-xl border border-transparent p-2 text-zinc-500 transition hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300"
          title="Delete clip from smartphone">
          <Trash2 className="h-4 w-4" />
        </button>
      </div>

      {isTransferring && (
        <div className="mt-2.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
            <div
              className="h-full bg-[#D4FF00] transition-all duration-150"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <p className="font-mono-tech mt-1 text-[10px] text-[#D4FF00]">
            Streaming from phone… {progressPct}%
          </p>
        </div>
      )}
    </div>
  );
});

export function RecordingsDrawer({
  snapshot,
  onConnect,
  onRefresh,
  onFilterChange,
  onLoadMore,
  onRequestThumbnails,
  onSelectClip,
  onReleaseStreamingClip,
  onDeleteClip,
}: RecordingsDrawerProps) {
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const rowElementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const visibleIdsRef = useRef<Set<string>>(new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);

  const isLive = snapshot.phase === 'live';
  const isConnecting =
    snapshot.phase === 'requesting' || snapshot.phase === 'connecting';
  const showList = isLive && snapshot.clips.length > 0;

  const latestSyncRef = useRef({
    phase: snapshot.phase,
    clips: snapshot.clips,
    fetchedThumbUrls: snapshot.fetchedThumbUrls,
    onRequestThumbnails,
  });

  useEffect(() => {
    latestSyncRef.current = {
      phase: snapshot.phase,
      clips: snapshot.clips,
      fetchedThumbUrls: snapshot.fetchedThumbUrls,
      onRequestThumbnails,
    };
  }, [
    onRequestThumbnails,
    snapshot.clips,
    snapshot.fetchedThumbUrls,
    snapshot.phase,
  ]);

  const flushVisibleThumbnails = useCallback(() => {
    const { phase, clips, fetchedThumbUrls, onRequestThumbnails: requestThumbs } =
      latestSyncRef.current;
    if (phase !== 'live' || clips.length === 0) return;

    const needed: string[] = [];
    for (const clip of clips) {
      if (visibleIdsRef.current.has(clip.id) && !fetchedThumbUrls[clip.id]) {
        needed.push(clip.id);
      }
    }
    if (needed.length > 0) {
      requestThumbs(needed);
    }
  }, []);

  useEffect(() => {
    if (!showList) {
      observerRef.current?.disconnect();
      observerRef.current = null;
      visibleIdsRef.current.clear();
      return;
    }

    const root = listContainerRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') {
      const fallbackIds = latestSyncRef.current.clips
        .slice(0, 10)
        .filter((c) => !latestSyncRef.current.fetchedThumbUrls[c.id])
        .map((c) => c.id);
      if (fallbackIds.length > 0) {
        onRequestThumbnails(fallbackIds);
      }
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const clipId = (entry.target as HTMLElement).dataset.clipId;
          if (!clipId) continue;
          if (entry.isIntersecting) {
            visibleIdsRef.current.add(clipId);
          } else {
            visibleIdsRef.current.delete(clipId);
          }
        }
        flushVisibleThumbnails();
      },
      {
        root,
        rootMargin: '280px 0px',
        threshold: 0.01,
      },
    );

    observerRef.current = observer;
    for (const el of rowElementsRef.current.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [flushVisibleThumbnails, onRequestThumbnails, showList]);

  useEffect(() => {
    flushVisibleThumbnails();
  }, [
    flushVisibleThumbnails,
    snapshot.clips,
    snapshot.fetchedThumbUrls,
    snapshot.phase,
  ]);

  const registerRow = useCallback((clipId: string, el: HTMLElement | null) => {
    const map = rowElementsRef.current;
    const prev = map.get(clipId);
    if (prev && prev !== el) {
      observerRef.current?.unobserve(prev);
      visibleIdsRef.current.delete(clipId);
      map.delete(clipId);
    }
    if (el) {
      map.set(clipId, el);
      observerRef.current?.observe(el);
    } else if (prev) {
      observerRef.current?.unobserve(prev);
      visibleIdsRef.current.delete(clipId);
      map.delete(clipId);
    }
  }, []);

  const activeClip: ClipMetadata | null = useMemo(
    () => snapshot.clips.find((c) => c.id === selectedClipId) ?? null,
    [selectedClipId, snapshot.clips],
  );

  const activeClipDownloadUrl = activeClip
    ? snapshot.fetchedClipUrls[activeClip.id]
    : undefined;
  const activeStreamingClip =
    activeClip && snapshot.streamingClip?.clipId === activeClip.id
      ? snapshot.streamingClip
      : null;
  const activeClipUrl = activeStreamingClip?.url ?? activeClipDownloadUrl;
  const activeIsTransferring = Boolean(
    activeClip && snapshot.activeTransfer?.clipId === activeClip.id,
  );
  const activeProgressPct =
    activeIsTransferring &&
    snapshot.activeTransfer &&
    snapshot.activeTransfer.totalBytes > 0
      ? Math.min(
          100,
          Math.round(
            (snapshot.activeTransfer.receivedBytes /
              snapshot.activeTransfer.totalBytes) *
              100,
          ),
        )
      : 0;

  const handleCloseModal = useCallback(() => {
    if (activeClip && snapshot.fetchedClipUrls[activeClip.id]) {
      onReleaseStreamingClip(activeClip.id);
    }
    setSelectedClipId(null);
  }, [activeClip, onReleaseStreamingClip, snapshot.fetchedClipUrls]);

  const handleOpenClip = useCallback(
    (clip: ClipMetadata) => {
      setSelectedClipId(clip.id);
      if (!snapshot.fetchedClipUrls[clip.id]) {
        onSelectClip(clip.id);
      }
    },
    [onSelectClip, snapshot.fetchedClipUrls],
  );

  return (
    <aside className="flex flex-col rounded-3xl border border-zinc-800/90 bg-[#0b0c10] p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="font-mono-tech text-[10px] font-bold tracking-[0.18em] text-zinc-500">
            [ ON-DEVICE STORAGE ]
          </span>
          <div className="mt-0.5 flex items-baseline gap-2">
            <h2 className="text-base font-bold text-white">
              Phone Footage Archive
            </h2>
            {isLive && (
              <span className="font-mono-tech text-[11px] text-zinc-500">
                {snapshot.clipsTotalCount}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={!isLive}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#12141a] px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          title="Refresh local recordings from phone">
          <RefreshCw
            className={`h-3.5 w-3.5 ${snapshot.clipsLoading ? 'animate-spin text-[#D4FF00]' : ''}`}
          />
          Sync
        </button>
      </div>

      {/* Filter Pills */}
      <div className="mt-4 flex flex-wrap gap-1.5">
        {(['all', 'ring', 'motion', 'manual'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            onClick={() => onFilterChange(tab)}
            className={`font-mono-tech rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider transition ${
              snapshot.clipsFilter === tab
                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                : 'border-zinc-800 bg-[#111318] text-zinc-400 hover:text-zinc-200'
            }`}>
            {tab}
          </button>
        ))}
      </div>

      {/* Content */}
      {!isLive ? (
        <div className="mt-5 flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-[#07080b] p-6 text-center">
          <HardDrive className="mb-3 h-7 w-7 text-zinc-500" />
          <p className="text-sm font-semibold text-zinc-200">
            Footage stays locally on the phone
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Connect to the doorbell to browse thumbnails and stream saved MP4 clips directly over encrypted P2P DataChannel.
          </p>
          <div className="relative mt-4 inline-flex">
            {isConnecting && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 animate-pulse rounded-full bg-[#D4FF00]/25 blur-sm motion-reduce:hidden"
              />
            )}
            <button
              type="button"
              onClick={onConnect}
              disabled={isConnecting}
              aria-busy={isConnecting}
              className={`relative inline-flex items-center justify-center gap-2 rounded-full px-4 py-2 text-xs font-bold text-[#050505] transition-all duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D4FF00]/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#07080b] ${
                isConnecting
                  ? 'cursor-wait bg-[#D4FF00] shadow-[0_0_20px_rgba(212,255,0,0.3)]'
                  : 'cursor-pointer bg-white hover:bg-[#D4FF00] active:scale-95'
              }`}>
              {isConnecting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              )}
              {isConnecting
                ? snapshot.phase === 'requesting'
                  ? 'Waking Doorbell…'
                  : 'Connecting…'
                : 'Connect & Browse Clips'}
            </button>
          </div>
        </div>
      ) : snapshot.clips.length === 0 ? (
        <div className="mt-5 flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-[#07080b] p-6 text-center">
          <Film className="mb-2.5 h-6 w-6 text-zinc-600" />
          <p className="text-xs text-zinc-400">
            {snapshot.clipsLoading
              ? 'Loading recordings index from smartphone…'
              : 'No clips recorded for this filter yet.'}
          </p>
        </div>
      ) : (
        <div
          ref={listContainerRef}
          className="mt-4 flex max-h-[540px] flex-col gap-2.5 overflow-y-auto pr-1">
          {snapshot.clips.map((clip) => {
            const isTransferring = snapshot.activeTransfer?.clipId === clip.id;
            const progressPct =
              isTransferring && snapshot.activeTransfer && snapshot.activeTransfer.totalBytes > 0
                ? Math.min(
                    100,
                    Math.round(
                      (snapshot.activeTransfer.receivedBytes /
                        snapshot.activeTransfer.totalBytes) *
                        100,
                    ),
                  )
                : 0;

            return (
              <ClipRow
                key={clip.id}
                clip={clip}
                thumbUrl={snapshot.fetchedThumbUrls[clip.id]}
                cachedUrl={snapshot.fetchedClipUrls[clip.id]}
                isTransferring={isTransferring}
                progressPct={progressPct}
                registerRow={registerRow}
                onOpenClip={handleOpenClip}
                onDeleteClip={onDeleteClip}
              />
            );
          })}

          {snapshot.clipsHasMore && (
            <button
              type="button"
              disabled={snapshot.clipsLoadingMore}
              onClick={onLoadMore}
              className="mt-1 inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-800 bg-[#101218] px-4 py-2.5 text-xs font-semibold text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50">
              {snapshot.clipsLoadingMore && (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D4FF00]" />
              )}
              {snapshot.clipsLoadingMore
                ? 'Loading older clips…'
                : `Load older clips (${snapshot.clips.length} of ${snapshot.clipsTotalCount})`}
            </button>
          )}
        </div>
      )}

      {/* Clip Playback Modal */}
      {activeClip && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-zinc-800 bg-[#0b0c10] shadow-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800/80 px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`font-mono-tech shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase ${triggerBadgeStyles(activeClip.trigger)}`}>
                  {activeClip.trigger}
                </span>
                <span className="truncate text-sm font-semibold text-white">
                  {new Date(activeClip.createdAt).toLocaleString()}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCloseModal}
                className="shrink-0 rounded-full border border-zinc-800 p-1.5 text-zinc-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="relative flex justify-center bg-black">
              {activeClipUrl ? (
                <video
                  key={activeClip.id}
                  src={activeClipUrl}
                  controls
                  autoPlay
                  playsInline
                  disableRemotePlayback={Boolean(
                    activeStreamingClip?.isManagedMediaSource,
                  )}
                  className="max-h-[70dvh] w-full object-contain"
                />
              ) : (
                <div className="flex aspect-[9/16] max-h-[70dvh] w-full flex-col items-center justify-center gap-3 px-6 text-center">
                  <Loader2 className="h-8 w-8 animate-spin text-[#D4FF00]" />
                  <p className="text-sm font-medium text-zinc-200">
                    Fetching MP4 directly from smartphone storage…
                  </p>
                  {activeIsTransferring && snapshot.activeTransfer && (
                    <p className="font-mono-tech text-xs text-[#D4FF00]">
                      {formatBytes(snapshot.activeTransfer.receivedBytes)} /{' '}
                      {formatBytes(snapshot.activeTransfer.totalBytes)}
                    </p>
                  )}
                </div>
              )}
              {activeClipUrl && activeIsTransferring && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-zinc-900/90">
                  <div
                    className="h-full bg-[#D4FF00] transition-all duration-150"
                    style={{ width: `${activeProgressPct}%` }}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/80 px-5 py-3.5">
              <span className="font-mono-tech text-xs text-zinc-400">
                {formatDuration(activeClip.durationMs)} · {formatBytes(activeClip.sizeBytes)}
                {activeClipUrl && activeIsTransferring && snapshot.activeTransfer
                  ? ` · Streaming ${activeProgressPct}%`
                  : ''}
              </span>

              <div className="flex items-center gap-2">
                {activeClipDownloadUrl && (
                  <a
                    href={activeClipDownloadUrl}
                    download={activeClip.filename}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#D4FF00] px-4 py-1.5 text-xs font-bold text-[#050505] hover:bg-[#e1ff4d]">
                    <Download className="h-3.5 w-3.5" />
                    Download MP4
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onDeleteClip(activeClip.id);
                    setSelectedClipId(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/35 bg-rose-500/10 px-3.5 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20">
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
