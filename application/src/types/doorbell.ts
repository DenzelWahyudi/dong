export type RecordingTrigger = 'ring' | 'manual' | 'motion';

export type ClipFilter = 'all' | RecordingTrigger;

export type ScreenIdleMode = 'blackout_motion' | 'dim_always_on';

export type RingCooldownSec = 0 | 3 | 5;

export type DoorbellStatus =
  | 'standby'
  | 'ringing'
  | 'live_connected'
  | 'homeowner_speaking';

export interface DoorbellSettings {
  doorbellName: string;
  doorbellId: string;
  pairingSecret: string;
  adminPin: string;
  websiteUrl: string;
  brokerUrl: string;
  ntfyServerUrl: string;
  ntfyTopic: string;
  ntfyToken: string;
  ringCooldownSec: RingCooldownSec;
  ringRecordDurationSec: number;
  motionLoopEnabled: boolean;
  motionClipDurationSec: number;
  motionSensitivity: number;
  maxStorageMb: number;
  screenIdleMode: ScreenIdleMode;
  idleTimeoutSec: number;
  alwaysWarmCamera: boolean;
  kioskLockEnabled: boolean;
  turnServerUrl: string;
  turnUsername: string;
  turnCredential: string;
}

export interface ClipMetadata {
  id: string;
  filename: string;
  thumbnailFilename: string;
  trigger: RecordingTrigger;
  createdAt: number;
  durationMs: number;
  sizeBytes: number;
  mimeType?: string;
}

export interface DeviceTelemetrySnapshot {
  batteryLevel: number;
  isCharging: boolean;
  freeStorageBytes: number;
  totalStorageBytes: number;
  recordingsBytes: number;
  clipCount: number;
}

export interface DoorbellPresence {
  doorbellId: string;
  doorbellName: string;
  status: DoorbellStatus;
  online: boolean;
  ts: number;
  isRecording: boolean;
  recordingTrigger: RecordingTrigger | null;
  lastRingAt: number | null;
  lastMotionAt: number | null;
  telemetry: DeviceTelemetrySnapshot;
  settingsSummary: {
    motionLoopEnabled: boolean;
    motionSensitivity: number;
    ringRecordDurationSec: number;
    motionClipDurationSec: number;
    maxStorageMb: number;
    screenIdleMode: ScreenIdleMode;
    ringCooldownSec: RingCooldownSec;
    idleTimeoutSec: number;
  };
}

export type SignalMessageType =
  | 'ring_alert'
  | 'connect_request'
  | 'offer'
  | 'answer'
  | 'ice'
  | 'hangup'
  | 'ping';

export interface SignalingEnvelope {
  v: 1;
  id: string;
  from: 'doorbell' | 'viewer';
  sessionId: string;
  ts: number;
  type: SignalMessageType;
  payload: Record<string, unknown>;
  sig: string;
}

export type RemoteConfigurableSettings = Partial<
  Pick<
    DoorbellSettings,
    | 'doorbellName'
    | 'ringCooldownSec'
    | 'ringRecordDurationSec'
    | 'motionLoopEnabled'
    | 'motionClipDurationSec'
    | 'motionSensitivity'
    | 'maxStorageMb'
    | 'screenIdleMode'
    | 'idleTimeoutSec'
    | 'alwaysWarmCamera'
    | 'ntfyServerUrl'
    | 'ntfyTopic'
    | 'ntfyToken'
    | 'websiteUrl'
  >
>;

export type DataChannelCommand =
  | { type: 'get_state' }
  | {
      type: 'list_clips';
      syncId?: string;
      trigger?: ClipFilter;
      offset?: number;
      limit?: number;
    }
  | { type: 'get_thumbnails'; clipIds: string[] }
  | {
      type: 'stream_clip';
      transferId: string;
      clipId: string;
      useMediaChannel?: boolean;
    }
  | { type: 'cancel_stream'; transferId: string }
  | { type: 'delete_clip'; clipId: string }
  | { type: 'start_manual_record' }
  | { type: 'stop_manual_record' }
  | { type: 'update_settings'; settings: RemoteConfigurableSettings }
  | { type: 'speaker_state'; speaking: boolean };

export type DataChannelEvent =
  | {
      type: 'state_snapshot';
      status: DoorbellStatus;
      isRecording: boolean;
      recordingTrigger: RecordingTrigger | null;
      telemetry: DeviceTelemetrySnapshot;
      settings: RemoteConfigurableSettings;
    }
  | {
      type: 'clips_list';
      syncId?: string;
      trigger: ClipFilter;
      offset: number;
      totalCount: number;
      hasMore: boolean;
      clips: ClipMetadata[];
    }
  | { type: 'clip_added'; clip: ClipMetadata; deletedIds?: string[] }
  | { type: 'clip_deleted'; clipId: string }
  | { type: 'clips_removed'; clipIds: string[] }
  | {
      type: 'clip_thumbnail';
      clipId: string;
      thumbnailBase64: string | null;
      partIndex?: number;
      totalParts?: number;
    }
  | {
      type: 'clip_stream_start';
      transferId: string;
      clipId: string;
      totalBytes: number;
      mimeType: string;
      format?: 'mp4' | 'fmp4';
      durationMs?: number;
    }
  | { type: 'clip_stream_end'; transferId: string; clipId: string }
  | { type: 'clip_stream_error'; transferId: string; clipId: string; error: string }
  | { type: 'recording_changed'; isRecording: boolean; trigger: RecordingTrigger | null }
  | { type: 'settings_updated'; settings: RemoteConfigurableSettings }
  | { type: 'error'; message: string };
