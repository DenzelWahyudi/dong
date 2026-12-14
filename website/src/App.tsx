import { useEffect, useRef, useState } from 'react';
import { LiveViewStage } from './components/LiveViewStage';
import { PinGateScreen } from './components/PinGateScreen';
import { RecordingsDrawer } from './components/RecordingsDrawer';
import { SettingsModal } from './components/SettingsModal';
import { TopNav } from './components/TopNav';
import {
  consumeLocationPairingParams,
  isSessionUnlocked,
  loadViewerConfig,
  saveViewerConfig,
  setSessionUnlocked,
} from './services/configStore';
import { dongViewer, type ViewerSnapshot } from './services/webrtcViewer';
import type { ViewerConfig } from './types/doorbell';

export default function App() {
  const [config, setConfig] = useState<ViewerConfig | null>(null);
  const [unlocked, setUnlocked] = useState<boolean>(() => isSessionUnlocked());
  const [wantsLiveViewBanner, setWantsLiveViewBanner] = useState(false);
  const autoConnectRef = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<ViewerSnapshot>(() =>
    dongViewer.getSnapshot(),
  );

  useEffect(() => {
    const unsub = dongViewer.subscribe(setSnapshot);
    void (async () => {
      const loaded = await loadViewerConfig();
      const { nextConfig, wantsLiveView: liveParam } =
        consumeLocationPairingParams(loaded);
      autoConnectRef.current = liveParam;
      setWantsLiveViewBanner(liveParam);
      setConfig(nextConfig);
    })();
    return () => {
      unsub();
      dongViewer.stopSignaling();
    };
  }, []);

  useEffect(() => {
    if (!config || !unlocked) return;
    void dongViewer.startSignaling(config);
  }, [config, unlocked]);

  useEffect(() => {
    if (
      unlocked &&
      autoConnectRef.current &&
      snapshot.mqttConnected &&
      snapshot.phase === 'disconnected'
    ) {
      autoConnectRef.current = false;
      void dongViewer.connectLiveView();
    }
  }, [unlocked, snapshot.mqttConnected, snapshot.phase]);

  if (!config) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#050505] text-xs tracking-widest text-zinc-500">
        [ LOADING DONG ]
      </div>
    );
  }

  if (!unlocked) {
    return (
      <PinGateScreen
        config={config}
        wantsLiveView={wantsLiveViewBanner}
        onUnlock={(updatedConfig) => {
          saveViewerConfig(updatedConfig);
          setConfig(updatedConfig);
          setSessionUnlocked(true);
          setUnlocked(true);
        }}
      />
    );
  }

  const activeName =
    snapshot.presence?.doorbellName || config.doorbellName || 'Front Door';

  return (
    <div className="min-h-screen bg-[#050505] text-zinc-100">
      <TopNav
        config={config}
        snapshot={snapshot}
        onOpenSettings={() => setSettingsOpen(true)}
        onLock={() => {
          dongViewer.stopSignaling();
          setSessionUnlocked(false);
          setUnlocked(false);
        }}
      />

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Primary Live Stage */}
          <div className="lg:col-span-8">
            <LiveViewStage
              doorbellName={activeName}
              snapshot={snapshot}
              onConnect={() => void dongViewer.connectLiveView()}
              onDisconnect={() => dongViewer.disconnectLiveView(true)}
              onToggleTalk={(active) => void dongViewer.setTalkActive(active)}
              onToggleManualRecord={() => dongViewer.toggleManualRecording()}
              onDismissRing={() => dongViewer.dismissRingBanner()}
            />

            {/* Status Bento Strip */}
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-2xl border border-zinc-800/80 bg-[#0b0c10] p-3.5">
                <p className="font-mono-tech text-[10px] font-bold tracking-widest text-zinc-500">
                  [ RING RECORDING ]
                </p>
                <p className="mt-1 text-sm font-semibold text-white">
                  Always ON ({snapshot.presence?.settingsSummary?.ringRecordDurationSec ?? 45}s)
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-800/80 bg-[#0b0c10] p-3.5">
                <p className="font-mono-tech text-[10px] font-bold tracking-widest text-zinc-500">
                  [ MOTION LOOP ]
                </p>
                <p className="mt-1 text-sm font-semibold text-white">
                  {snapshot.presence?.settingsSummary?.motionLoopEnabled
                    ? `Active (${snapshot.presence.settingsSummary.motionClipDurationSec}s)`
                    : 'Paused'}
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-800/80 bg-[#0b0c10] p-3.5">
                <p className="font-mono-tech text-[10px] font-bold tracking-widest text-zinc-500">
                  [ SCREEN MODE ]
                </p>
                <p className="mt-1 text-sm font-semibold text-white">
                  {snapshot.presence?.settingsSummary?.screenIdleMode === 'dim_always_on'
                    ? 'Dim Always-On'
                    : 'Off Unless Motion'}
                </p>
              </div>
              <div className="rounded-2xl border border-zinc-800/80 bg-[#0b0c10] p-3.5">
                <p className="font-mono-tech text-[10px] font-bold tracking-widest text-zinc-500">
                  [ LAST ACTIVITY ]
                </p>
                <p className="mt-1 truncate text-sm font-semibold text-white">
                  {snapshot.presence?.lastRingAt
                    ? `Ring ${new Date(snapshot.presence.lastRingAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}`
                    : snapshot.presence?.lastMotionAt
                      ? `Motion ${new Date(snapshot.presence.lastMotionAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`
                      : 'No alerts yet'}
                </p>
              </div>
            </div>
          </div>

          {/* Local Smartphone Footage Archive */}
          <div className="lg:col-span-4">
            <RecordingsDrawer
              snapshot={snapshot}
              onConnect={() => void dongViewer.connectLiveView()}
              onRefresh={() => dongViewer.refreshClips()}
              onSelectClip={(id) => dongViewer.requestClipStream(id)}
              onDeleteClip={(id) => dongViewer.deleteClip(id)}
            />
          </div>
        </div>
      </main>

      <SettingsModal
        open={settingsOpen}
        config={config}
        remoteSettings={snapshot.remoteSettings}
        isLiveConnected={snapshot.phase === 'live'}
        onClose={() => setSettingsOpen(false)}
        onSaveViewerConfig={(next) => {
          saveViewerConfig(next);
          setConfig(next);
        }}
        onSaveRemoteSettings={(next) => dongViewer.updateRemoteSettings(next)}
      />
    </div>
  );
}
