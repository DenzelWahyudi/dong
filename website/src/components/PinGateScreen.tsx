import React, { useState } from 'react';
import { BellRing, KeyRound, Link2, Lock, ShieldCheck } from 'lucide-react';
import {
  DEFAULT_BROKER_URL,
  hashPin,
  parsePairingInput,
} from '../services/configStore';
import type { ViewerConfig } from '../types/doorbell';

interface PinGateScreenProps {
  config: ViewerConfig;
  wantsLiveView: boolean;
  onUnlock: (updatedConfig: ViewerConfig) => void;
}

export function PinGateScreen({
  config,
  wantsLiveView,
  onUnlock,
}: PinGateScreenProps) {
  const isPaired = Boolean(config.doorbellId.trim() && config.pairingSecret.trim());
  const [showPairing, setShowPairing] = useState(!isPaired);
  const [pin, setPin] = useState('');
  const [pairingUrl, setPairingUrl] = useState('');
  const [doorbellId, setDoorbellId] = useState(config.doorbellId);
  const [pairingSecret, setPairingSecret] = useState(config.pairingSecret);
  const [doorbellName, setDoorbellName] = useState(config.doorbellName);
  const [brokerUrl, setBrokerUrl] = useState(config.brokerUrl || DEFAULT_BROKER_URL);
  const [error, setError] = useState<string | null>(null);

  const handleApplyPairingUrl = (raw: string) => {
    setPairingUrl(raw);
    const parsed = parsePairingInput(raw);
    if (parsed.doorbellId) setDoorbellId(parsed.doorbellId);
    if (parsed.pairingSecret) setPairingSecret(parsed.pairingSecret);
    if (parsed.brokerUrl) setBrokerUrl(parsed.brokerUrl);
    if (parsed.doorbellName) setDoorbellName(parsed.doorbellName);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!doorbellId.trim() || !pairingSecret.trim()) {
      setError('Pair your smartphone doorbell first using the Admin QR/link or credentials.');
      setShowPairing(true);
      return;
    }

    const enteredHash = await hashPin(pin);
    if (enteredHash !== config.websitePinHash) {
      setError('Incorrect website passcode.');
      return;
    }

    onUnlock({
      ...config,
      doorbellId: doorbellId.trim(),
      pairingSecret: pairingSecret.trim(),
      doorbellName: doorbellName.trim() || 'Front Door',
      brokerUrl: brokerUrl.trim() || DEFAULT_BROKER_URL,
    });
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#050505] px-4 py-10">
      <div className="w-full max-w-md rounded-3xl border border-zinc-800/90 bg-[#0b0c10] p-7 shadow-2xl">
        <div className="mb-6 flex items-center justify-between">
          <div className="inline-flex items-center gap-2.5 rounded-full border border-zinc-800 bg-[#121318] px-3.5 py-1.5">
            <span className="h-2 w-2 rounded-full bg-[#D4FF00]" />
            <span className="font-mono-tech text-xs font-bold tracking-[0.18em] text-white">
              DONG
            </span>
          </div>
          <span className="font-mono-tech text-[11px] font-semibold tracking-widest text-zinc-500">
            [ HOMEOWNER GATE ]
          </span>
        </div>

        {wantsLiveView && (
          <div className="mb-5 flex items-center gap-3 rounded-2xl border border-[#D4FF00]/30 bg-[#D4FF00]/10 px-4 py-3 text-xs text-[#D4FF00]">
            <BellRing className="h-4 w-4 shrink-0" />
            <span>Unlock to jump directly into Live Doorbell View.</span>
          </div>
        )}

        <h1 className="text-2xl font-bold tracking-tight text-white">
          Unlock Doorbell Console
        </h1>
        <p className="mt-1.5 text-sm text-zinc-400">
          Access 24/7 CCTV live stream, two-way audio, and local smartphone footage.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label className="mb-1.5 flex items-center justify-between text-xs font-medium text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5 text-zinc-500" />
                Website Passcode
              </span>
              <span className="font-mono-tech text-[11px] text-zinc-500">
                default: 1234
              </span>
            </label>
            <input
              type="password"
              inputMode="numeric"
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Enter passcode"
              className="w-full rounded-xl border border-zinc-800 bg-[#060709] px-4 py-3 text-sm text-white placeholder-zinc-600 outline-none transition focus:border-[#D4FF00]"
            />
          </div>

          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => setShowPairing((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-white">
              <Link2 className="h-3.5 w-3.5" />
              {showPairing ? 'Hide Doorbell Pairing' : 'Pair / Edit Doorbell Credentials'}
            </button>
            {isPaired && (
              <span className="font-mono-tech inline-flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                PAIRED
              </span>
            )}
          </div>

          {showPairing && (
            <div className="space-y-3 rounded-2xl border border-zinc-800/80 bg-[#07080b] p-4">
              <div>
                <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  Paste Pairing Link from Phone Admin
                </label>
                <input
                  type="text"
                  value={pairingUrl}
                  onChange={(e) => handleApplyPairingUrl(e.target.value)}
                  placeholder="https://.../?d=dong-...&k=..."
                  className="w-full rounded-lg border border-zinc-800 bg-[#0d0e12] px-3 py-2 text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-[#D4FF00]"
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">
                    Doorbell ID
                  </label>
                  <input
                    type="text"
                    value={doorbellId}
                    onChange={(e) => setDoorbellId(e.target.value)}
                    placeholder="dong-xxxxxxxx"
                    className="font-mono-tech w-full rounded-lg border border-zinc-800 bg-[#0d0e12] px-3 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-500">
                    Pairing Secret
                  </label>
                  <input
                    type="password"
                    value={pairingSecret}
                    onChange={(e) => setPairingSecret(e.target.value)}
                    placeholder="32-char secret from phone admin"
                    className="font-mono-tech w-full rounded-lg border border-zinc-800 bg-[#0d0e12] px-3 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00]"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-500">
                      Label
                    </label>
                    <input
                      type="text"
                      value={doorbellName}
                      onChange={(e) => setDoorbellName(e.target.value)}
                      placeholder="Front Door"
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0e12] px-3 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-zinc-500">
                      MQTT WSS Broker
                    </label>
                    <input
                      type="text"
                      value={brokerUrl}
                      onChange={(e) => setBrokerUrl(e.target.value)}
                      placeholder={DEFAULT_BROKER_URL}
                      className="w-full rounded-lg border border-zinc-800 bg-[#0d0e12] px-3 py-2 text-xs text-white placeholder-zinc-600 outline-none focus:border-[#D4FF00]"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[#D4FF00] px-5 py-3 text-sm font-bold text-[#050505] transition hover:bg-[#e1ff4d] active:scale-[0.99]">
            <KeyRound className="h-4 w-4" />
            Enter Live Console
          </button>
        </form>
      </div>
    </div>
  );
}
