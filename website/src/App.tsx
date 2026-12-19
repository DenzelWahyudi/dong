import { useEffect, useRef, useState } from 'react';
import { LiveViewStage } from './components/LiveViewStage';
import { RecordingsDrawer } from './components/RecordingsDrawer';
import { SettingsModal } from './components/SettingsModal';
import { TopNav } from './components/TopNav';
import {
  consumeLocationPairingParams,
  loadViewerConfig,
  saveViewerConfig,
} from './services/configStore';
import { dongViewer, type ViewerSnapshot } from './services/webrtcViewer';
import type { ViewerConfig } from './types/doorbell';

export default function App() {
  const [{ initialConfig, initialLiveParam }] = useState(() => {
    const loaded = loadViewerConfig();
    const { nextConfig, wantsLiveView } = consumeLocationPairingParams(loaded);
    return { initialConfig: nextConfig, initialLiveParam: wantsLiveView };
  });
  const [config, setConfig] = useState<ViewerConfig>(initialConfig);
  const autoConnectRef = useRef(initialLiveParam);
  const [settingsOpen, setSettingsOpen] = useState(
    () => !initialConfig.doorbellId.trim() || !initialConfig.pairingSecret.trim(),
  );
  const [snapshot, setSnapshot] = useState<ViewerSnapshot>(() =>
    dongViewer.getSnapshot(),
  );

  useEffect(() => {
    const unsub = dongViewer.subscribe(setSnapshot);
    return () => {
      unsub();
      dongViewer.stopSignaling();
    };
  }, []);

  useEffect(() => {
    void dongViewer.startSignaling(config);
  }, [config]);

  useEffect(() => {
    if (
      autoConnectRef.current &&
      snapshot.mqttConnected &&
      snapshot.phase === 'disconnected'
    ) {
      autoConnectRef.current = false;
      void dongViewer.connectLiveView();
    }
  }, [snapshot.mqttConnected, snapshot.phase]);

  const activeName =
    snapshot.presence?.doorbellName || config.doorbellName || 'Front Door';

  return (
    <div className="min-h-screen bg-[#050505] text-zinc-100">
      <TopNav
        config={config}
        snapshot={snapshot}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-6">
        <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
          {/* Primary Portrait Live Stage */}
          <div className="mx-auto w-full max-w-md lg:col-span-5 lg:max-w-none">
            <LiveViewStage
              doorbellName={activeName}
              snapshot={snapshot}
              onConnect={() => void dongViewer.connectLiveView()}
              onDisconnect={() => dongViewer.disconnectLiveView(true)}
              onToggleTalk={(active) => void dongViewer.setTalkActive(active)}
              onToggleManualRecord={() => dongViewer.toggleManualRecording()}
              onDismissRing={() => dongViewer.dismissRingBanner()}
            />
          </div>

          {/* Telemetry & Local Smartphone Footage Archive */}
          <div className="flex flex-col gap-5 lg:col-span-7">
            {/* Status Bento Strip */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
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

            <RecordingsDrawer
              snapshot={snapshot}
              onConnect={() => void dongViewer.connectLiveView()}
              onRefresh={() => dongViewer.refreshClips()}
              onFilterChange={(filter) => dongViewer.setClipsFilter(filter)}
              onLoadMore={() => dongViewer.loadMoreClips()}
              onRequestThumbnails={(ids) => dongViewer.requestThumbnails(ids)}
              onSelectClip={(id) => dongViewer.requestClipStream(id)}
              onReleaseStreamingClip={(id) => dongViewer.releaseStreamingClip(id)}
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
