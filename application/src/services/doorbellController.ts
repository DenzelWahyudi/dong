import * as Brightness from 'expo-brightness';
import * as Haptics from 'expo-haptics';
import type { AppStateStatus } from 'react-native';
import {
  MediaStream,
  RTCIceCandidate,
  RTCPeerConnection,
  RTCSessionDescription,
  mediaDevices,
} from 'react-native-webrtc';
import type RTCDataChannel from 'react-native-webrtc/lib/typescript/RTCDataChannel';
import * as DoorbellEngine from '@/modules/doorbell-engine/src';
import type { KioskStatus } from '@/modules/doorbell-engine/src';
import { generateRandomHex } from '@/services/crypto';
import { sendDoorbellNtfyAlert } from '@/services/ntfy';
import { DoorbellSignalingClient } from '@/services/signaling';
import {
  DEFAULT_MAX_STORAGE_MB,
  DEFAULT_RING_COOLDOWN_SEC,
  allocateClipPaths,
  appendClipAndEnforceQuota,
  deleteClipById,
  enforceStorageQuota,
  getClipMp4NativePath,
  getClipThumbnailBase64,
  loadClipsIndex,
  loadSettings,
  normalizeRingCooldownSec,
  saveSettings,
  streamClipFileChunks,
} from '@/services/storage';
import type {
  ClipFilter,
  ClipMetadata,
  DataChannelCommand,
  DataChannelEvent,
  DeviceTelemetrySnapshot,
  DoorbellPresence,
  DoorbellSettings,
  DoorbellStatus,
  RecordingTrigger,
  SignalingEnvelope,
} from '@/types/doorbell';

export interface DoorbellRuntimeState {
  initialized: boolean;
  settings: DoorbellSettings;
  status: DoorbellStatus;
  mqttConnected: boolean;
  cameraActive: boolean;
  localStreamUrl: string | null;
  isBlackedOut: boolean;
  isRecording: boolean;
  recordingTrigger: RecordingTrigger | null;
  cooldownRemainingSec: number;
  lastRingAt: number | null;
  lastMotionAt: number | null;
  lastNtfyResult: string | null;
  clips: ClipMetadata[];
  telemetry: DeviceTelemetrySnapshot;
  kioskStatus: KioskStatus;
  kioskTemporarilyUnlocked: boolean;
}

type StateSubscriber = (state: DoorbellRuntimeState) => void;
type ChimeCallback = () => void;

const CHUNK_SIZE_BYTES = 32 * 1024;
const HIGH_WATERMARK_BYTES = 256 * 1024;
const LOW_WATERMARK_BYTES = 128 * 1024;
const CLIP_CHANNEL_PREFIX = 'dong-clip-';
const DEFAULT_CLIPS_PAGE_SIZE = 50;
const THUMB_HIGH_WATERMARK_BYTES = 64 * 1024;
const THUMB_LOW_WATERMARK_BYTES = 32 * 1024;
const THUMB_CHUNK_CHAR_LIMIT = 48_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function areKioskStatusesEqual(a: KioskStatus, b: KioskStatus): boolean {
  return (
    a.kioskActive === b.kioskActive &&
    a.lockTaskMode === b.lockTaskMode &&
    a.isDeviceOwner === b.isDeviceOwner &&
    a.backBlocked === b.backBlocked
  );
}

class DoorbellController {
  private subscribers = new Set<StateSubscriber>();
  private chimeCallback: ChimeCallback | null = null;
  private signaling: DoorbellSignalingClient;

  private pc: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private clipStreamChannels = new Map<string, RTCDataChannel>();
  private videoSender: ReturnType<RTCPeerConnection['addTrack']> | null = null;
  private liveVideoPaused = false;
  private videoPauseQueue: Promise<void> = Promise.resolve();
  private localStream: MediaStream | null = null;
  private localStreamPromise: Promise<MediaStream> | null = null;
  private currentSessionId: string | null = null;
  private activeTransfers = new Map<string, boolean>();
  private pendingThumbIds: string[] = [];
  private thumbLoopRunning = false;
  private pendingRemoteIce: RTCIceCandidate[] = [];

  private motionSub: { remove: () => void } | null = null;
  private networkSub: { remove: () => void } | null = null;
  private clipStreamSub: { remove: () => void } | null = null;
  private presenceTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private idleBlackoutSuppressed = false;
  private recordStopTimer: ReturnType<typeof setTimeout> | null = null;
  private cooldownTimer: ReturnType<typeof setInterval> | null = null;

  private activeClipAlloc: ReturnType<typeof allocateClipPaths> | null = null;
  private activeRecordTrigger: RecordingTrigger | null = null;
  private defaultBrightness = 0.75;

  private state: DoorbellRuntimeState = {
    initialized: false,
    settings: {
      doorbellName: 'Front Door',
      doorbellId: 'dong-init',
      pairingSecret: '',
      adminPin: '1234',
      websiteUrl: 'https://dong-doorbell.vercel.app',
      brokerUrl: 'wss://broker.emqx.io:8084/mqtt',
      ntfyServerUrl: 'https://ntfy.sh',
      ntfyTopic: '',
      ntfyToken: '',
      ringCooldownSec: DEFAULT_RING_COOLDOWN_SEC,
      ringRecordDurationSec: 45,
      motionLoopEnabled: false,
      motionClipDurationSec: 20,
      motionSensitivity: 62,
      maxStorageMb: DEFAULT_MAX_STORAGE_MB,
      screenIdleMode: 'blackout_motion',
      idleTimeoutSec: 20,
      alwaysWarmCamera: true,
      kioskLockEnabled: true,
      turnServerUrl: '',
      turnUsername: '',
      turnCredential: '',
    },
    status: 'standby',
    mqttConnected: false,
    cameraActive: false,
    localStreamUrl: null,
    isBlackedOut: false,
    isRecording: false,
    recordingTrigger: null,
    cooldownRemainingSec: 0,
    lastRingAt: null,
    lastMotionAt: null,
    lastNtfyResult: null,
    clips: [],
    telemetry: {
      batteryLevel: 100,
      isCharging: false,
      freeStorageBytes: 0,
      totalStorageBytes: 0,
      recordingsBytes: 0,
      clipCount: 0,
    },
    kioskStatus: DoorbellEngine.getKioskStatus(),
    kioskTemporarilyUnlocked: false,
  };

  constructor() {
    this.signaling = new DoorbellSignalingClient(
      (env) => {
        void this.handleSignal(env);
      },
      (connected) => {
        this.patchState({ mqttConnected: connected });
        if (connected) {
          void this.publishPresenceNow();
        }
      },
    );
  }

  subscribe(listener: StateSubscriber): () => void {
    this.subscribers.add(listener);
    listener(this.state);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  setChimeCallback(cb: ChimeCallback | null): void {
    this.chimeCallback = cb;
  }

  getState(): DoorbellRuntimeState {
    return this.state;
  }

  private patchState(partial: Partial<DoorbellRuntimeState>): void {
    this.state = { ...this.state, ...partial };
    for (const sub of this.subscribers) {
      sub(this.state);
    }
  }

  async initialize(): Promise<void> {
    if (this.state.initialized) return;

    DoorbellEngine.ensureInitialized();
    try {
      const currentB = await Brightness.getBrightnessAsync();
      if (currentB > 0.15) this.defaultBrightness = currentB;
    } catch {
      // Ignore brightness read failure on unsupported devices
    }

    const settings = await loadSettings();
    const { clips } = await enforceStorageQuota(settings.maxStorageMb);

    this.patchState({
      initialized: true,
      settings,
      clips,
    });

    this.motionSub?.remove();
    this.motionSub = DoorbellEngine.addMotionListener((event) => {
      void this.handleMotionDetected(event.timestamp);
    });

    this.networkSub?.remove();
    this.networkSub = DoorbellEngine.addNetworkListener((event) => {
      this.signaling.handleNetworkChange(event);
    });

    this.clipStreamSub?.remove();
    this.clipStreamSub = DoorbellEngine.addClipStreamFinishedListener((event) => {
      this.activeTransfers.delete(event.transferId);
      if (event.event === 'cancelled') {
        this.closeClipStreamChannel(event.transferId);
      }
      void this.syncLiveVideoPause();
    });

    await this.refreshTelemetry();
    await this.signaling.connect(settings);
    await this.syncCameraAndMotion();
    await this.syncKioskMode(false);

    if (this.presenceTimer) clearInterval(this.presenceTimer);
    this.presenceTimer = setInterval(() => {
      void this.publishPresenceNow();
    }, 12_000);

    this.scheduleIdleBlackout();
  }

  async updateSettings(next: DoorbellSettings): Promise<void> {
    const normalizedNext: DoorbellSettings = {
      ...next,
      ringCooldownSec: normalizeRingCooldownSec(next.ringCooldownSec),
    };
    const prevBroker = this.state.settings.brokerUrl;
    const prevId = this.state.settings.doorbellId;
    const prevSecret = this.state.settings.pairingSecret;
    const prevKioskLock = this.state.settings.kioskLockEnabled;

    await saveSettings(normalizedNext);
    const { clips, deletedIds } = await enforceStorageQuota(
      normalizedNext.maxStorageMb,
    );
    this.patchState({
      settings: normalizedNext,
      clips,
      kioskTemporarilyUnlocked: normalizedNext.kioskLockEnabled
        ? prevKioskLock
          ? this.state.kioskTemporarilyUnlocked
          : false
        : false,
    });
    if (deletedIds.length > 0) {
      this.sendDcEvent({ type: 'clips_removed', clipIds: deletedIds });
    }

    const signalingChanged =
      prevBroker !== normalizedNext.brokerUrl ||
      prevId !== normalizedNext.doorbellId ||
      prevSecret !== normalizedNext.pairingSecret;

    if (signalingChanged) {
      await this.signaling.connect(normalizedNext);
    }

    await this.syncCameraAndMotion();
    await this.syncKioskMode(normalizedNext.kioskLockEnabled && !prevKioskLock);
    this.scheduleIdleBlackout();
    await this.publishPresenceNow();
  }

  refreshKioskStatus(): KioskStatus {
    const kioskStatus = DoorbellEngine.getKioskStatus();
    if (!areKioskStatusesEqual(this.state.kioskStatus, kioskStatus)) {
      this.patchState({ kioskStatus });
    }
    return kioskStatus;
  }

  async engageKioskMode(forcePrompt = false): Promise<KioskStatus> {
    this.patchState({ kioskTemporarilyUnlocked: false });
    const kioskStatus = await DoorbellEngine.enterKioskMode(forcePrompt);
    this.patchState({ kioskStatus });
    return kioskStatus;
  }

  async temporarilyUnlockKiosk(): Promise<KioskStatus> {
    this.patchState({ kioskTemporarilyUnlocked: true });
    const kioskStatus = await DoorbellEngine.exitKioskMode();
    this.patchState({ kioskStatus });
    return kioskStatus;
  }

  async syncKioskMode(forcePrompt = false): Promise<void> {
    if (this.state.settings.kioskLockEnabled && !this.state.kioskTemporarilyUnlocked) {
      await this.engageKioskMode(forcePrompt);
    } else {
      const kioskStatus = await DoorbellEngine.exitKioskMode();
      this.patchState({ kioskStatus });
    }
  }

  setBackButtonBlocked(blocked: boolean): void {
    DoorbellEngine.setBackButtonBlocked(blocked);
    this.refreshKioskStatus();
  }

  handleAppStateChange(
    nextState: AppStateStatus,
    prevState: string | null | undefined,
  ): void {
    if (nextState !== 'active' || prevState === 'active') {
      return;
    }

    if (this.state.initialized) {
      void this.syncCameraAndMotion();
      this.signaling.ensureConnected();
    }

    const returnedFromBackground = DoorbellEngine.consumeActivityStopped();
    if (!returnedFromBackground) {
      this.refreshKioskStatus();
      return;
    }

    if (this.state.kioskTemporarilyUnlocked) {
      this.patchState({ kioskTemporarilyUnlocked: false });
    }

    if (this.state.settings.kioskLockEnabled) {
      void this.engageKioskMode(false);
    } else {
      this.refreshKioskStatus();
    }
  }

  async syncCameraAndMotion(): Promise<void> {
    const { settings, status, isRecording } = this.state;
    const needsCamera =
      settings.alwaysWarmCamera ||
      settings.motionLoopEnabled ||
      settings.screenIdleMode === 'blackout_motion' ||
      status !== 'standby' ||
      isRecording;

    if (needsCamera) {
      await this.ensureLocalStream();
      const enableMotion =
        settings.motionLoopEnabled ||
        settings.screenIdleMode === 'blackout_motion';
      DoorbellEngine.setMotionConfig(
        enableMotion,
        settings.motionSensitivity,
        450,
      );
    } else {
      DoorbellEngine.setMotionConfig(false, settings.motionSensitivity, 450);
      this.releaseLocalStream();
    }
  }

  private async ensureLocalStream(): Promise<MediaStream> {
    const existingTrack = this.localStream?.getVideoTracks()[0];
    if (this.localStream && existingTrack && existingTrack.readyState !== 'ended') {
      return this.localStream;
    }
    if (this.localStream) {
      this.releaseLocalStream();
    }
    if (this.localStreamPromise) {
      return this.localStreamPromise;
    }

    this.localStreamPromise = (async () => {
      const stream = await mediaDevices.getUserMedia({
        audio: true,
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 24 },
        },
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        try {
          (videoTrack as unknown as { _setVideoEffect?: (name: string) => void })._setVideoEffect?.(
            DoorbellEngine.PROCESSOR_NAME,
          );
        } catch {
          // Fallback if processor not attached
        }
        DoorbellEngine.attachVideoTrack(videoTrack.id);
        videoTrack.addEventListener('ended', () => {
          if (this.localStream === stream) {
            this.releaseLocalStream();
          }
        });
      }

      // Mute outgoing RTP audio until a live viewer connects
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = this.pc !== null;
      }

      this.localStream = stream;
      this.patchState({
        cameraActive: true,
        localStreamUrl: stream.toURL(),
      });
      return stream;
    })();

    try {
      return await this.localStreamPromise;
    } finally {
      this.localStreamPromise = null;
    }
  }

  private releaseLocalStream(): void {
    if (!this.localStream) return;
    DoorbellEngine.detachVideoTrack();
    try {
      this.localStream.release(true);
    } catch {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
    }
    this.localStream = null;
    this.patchState({
      cameraActive: false,
      localStreamUrl: null,
    });
  }

  async wakeScreen(): Promise<void> {
    if (this.state.isBlackedOut) {
      this.patchState({ isBlackedOut: false });
      try {
        await Brightness.setBrightnessAsync(this.defaultBrightness);
      } catch {
        // Ignore on unsupported platforms
      }
    }
    this.scheduleIdleBlackout();
  }

  setIdleBlackoutSuppressed(suppressed: boolean): void {
    this.idleBlackoutSuppressed = suppressed;
    if (suppressed) {
      this.cancelIdleBlackout();
    } else {
      this.scheduleIdleBlackout();
    }
  }

  cancelIdleBlackout(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  scheduleIdleBlackout(): void {
    this.cancelIdleBlackout();
    const { settings, status } = this.state;
    if (status !== 'standby' || this.idleBlackoutSuppressed) return;

    const timeoutMs = Math.max(8, settings.idleTimeoutSec) * 1000;
    this.idleTimer = setTimeout(() => {
      if (this.state.status !== 'standby' || this.idleBlackoutSuppressed) return;
      if (this.state.settings.screenIdleMode === 'blackout_motion') {
        this.patchState({ isBlackedOut: true });
        void Brightness.setBrightnessAsync(0).catch(() => {});
      } else {
        void Brightness.setBrightnessAsync(0.18).catch(() => {});
      }
    }, timeoutMs);
  }

  private async handleMotionDetected(ts: number): Promise<void> {
    this.patchState({ lastMotionAt: ts });

    if (this.state.settings.screenIdleMode === 'blackout_motion' && !this.idleBlackoutSuppressed) {
      await this.wakeScreen();
    }

    if (
      this.state.settings.motionLoopEnabled &&
      !this.state.isRecording &&
      this.state.status === 'standby'
    ) {
      await this.startClipRecording(
        'motion',
        this.state.settings.motionClipDurationSec * 1000,
      );
    }
  }

  async pressDoorbell(): Promise<{ triggered: boolean; reason?: string }> {
    if (this.state.cooldownRemainingSec > 0) {
      return {
        triggered: false,
        reason: `Cooldown ${this.state.cooldownRemainingSec}s`,
      };
    }

    const now = Date.now();
    await this.wakeScreen();
    this.cancelIdleBlackout();

    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    this.chimeCallback?.();

    this.patchState({
      status: this.pc ? this.state.status : 'ringing',
      lastRingAt: now,
    });
    this.startCooldownTimer(this.state.settings.ringCooldownSec);

    // Mandatory doorbell press recording
    if (this.state.isRecording && this.activeRecordTrigger === 'motion') {
      await this.stopClipRecording();
    }
    if (!this.state.isRecording) {
      await this.startClipRecording(
        'ring',
        this.state.settings.ringRecordDurationSec * 1000,
      );
    }
    if (
      !this.state.isRecording &&
      !this.pc &&
      this.state.cooldownRemainingSec === 0 &&
      this.state.status === 'ringing'
    ) {
      this.patchState({ status: 'standby' });
      this.scheduleIdleBlackout();
    }

    // Fire ntfy notification + MQTT ring alert in parallel
    const sessionId = this.currentSessionId || generateRandomHex(6);
    const [ntfyRes] = await Promise.all([
      sendDoorbellNtfyAlert(this.state.settings, now),
      this.signaling.sendSignal('ring_alert', sessionId, {
        ts: now,
        doorbellName: this.state.settings.doorbellName,
      }),
    ]);

    this.patchState({
      lastNtfyResult: ntfyRes.ok
        ? `Sent at ${new Date(now).toLocaleTimeString()}`
        : `Failed: ${ntfyRes.error ?? 'Unknown error'}`,
    });

    await this.publishPresenceNow();
    return { triggered: true };
  }

  private startCooldownTimer(seconds: number): void {
    if (this.cooldownTimer) {
      clearInterval(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    let remaining = Math.max(0, Math.round(seconds));
    this.patchState({ cooldownRemainingSec: remaining });
    if (remaining <= 0) return;

    this.cooldownTimer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (this.cooldownTimer) clearInterval(this.cooldownTimer);
        this.cooldownTimer = null;
        this.patchState({ cooldownRemainingSec: 0 });
        if (this.state.status === 'ringing' && !this.pc) {
          this.patchState({ status: 'standby' });
          this.scheduleIdleBlackout();
        }
      } else {
        this.patchState({ cooldownRemainingSec: remaining });
      }
    }, 1000);
  }

  async startClipRecording(
    trigger: RecordingTrigger,
    autoStopAfterMs?: number,
  ): Promise<void> {
    if (this.state.isRecording) return;
    if (!DoorbellEngine.isNativeEngineAvailable()) return;

    await this.ensureLocalStream();
    const alloc = allocateClipPaths(trigger);
    this.activeClipAlloc = alloc;
    this.activeRecordTrigger = trigger;

    try {
      await DoorbellEngine.startRecording(
        alloc.mp4NativePath,
        alloc.thumbNativePath,
        trigger,
      );
      this.patchState({
        isRecording: true,
        recordingTrigger: trigger,
      });
      this.sendDcEvent({
        type: 'recording_changed',
        isRecording: true,
        trigger,
      });
      void this.publishPresenceNow();

      if (this.recordStopTimer) clearTimeout(this.recordStopTimer);
      if (autoStopAfterMs && autoStopAfterMs > 0) {
        this.recordStopTimer = setTimeout(() => {
          // Keep recording if a live WebRTC ring call is still active, up to safety cap
          if (trigger === 'ring' && this.pc) {
            this.recordStopTimer = setTimeout(() => {
              void this.stopClipRecording();
            }, 90_000);
            return;
          }
          void this.stopClipRecording();
        }, autoStopAfterMs);
      }
    } catch {
      this.activeClipAlloc = null;
      this.activeRecordTrigger = null;
    }
  }

  async stopClipRecording(): Promise<ClipMetadata | null> {
    if (this.recordStopTimer) {
      clearTimeout(this.recordStopTimer);
      this.recordStopTimer = null;
    }
    if (!this.state.isRecording || !this.activeClipAlloc) {
      return null;
    }

    const alloc = this.activeClipAlloc;
    const trigger = this.activeRecordTrigger ?? 'manual';
    this.activeClipAlloc = null;
    this.activeRecordTrigger = null;

    const result = await DoorbellEngine.stopRecording();
    this.patchState({
      isRecording: false,
      recordingTrigger: null,
    });
    if (
      trigger === 'ring' &&
      !this.pc &&
      this.state.cooldownRemainingSec === 0 &&
      this.state.status === 'ringing'
    ) {
      this.patchState({ status: 'standby' });
      this.scheduleIdleBlackout();
    }
    this.sendDcEvent({
      type: 'recording_changed',
      isRecording: false,
      trigger: null,
    });

    if (!result) {
      void this.publishPresenceNow();
      return null;
    }

    const metadata: ClipMetadata = {
      id: alloc.id,
      filename: alloc.mp4Filename,
      thumbnailFilename: alloc.thumbFilename,
      trigger,
      createdAt: Date.now(),
      durationMs: result.durationMs,
      sizeBytes: result.sizeBytes,
      ...(result.mimeType ? { mimeType: result.mimeType } : {}),
    };

    const { clips: updated, deletedIds } = await appendClipAndEnforceQuota(
      metadata,
      this.state.settings.maxStorageMb,
    );
    this.patchState({ clips: updated });
    await this.publishPresenceNow();
    const survived = updated.some((c) => c.id === metadata.id);
    if (survived) {
      this.sendDcEvent({
        type: 'clip_added',
        clip: metadata,
        ...(deletedIds.length > 0 ? { deletedIds } : {}),
      });
    } else if (deletedIds.length > 0) {
      this.sendDcEvent({ type: 'clips_removed', clipIds: deletedIds });
    }
    return metadata;
  }

  async deleteClip(clipId: string): Promise<void> {
    const next = await deleteClipById(clipId);
    this.patchState({ clips: next });
    await this.publishPresenceNow();
    this.sendDcEvent({ type: 'clip_deleted', clipId });
  }

  async refreshClips(): Promise<ClipMetadata[]> {
    const next = await loadClipsIndex(true);
    this.patchState({ clips: next });
    await this.refreshTelemetry();
    return next;
  }

  private async refreshTelemetry(): Promise<DeviceTelemetrySnapshot> {
    const native = await DoorbellEngine.getDeviceTelemetry();
    const clips = this.state.clips;
    const recordingsBytes = clips.reduce((acc, c) => acc + c.sizeBytes, 0);
    const telemetry: DeviceTelemetrySnapshot = {
      ...native,
      recordingsBytes,
      clipCount: clips.length,
    };
    this.patchState({ telemetry });
    return telemetry;
  }

  private async publishPresenceNow(): Promise<void> {
    const telemetry = await this.refreshTelemetry();
    const { settings, status, isRecording, recordingTrigger, lastRingAt, lastMotionAt } =
      this.state;
    const presence: DoorbellPresence = {
      doorbellId: settings.doorbellId,
      doorbellName: settings.doorbellName,
      status,
      online: true,
      ts: Date.now(),
      isRecording,
      recordingTrigger,
      lastRingAt,
      lastMotionAt,
      telemetry,
      settingsSummary: {
        motionLoopEnabled: settings.motionLoopEnabled,
        motionSensitivity: settings.motionSensitivity,
        ringRecordDurationSec: settings.ringRecordDurationSec,
        motionClipDurationSec: settings.motionClipDurationSec,
        maxStorageMb: settings.maxStorageMb,
        screenIdleMode: settings.screenIdleMode,
        ringCooldownSec: settings.ringCooldownSec,
        idleTimeoutSec: settings.idleTimeoutSec,
      },
    };
    this.signaling.publishPresence(presence);
  }

  private async handleSignal(env: SignalingEnvelope): Promise<void> {
    switch (env.type) {
      case 'connect_request':
        await this.startPeerSession(env.sessionId);
        break;
      case 'answer':
        if (this.pc && env.sessionId === this.currentSessionId) {
          const sdp = env.payload.sdp as string;
          const type = (env.payload.type as 'answer') || 'answer';
          await this.pc.setRemoteDescription(
            new RTCSessionDescription({ sdp, type }),
          );
          for (const candidate of this.pendingRemoteIce) {
            await this.pc.addIceCandidate(candidate).catch(() => {});
          }
          this.pendingRemoteIce = [];
        }
        break;
      case 'ice':
        if (this.pc && env.sessionId === this.currentSessionId && env.payload.candidate) {
          const candidate = new RTCIceCandidate(
            env.payload.candidate as {
              candidate: string;
              sdpMid?: string | null;
              sdpMLineIndex?: number | null;
            },
          );
          if (this.pc.remoteDescription) {
            await this.pc.addIceCandidate(candidate).catch(() => {});
          } else {
            this.pendingRemoteIce.push(candidate);
          }
        }
        break;
      case 'hangup':
        if (env.sessionId === this.currentSessionId) {
          await this.closePeerSession();
        }
        break;
      case 'ping':
        await this.publishPresenceNow();
        break;
      default:
        break;
    }
  }

  private buildIceServers() {
    const servers: {
      urls: string | string[];
      username?: string;
      credential?: string;
    }[] = [
      {
        urls: [
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302',
          'stun:stun.cloudflare.com:3478',
        ],
      },
    ];
    const { turnServerUrl, turnUsername, turnCredential } = this.state.settings;
    if (turnServerUrl.trim()) {
      servers.push({
        urls: turnServerUrl.trim(),
        username: turnUsername.trim() || undefined,
        credential: turnCredential.trim() || undefined,
      });
    }
    return servers;
  }

  private async startPeerSession(sessionId: string): Promise<void> {
    await this.closePeerSession();
    await this.wakeScreen();
    this.cancelIdleBlackout();

    this.currentSessionId = sessionId;
    this.pendingRemoteIce = [];

    const stream = await this.ensureLocalStream();
    const audioTrack = stream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = true;
    }

    DoorbellEngine.setSpeakerphoneEnabled(true);

    const pc = new RTCPeerConnection({
      iceServers: this.buildIceServers(),
    });
    this.pc = pc;

    this.videoSender = null;
    this.liveVideoPaused = false;
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      if (track.kind === 'video') {
        this.videoSender = sender;
      }
    }

    const dc = pc.createDataChannel('dong-control', { ordered: true });
    this.attachDataChannel(dc);

    pc.addEventListener('icecandidate', (event) => {
      if (event.candidate && this.currentSessionId === sessionId) {
        void this.signaling.sendSignal('ice', sessionId, {
          candidate: event.candidate.toJSON(),
        });
      }
    });

    pc.addEventListener('connectionstatechange', () => {
      const connState = pc.connectionState;
      if (connState === 'connected') {
        this.patchState({ status: 'live_connected' });
        void this.publishPresenceNow();
      } else if (
        connState === 'failed' ||
        connState === 'disconnected' ||
        connState === 'closed'
      ) {
        if (this.currentSessionId === sessionId) {
          void this.closePeerSession();
        }
      }
    });

    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: false,
    });
    await pc.setLocalDescription(offer);

    await this.signaling.sendSignal('offer', sessionId, {
      type: offer.type,
      sdp: offer.sdp,
    });

    this.patchState({ status: 'live_connected' });
    await this.publishPresenceNow();
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dataChannel = dc;
    dc.binaryType = 'arraybuffer';

    dc.addEventListener('open', () => {
      void this.sendStateSnapshot();
    });

    dc.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const cmd = JSON.parse(ev.data) as DataChannelCommand;
        void this.handleDataChannelCommand(cmd);
      } catch {
        // Ignore invalid command
      }
    });
  }

  private sendDcEvent(event: DataChannelEvent): void {
    if (!this.dataChannel) return;
    this.sendEventOnChannel(this.dataChannel, event);
  }

  private async sendStateSnapshot(): Promise<void> {
    const telemetry = await this.refreshTelemetry();
    const s = this.state.settings;
    this.sendDcEvent({
      type: 'state_snapshot',
      status: this.state.status,
      isRecording: this.state.isRecording,
      recordingTrigger: this.state.recordingTrigger,
      telemetry,
      settings: {
        doorbellName: s.doorbellName,
        ringCooldownSec: s.ringCooldownSec,
        ringRecordDurationSec: s.ringRecordDurationSec,
        motionLoopEnabled: s.motionLoopEnabled,
        motionClipDurationSec: s.motionClipDurationSec,
        motionSensitivity: s.motionSensitivity,
        maxStorageMb: s.maxStorageMb,
        screenIdleMode: s.screenIdleMode,
        idleTimeoutSec: s.idleTimeoutSec,
        alwaysWarmCamera: s.alwaysWarmCamera,
        ntfyServerUrl: s.ntfyServerUrl,
        ntfyTopic: s.ntfyTopic,
        ntfyToken: s.ntfyToken,
        websiteUrl: s.websiteUrl,
      },
    });
  }

  private async waitForDataChannelDrain(
    dc: RTCDataChannel,
    highWatermark: number,
    lowWatermark: number,
    shouldContinue: () => boolean = () => true,
  ): Promise<boolean> {
    while (
      shouldContinue() &&
      dc.readyState === 'open' &&
      dc.bufferedAmount > highWatermark
    ) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          dc.removeEventListener('bufferedamountlow', finish);
          dc.removeEventListener('close', finish);
          resolve();
        };
        // react-native-webrtc emits bufferedamountlow using strict `<`.
        dc.bufferedAmountLowThreshold = lowWatermark + 1;
        dc.addEventListener('bufferedamountlow', finish);
        dc.addEventListener('close', finish);
        const timer = setTimeout(finish, 80);
      });
    }
    return Boolean(shouldContinue() && dc.readyState === 'open');
  }

  private syncLiveVideoPause(): Promise<void> {
    const task = this.videoPauseQueue.then(async () => {
      const shouldPause = this.activeTransfers.size > 0;
      const sender = this.videoSender;
      if (!sender || this.liveVideoPaused === shouldPause) return;
      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) return;
        const previousActive = params.encodings.map((enc) => enc.active);
        for (const enc of params.encodings) {
          enc.active = !shouldPause;
        }
        try {
          await sender.setParameters(params);
          this.liveVideoPaused = shouldPause;
        } catch {
          params.encodings.forEach((enc, index) => {
            enc.active = previousActive[index];
          });
        }
      } catch {
        // Ignore if sender closed or device rejects parameter mutation
      }
    });
    this.videoPauseQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  private closeClipStreamChannel(transferId: string): void {
    const channel = this.clipStreamChannels.get(transferId);
    if (!channel) return;
    this.clipStreamChannels.delete(transferId);
    try {
      channel.close();
    } catch {
      // Ignore already-closed channel
    }
  }

  private cancelClipTransfer(transferId: string): void {
    const wasActive = this.activeTransfers.delete(transferId);
    DoorbellEngine.cancelClipStream(transferId);
    this.closeClipStreamChannel(transferId);
    if (wasActive) {
      void this.syncLiveVideoPause();
    }
  }

  private async sendClipsList(cmd?: {
    syncId?: string;
    trigger?: ClipFilter;
    offset?: number;
    limit?: number;
  }): Promise<void> {
    const clips = await loadClipsIndex(true);
    this.patchState({ clips });

    const trigger: ClipFilter = cmd?.trigger ?? 'all';
    const offset = Math.max(0, cmd?.offset ?? 0);
    const limit = Math.min(100, Math.max(1, cmd?.limit ?? DEFAULT_CLIPS_PAGE_SIZE));

    const matching =
      trigger === 'all' ? clips : clips.filter((clip) => clip.trigger === trigger);
    const page = matching.slice(offset, offset + limit);

    this.sendDcEvent({
      type: 'clips_list',
      syncId: cmd?.syncId,
      trigger,
      offset,
      totalCount: matching.length,
      hasMore: offset + page.length < matching.length,
      clips: page,
    });
  }

  private queueThumbnailRequests(clipIds: string[]): void {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of clipIds) {
      if (id && !seen.has(id)) {
        seen.add(id);
        unique.push(id);
      }
      if (unique.length >= 30) break;
    }
    this.pendingThumbIds = unique;
    if (!this.thumbLoopRunning) {
      void this.processThumbnailQueue();
    }
  }

  private async processThumbnailQueue(): Promise<void> {
    this.thumbLoopRunning = true;
    try {
      while (this.pendingThumbIds.length > 0) {
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
          this.pendingThumbIds = [];
          break;
        }

        while (this.activeTransfers.size > 0) {
          if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
            this.pendingThumbIds = [];
            return;
          }
          await sleep(50);
        }

        const clipId = this.pendingThumbIds.shift();
        if (!clipId) continue;

        const clip = this.state.clips.find((c) => c.id === clipId);
        if (!clip) {
          this.sendDcEvent({
            type: 'clip_thumbnail',
            clipId,
            thumbnailBase64: null,
          });
          continue;
        }

        const base64 = await getClipThumbnailBase64(clip);
        if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
          this.pendingThumbIds = [];
          break;
        }

        if (!base64) {
          this.sendDcEvent({
            type: 'clip_thumbnail',
            clipId,
            thumbnailBase64: null,
          });
          continue;
        }

        if (base64.length <= THUMB_CHUNK_CHAR_LIMIT) {
          while (this.activeTransfers.size > 0) {
            if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
              this.pendingThumbIds = [];
              return;
            }
            await sleep(50);
          }
          if (
            !(await this.waitForDataChannelDrain(
              this.dataChannel,
              THUMB_HIGH_WATERMARK_BYTES,
              THUMB_LOW_WATERMARK_BYTES,
            ))
          ) {
            this.pendingThumbIds = [];
            break;
          }
          this.sendDcEvent({
            type: 'clip_thumbnail',
            clipId,
            thumbnailBase64: base64,
          });
          continue;
        }

        const totalParts = Math.ceil(base64.length / THUMB_CHUNK_CHAR_LIMIT);
        for (let partIndex = 0; partIndex < totalParts; partIndex += 1) {
          while (this.activeTransfers.size > 0) {
            if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
              this.pendingThumbIds = [];
              return;
            }
            await sleep(50);
          }
          if (
            !(await this.waitForDataChannelDrain(
              this.dataChannel,
              THUMB_HIGH_WATERMARK_BYTES,
              THUMB_LOW_WATERMARK_BYTES,
            ))
          ) {
            this.pendingThumbIds = [];
            return;
          }
          const start = partIndex * THUMB_CHUNK_CHAR_LIMIT;
          this.sendDcEvent({
            type: 'clip_thumbnail',
            clipId,
            thumbnailBase64: base64.slice(start, start + THUMB_CHUNK_CHAR_LIMIT),
            partIndex,
            totalParts,
          });
        }
      }
    } finally {
      this.thumbLoopRunning = false;
    }
  }

  private async handleDataChannelCommand(cmd: DataChannelCommand): Promise<void> {
    switch (cmd.type) {
      case 'get_state':
        await this.sendStateSnapshot();
        break;
      case 'list_clips':
        await this.sendClipsList(cmd);
        break;
      case 'get_thumbnails':
        this.queueThumbnailRequests(cmd.clipIds);
        break;
      case 'start_manual_record':
        if (this.state.isRecording && this.activeRecordTrigger === 'motion') {
          await this.stopClipRecording();
        }
        await this.startClipRecording('manual');
        break;
      case 'stop_manual_record':
        await this.stopClipRecording();
        break;
      case 'delete_clip':
        await this.deleteClip(cmd.clipId);
        break;
      case 'cancel_stream':
        this.cancelClipTransfer(cmd.transferId);
        break;
      case 'stream_clip':
        this.handleStreamClip(cmd.transferId, cmd.clipId);
        break;
      case 'speaker_state':
        this.patchState({
          status: cmd.speaking ? 'homeowner_speaking' : 'live_connected',
        });
        break;
      case 'update_settings': {
        const merged: DoorbellSettings = {
          ...this.state.settings,
          ...cmd.settings,
        };
        await this.updateSettings(merged);
        this.sendDcEvent({
          type: 'settings_updated',
          settings: {
            ...cmd.settings,
            ...(cmd.settings.ringCooldownSec !== undefined
              ? { ringCooldownSec: this.state.settings.ringCooldownSec }
              : {}),
          },
        });
        await this.sendStateSnapshot();
        break;
      }
      default:
        break;
    }
  }

  private sendEventOnChannel(dc: RTCDataChannel, event: DataChannelEvent): void {
    if (dc.readyState !== 'open') return;
    try {
      dc.send(JSON.stringify(event));
    } catch {
      // Ignore closed channel write races
    }
  }

  private handleStreamClip(transferId: string, clipId: string): void {
    const clip = this.state.clips.find((c) => c.id === clipId);
    if (!clip || !this.pc || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      if (this.dataChannel && this.dataChannel.readyState === 'open') {
        this.sendDcEvent({
          type: 'clip_stream_error',
          transferId,
          clipId,
          error: 'Recording not found on device.',
        });
      }
      return;
    }

    const mimeType = clip.mimeType || 'video/mp4';

    this.cancelClipTransfer(transferId);
    const clipDc = this.pc.createDataChannel(`${CLIP_CHANNEL_PREFIX}${transferId}`, {
      ordered: true,
    });
    clipDc.binaryType = 'arraybuffer';
    this.clipStreamChannels.set(transferId, clipDc);
    this.activeTransfers.set(transferId, true);
    void this.syncLiveVideoPause();

    let started = false;
    const startTransfer = () => {
      if (started) return;
      if (
        !this.activeTransfers.get(transferId) ||
        this.clipStreamChannels.get(transferId) !== clipDc ||
        clipDc.readyState !== 'open'
      ) {
        return;
      }
      started = true;

      // Native path streams pre-fragmented fMP4 directly off disk into org.webrtc.DataChannel with zero base64 overhead.
      if (DoorbellEngine.hasNativeClipStreamer()) {
        const internalDc = clipDc as unknown as {
          _peerConnectionId?: number;
          _reactTag?: string;
        };
        if (
          typeof internalDc._peerConnectionId === 'number' &&
          typeof internalDc._reactTag === 'string'
        ) {
          const startedNative = DoorbellEngine.startClipStream(
            internalDc._peerConnectionId,
            internalDc._reactTag,
            getClipMp4NativePath(clip.filename),
            transferId,
            clip.id,
            mimeType,
            clip.durationMs,
            CHUNK_SIZE_BYTES,
          );
          if (startedNative) {
            return;
          }
        }
      }

      void this.streamClipViaJs(transferId, clip, clipDc, mimeType);
    };

    const handleClosed = () => {
      if (this.clipStreamChannels.get(transferId) === clipDc) {
        this.clipStreamChannels.delete(transferId);
      }
      if (this.activeTransfers.delete(transferId)) {
        DoorbellEngine.cancelClipStream(transferId);
        void this.syncLiveVideoPause();
      }
    };

    clipDc.addEventListener('close', handleClosed);
    clipDc.addEventListener('error', handleClosed);
    if (clipDc.readyState === 'open') {
      startTransfer();
    } else {
      clipDc.addEventListener('open', startTransfer);
    }
  }

  private async streamClipViaJs(
    transferId: string,
    clip: ClipMetadata,
    targetDc: RTCDataChannel,
    mimeType: string,
  ): Promise<void> {
    const isFmp4 = mimeType.includes('codecs=');
    this.sendEventOnChannel(targetDc, {
      type: 'clip_stream_start',
      transferId,
      clipId: clip.id,
      totalBytes: clip.sizeBytes,
      mimeType,
      format: isFmp4 ? 'fmp4' : 'mp4',
      ...(clip.durationMs > 0 ? { durationMs: clip.durationMs } : {}),
    });

    try {
      await streamClipFileChunks(
        clip,
        CHUNK_SIZE_BYTES,
        async (chunk) => {
          const ready = await this.waitForDataChannelDrain(
            targetDc,
            HIGH_WATERMARK_BYTES,
            LOW_WATERMARK_BYTES,
            () => Boolean(this.activeTransfers.get(transferId)),
          );
          if (!ready) {
            return;
          }
          targetDc.send(chunk);
        },
        () =>
          !this.activeTransfers.get(transferId) ||
          targetDc.readyState !== 'open',
      );

      if (this.activeTransfers.get(transferId) && targetDc.readyState === 'open') {
        this.sendEventOnChannel(targetDc, {
          type: 'clip_stream_end',
          transferId,
          clipId: clip.id,
        });
      }
    } catch (err) {
      if (this.activeTransfers.get(transferId) && targetDc.readyState === 'open') {
        this.sendEventOnChannel(targetDc, {
          type: 'clip_stream_error',
          transferId,
          clipId: clip.id,
          error: err instanceof Error ? err.message : 'Failed reading clip',
        });
      }
    } finally {
      this.activeTransfers.delete(transferId);
      void this.syncLiveVideoPause();
    }
  }

  async closePeerSession(): Promise<void> {
    for (const key of this.activeTransfers.keys()) {
      this.activeTransfers.set(key, false);
    }
    this.activeTransfers.clear();
    await DoorbellEngine.cancelAllClipStreams();

    this.pendingThumbIds = [];
    this.currentSessionId = null;
    this.pendingRemoteIce = [];
    this.videoSender = null;
    this.liveVideoPaused = false;

    for (const channel of this.clipStreamChannels.values()) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
    }
    this.clipStreamChannels.clear();

    if (this.dataChannel) {
      try {
        this.dataChannel.close();
      } catch {
        // Ignore
      }
      this.dataChannel = null;
    }

    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }

    if (this.localStream) {
      const audioTrack = this.localStream.getAudioTracks()[0];
      if (audioTrack) audioTrack.enabled = false;
    }

    DoorbellEngine.setSpeakerphoneEnabled(false);

    if (this.state.isRecording && this.activeRecordTrigger === 'manual') {
      await this.stopClipRecording();
    }

    this.patchState({
      status: this.state.cooldownRemainingSec > 0 ? 'ringing' : 'standby',
    });

    await this.syncCameraAndMotion();
    this.scheduleIdleBlackout();
    await this.publishPresenceNow();
  }
}

export const doorbellController = new DoorbellController();
