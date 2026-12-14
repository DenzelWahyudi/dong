import { BatteryCharging, BatteryMedium, HardDrive, Lock, Settings } from 'lucide-react';
import type { ViewerSnapshot } from '../services/webrtcViewer';
import type { ViewerConfig } from '../types/doorbell';

interface TopNavProps {
  config: ViewerConfig;
  snapshot: ViewerSnapshot;
  onOpenSettings: () => void;
  onLock: () => void;
}

function formatCompactMb(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function TopNav({ config, snapshot, onOpenSettings, onLock }: TopNavProps) {
  const { presence, doorbellOnline, phase, telemetry } = snapshot;

  const statusChip = (() => {
    if (phase === 'live') {
      return {
        label: '● LIVE STREAM',
        classes: 'border-[#D4FF00]/40 bg-[#D4FF00]/10 text-[#D4FF00]',
      };
    }
    if (presence?.status === 'ringing' || snapshot.ringAlertBanner) {
      return {
        label: '● RINGING',
        classes: 'border-amber-400/50 bg-amber-400/15 text-amber-300',
      };
    }
    if (doorbellOnline) {
      return {
        label: '● DOORBELL READY',
        classes: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-400',
      };
    }
    return {
      label: snapshot.mqttConnected ? '○ DOORBELL OFFLINE' : '○ CONNECTING SIGNAL',
      classes: 'border-zinc-800 bg-zinc-900/80 text-zinc-400',
    };
  })();

  const label = presence?.doorbellName || config.doorbellName || 'Front Door';

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-900 bg-[#050505]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
        {/* Left brand & device tag */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 rounded-full border border-zinc-800 bg-[#0e1015] px-3.5 py-1.5">
            <span className="h-2 w-2 rounded-full bg-[#D4FF00]" />
            <span className="font-mono-tech text-xs font-extrabold tracking-[0.2em] text-white">
              DONG
            </span>
          </div>
          <div className="hidden items-center gap-2 sm:flex">
            <span className="text-sm font-semibold text-zinc-200">{label}</span>
            <span className="font-mono-tech text-[11px] text-zinc-600">
              [{config.doorbellId || 'UNPAIRED'}]
            </span>
          </div>
        </div>

        {/* Center/Right telemetry + controls */}
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`font-mono-tech rounded-full border px-3 py-1 text-[11px] font-bold tracking-wider ${statusChip.classes}`}>
            {statusChip.label}
          </span>

          {telemetry && (
            <div className="hidden items-center gap-2 md:flex">
              <span className="font-mono-tech inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#0d0e12] px-3 py-1 text-[11px] text-zinc-300">
                {telemetry.isCharging ? (
                  <BatteryCharging className="h-3.5 w-3.5 text-[#D4FF00]" />
                ) : (
                  <BatteryMedium className="h-3.5 w-3.5 text-zinc-400" />
                )}
                {telemetry.batteryLevel}%
              </span>
              <span className="font-mono-tech inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#0d0e12] px-3 py-1 text-[11px] text-zinc-300">
                <HardDrive className="h-3.5 w-3.5 text-zinc-400" />
                {formatCompactMb(telemetry.recordingsBytes)}
                {presence?.settingsSummary?.maxStorageMb
                  ? ` / ${
                      presence.settingsSummary.maxStorageMb >= 1024
                        ? `${(presence.settingsSummary.maxStorageMb / 1024).toFixed(0)} GB`
                        : `${presence.settingsSummary.maxStorageMb} MB`
                    }`
                  : ''}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#0f1014] px-3.5 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-[#171920]">
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={onLock}
            className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-[#0f1014] px-3 py-1.5 text-xs font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-white"
            title="Lock console">
            <Lock className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
