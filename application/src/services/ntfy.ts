import type { DoorbellSettings } from '@/types/doorbell';

export interface NtfyPublishResult {
  ok: boolean;
  error?: string;
}

function buildLiveViewUrl(baseUrl: string, doorbellId: string): string {
  const trimmed = baseUrl.trim().replace(/\/$/, '');
  if (!trimmed) return 'https://ntfy.sh';
  const separator = trimmed.includes('?') ? '&' : '?';
  return `${trimmed}${separator}view=live&d=${encodeURIComponent(doorbellId)}`;
}

export async function sendDoorbellNtfyAlert(
  settings: DoorbellSettings,
  timestampMs: number,
): Promise<NtfyPublishResult> {
  const topic = settings.ntfyTopic.trim();
  const server = settings.ntfyServerUrl.trim().replace(/\/$/, '') || 'https://ntfy.sh';

  if (!topic) {
    return { ok: false, error: 'ntfy topic is not configured' };
  }

  const timeLabel = new Date(timestampMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const liveUrl = buildLiveViewUrl(settings.websiteUrl, settings.doorbellId);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (settings.ntfyToken.trim()) {
    headers.Authorization = `Bearer ${settings.ntfyToken.trim()}`;
  }

  try {
    const response = await fetch(server, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        topic,
        title: `DONG · ${settings.doorbellName}`,
        message: `Doorbell pressed at ${timeLabel}. Tap to answer live video & audio.`,
        priority: 5,
        tags: ['bell', 'camera'],
        click: liveUrl,
        actions: [
          {
            action: 'view',
            label: 'Open Live View',
            url: liveUrl,
            clear: true,
          },
        ],
      }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      return {
        ok: false,
        error: `ntfy HTTP ${response.status}${text ? `: ${text}` : ''}`,
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error sending ntfy alert',
    };
  }
}
