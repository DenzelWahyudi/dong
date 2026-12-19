import React, { useEffect, useState } from 'react';
import { Check, Shield, Sliders, X } from 'lucide-react';
import { DEFAULT_BROKER_URL, parsePairingInput } from '../services/configStore';
import type {
  RemoteDoorbellSettings,
  RingCooldownSec,
  ScreenIdleMode,
  ViewerConfig,
} from '../types/doorbell';

interface SettingsModalProps {
  open: boolean;
  config: ViewerConfig;
  remoteSettings: RemoteDoorbellSettings | null;
  isLiveConnected: boolean;
  onClose: () => void;
  onSaveViewerConfig: (next: ViewerConfig) => void;
  onSaveRemoteSettings: (next: Partial<RemoteDoorbellSettings>) => void;
}

type ModalTab = 'rules' | 'pairing';

const STORAGE_LIMIT_OPTIONS_MB = [4096, 32768, 65536, 131072] as const;
const DEFAULT_MAX_STORAGE_MB = 4096;
const RING_COOLDOWN_OPTIONS_SEC = [0, 3, 5] as const;
const DEFAULT_RING_COOLDOWN_SEC: RingCooldownSec = 0;

function normalizeRingCooldownSec(value: unknown): RingCooldownSec {
  const num = Number(value);
  if (num === 3 || num === 5) return num;
  return DEFAULT_RING_COOLDOWN_SEC;
}

export function SettingsModal(props: SettingsModalProps) {
  if (!props.open) return null;
  return (
    <SettingsDialogContent
      key={`${props.config.doorbellId}-${props.isLiveConnected ? 'live' : 'idle'}`}
      {...props}
    />
  );
}

function SettingsDialogContent({
  config,
  remoteSettings,
  isLiveConnected,
  onClose,
  onSaveViewerConfig,
  onSaveRemoteSettings,
}: SettingsModalProps) {
  const [tab, setTab] = useState<ModalTab>(isLiveConnected ? 'rules' : 'pairing');

  // Remote doorbell draft
  const [doorbellName, setDoorbellName] = useState(
    remoteSettings?.doorbellName || config.doorbellName,
  );
  const [websiteUrl, setWebsiteUrl] = useState(
    remoteSettings?.websiteUrl || window.location.origin,
  );
  const [ntfyServerUrl, setNtfyServerUrl] = useState(
    remoteSettings?.ntfyServerUrl || 'https://ntfy.sh',
  );
  const [ntfyTopic, setNtfyTopic] = useState(remoteSettings?.ntfyTopic || '');
  const [ntfyToken, setNtfyToken] = useState(remoteSettings?.ntfyToken || '');
  const [ringRecordDurationSec, setRingRecordDurationSec] = useState(
    remoteSettings?.ringRecordDurationSec ?? 45,
  );
  const [motionLoopEnabled, setMotionLoopEnabled] = useState(
    remoteSettings?.motionLoopEnabled ?? false,
  );
  const [motionClipDurationSec, setMotionClipDurationSec] = useState(
    remoteSettings?.motionClipDurationSec ?? 20,
  );
  const [motionSensitivity, setMotionSensitivity] = useState(
    remoteSettings?.motionSensitivity ?? 62,
  );
  const [maxStorageMb, setMaxStorageMb] = useState(
    remoteSettings?.maxStorageMb ?? DEFAULT_MAX_STORAGE_MB,
  );
  const [screenIdleMode, setScreenIdleMode] = useState<ScreenIdleMode>(
    remoteSettings?.screenIdleMode ?? 'blackout_motion',
  );
  const [idleTimeoutSec, setIdleTimeoutSec] = useState(
    remoteSettings?.idleTimeoutSec ?? 20,
  );
  const [ringCooldownSec, setRingCooldownSec] = useState<RingCooldownSec>(() =>
    normalizeRingCooldownSec(remoteSettings?.ringCooldownSec),
  );

  // Local website pairing draft
  const [pairingPaste, setPairingPaste] = useState('');
  const [doorbellId, setDoorbellId] = useState(config.doorbellId);
  const [pairingSecret, setPairingSecret] = useState(config.pairingSecret);
  const [brokerUrl, setBrokerUrl] = useState(config.brokerUrl || DEFAULT_BROKER_URL);
  const [turnServerUrl, setTurnServerUrl] = useState(config.turnServerUrl);
  const [turnUsername, setTurnUsername] = useState(config.turnUsername);
  const [turnCredential, setTurnCredential] = useState(config.turnCredential);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  const handlePastePairing = (val: string) => {
    setPairingPaste(val);
    const parsed = parsePairingInput(val);
    if (parsed.doorbellId) setDoorbellId(parsed.doorbellId);
    if (parsed.pairingSecret) setPairingSecret(parsed.pairingSecret);
    if (parsed.brokerUrl) setBrokerUrl(parsed.brokerUrl);
    if (parsed.doorbellName) setDoorbellName(parsed.doorbellName);
  };

  const handleSaveRules = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isLiveConnected) return;
    onSaveRemoteSettings({
      doorbellName: doorbellName.trim() || 'Front Door',
      websiteUrl: websiteUrl.trim(),
      ntfyServerUrl: ntfyServerUrl.trim() || 'https://ntfy.sh',
      ntfyTopic: ntfyTopic.trim(),
      ntfyToken: ntfyToken.trim(),
      ringRecordDurationSec,
      motionLoopEnabled,
      motionClipDurationSec,
      motionSensitivity,
      maxStorageMb,
      screenIdleMode,
      idleTimeoutSec,
      ringCooldownSec,
    });
    setSavedNotice('Doorbell settings synced to smartphone.');
  };

  const handleSavePairing = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveViewerConfig({
      doorbellId: doorbellId.trim(),
      pairingSecret: pairingSecret.trim(),
      doorbellName: doorbellName.trim() || config.doorbellName || 'Front Door',
      brokerUrl: brokerUrl.trim() || DEFAULT_BROKER_URL,
      turnServerUrl: turnServerUrl.trim(),
      turnUsername: turnUsername.trim(),
      turnCredential: turnCredential.trim(),
    });
    setSavedNotice('Pairing settings saved.');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-none bg-black/85 p-3 backdrop-blur-sm sm:p-4">
      <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#0b0c10] shadow-2xl sm:max-h-[88dvh] sm:rounded-3xl">
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 px-4 py-3 sm:px-5 sm:py-4">
          <div className="flex items-center gap-2.5">
            <span className="font-mono-tech text-xs font-bold tracking-widest text-[#D4FF00]">
              [ DONG SETTINGS ]
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-zinc-800 p-1.5 text-zinc-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex shrink-0 gap-2 border-b border-zinc-900 px-4 py-2.5 sm:px-5 sm:py-3">
          <button
            type="button"
            onClick={() => setTab('rules')}
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-semibold transition ${
              tab === 'rules'
                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                : 'border-zinc-800 bg-[#12141a] text-zinc-400 hover:text-white'
            }`}>
            <Sliders className="h-3.5 w-3.5" />
            Doorbell Rules
          </button>
          <button
            type="button"
            onClick={() => setTab('pairing')}
            className={`inline-flex items-center gap-2 rounded-full border px-4 py-1.5 text-xs font-semibold transition ${
              tab === 'pairing'
                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                : 'border-zinc-800 bg-[#12141a] text-zinc-400 hover:text-white'
            }`}>
            <Shield className="h-3.5 w-3.5" />
            Pairing
          </button>
        </div>

        {savedNotice && (
          <div className="mx-4 mt-3 flex shrink-0 items-center gap-2 rounded-xl border border-[#D4FF00]/30 bg-[#D4FF00]/10 px-3.5 py-2 text-xs font-medium text-[#D4FF00] sm:mx-5">
            <Check className="h-3.5 w-3.5" />
            {savedNotice}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {tab === 'rules' ? (
            !isLiveConnected ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 bg-[#07080b] p-6 text-center">
                <p className="text-sm font-semibold text-zinc-200">
                  Connect Live View to edit smartphone rules remotely
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Changes sync directly to your outdoor Android phone over the encrypted WebRTC DataChannel.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSaveRules} className="space-y-5">
                <div className="rounded-2xl border border-zinc-800/80 bg-[#08090c] p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-semibold text-white">
                        Record on Doorbell Press
                      </p>
                      <p className="text-xs text-zinc-500">
                        Mandatory local MP4 capture every time a visitor rings
                      </p>
                    </div>
                    <span className="font-mono-tech rounded-full bg-[#D4FF00]/15 px-3 py-1 text-[10px] font-bold text-[#D4FF00]">
                      REQUIRED
                    </span>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs text-zinc-400">
                      Ring Clip Length
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {[20, 45, 60, 90].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setRingRecordDurationSec(sec)}
                          className={`rounded-full border px-3.5 py-1 text-xs font-semibold ${
                            ringRecordDurationSec === sec
                              ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                              : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                          }`}>
                          {sec}s
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <div>
                      <p className="text-sm font-semibold text-white">
                        Motion Loop Recording
                      </p>
                      <p className="text-xs text-zinc-500">
                        Automatically record motion clips with auto-cleanup
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMotionLoopEnabled((v) => !v)}
                      className={`rounded-full px-4 py-1.5 text-xs font-bold transition ${
                        motionLoopEnabled
                          ? 'bg-[#D4FF00] text-[#050505]'
                          : 'border border-zinc-700 bg-zinc-900 text-zinc-400'
                      }`}>
                      {motionLoopEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className="mb-1.5 block text-xs text-zinc-400">
                        Motion Clip Length
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {[15, 20, 30].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setMotionClipDurationSec(sec)}
                            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                              motionClipDurationSec === sec
                                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                                : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                            }`}>
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-xs text-zinc-400">
                        Auto-Cleanup Storage Limit
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {STORAGE_LIMIT_OPTIONS_MB.map((mb) => (
                          <button
                            key={mb}
                            type="button"
                            onClick={() => setMaxStorageMb(mb)}
                            className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                              maxStorageMb === mb
                                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                                : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                            }`}>
                            {mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs text-zinc-400">
                      Motion Sensitivity: {motionSensitivity}
                    </label>
                    <input
                      type="range"
                      min={15}
                      max={95}
                      value={motionSensitivity}
                      onChange={(e) => setMotionSensitivity(Number(e.target.value))}
                      className="w-full accent-[#D4FF00]"
                    />
                  </div>
                </div>

                <div className="rounded-2xl border border-zinc-800/80 bg-[#08090c] p-4 space-y-4">
                  <p className="font-mono-tech text-[11px] font-bold tracking-wider text-zinc-400">
                    [ OUTDOOR SCREEN & NTFY.SH ]
                  </p>

                  <div>
                    <label className="mb-1.5 block text-xs text-zinc-400">
                      Outdoor Screen Idle Mode
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setScreenIdleMode('blackout_motion')}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
                          screenIdleMode === 'blackout_motion'
                            ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                            : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                        }`}>
                        Off Unless Tap or Motion
                      </button>
                      <button
                        type="button"
                        onClick={() => setScreenIdleMode('dim_always_on')}
                        className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
                          screenIdleMode === 'dim_always_on'
                            ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                            : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                        }`}>
                        Dim Always-On
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        Idle Timeout (sec)
                      </label>
                      <input
                        type="number"
                        min={8}
                        max={120}
                        value={idleTimeoutSec}
                        onChange={(e) => setIdleTimeoutSec(Number(e.target.value))}
                        className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs text-zinc-400">
                        Ring Cooldown
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        {RING_COOLDOWN_OPTIONS_SEC.map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setRingCooldownSec(sec)}
                            className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold ${
                              ringCooldownSec === sec
                                ? 'border-[#D4FF00] bg-[#D4FF00] text-[#050505]'
                                : 'border-zinc-800 bg-[#12141a] text-zinc-300'
                            }`}>
                            {sec === 0 ? 'Off' : `${sec}s`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        Doorbell Name
                      </label>
                      <input
                        type="text"
                        value={doorbellName}
                        onChange={(e) => setDoorbellName(e.target.value)}
                        className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        Vercel Website URL (for ntfy link)
                      </label>
                      <input
                        type="text"
                        value={websiteUrl}
                        onChange={(e) => setWebsiteUrl(e.target.value)}
                        className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        ntfy Server URL
                      </label>
                      <input
                        type="text"
                        value={ntfyServerUrl}
                        onChange={(e) => setNtfyServerUrl(e.target.value)}
                        className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs text-zinc-400">
                        ntfy Topic
                      </label>
                      <input
                        type="text"
                        value={ntfyTopic}
                        onChange={(e) => setNtfyTopic(e.target.value)}
                        className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-zinc-400">
                      ntfy Bearer Token (Optional)
                    </label>
                    <input
                      type="password"
                      value={ntfyToken}
                      onChange={(e) => setNtfyToken(e.target.value)}
                      placeholder="tk_..."
                      className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full rounded-full bg-[#D4FF00] py-2.5 text-sm font-bold text-[#050505] transition hover:bg-[#e1ff4d]">
                  Sync Settings to Phone
                </button>
              </form>
            )
          ) : (
            <form onSubmit={handleSavePairing} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Quick Import from Pairing URL
                </label>
                <input
                  type="text"
                  value={pairingPaste}
                  onChange={(e) => handlePastePairing(e.target.value)}
                  placeholder="https://.../?d=dong-...&k=..."
                  className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2.5 text-base text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00] sm:text-xs"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">
                    Doorbell ID
                  </label>
                  <input
                    type="text"
                    value={doorbellId}
                    onChange={(e) => setDoorbellId(e.target.value)}
                    className="font-mono-tech w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">
                    MQTT WSS Broker
                  </label>
                  <input
                    type="text"
                    value={brokerUrl}
                    onChange={(e) => setBrokerUrl(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-zinc-400">
                  Pairing Secret
                </label>
                <input
                  type="password"
                  value={pairingSecret}
                  onChange={(e) => setPairingSecret(e.target.value)}
                  className="font-mono-tech w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white outline-none focus:border-[#D4FF00] sm:text-xs"
                />
              </div>

              <div className="rounded-2xl border border-zinc-800/80 bg-[#08090c] p-4 space-y-3">
                <p className="font-mono-tech text-[11px] font-bold tracking-wider text-zinc-400">
                  [ OPTIONAL TURN RELAY ]
                </p>
                <input
                  type="text"
                  value={turnServerUrl}
                  onChange={(e) => setTurnServerUrl(e.target.value)}
                  placeholder="turn:relay.example.com:3478 (optional)"
                  className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00] sm:text-xs"
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={turnUsername}
                    onChange={(e) => setTurnUsername(e.target.value)}
                    placeholder="TURN username"
                    className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00] sm:text-xs"
                  />
                  <input
                    type="password"
                    value={turnCredential}
                    onChange={(e) => setTurnCredential(e.target.value)}
                    placeholder="TURN credential"
                    className="w-full rounded-xl border border-zinc-800 bg-[#0e1015] px-3 py-2 text-base text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00] sm:text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full rounded-full bg-[#D4FF00] py-2.5 text-sm font-bold text-[#050505] transition hover:bg-[#e1ff4d]">
                Save Pairing
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
