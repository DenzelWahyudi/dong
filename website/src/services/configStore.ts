import { sha256Hex } from './crypto';
import type { ViewerConfig } from '../types/doorbell';

const STORAGE_KEY = 'dong.viewer.config.v1';
const SESSION_UNLOCK_KEY = 'dong.viewer.unlocked.v1';
const DEFAULT_PIN_PLAINTEXT = '1234';

export const DEFAULT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';

export async function getDefaultPinHash(): Promise<string> {
  return await sha256Hex(`dong-pin:${DEFAULT_PIN_PLAINTEXT}`);
}

export async function hashPin(pin: string): Promise<string> {
  return await sha256Hex(`dong-pin:${pin.trim()}`);
}

export async function loadViewerConfig(): Promise<ViewerConfig> {
  const defaultHash = await getDefaultPinHash();
  const base: ViewerConfig = {
    doorbellId: import.meta.env.VITE_DONG_DOORBELL_ID ?? '',
    pairingSecret: import.meta.env.VITE_DONG_PAIRING_SECRET ?? '',
    doorbellName: import.meta.env.VITE_DONG_NAME ?? 'Front Door',
    brokerUrl: import.meta.env.VITE_DONG_BROKER_URL ?? DEFAULT_BROKER_URL,
    websitePinHash: defaultHash,
    turnServerUrl: import.meta.env.VITE_DONG_TURN_URL ?? '',
    turnUsername: import.meta.env.VITE_DONG_TURN_USER ?? '',
    turnCredential: import.meta.env.VITE_DONG_TURN_CREDENTIAL ?? '',
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<ViewerConfig>;
    return {
      ...base,
      ...parsed,
      websitePinHash: parsed.websitePinHash || defaultHash,
      brokerUrl: parsed.brokerUrl || DEFAULT_BROKER_URL,
    };
  } catch {
    return base;
  }
}

export function saveViewerConfig(config: ViewerConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
}

export function isSessionUnlocked(): boolean {
  return sessionStorage.getItem(SESSION_UNLOCK_KEY) === '1';
}

export function setSessionUnlocked(unlocked: boolean): void {
  if (unlocked) {
    sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
  } else {
    sessionStorage.removeItem(SESSION_UNLOCK_KEY);
  }
}

export interface ParsedPairingUrl {
  doorbellId?: string;
  pairingSecret?: string;
  brokerUrl?: string;
  doorbellName?: string;
  wantsLiveView: boolean;
}

export function parsePairingInput(rawInput: string): ParsedPairingUrl {
  const trimmed = rawInput.trim();
  if (!trimmed) return { wantsLiveView: false };

  try {
    const url = trimmed.startsWith('http')
      ? new URL(trimmed)
      : new URL(`https://dong.local/?${trimmed.replace(/^\?/, '')}`);
    const params = url.searchParams;
    return {
      doorbellId: params.get('d') || undefined,
      pairingSecret: params.get('k') || undefined,
      brokerUrl: params.get('b') || undefined,
      doorbellName: params.get('name') || undefined,
      wantsLiveView: params.get('view') === 'live',
    };
  } catch {
    return { wantsLiveView: false };
  }
}

export function consumeLocationPairingParams(
  current: ViewerConfig,
): { nextConfig: ViewerConfig; changed: boolean; wantsLiveView: boolean } {
  const parsed = parsePairingInput(window.location.search);
  let changed = false;
  const nextConfig = { ...current };

  if (parsed.doorbellId && parsed.doorbellId !== current.doorbellId) {
    nextConfig.doorbellId = parsed.doorbellId;
    changed = true;
  }
  if (parsed.pairingSecret && parsed.pairingSecret !== current.pairingSecret) {
    nextConfig.pairingSecret = parsed.pairingSecret;
    changed = true;
  }
  if (parsed.brokerUrl && parsed.brokerUrl !== current.brokerUrl) {
    nextConfig.brokerUrl = parsed.brokerUrl;
    changed = true;
  }
  if (parsed.doorbellName && parsed.doorbellName !== current.doorbellName) {
    nextConfig.doorbellName = parsed.doorbellName;
    changed = true;
  }

  if (changed) {
    saveViewerConfig(nextConfig);
    // Clean sensitive pairing secret from URL bar while preserving ?view=live
    const cleanUrl = parsed.wantsLiveView
      ? `${window.location.pathname}?view=live`
      : window.location.pathname;
    window.history.replaceState({}, '', cleanUrl);
  }

  return {
    nextConfig,
    changed,
    wantsLiveView: parsed.wantsLiveView,
  };
}
