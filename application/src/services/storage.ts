import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { generateRandomHex } from '@/services/crypto';
import type { ClipMetadata, DoorbellSettings } from '@/types/doorbell';

export const STORAGE_LIMIT_OPTIONS_MB = [4096, 32768, 65536, 131072] as const;
export const DEFAULT_MAX_STORAGE_MB = 4096;

/**
 * Migrates legacy (< 4 GB) or invalid storage caps to the 4 GB default.
 */
export function normalizeMaxStorageMb(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < DEFAULT_MAX_STORAGE_MB) {
    return DEFAULT_MAX_STORAGE_MB;
  }
  return num;
}

const DONG_DIR = new Directory(Paths.document, 'dong');
const RECORDINGS_DIR = new Directory(DONG_DIR, 'recordings');
const SETTINGS_FILE = new File(DONG_DIR, 'settings.json');
const CLIPS_INDEX_FILE = new File(DONG_DIR, 'clips.json');

function uriToNativePath(uri: string): string {
  return decodeURI(uri.replace(/^file:\/\//, ''));
}

function ensureDirectories(): void {
  if (!DONG_DIR.exists) {
    DONG_DIR.create({ intermediates: true, idempotent: true });
  }
  if (!RECORDINGS_DIR.exists) {
    RECORDINGS_DIR.create({ intermediates: true, idempotent: true });
  }
}

function buildDefaultSettings(): DoorbellSettings {
  const idSuffix = generateRandomHex(4);
  const topicSuffix = generateRandomHex(5);
  return {
    doorbellName: 'Front Door',
    doorbellId: `dong-${idSuffix}`,
    pairingSecret: generateRandomHex(16),
    adminPin: '1234',
    websiteUrl: 'https://dong-doorbell.vercel.app',
    brokerUrl: 'wss://broker.emqx.io:8084/mqtt',
    ntfyServerUrl: 'https://ntfy.sh',
    ntfyTopic: `dong-alerts-${topicSuffix}`,
    ntfyToken: '',
    ringCooldownSec: 15,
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
  };
}

export async function loadSettings(): Promise<DoorbellSettings> {
  ensureDirectories();
  if (!SETTINGS_FILE.exists) {
    const defaults = buildDefaultSettings();
    await saveSettings(defaults);
    return defaults;
  }

  try {
    const raw = await SETTINGS_FILE.text();
    const parsed = JSON.parse(raw) as Partial<DoorbellSettings>;
    const defaults = buildDefaultSettings();
    const migratedMaxStorageMb = normalizeMaxStorageMb(parsed.maxStorageMb);
    const merged: DoorbellSettings = {
      ...defaults,
      ...parsed,
      doorbellId: parsed.doorbellId || defaults.doorbellId,
      pairingSecret: parsed.pairingSecret || defaults.pairingSecret,
      ntfyTopic: parsed.ntfyTopic || defaults.ntfyTopic,
      maxStorageMb: migratedMaxStorageMb,
      kioskLockEnabled: parsed.kioskLockEnabled ?? defaults.kioskLockEnabled,
    };
    if (parsed.maxStorageMb !== migratedMaxStorageMb) {
      await saveSettings(merged);
    }
    return merged;
  } catch {
    const defaults = buildDefaultSettings();
    await saveSettings(defaults);
    return defaults;
  }
}

export async function saveSettings(settings: DoorbellSettings): Promise<void> {
  ensureDirectories();
  if (!SETTINGS_FILE.exists) {
    SETTINGS_FILE.create({ intermediates: true, overwrite: true });
  }
  await SETTINGS_FILE.write(JSON.stringify(settings, null, 2));
}

export function allocateClipPaths(trigger: string): {
  id: string;
  mp4Filename: string;
  thumbFilename: string;
  mp4File: File;
  thumbFile: File;
  mp4NativePath: string;
  thumbNativePath: string;
} {
  ensureDirectories();
  const ts = Date.now();
  const suffix = generateRandomHex(3);
  const id = `${ts}-${trigger}-${suffix}`;
  const mp4Filename = `dong-${id}.mp4`;
  const thumbFilename = `dong-${id}.jpg`;
  const mp4File = new File(RECORDINGS_DIR, mp4Filename);
  const thumbFile = new File(RECORDINGS_DIR, thumbFilename);
  return {
    id,
    mp4Filename,
    thumbFilename,
    mp4File,
    thumbFile,
    mp4NativePath: uriToNativePath(mp4File.uri),
    thumbNativePath: uriToNativePath(thumbFile.uri),
  };
}

export function getClipMp4File(filename: string): File {
  ensureDirectories();
  return new File(RECORDINGS_DIR, filename);
}

export function getClipThumbnailFile(filename: string): File {
  ensureDirectories();
  return new File(RECORDINGS_DIR, filename);
}

export async function loadClipsIndex(): Promise<ClipMetadata[]> {
  ensureDirectories();
  if (!CLIPS_INDEX_FILE.exists) {
    return [];
  }
  try {
    const raw = await CLIPS_INDEX_FILE.text();
    const clips = JSON.parse(raw) as ClipMetadata[];
    return clips
      .filter((clip) => getClipMp4File(clip.filename).exists)
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

async function saveClipsIndex(clips: ClipMetadata[]): Promise<void> {
  ensureDirectories();
  if (!CLIPS_INDEX_FILE.exists) {
    CLIPS_INDEX_FILE.create({ intermediates: true, overwrite: true });
  }
  await CLIPS_INDEX_FILE.write(JSON.stringify(clips));
}

export async function appendClip(clip: ClipMetadata): Promise<ClipMetadata[]> {
  const existing = await loadClipsIndex();
  const next = [clip, ...existing.filter((item) => item.id !== clip.id)];
  await saveClipsIndex(next);
  return next;
}

export async function deleteClipById(clipId: string): Promise<ClipMetadata[]> {
  const existing = await loadClipsIndex();
  const target = existing.find((item) => item.id === clipId);
  if (target) {
    const mp4 = getClipMp4File(target.filename);
    const thumb = getClipThumbnailFile(target.thumbnailFilename);
    if (mp4.exists) mp4.delete();
    if (thumb.exists) thumb.delete();
  }
  const next = existing.filter((item) => item.id !== clipId);
  await saveClipsIndex(next);
  return next;
}

export async function enforceStorageQuota(
  maxStorageMb: number,
): Promise<ClipMetadata[]> {
  const maxBytes = Math.max(64, maxStorageMb) * 1024 * 1024;
  let clips = await loadClipsIndex();
  let totalBytes = clips.reduce((acc, c) => acc + c.sizeBytes, 0);

  if (totalBytes <= maxBytes) {
    return clips;
  }

  // Delete oldest motion-loop clips first to preserve doorbell ring & manual footage
  const motionOldestFirst = clips
    .filter((c) => c.trigger === 'motion')
    .sort((a, b) => a.createdAt - b.createdAt);

  const deletedIds = new Set<string>();
  for (const candidate of motionOldestFirst) {
    if (totalBytes <= maxBytes) break;
    const mp4 = getClipMp4File(candidate.filename);
    const thumb = getClipThumbnailFile(candidate.thumbnailFilename);
    if (mp4.exists) mp4.delete();
    if (thumb.exists) thumb.delete();
    deletedIds.add(candidate.id);
    totalBytes -= candidate.sizeBytes;
  }

  // If still over quota, purge oldest non-motion clips
  if (totalBytes > maxBytes) {
    const remainingOldest = clips
      .filter((c) => !deletedIds.has(c.id))
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const candidate of remainingOldest) {
      if (totalBytes <= maxBytes) break;
      const mp4 = getClipMp4File(candidate.filename);
      const thumb = getClipThumbnailFile(candidate.thumbnailFilename);
      if (mp4.exists) mp4.delete();
      if (thumb.exists) thumb.delete();
      deletedIds.add(candidate.id);
      totalBytes -= candidate.sizeBytes;
    }
  }

  if (deletedIds.size > 0) {
    clips = clips.filter((c) => !deletedIds.has(c.id));
    await saveClipsIndex(clips);
  }
  return clips;
}

export async function getClipThumbnailBase64(
  clip: ClipMetadata,
): Promise<string | undefined> {
  if (!clip.thumbnailFilename) return undefined;
  const thumbFile = getClipThumbnailFile(clip.thumbnailFilename);
  if (!thumbFile.exists) return undefined;
  try {
    return await thumbFile.base64();
  } catch {
    return undefined;
  }
}

export async function streamClipFileChunks(
  clip: ClipMetadata,
  chunkSizeBytes: number,
  onChunk: (chunk: Uint8Array) => Promise<void>,
  isCancelled: () => boolean,
): Promise<void> {
  const mp4File = getClipMp4File(clip.filename);
  if (!mp4File.exists) {
    throw new Error('Clip file not found on device.');
  }
  const handle = mp4File.open(FileMode.ReadOnly);
  try {
    while (!isCancelled()) {
      const chunk = await handle.readBytes(chunkSizeBytes);
      if (!chunk || chunk.byteLength === 0) {
        break;
      }
      await onChunk(chunk);
    }
  } finally {
    handle.close();
  }
}
