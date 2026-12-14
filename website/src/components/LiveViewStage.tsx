import { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Camera,
  Circle,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  PhoneOff,
  Radio,
  Scaling,
  Square,
  Video,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ViewerSnapshot } from '../services/webrtcViewer';

interface LiveViewStageProps {
  doorbellName: string;
  snapshot: ViewerSnapshot;
  onConnect: () => void;
  onDisconnect: () => void;
  onToggleTalk: (active: boolean) => void;
  onToggleManualRecord: () => void;
  onDismissRing: () => void;
}

interface StreamDimensions {
  width: number;
  height: number;
}

function getViewportAspectClass(dims: StreamDimensions | null): string {
  if (!dims || !dims.width || !dims.height) {
    return 'aspect-[9/16]';
  }
  const ratio = dims.width / dims.height;
  if (ratio > 1.15) return 'aspect-video';
  if (ratio >= 0.85) return 'aspect-[4/5]';
  if (ratio >= 0.68) return 'aspect-[3/4]';
  return 'aspect-[9/16]';
}

export function LiveViewStage({
  doorbellName,
  snapshot,
  onConnect,
  onDisconnect,
  onToggleTalk,
  onToggleManualRecord,
  onDismissRing,
}: LiveViewStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [handsFreeRequested, setHandsFreeRequested] = useState(false);
  const [videoFit, setVideoFit] = useState<'contain' | 'cover'>('contain');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [streamDims, setStreamDims] = useState<StreamDimensions | null>(null);

  const isLive = snapshot.phase === 'live' && snapshot.remoteStream !== null;
  const activeDims = isLive ? streamDims : null;
  const viewportAspectClass = getViewportAspectClass(activeDims);
  const handsFreeMic = isLive && handsFreeRequested && snapshot.micActive;
  const isBusy =
    snapshot.phase === 'requesting' || snapshot.phase === 'connecting';

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = snapshot.remoteStream ?? null;
  }, [snapshot.remoteStream]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  const handleVideoDimensions = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const width = video.videoWidth;
    const height = video.videoHeight;
    setStreamDims((prev) =>
      prev && prev.width === width && prev.height === height
        ? prev
        : { width, height },
    );
  };

  const handleCaptureSnapshot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `dong-snapshot-${Date.now()}.png`;
    a.click();
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen();
    }
  };

  const handleHoldToTalkStart = () => {
    if (!isLive || handsFreeMic) return;
    onToggleTalk(true);
  };

  const handleHoldToTalkEnd = () => {
    if (!isLive || handsFreeMic) return;
    onToggleTalk(false);
  };

  const handleToggleHandsFree = () => {
    if (!isLive) return;
    const next = !handsFreeMic;
    setHandsFreeRequested(next);
    onToggleTalk(next);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Live Ring Notification Banner */}
      {snapshot.ringAlertBanner && snapshot.phase !== 'live' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#D4FF00]/45 bg-[#D4FF00]/10 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#D4FF00] text-[#050505]">
              <BellRing className="h-4 w-4 animate-bounce" />
            </span>
            <div>
              <p className="text-sm font-bold text-white">
                Someone pressed {doorbellName}
              </p>
              <p className="font-mono-tech text-[11px] text-[#D4FF00]">
                {new Date(snapshot.ringAlertBanner).toLocaleTimeString()} · Auto-recording clip locally
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onDismissRing}
              className="rounded-full border border-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:text-white">
              Dismiss
            </button>
            <button
              type="button"
              onClick={onConnect}
              className="rounded-full bg-[#D4FF00] px-4 py-1.5 text-xs font-bold text-[#050505] hover:bg-[#e1ff4d]">
              Answer Live View
            </button>
          </div>
        </div>
      )}

      {/* Portrait Hero Viewport */}
      <div
        ref={stageRef}
        className={`relative flex flex-col overflow-hidden bg-[#090a0d] shadow-2xl ${
          isFullscreen
            ? 'h-screen w-screen rounded-none border-0'
            : 'rounded-3xl border border-zinc-800/90'
        }`}>
        <div
          className={`relative w-full overflow-hidden bg-black ${
            isFullscreen
              ? 'min-h-0 flex-1'
              : `${viewportAspectClass} max-h-[72dvh] lg:aspect-auto lg:h-[min(70dvh,660px)]`
          }`}>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={!speakerEnabled}
            onLoadedMetadata={handleVideoDimensions}
            onResize={handleVideoDimensions}
            className={`h-full w-full transition-opacity duration-300 ${
              videoFit === 'cover' ? 'object-cover' : 'object-contain'
            } ${isLive ? 'opacity-100' : 'opacity-20'}`}
          />

          {/* Top HUD inside viewport */}
          <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 bg-gradient-to-b from-black/65 via-black/25 to-transparent p-3 sm:p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className="font-mono-tech max-w-[205px] truncate rounded-full border border-white/10 bg-black/70 px-3 py-1 text-[11px] font-semibold tracking-wider text-zinc-200 backdrop-blur sm:max-w-[260px]">
                [ {doorbellName.toUpperCase()} · {isLive ? 'LIVE CCTV' : 'STANDBY'} ]
              </span>
              {activeDims && (
                <span className="font-mono-tech hidden rounded-full border border-white/10 bg-black/70 px-2.5 py-1 text-[10px] font-semibold text-zinc-400 backdrop-blur sm:inline-flex">
                  {activeDims.width}×{activeDims.height}
                </span>
              )}
              {snapshot.isRecording && (
                <span className="font-mono-tech inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-950/80 px-3 py-1 text-[11px] font-bold text-rose-300 backdrop-blur">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
                  REC · {snapshot.recordingTrigger?.toUpperCase() ?? 'CLIP'}
                </span>
              )}
            </div>

            {isLive && (
              <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setVideoFit((prev) =>
                      prev === 'contain' ? 'cover' : 'contain',
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/70 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200 backdrop-blur transition hover:text-white"
                  title={
                    videoFit === 'contain'
                      ? 'Fill portrait frame (crop edges)'
                      : 'Fit entire frame (no crop)'
                  }>
                  <Scaling className="h-3.5 w-3.5 text-[#D4FF00]" />
                  <span>{videoFit === 'contain' ? 'Fit' : 'Fill'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleFullscreen}
                  className="rounded-full border border-white/10 bg-black/70 p-2 text-zinc-300 backdrop-blur transition hover:text-white"
                  title={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}>
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4" />
                  ) : (
                    <Maximize2 className="h-4 w-4" />
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Disconnected / Connecting Overlay */}
          {!isLive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-zinc-800 bg-[#101218]">
                {isBusy ? (
                  <Loader2 className="h-7 w-7 animate-spin text-[#D4FF00]" />
                ) : (
                  <Video className="h-7 w-7 text-zinc-300" />
                )}
              </div>

              <h2 className="text-lg font-bold text-white sm:text-xl">
                {isBusy
                  ? snapshot.phase === 'requesting'
                    ? 'Waking Doorbell Camera…'
                    : 'Negotiating Encrypted WebRTC Stream…'
                  : '24/7 CCTV & Doorbell Live View'}
              </h2>
              <p className="mt-1.5 max-w-xs text-xs text-zinc-400 sm:max-w-sm sm:text-sm">
                {snapshot.doorbellOnline
                  ? 'Phone is online and ready. Connect anytime to view live portrait video, listen, or speak over the doorbell.'
                  : 'Waiting for doorbell presence heartbeat. Ensure the dong app is running on the smartphone.'}
              </p>

              {snapshot.errorMessage && (
                <div className="mt-4 max-w-sm rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
                  {snapshot.errorMessage}
                </div>
              )}

              <div className="mt-5 flex items-center gap-3">
                {!isBusy ? (
                  <button
                    type="button"
                    onClick={onConnect}
                    className="inline-flex items-center gap-2 rounded-full bg-[#D4FF00] px-6 py-3 text-sm font-bold text-[#050505] transition hover:bg-[#e1ff4d] active:scale-95">
                    <Radio className="h-4 w-4" />
                    Connect CCTV Live View
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="inline-flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900 px-5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800">
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Bottom Tactile Control Deck */}
        <div className="shrink-0 border-t border-zinc-800/80 bg-[#0d0e13] px-3.5 py-3 sm:px-4">
          <div
            className={`flex flex-col gap-2.5 ${
              isFullscreen ? 'mx-auto w-full max-w-2xl' : ''
            }`}>
            {/* Primary Intercom Row */}
            <div className="flex items-center gap-2">
              {/* Listen Speaker Toggle */}
              <button
                type="button"
                disabled={!isLive}
                onClick={() => setSpeakerEnabled((v) => !v)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  speakerEnabled && isLive
                    ? 'border-zinc-700 bg-zinc-800/90 text-white'
                    : 'border-zinc-800 bg-[#12141b] text-zinc-400'
                }`}>
                {speakerEnabled ? (
                  <Volume2 className="h-3.5 w-3.5 text-[#D4FF00]" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                <span>{speakerEnabled ? 'Listen' : 'Muted'}</span>
              </button>

              {/* Hold to Talk */}
              <button
                type="button"
                disabled={!isLive || handsFreeMic}
                onPointerDown={handleHoldToTalkStart}
                onPointerUp={handleHoldToTalkEnd}
                onPointerLeave={handleHoldToTalkEnd}
                onPointerCancel={handleHoldToTalkEnd}
                className={`inline-flex flex-1 touch-none select-none items-center justify-center gap-2 rounded-full border px-4 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  snapshot.micActive && !handsFreeMic
                    ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                    : 'border-zinc-700 bg-[#161820] text-white hover:border-zinc-600'
                }`}>
                <Mic className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  {snapshot.micActive && !handsFreeMic
                    ? 'Speaking…'
                    : 'Hold to Talk'}
                </span>
              </button>

              {/* Hands-free Live Mic Toggle */}
              <button
                type="button"
                disabled={!isLive}
                onClick={handleToggleHandsFree}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  handsFreeMic
                    ? 'border-[#D4FF00] bg-[#D4FF00]/15 text-[#D4FF00]'
                    : 'border-zinc-800 bg-[#12141b] text-zinc-300 hover:border-zinc-700'
                }`}>
                {handsFreeMic ? (
                  <Mic className="h-3.5 w-3.5" />
                ) : (
                  <MicOff className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">
                  {handsFreeMic ? 'Mic Live' : 'Hands-Free'}
                </span>
              </button>
            </div>

            {/* Secondary Capture & Session Row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {/* Manual Record on Smartphone */}
                <button
                  type="button"
                  disabled={!isLive}
                  onClick={onToggleManualRecord}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                    snapshot.isRecording
                      ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                      : 'border-zinc-800 bg-[#12141b] text-zinc-200 hover:border-zinc-700'
                  }`}>
                  {snapshot.isRecording ? (
                    <>
                      <Square className="h-3 w-3 fill-current" />
                      Stop Rec
                    </>
                  ) : (
                    <>
                      <Circle className="h-3 w-3 fill-rose-500 text-rose-500" />
                      Record Clip
                    </>
                  )}
                </button>

                {/* Snapshot */}
                <button
                  type="button"
                  disabled={!isLive}
                  onClick={handleCaptureSnapshot}
                  className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#12141b] px-3.5 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                  title="Download still frame">
                  <Camera className="h-3.5 w-3.5" />
                  <span>Snapshot</span>
                </button>
              </div>

              {isLive && (
                <button
                  type="button"
                  onClick={onDisconnect}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20">
                  <PhoneOff className="h-3.5 w-3.5" />
                  End
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
