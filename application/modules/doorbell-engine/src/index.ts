import { requireOptionalNativeModule, type EventSubscription } from 'expo';

export interface MotionDetectedEvent {
  score: number;
  timestamp: number;
}

export interface RecordingResult {
  mp4Path: string;
  thumbnailPath: string;
  trigger: string;
  durationMs: number;
  sizeBytes: number;
}

export interface DeviceTelemetry {
  batteryLevel: number;
  isCharging: boolean;
  freeStorageBytes: number;
  totalStorageBytes: number;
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
  isRecording(): boolean;
  captureSnapshot(jpegPath: string): Promise<boolean>;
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

export function isRecording(): boolean {
  return NativeModule?.isRecording() ?? false;
}

export async function captureSnapshot(jpegPath: string): Promise<boolean> {
  if (!NativeModule) {
    return false;
  }
  return await NativeModule.captureSnapshot(jpegPath);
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
