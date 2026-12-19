import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { generateRandomHex } from '@/services/crypto';
import type {
  ClipMetadata,
  DoorbellSettings,
  RingCooldownSec,
} from '@/types/doorbell';

export const STORAGE_LIMIT_OPTIONS_MB = [4096, 32768, 65536, 131072] as const;
export const DEFAULT_MAX_STORAGE_MB = 4096;
export const RING_COOLDOWN_OPTIONS_SEC = [0, 3, 5] as const;
export const DEFAULT_RING_COOLDOWN_SEC: RingCooldownSec = 0;

export function normalizeRingCooldownSec(value: unknown): RingCooldownSec {
  const num = Number(value);
  if (num === 3 || num === 5) return num;
  return DEFAULT_RING_COOLDOWN_SEC;
}

const DONG_DIR = new Directory(Paths.document, 'dong');
const RECORDINGS_DIR = new Directory(DONG_DIR, 'recordings');
const SETTINGS_FILE = new File(DONG_DIR, 'settings.json');
const CLIPS_INDEX_FILE = new File(DONG_DIR, 'clips.json');

let directoriesEnsured = false;
let cachedClips: ClipMetadata[] | null = null;
let indexQueue: Promise<unknown> = Promise.resolve();

function uriToNativePath(uri: string): string {
  return decodeURI(uri.replace(/^file:\/\//, ''));
}

function ensureDirectories(): void {
  if (directoriesEnsured) return;
  if (!DONG_DIR.exists) {
    DONG_DIR.create({ intermediates: true, idempotent: true });
  }
  if (!RECORDINGS_DIR.exists) {
    RECORDINGS_DIR.create({ intermediates: true, idempotent: true });
  }
  directoriesEnsured = true;
}

function withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = indexQueue.then(fn, fn);
  indexQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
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
    return {
      ...defaults,
      ...parsed,
      doorbellId: parsed.doorbellId || defaults.doorbellId,
      pairingSecret: parsed.pairingSecret || defaults.pairingSecret,
      ntfyTopic: parsed.ntfyTopic || defaults.ntfyTopic,
      ringCooldownSec: normalizeRingCooldownSec(parsed.ringCooldownSec),
      kioskLockEnabled: parsed.kioskLockEnabled ?? defaults.kioskLockEnabled,
    };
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

export function getClipMp4NativePath(filename: string): string {
  return uriToNativePath(getClipMp4File(filename).uri);
}

export function getClipThumbnailFile(filename: string): File {
  ensureDirectories();
  return new File(RECORDINGS_DIR, filename);
}

function deleteClipFiles(clip: ClipMetadata): void {
  const mp4 = getClipMp4File(clip.filename);
  const thumb = getClipThumbnailFile(clip.thumbnailFilename);
  if (mp4.exists) mp4.delete();
  if (thumb.exists) thumb.delete();
}

function listRecordingFilenames(): Set<string> {
  if (!RECORDINGS_DIR.exists) {
    directoriesEnsured = false;
    ensureDirectories();
  }
  const names = new Set<string>();
  for (const entry of RECORDINGS_DIR.list()) {
    if (entry instanceof File) {
      names.add(entry.name);
    }
  }
  return names;
}

async function saveClipsIndexUnlocked(clips: ClipMetadata[]): Promise<void> {
  ensureDirectories();
  if (!CLIPS_INDEX_FILE.exists) {
    CLIPS_INDEX_FILE.create({ intermediates: true, overwrite: true });
  }
  await CLIPS_INDEX_FILE.write(JSON.stringify(clips));
}

async function loadClipsIndexUnlocked(
  forceDiskVerify: boolean,
): Promise<ClipMetadata[]> {
  if (cachedClips !== null && !forceDiskVerify) {
    return cachedClips;
  }

  ensureDirectories();

  let sourceClips: ClipMetadata[];
  if (cachedClips !== null) {
    sourceClips = cachedClips;
  } else {
    if (!CLIPS_INDEX_FILE.exists) {
      cachedClips = [];
      return cachedClips;
    }
    try {
      const raw = await CLIPS_INDEX_FILE.text();
      sourceClips = JSON.parse(raw) as ClipMetadata[];
    } catch {
      cachedClips = [];
      return cachedClips;
    }
  }

  // Single directory listing avoids O(N) per-file native stat calls.
  const existingNames = listRecordingFilenames();
  const valid = sourceClips
    .filter((clip) => existingNames.has(clip.filename))
    .sort((a, b) => b.createdAt - a.createdAt);

  if (valid.length !== sourceClips.length) {
    await saveClipsIndexUnlocked(valid);
  }

  cachedClips = valid;
  return valid;
}

async function applyStorageQuotaUnlocked(
  sourceClips: ClipMetadata[],
  maxStorageMb: number,
  alwaysPersist = false,
): Promise<{ clips: ClipMetadata[]; deletedIds: string[] }> {
  const maxBytes = Math.max(64, maxStorageMb) * 1024 * 1024;
  let totalBytes = sourceClips.reduce((acc, c) => acc + c.sizeBytes, 0);

  if (totalBytes <= maxBytes) {
    if (alwaysPersist) {
      await saveClipsIndexUnlocked(sourceClips);
      cachedClips = sourceClips;
    }
    return { clips: sourceClips, deletedIds: [] };
  }

  // Delete oldest motion-loop clips first to preserve doorbell ring & manual footage
  const motionOldestFirst = sourceClips
    .filter((c) => c.trigger === 'motion')
    .sort((a, b) => a.createdAt - b.createdAt);

  const deletedIds = new Set<string>();
  for (const candidate of motionOldestFirst) {
    if (totalBytes <= maxBytes) break;
    deleteClipFiles(candidate);
    deletedIds.add(candidate.id);
    totalBytes -= candidate.sizeBytes;
  }

  // If still over quota, purge oldest non-motion clips
  if (totalBytes > maxBytes) {
    const remainingOldest = sourceClips
      .filter((c) => !deletedIds.has(c.id))
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const candidate of remainingOldest) {
      if (totalBytes <= maxBytes) break;
      deleteClipFiles(candidate);
      deletedIds.add(candidate.id);
      totalBytes -= candidate.sizeBytes;
    }
  }

  if (deletedIds.size === 0) {
    if (alwaysPersist) {
      await saveClipsIndexUnlocked(sourceClips);
      cachedClips = sourceClips;
    }
    return { clips: sourceClips, deletedIds: [] };
  }

  const remaining = sourceClips.filter((c) => !deletedIds.has(c.id));
  await saveClipsIndexUnlocked(remaining);
  cachedClips = remaining;
  return {
    clips: remaining,
    deletedIds: Array.from(deletedIds),
  };
}

export async function loadClipsIndex(
  forceDiskVerify = false,
): Promise<ClipMetadata[]> {
  return withIndexLock(() => loadClipsIndexUnlocked(forceDiskVerify));
}

export async function appendClipAndEnforceQuota(
  clip: ClipMetadata,
  maxStorageMb: number,
): Promise<{ clips: ClipMetadata[]; deletedIds: string[] }> {
  return withIndexLock(async () => {
    const existing = await loadClipsIndexUnlocked(false);
    const next = [clip, ...existing.filter((item) => item.id !== clip.id)].sort(
      (a, b) => b.createdAt - a.createdAt,
    );
    return applyStorageQuotaUnlocked(next, maxStorageMb, true);
  });
}

export async function deleteClipById(clipId: string): Promise<ClipMetadata[]> {
  return withIndexLock(async () => {
    const existing = await loadClipsIndexUnlocked(false);
    const target = existing.find((item) => item.id === clipId);
    if (target) {
      deleteClipFiles(target);
    }
    const next = existing.filter((item) => item.id !== clipId);
    await saveClipsIndexUnlocked(next);
    cachedClips = next;
    return next;
  });
}

export async function enforceStorageQuota(
  maxStorageMb: number,
): Promise<{ clips: ClipMetadata[]; deletedIds: string[] }> {
  return withIndexLock(async () => {
    const existing = await loadClipsIndexUnlocked(false);
    return applyStorageQuotaUnlocked(existing, maxStorageMb);
  });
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

const FALLBACK_READ_BUFFER_BYTES = 256 * 1024;

export async function streamClipFileChunks(
  clip: ClipMetadata,
  chunkSizeBytes: number,
  onChunk: (chunk: Uint8Array) => Promise<void>,
  isCancelled: () => boolean,
): Promise<void> {
  const mp4File = getClipMp4File(clip.filename);
  const handle = mp4File.open(FileMode.ReadOnly);
  const readSize = Math.max(chunkSizeBytes, FALLBACK_READ_BUFFER_BYTES);
  let pendingRead: Promise<Uint8Array> | null = handle.readBytes(readSize);

  try {
    while (pendingRead && !isCancelled()) {
      const buffer = await pendingRead;
      pendingRead = null;
      if (!buffer || buffer.byteLength === 0) {
        break;
      }

      // Prefetch the next disk block while sending slices from the current block.
      if (buffer.byteLength === readSize && !isCancelled()) {
        pendingRead = handle.readBytes(readSize);
      }

      for (let offset = 0; offset < buffer.byteLength; offset += chunkSizeBytes) {
        if (isCancelled()) {
          break;
        }
        const end = Math.min(offset + chunkSizeBytes, buffer.byteLength);
        const slice =
          offset === 0 && end === buffer.byteLength
            ? buffer
            : buffer.subarray(offset, end);
        await onChunk(slice);
      }
    }
  } finally {
    if (pendingRead) {
      await pendingRead.catch(() => undefined);
    }
    handle.close();
  }
}
