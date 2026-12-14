import { useEffect, useRef, useState } from 'react';
import { BatteryCharging, BatteryMedium, HardDrive, Settings } from 'lucide-react';
import type { ViewerSnapshot } from '../services/webrtcViewer';
import type { ViewerConfig } from '../types/doorbell';

const SETTINGS_HOLD_MS = 3000;

interface TopNavProps {
  config: ViewerConfig;
  snapshot: ViewerSnapshot;
  onOpenSettings: () => void;
}

function formatCompactMb(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export function TopNav({ config, snapshot, onOpenSettings }: TopNavProps) {
  const { presence, doorbellOnline, phase, telemetry } = snapshot;
  const [isHoldingSettings, setIsHoldingSettings] = useState(false);
  const [showHoldHint, setShowHoldHint] = useState(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holdCompletedRef = useRef(false);

  const clearHoldTimers = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    };
  }, []);

  const startHold = () => {
    clearHoldTimers();
    if (hintTimerRef.current) {
      clearTimeout(hintTimerRef.current);
      hintTimerRef.current = null;
    }
    holdCompletedRef.current = false;
    setShowHoldHint(false);
    setIsHoldingSettings(true);

    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      holdCompletedRef.current = true;
      setIsHoldingSettings(false);
      onOpenSettings();
    }, SETTINGS_HOLD_MS);
  };

  const cancelHold = (showHintOnEarlyRelease: boolean) => {
    const wasHolding = holdTimerRef.current !== null;
    clearHoldTimers();
    setIsHoldingSettings(false);

    if (showHintOnEarlyRelease && wasHolding && !holdCompletedRef.current) {
      setShowHoldHint(true);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => {
        setShowHoldHint(false);
        hintTimerRef.current = null;
      }, 1500);
    }
  };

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
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              startHold();
            }}
            onPointerUp={() => cancelHold(true)}
            onPointerCancel={() => cancelHold(false)}
            onPointerLeave={() => cancelHold(false)}
            onBlur={() => cancelHold(false)}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                e.preventDefault();
                startHold();
              }
            }}
            onKeyUp={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                cancelHold(true);
              }
            }}
            onContextMenu={(e) => e.preventDefault()}
            title="Hold for 3 seconds to open settings"
            aria-label="Hold for 3 seconds to open settings"
            className={`relative inline-flex select-none touch-none items-center gap-1.5 overflow-hidden rounded-full border px-3.5 py-1.5 text-xs font-medium transition [-webkit-touch-callout:none] ${
              isHoldingSettings
                ? 'border-[#D4FF00]/60 bg-[#0f1014] text-white'
                : 'border-zinc-800 bg-[#0f1014] text-zinc-200 hover:border-zinc-700 hover:bg-[#171920]'
            }`}>
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 origin-left bg-[#D4FF00]/20 transition-transform ease-linear ${
                isHoldingSettings
                  ? 'scale-x-100 duration-[3000ms]'
                  : 'scale-x-0 duration-150'
              }`}
            />
            <Settings
              className={`relative z-10 h-3.5 w-3.5 transition-colors ${
                isHoldingSettings ? 'animate-spin text-[#D4FF00]' : ''
              }`}
            />
            <span
              className={`relative z-10 ${
                isHoldingSettings || showHoldHint ? 'inline' : 'hidden sm:inline'
              }`}>
              {isHoldingSettings
                ? 'Hold…'
                : showHoldHint
                  ? 'Hold 3s'
                  : 'Settings'}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
