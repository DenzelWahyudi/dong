import type { ViewerConfig } from '../types/doorbell';

const STORAGE_KEY = 'dong.viewer.config.v1';

export const DEFAULT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';

export function loadViewerConfig(): ViewerConfig {
  const base: ViewerConfig = {
    doorbellId: import.meta.env.VITE_DONG_DOORBELL_ID ?? '',
    pairingSecret: import.meta.env.VITE_DONG_PAIRING_SECRET ?? '',
    doorbellName: import.meta.env.VITE_DONG_NAME ?? 'Front Door',
    brokerUrl: import.meta.env.VITE_DONG_BROKER_URL ?? DEFAULT_BROKER_URL,
    turnServerUrl: import.meta.env.VITE_DONG_TURN_URL ?? '',
    turnUsername: import.meta.env.VITE_DONG_TURN_USER ?? '',
    turnCredential: import.meta.env.VITE_DONG_TURN_CREDENTIAL ?? '',
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<ViewerConfig>;
    return {
      doorbellId: parsed.doorbellId ?? base.doorbellId,
      pairingSecret: parsed.pairingSecret ?? base.pairingSecret,
      doorbellName: parsed.doorbellName ?? base.doorbellName,
      brokerUrl: parsed.brokerUrl || DEFAULT_BROKER_URL,
      turnServerUrl: parsed.turnServerUrl ?? base.turnServerUrl,
      turnUsername: parsed.turnUsername ?? base.turnUsername,
      turnCredential: parsed.turnCredential ?? base.turnCredential,
    };
  } catch {
    return base;
  }
}

export function saveViewerConfig(config: ViewerConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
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
