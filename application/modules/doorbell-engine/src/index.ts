import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export interface MotionDetectedEvent {
  score: number;
  timestamp: number;
}

export interface NetworkChangedEvent {
  connected: boolean;
  networkId: string;
  validated: boolean;
}

export interface RecordingResult {
  mp4Path: string;
  thumbnailPath: string;
  trigger: string;
  durationMs: number;
  sizeBytes: number;
  mimeType?: string;
}

export interface DeviceTelemetry {
  batteryLevel: number;
  isCharging: boolean;
  freeStorageBytes: number;
  totalStorageBytes: number;
}

export interface ClipStreamFinishedEvent {
  event: 'end' | 'error' | 'cancelled';
  transferId: string;
  clipId: string;
  error: string;
}

export type LockTaskModeState = 'none' | 'locked' | 'pinned';

export interface KioskStatus {
  kioskActive: boolean;
  lockTaskMode: LockTaskModeState;
  isDeviceOwner: boolean;
  backBlocked: boolean;
}

interface NativeDoorbellEngineModule {
  ensureInitialized(): void;
  attachVideoTrack(trackId: string): boolean;
  detachVideoTrack(): void;
  setMotionConfig(enabled: boolean, sensitivity: number, intervalMs: number): void;
  setSpeakerphoneEnabled(enabled: boolean): void;
  startRecording(mp4Path: string, thumbnailPath: string, trigger: string): Promise<void>;
  stopRecording(): Promise<RecordingResult | null>;
  startClipStream(
    pcId: number,
    dcReactTag: string,
    mp4Path: string,
    transferId: string,
    clipId: string,
    mimeType: string,
    durationMs: number,
    chunkSizeBytes: number,
  ): boolean;
  cancelClipStream(transferId: string): void;
  cancelAllClipStreams(): Promise<void>;
  getDeviceTelemetry(): Promise<DeviceTelemetry>;
  enterKioskMode(forcePrompt: boolean): Promise<KioskStatus>;
  exitKioskMode(): Promise<KioskStatus>;
  setBackButtonBlocked(blocked: boolean): void;
  consumeActivityStopped(): boolean;
  getKioskStatus(): KioskStatus;
  addListener(eventName: string, listener: (event: any) => void): EventSubscription;
}

const NativeModule =
  requireOptionalNativeModule<NativeDoorbellEngineModule>('DoorbellEngine');

export const PROCESSOR_NAME = 'dong_doorbell';

export function isNativeEngineAvailable(): boolean {
  return NativeModule != null;
}

export function ensureInitialized(): void {
  NativeModule?.ensureInitialized();
}

export function attachVideoTrack(trackId: string): boolean {
  return NativeModule?.attachVideoTrack(trackId) ?? false;
}

export function detachVideoTrack(): void {
  NativeModule?.detachVideoTrack();
}

export function setMotionConfig(
  enabled: boolean,
  sensitivity: number,
  intervalMs = 450,
): void {
  NativeModule?.setMotionConfig(enabled, sensitivity, intervalMs);
}

export function setSpeakerphoneEnabled(enabled: boolean): void {
  NativeModule?.setSpeakerphoneEnabled(enabled);
}

export async function startRecording(
  mp4Path: string,
  thumbnailPath: string,
  trigger: string,
): Promise<void> {
  if (!NativeModule) {
    throw new Error('DoorbellEngine native module requires an Android dev/release build.');
  }
  await NativeModule.startRecording(mp4Path, thumbnailPath, trigger);
}

export async function stopRecording(): Promise<RecordingResult | null> {
  if (!NativeModule) {
    return null;
  }
  return await NativeModule.stopRecording();
}

export async function getDeviceTelemetry(): Promise<DeviceTelemetry> {
  if (!NativeModule) {
    return {
      batteryLevel: 100,
      isCharging: true,
      freeStorageBytes: 0,
      totalStorageBytes: 0,
    };
  }
  return await NativeModule.getDeviceTelemetry();
}

export function addMotionListener(
  listener: (event: MotionDetectedEvent) => void,
): EventSubscription | null {
  return NativeModule?.addListener('onMotionDetected', listener) ?? null;
}

export function hasNativeClipStreamer(): boolean {
  return typeof NativeModule?.startClipStream === 'function';
}

export function startClipStream(
  pcId: number,
  dcReactTag: string,
  mp4Path: string,
  transferId: string,
  clipId: string,
  mimeType: string,
  durationMs: number,
  chunkSizeBytes: number,
): boolean {
  return (
    NativeModule?.startClipStream?.(
      pcId,
      dcReactTag,
      mp4Path,
      transferId,
      clipId,
      mimeType,
      durationMs,
      chunkSizeBytes,
    ) ?? false
  );
}

export function cancelClipStream(transferId: string): void {
  NativeModule?.cancelClipStream?.(transferId);
}

export async function cancelAllClipStreams(): Promise<void> {
  await NativeModule?.cancelAllClipStreams?.();
}

export function addClipStreamFinishedListener(
  listener: (event: ClipStreamFinishedEvent) => void,
): EventSubscription | null {
  return NativeModule?.addListener('onClipStreamFinished', listener) ?? null;
}

export function addNetworkListener(
  listener: (event: NetworkChangedEvent) => void,
): EventSubscription | null {
  return NativeModule?.addListener('onNetworkChanged', listener) ?? null;
}

const FALLBACK_KIOSK_STATUS: KioskStatus = {
  kioskActive: false,
  lockTaskMode: 'none',
  isDeviceOwner: false,
  backBlocked: false,
};

export async function enterKioskMode(forcePrompt = false): Promise<KioskStatus> {
  if (!NativeModule) {
    return FALLBACK_KIOSK_STATUS;
  }
  return await NativeModule.enterKioskMode(forcePrompt);
}

export async function exitKioskMode(): Promise<KioskStatus> {
  if (!NativeModule) {
    return FALLBACK_KIOSK_STATUS;
  }
  return await NativeModule.exitKioskMode();
}

export function setBackButtonBlocked(blocked: boolean): void {
  NativeModule?.setBackButtonBlocked(blocked);
}

export function consumeActivityStopped(): boolean {
  return NativeModule?.consumeActivityStopped() ?? false;
}

export function getKioskStatus(): KioskStatus {
  return NativeModule?.getKioskStatus() ?? FALLBACK_KIOSK_STATUS;
}
