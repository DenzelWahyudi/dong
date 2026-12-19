import mqtt, { type MqttClient } from 'mqtt';
import {
  deriveTopicHash,
  generateRandomHex,
  signEnvelope,
  verifyEnvelope,
} from './crypto';
import { Fmp4StreamPlayer, isMseFmp4Supported } from './fmp4Player';
import type {
  ClipFilter,
  ClipMetadata,
  DataChannelCommand,
  DataChannelEvent,
  DeviceTelemetrySnapshot,
  DoorbellPresence,
  RecordingTrigger,
  RemoteDoorbellSettings,
  SignalMessageType,
  SignalingEnvelope,
  ViewerConfig,
} from '../types/doorbell';

export type ConnectionPhase =
  | 'disconnected'
  | 'requesting'
  | 'connecting'
  | 'live'
  | 'error';

export interface ActiveClipTransfer {
  transferId: string;
  clipId: string;
  receivedBytes: number;
  totalBytes: number;
}

export interface StreamingClipPlayback {
  clipId: string;
  url: string;
  isManagedMediaSource: boolean;
}

export interface ViewerSnapshot {
  mqttConnected: boolean;
  doorbellOnline: boolean;
  presence: DoorbellPresence | null;
  phase: ConnectionPhase;
  errorMessage: string | null;
  remoteStream: MediaStream | null;
  micActive: boolean;
  isRecording: boolean;
  recordingTrigger: RecordingTrigger | null;
  telemetry: DeviceTelemetrySnapshot | null;
  remoteSettings: RemoteDoorbellSettings | null;
  clips: ClipMetadata[];
  clipsFilter: ClipFilter;
  clipsTotalCount: number;
  clipsHasMore: boolean;
  clipsLoading: boolean;
  clipsLoadingMore: boolean;
  activeTransfer: ActiveClipTransfer | null;
  streamingClip: StreamingClipPlayback | null;
  fetchedClipUrls: Record<string, string>;
  fetchedThumbUrls: Record<string, string>;
  ringAlertBanner: number | null;
}

type ViewerListener = (snapshot: ViewerSnapshot) => void;

const DEFAULT_CLIPS_PAGE_SIZE = 50;
const MAX_THUMBNAIL_BATCH = 30;
const TRANSFER_PROGRESS_THROTTLE_MS = 100;
const CLIP_CHANNEL_PREFIX = 'dong-clip-';

function base64ToBlobUrl(base64: string, mimeType: string): string | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  } catch {
    return null;
  }
}

function revokeObjectUrls(urls: Record<string, string>): void {
  for (const url of Object.values(urls)) {
    URL.revokeObjectURL(url);
  }
}

export class DongWebRtcViewer {
  private listeners = new Set<ViewerListener>();
  private client: MqttClient | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private clipChannels = new Map<string, RTCDataChannel>();
  private audioTransceiver: RTCRtpTransceiver | null = null;
  private localMicStream: MediaStream | null = null;

  private config: ViewerConfig | null = null;
  private presenceTopic = '';
  private signalTopic = '';
  private sessionId: string | null = null;
  private pendingRemoteIce: RTCIceCandidateInit[] = [];
  private staleCheckTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;

  private expectedTransferId: string | null = null;
  private expectedClipId: string | null = null;
  private streamingPlayer: Fmp4StreamPlayer | null = null;
  private streamingPlayerClipId: string | null = null;
  private lastTransferPatchAt = 0;
  private activeIncomingTransfer: {
    transferId: string;
    clipId: string;
    totalBytes: number;
    receivedBytes: number;
    chunks: ArrayBuffer[];
  } | null = null;
  private pendingListSyncId: string | null = null;
  private inFlightThumbIds = new Set<string>();
  private unavailableThumbIds = new Set<string>();
  private pendingThumbParts = new Map<
    string,
    { totalParts: number; parts: (string | undefined)[]; received: number }
  >();
  private queuedThumbIds: string[] = [];
  private thumbRequestTimer: ReturnType<typeof setTimeout> | null = null;

  private snapshot: ViewerSnapshot = {
    mqttConnected: false,
    doorbellOnline: false,
    presence: null,
    phase: 'disconnected',
    errorMessage: null,
    remoteStream: null,
    micActive: false,
    isRecording: false,
    recordingTrigger: null,
    telemetry: null,
    remoteSettings: null,
    clips: [],
    clipsFilter: 'all',
    clipsTotalCount: 0,
    clipsHasMore: false,
    clipsLoading: false,
    clipsLoadingMore: false,
    activeTransfer: null,
    streamingClip: null,
    fetchedClipUrls: {},
    fetchedThumbUrls: {},
    ringAlertBanner: null,
  };

  subscribe(listener: ViewerListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): ViewerSnapshot {
    return this.snapshot;
  }

  private patch(partial: Partial<ViewerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  async startSignaling(config: ViewerConfig): Promise<void> {
    this.stopSignaling();
    this.config = config;

    if (!config.doorbellId.trim() || !config.pairingSecret.trim()) {
      return;
    }

    const hash = await deriveTopicHash(
      config.doorbellId.trim(),
      config.pairingSecret.trim(),
    );
    this.presenceTopic = `dong/v1/${hash}/presence`;
    this.signalTopic = `dong/v1/${hash}/signal`;

    const brokerUrl = config.brokerUrl.trim() || 'wss://broker.emqx.io:8084/mqtt';
    const client = mqtt.connect(brokerUrl, {
      clientId: `dong_web_${generateRandomHex(4)}`,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000,
      keepalive: 25,
    });

    client.on('connect', () => {
      this.patch({ mqttConnected: true, errorMessage: null });
      client.subscribe([this.presenceTopic, this.signalTopic], { qos: 1 });
      void this.sendSignal('ping', generateRandomHex(4), {});
    });

    client.on('reconnect', () => {
      this.patch({ mqttConnected: false });
    });

    client.on('close', () => {
      this.patch({ mqttConnected: false });
    });

    client.on('error', (err) => {
      this.patch({
        mqttConnected: false,
        errorMessage: `Signaling error: ${err.message}`,
      });
    });

    client.on('message', async (topic, payload) => {
      if (!this.config) return;
      try {
        if (topic === this.presenceTopic) {
          const presence = JSON.parse(payload.toString()) as DoorbellPresence;
          const fresh =
            Boolean(presence.online) && Date.now() - presence.ts < 45_000;
          this.patch({
            presence,
            doorbellOnline: fresh,
            isRecording:
              this.snapshot.phase === 'live'
                ? this.snapshot.isRecording
                : Boolean(presence.isRecording),
            recordingTrigger:
              this.snapshot.phase === 'live'
                ? this.snapshot.recordingTrigger
                : presence.recordingTrigger ?? null,
            telemetry: presence.telemetry ?? this.snapshot.telemetry,
          });
          return;
        }

        if (topic === this.signalTopic) {
          const env = JSON.parse(payload.toString()) as SignalingEnvelope;
          if (env.from === 'viewer') return;
          const valid = await verifyEnvelope(env, this.config.pairingSecret.trim());
          if (!valid) return;
          await this.handleSignal(env);
        }
      } catch {
        // Ignore malformed packets
      }
    });

    this.client = client;

    this.staleCheckTimer = setInterval(() => {
      const p = this.snapshot.presence;
      if (p && this.snapshot.doorbellOnline && Date.now() - p.ts > 45_000) {
        this.patch({ doorbellOnline: false });
      }
    }, 10_000);
  }

  stopSignaling(): void {
    this.disconnectLiveView(false);
    if (this.staleCheckTimer) {
      clearInterval(this.staleCheckTimer);
      this.staleCheckTimer = null;
    }
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // Ignore
      }
      this.client = null;
    }
    revokeObjectUrls(this.snapshot.fetchedClipUrls);
    revokeObjectUrls(this.snapshot.fetchedThumbUrls);
    this.unavailableThumbIds.clear();
    this.patch({
      mqttConnected: false,
      doorbellOnline: false,
      presence: null,
      clips: [],
      clipsTotalCount: 0,
      clipsHasMore: false,
      fetchedClipUrls: {},
      fetchedThumbUrls: {},
    });
  }

  dismissRingBanner(): void {
    this.patch({ ringAlertBanner: null });
  }

  private async sendSignal(
    type: SignalMessageType,
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.client || !this.snapshot.mqttConnected || !this.signalTopic || !this.config) {
      return;
    }
    const env = await signEnvelope(
      {
        v: 1,
        id: generateRandomHex(6),
        from: 'viewer',
        sessionId,
        ts: Date.now(),
        type,
        payload,
      },
      this.config.pairingSecret.trim(),
    );
    this.client.publish(this.signalTopic, JSON.stringify(env), { qos: 1 });
  }

  async connectLiveView(): Promise<void> {
    if (!this.snapshot.mqttConnected) {
      this.patch({
        phase: 'error',
        errorMessage: 'Signaling broker is offline. Check pairing & network.',
      });
      return;
    }

    this.disconnectLiveView(false);
    const sessionId = generateRandomHex(8);
    this.sessionId = sessionId;
    this.pendingRemoteIce = [];

    this.patch({
      phase: 'requesting',
      errorMessage: null,
      ringAlertBanner: null,
    });

    if (this.connectTimeoutTimer) clearTimeout(this.connectTimeoutTimer);
    this.connectTimeoutTimer = setTimeout(() => {
      if (this.snapshot.phase === 'requesting' || this.snapshot.phase === 'connecting') {
        this.patch({
          phase: 'error',
          errorMessage: 'Timed out waiting for doorbell response. Ensure the phone app is awake/online.',
        });
        this.disconnectLiveView(false);
      }
    }, 18_000);

    await this.sendSignal('connect_request', sessionId, {
      mode: 'live',
    });
  }

  disconnectLiveView(sendHangup = true): void {
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }

    const activeSession = this.sessionId;
    if (sendHangup && activeSession) {
      void this.sendSignal('hangup', activeSession, {});
    }

    this.sessionId = null;
    this.pendingRemoteIce = [];
    this.expectedTransferId = null;
    this.expectedClipId = null;
    this.activeIncomingTransfer = null;
    this.lastTransferPatchAt = 0;
    this.disposeStreamingPlayer();
    this.resetClipSyncState();

    void this.setTalkActive(false);

    for (const transferId of Array.from(this.clipChannels.keys())) {
      this.closeClipChannel(transferId);
    }

    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // Ignore
      }
      this.dc = null;
    }

    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }

    this.audioTransceiver = null;
    this.patch({
      phase: this.snapshot.phase === 'error' ? 'error' : 'disconnected',
      remoteStream: null,
      micActive: false,
      activeTransfer: null,
      streamingClip: null,
      clipsLoading: false,
      clipsLoadingMore: false,
    });
  }

  private resetClipSyncState(): void {
    this.pendingListSyncId = null;
    this.inFlightThumbIds.clear();
    this.pendingThumbParts.clear();
    this.queuedThumbIds = [];
    if (this.thumbRequestTimer) {
      clearTimeout(this.thumbRequestTimer);
      this.thumbRequestTimer = null;
    }
  }

  private buildIceServers(): RTCIceServer[] {
    const servers: RTCIceServer[] = [
      {
        urls: [
          'stun:stun.l.google.com:19302',
          'stun:stun1.l.google.com:19302',
          'stun:stun.cloudflare.com:3478',
        ],
      },
    ];

    if (this.config?.turnServerUrl.trim()) {
      servers.push({
        urls: this.config.turnServerUrl.trim(),
        username: this.config.turnUsername.trim() || undefined,
        credential: this.config.turnCredential.trim() || undefined,
      });
    }
    return servers;
  }

  private async handleSignal(env: SignalingEnvelope): Promise<void> {
    if (env.type === 'ring_alert') {
      const ts = (env.payload.ts as number) || Date.now();
      this.patch({ ringAlertBanner: ts });
      return;
    }

    if (env.type === 'offer' && env.sessionId === this.sessionId) {
      await this.acceptOffer(env.sessionId, env.payload);
      return;
    }

    if (env.type === 'ice' && env.sessionId === this.sessionId && env.payload.candidate) {
      const candidate = env.payload.candidate as RTCIceCandidateInit;
      if (this.pc && this.pc.remoteDescription) {
        await this.pc.addIceCandidate(candidate).catch(() => {});
      } else {
        this.pendingRemoteIce.push(candidate);
      }
      return;
    }

    if (env.type === 'hangup' && env.sessionId === this.sessionId) {
      this.disconnectLiveView(false);
    }
  }

  private async acceptOffer(
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    this.patch({ phase: 'connecting' });

    const pc = new RTCPeerConnection({
      iceServers: this.buildIceServers(),
    });
    this.pc = pc;

    const remoteStream = new MediaStream();
    pc.ontrack = (event) => {
      if (event.track) {
        remoteStream.addTrack(event.track);
        this.patch({ remoteStream: new MediaStream(remoteStream.getTracks()) });
      }
    };

    pc.ondatachannel = (event) => {
      const { channel } = event;
      if (channel.label === 'dong-control') {
        this.attachDataChannel(channel);
      } else if (channel.label.startsWith(CLIP_CHANNEL_PREFIX)) {
        const transferId = channel.label.slice(CLIP_CHANNEL_PREFIX.length);
        this.attachClipDataChannel(transferId, channel);
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && this.sessionId === sessionId) {
        void this.sendSignal('ice', sessionId, {
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        if (this.connectTimeoutTimer) {
          clearTimeout(this.connectTimeoutTimer);
          this.connectTimeoutTimer = null;
        }
        this.patch({ phase: 'live', errorMessage: null });
      } else if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'disconnected' ||
        pc.connectionState === 'closed'
      ) {
        if (this.sessionId === sessionId) {
          this.patch({
            phase: pc.connectionState === 'failed' ? 'error' : 'disconnected',
            errorMessage:
              pc.connectionState === 'failed'
                ? 'Peer connection failed. Try again or add a TURN server for strict NAT networks.'
                : null,
          });
          this.disconnectLiveView(false);
        }
      }
    };

    const sdp = payload.sdp as string;
    const type = (payload.type as RTCSdpType) || 'offer';
    await pc.setRemoteDescription({ type, sdp });

    const audioTransceiver =
      pc.getTransceivers().find((t) => t.receiver.track?.kind === 'audio') ?? null;
    if (audioTransceiver) {
      audioTransceiver.direction = 'sendrecv';
      this.audioTransceiver = audioTransceiver;
    }

    for (const cand of this.pendingRemoteIce) {
      await pc.addIceCandidate(cand).catch(() => {});
    }
    this.pendingRemoteIce = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.sendSignal('answer', sessionId, {
      type: answer.type,
      sdp: answer.sdp,
    });
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    channel.binaryType = 'arraybuffer';

    channel.onopen = () => {
      this.sendCommand({ type: 'get_state' });
      this.refreshClips();
    };

    channel.onmessage = (event) => {
      this.handleDataChannelMessage(event);
    };
  }

  private attachClipDataChannel(transferId: string, channel: RTCDataChannel): void {
    if (!transferId || transferId !== this.expectedTransferId) {
      try {
        channel.close();
      } catch {
        // Ignore
      }
      return;
    }

    const prev = this.clipChannels.get(transferId);
    if (prev && prev !== channel) {
      this.closeClipChannel(transferId);
    }

    this.clipChannels.set(transferId, channel);
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (event) => {
      this.handleDataChannelMessage(event, transferId);
    };
    channel.onclose = () => {
      if (this.clipChannels.get(transferId) === channel) {
        this.clipChannels.delete(transferId);
      }
    };
  }

  private closeClipChannel(transferId: string): void {
    const channel = this.clipChannels.get(transferId);
    if (!channel) return;
    this.clipChannels.delete(transferId);
    channel.onmessage = null;
    channel.onclose = null;
    try {
      channel.close();
    } catch {
      // Ignore already-closed channel
    }
  }

  private cancelActiveTransfer(): void {
    const transferId =
      this.activeIncomingTransfer?.transferId ?? this.expectedTransferId;
    if (transferId) {
      this.sendCommand({ type: 'cancel_stream', transferId });
      this.closeClipChannel(transferId);
    }
    this.expectedTransferId = null;
    this.expectedClipId = null;
    this.activeIncomingTransfer = null;
    this.lastTransferPatchAt = 0;
    this.disposeStreamingPlayer();
  }

  private handleDataChannelMessage(
    event: MessageEvent,
    channelTransferId?: string,
  ): void {
    if (typeof event.data === 'string') {
      try {
        const parsed = JSON.parse(event.data) as DataChannelEvent;
        this.handleDataChannelEvent(parsed, channelTransferId);
      } catch {
        // Ignore invalid JSON
      }
      return;
    }

    if (event.data instanceof ArrayBuffer) {
      this.handleBinaryChunk(event.data, channelTransferId);
    } else if (event.data instanceof Blob) {
      void event.data
        .arrayBuffer()
        .then((buf) => this.handleBinaryChunk(buf, channelTransferId));
    }
  }

  private disposeStreamingPlayer(): void {
    if (this.streamingPlayer) {
      this.streamingPlayer.dispose();
      this.streamingPlayer = null;
    }
    this.streamingPlayerClipId = null;
  }

  releaseStreamingClip(clipId: string): void {
    const isInFlightForClip =
      this.activeIncomingTransfer?.clipId === clipId ||
      this.expectedClipId === clipId;

    if (isInFlightForClip) {
      this.cancelActiveTransfer();
      this.patch({ activeTransfer: null, streamingClip: null });
      return;
    }

    if (this.streamingPlayerClipId === clipId) {
      this.disposeStreamingPlayer();
      if (this.snapshot.streamingClip?.clipId === clipId) {
        this.patch({ streamingClip: null });
      }
    }
  }

  private sendCommand(cmd: DataChannelCommand): boolean {
    if (!this.dc || this.dc.readyState !== 'open') return false;
    this.dc.send(JSON.stringify(cmd));
    return true;
  }

  private removeClipsState(clipIds: string[]): {
    clips: ClipMetadata[];
    fetchedClipUrls: Record<string, string>;
    fetchedThumbUrls: Record<string, string>;
    removedVisibleCount: number;
  } {
    const idSet = new Set(clipIds);
    const nextClipUrls = { ...this.snapshot.fetchedClipUrls };
    const nextThumbUrls = { ...this.snapshot.fetchedThumbUrls };
    let shouldClearStreaming = false;
    let shouldClearTransfer = false;
    if (
      (this.activeIncomingTransfer && idSet.has(this.activeIncomingTransfer.clipId)) ||
      (this.expectedClipId && idSet.has(this.expectedClipId))
    ) {
      this.cancelActiveTransfer();
      shouldClearStreaming = true;
      shouldClearTransfer = true;
    }
    for (const id of idSet) {
      if (this.streamingPlayerClipId === id) {
        this.disposeStreamingPlayer();
        shouldClearStreaming = true;
      }
      if (nextClipUrls[id]) {
        URL.revokeObjectURL(nextClipUrls[id]);
        delete nextClipUrls[id];
      }
      if (nextThumbUrls[id]) {
        URL.revokeObjectURL(nextThumbUrls[id]);
        delete nextThumbUrls[id];
      }
      this.unavailableThumbIds.delete(id);
      this.inFlightThumbIds.delete(id);
      this.pendingThumbParts.delete(id);
    }

    let removedVisibleCount = 0;
    const nextClips = this.snapshot.clips.filter((c) => {
      if (idSet.has(c.id)) {
        removedVisibleCount += 1;
        return false;
      }
      return true;
    });

    if (
      (shouldClearStreaming && this.snapshot.streamingClip) ||
      (shouldClearTransfer && this.snapshot.activeTransfer)
    ) {
      this.patch({
        ...(shouldClearStreaming ? { streamingClip: null } : {}),
        ...(shouldClearTransfer ? { activeTransfer: null } : {}),
      });
    }

    return {
      clips: nextClips,
      fetchedClipUrls: nextClipUrls,
      fetchedThumbUrls: nextThumbUrls,
      removedVisibleCount,
    };
  }

  private storeClipThumbnail(clipId: string, base64: string): void {
    const objectUrl = base64ToBlobUrl(base64, 'image/jpeg');
    if (!objectUrl) {
      this.unavailableThumbIds.add(clipId);
      return;
    }
    const prevUrl = this.snapshot.fetchedThumbUrls[clipId];
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    this.unavailableThumbIds.delete(clipId);
    this.patch({
      fetchedThumbUrls: {
        ...this.snapshot.fetchedThumbUrls,
        [clipId]: objectUrl,
      },
    });
  }

  private handleDataChannelEvent(
    ev: DataChannelEvent,
    channelTransferId?: string,
  ): void {
    switch (ev.type) {
      case 'state_snapshot':
        this.patch({
          isRecording: ev.isRecording,
          recordingTrigger: ev.recordingTrigger,
          telemetry: ev.telemetry,
          remoteSettings: ev.settings,
        });
        break;
      case 'clips_list': {
        if (ev.syncId && this.pendingListSyncId && ev.syncId !== this.pendingListSyncId) {
          break;
        }
        if (ev.syncId && ev.syncId === this.pendingListSyncId) {
          this.pendingListSyncId = null;
        }
        let nextClips: ClipMetadata[];
        if (ev.offset > 0) {
          const seen = new Set(this.snapshot.clips.map((c) => c.id));
          nextClips = [
            ...this.snapshot.clips,
            ...ev.clips.filter((c) => !seen.has(c.id)),
          ];
        } else {
          nextClips = ev.clips;
        }
        this.patch({
          clips: nextClips,
          clipsFilter: ev.trigger,
          clipsTotalCount: ev.totalCount,
          clipsHasMore: ev.hasMore,
          clipsLoading: false,
          clipsLoadingMore: false,
        });
        break;
      }
      case 'clip_added': {
        const deletedIds = ev.deletedIds ?? [];
        const base =
          deletedIds.length > 0
            ? this.removeClipsState(deletedIds)
            : {
                clips: this.snapshot.clips,
                fetchedClipUrls: this.snapshot.fetchedClipUrls,
                fetchedThumbUrls: this.snapshot.fetchedThumbUrls,
                removedVisibleCount: 0,
              };
        const matchesFilter =
          this.snapshot.clipsFilter === 'all' ||
          this.snapshot.clipsFilter === ev.clip.trigger;
        const alreadyPresent = base.clips.some((c) => c.id === ev.clip.id);
        const nextClips =
          matchesFilter && !alreadyPresent
            ? [ev.clip, ...base.clips]
            : base.clips;
        const removedTotalDelta =
          this.snapshot.clipsFilter === 'all'
            ? deletedIds.length
            : base.removedVisibleCount;
        const nextTotal = Math.max(
          nextClips.length,
          this.snapshot.clipsTotalCount +
            (matchesFilter && !alreadyPresent ? 1 : 0) -
            removedTotalDelta,
        );
        this.patch({
          clips: nextClips,
          clipsTotalCount: nextTotal,
          clipsHasMore: nextClips.length < nextTotal,
          fetchedClipUrls: base.fetchedClipUrls,
          fetchedThumbUrls: base.fetchedThumbUrls,
        });
        break;
      }
      case 'clip_deleted': {
        const next = this.removeClipsState([ev.clipId]);
        const removedDelta =
          this.snapshot.clipsFilter === 'all' ? 1 : next.removedVisibleCount;
        const nextTotal = Math.max(
          next.clips.length,
          this.snapshot.clipsTotalCount - removedDelta,
        );
        this.patch({
          clips: next.clips,
          clipsTotalCount: nextTotal,
          clipsHasMore: next.clips.length < nextTotal,
          fetchedClipUrls: next.fetchedClipUrls,
          fetchedThumbUrls: next.fetchedThumbUrls,
        });
        break;
      }
      case 'clips_removed': {
        if (ev.clipIds.length === 0) break;
        const next = this.removeClipsState(ev.clipIds);
        const removedDelta =
          this.snapshot.clipsFilter === 'all'
            ? ev.clipIds.length
            : next.removedVisibleCount;
        const nextTotal = Math.max(
          next.clips.length,
          this.snapshot.clipsTotalCount - removedDelta,
        );
        this.patch({
          clips: next.clips,
          clipsTotalCount: nextTotal,
          clipsHasMore: next.clips.length < nextTotal,
          fetchedClipUrls: next.fetchedClipUrls,
          fetchedThumbUrls: next.fetchedThumbUrls,
        });
        break;
      }
      case 'clip_thumbnail': {
        this.inFlightThumbIds.delete(ev.clipId);
        if (ev.thumbnailBase64 === null) {
          this.pendingThumbParts.delete(ev.clipId);
          this.unavailableThumbIds.add(ev.clipId);
          break;
        }
        const totalParts = ev.totalParts ?? 1;
        if (totalParts <= 1) {
          this.pendingThumbParts.delete(ev.clipId);
          this.storeClipThumbnail(ev.clipId, ev.thumbnailBase64);
          break;
        }
        const partIndex = ev.partIndex ?? 0;
        let entry = this.pendingThumbParts.get(ev.clipId);
        if (!entry || entry.totalParts !== totalParts) {
          entry = {
            totalParts,
            parts: new Array<string | undefined>(totalParts),
            received: 0,
          };
          this.pendingThumbParts.set(ev.clipId, entry);
        }
        if (entry.parts[partIndex] === undefined) {
          entry.received += 1;
        }
        entry.parts[partIndex] = ev.thumbnailBase64;
        if (entry.received >= totalParts) {
          this.pendingThumbParts.delete(ev.clipId);
          this.storeClipThumbnail(ev.clipId, entry.parts.join(''));
        }
        break;
      }
      case 'recording_changed':
        this.patch({
          isRecording: ev.isRecording,
          recordingTrigger: ev.trigger,
        });
        break;
      case 'settings_updated':
        this.patch({
          remoteSettings: this.snapshot.remoteSettings
            ? { ...this.snapshot.remoteSettings, ...ev.settings }
            : null,
        });
        break;
      case 'clip_stream_start': {
        if (channelTransferId && ev.transferId !== channelTransferId) {
          break;
        }
        if (!this.expectedTransferId || ev.transferId !== this.expectedTransferId) {
          this.closeClipChannel(ev.transferId);
          break;
        }
        this.disposeStreamingPlayer();
        this.lastTransferPatchAt = 0;

        let streamingClip: StreamingClipPlayback | null = null;
        if (ev.format === 'fmp4' && isMseFmp4Supported(ev.mimeType)) {
          try {
            const player = new Fmp4StreamPlayer(ev.mimeType, ev.durationMs, () => {
              if (this.streamingPlayer === player) {
                this.disposeStreamingPlayer();
                this.patch({ streamingClip: null });
              }
            });
            this.streamingPlayer = player;
            this.streamingPlayerClipId = ev.clipId;
            streamingClip = {
              clipId: ev.clipId,
              url: player.url,
              isManagedMediaSource: player.isManagedMediaSource,
            };
          } catch {
            this.disposeStreamingPlayer();
          }
        }

        this.activeIncomingTransfer = {
          transferId: ev.transferId,
          clipId: ev.clipId,
          totalBytes: ev.totalBytes,
          receivedBytes: 0,
          chunks: [],
        };
        this.patch({
          streamingClip,
          activeTransfer: {
            transferId: ev.transferId,
            clipId: ev.clipId,
            receivedBytes: 0,
            totalBytes: ev.totalBytes,
          },
        });
        break;
      }
      case 'clip_stream_end': {
        if (channelTransferId && ev.transferId !== channelTransferId) {
          break;
        }
        const transfer = this.activeIncomingTransfer;
        if (transfer && transfer.transferId === ev.transferId) {
          if (this.expectedTransferId === ev.transferId) {
            this.expectedTransferId = null;
            this.expectedClipId = null;
          }
          this.closeClipChannel(ev.transferId);
          if (this.streamingPlayer && this.streamingPlayerClipId === transfer.clipId) {
            this.streamingPlayer.end();
          }
          const blob = new Blob(transfer.chunks, { type: 'video/mp4' });
          const objectUrl = URL.createObjectURL(blob);
          const prevUrl = this.snapshot.fetchedClipUrls[transfer.clipId];
          if (prevUrl) URL.revokeObjectURL(prevUrl);

          this.activeIncomingTransfer = null;
          this.lastTransferPatchAt = 0;
          this.patch({
            activeTransfer: null,
            fetchedClipUrls: {
              ...this.snapshot.fetchedClipUrls,
              [transfer.clipId]: objectUrl,
            },
          });
        }
        break;
      }
      case 'clip_stream_error':
        if (channelTransferId && ev.transferId !== channelTransferId) {
          break;
        }
        this.closeClipChannel(ev.transferId);
        if (!this.expectedTransferId || ev.transferId !== this.expectedTransferId) {
          break;
        }
        this.expectedTransferId = null;
        this.expectedClipId = null;
        this.activeIncomingTransfer = null;
        this.lastTransferPatchAt = 0;
        this.disposeStreamingPlayer();
        this.patch({
          activeTransfer: null,
          streamingClip: null,
          errorMessage: ev.error,
        });
        break;
      case 'error':
        this.patch({ errorMessage: ev.message });
        break;
      default:
        break;
    }
  }

  private handleBinaryChunk(buf: ArrayBuffer, channelTransferId?: string): void {
    const transfer = this.activeIncomingTransfer;
    if (!transfer) return;
    if (channelTransferId && transfer.transferId !== channelTransferId) return;
    transfer.chunks.push(buf);
    transfer.receivedBytes += buf.byteLength;

    if (this.streamingPlayer && this.streamingPlayerClipId === transfer.clipId) {
      this.streamingPlayer.append(buf);
    }

    const now = performance.now();
    const isFirstChunk = this.lastTransferPatchAt === 0;
    const isComplete =
      transfer.totalBytes > 0 && transfer.receivedBytes >= transfer.totalBytes;
    if (
      isFirstChunk ||
      isComplete ||
      now - this.lastTransferPatchAt >= TRANSFER_PROGRESS_THROTTLE_MS
    ) {
      this.lastTransferPatchAt = now;
      this.patch({
        activeTransfer: {
          transferId: transfer.transferId,
          clipId: transfer.clipId,
          receivedBytes: transfer.receivedBytes,
          totalBytes: transfer.totalBytes,
        },
      });
    }
  }

  async setTalkActive(speaking: boolean): Promise<void> {
    if (!speaking) {
      if (this.audioTransceiver) {
        try {
          await this.audioTransceiver.sender.replaceTrack(null);
        } catch {
          // Ignore
        }
      }
      if (this.localMicStream) {
        for (const track of this.localMicStream.getTracks()) {
          track.stop();
        }
        this.localMicStream = null;
      }
      this.sendCommand({ type: 'speaker_state', speaking: false });
      this.patch({ micActive: false });
      return;
    }

    if (!this.pc || !this.audioTransceiver) {
      this.patch({ errorMessage: 'Connect live view first before speaking.' });
      return;
    }

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      const micTrack = micStream.getAudioTracks()[0];
      if (!micTrack) return;

      this.localMicStream = micStream;
      await this.audioTransceiver.sender.replaceTrack(micTrack);
      this.sendCommand({ type: 'speaker_state', speaking: true });
      this.patch({ micActive: true, errorMessage: null });
    } catch (err) {
      this.patch({
        micActive: false,
        errorMessage:
          err instanceof Error
            ? `Microphone permission required: ${err.message}`
            : 'Unable to access microphone.',
      });
    }
  }

  refreshClips(trigger: ClipFilter = this.snapshot.clipsFilter): void {
    this.unavailableThumbIds.clear();
    this.inFlightThumbIds.clear();
    this.pendingThumbParts.clear();
    const syncId = generateRandomHex(4);
    this.pendingListSyncId = syncId;
    if (
      this.sendCommand({
        type: 'list_clips',
        syncId,
        trigger,
        offset: 0,
        limit: DEFAULT_CLIPS_PAGE_SIZE,
      })
    ) {
      this.patch({
        clipsFilter: trigger,
        clipsLoading: true,
        clipsLoadingMore: false,
      });
    } else {
      this.pendingListSyncId = null;
    }
  }

  setClipsFilter(trigger: ClipFilter): void {
    if (trigger === this.snapshot.clipsFilter) return;
    if (this.dc && this.dc.readyState === 'open') {
      this.refreshClips(trigger);
    } else {
      this.patch({ clipsFilter: trigger });
    }
  }

  loadMoreClips(): void {
    if (
      this.snapshot.clipsLoading ||
      this.snapshot.clipsLoadingMore ||
      !this.snapshot.clipsHasMore
    ) {
      return;
    }
    const syncId = generateRandomHex(4);
    this.pendingListSyncId = syncId;
    if (
      this.sendCommand({
        type: 'list_clips',
        syncId,
        trigger: this.snapshot.clipsFilter,
        offset: this.snapshot.clips.length,
        limit: DEFAULT_CLIPS_PAGE_SIZE,
      })
    ) {
      this.patch({ clipsLoadingMore: true });
    } else {
      this.pendingListSyncId = null;
    }
  }

  requestThumbnails(clipIds: string[]): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of clipIds) {
      if (
        id &&
        !seen.has(id) &&
        !this.snapshot.fetchedThumbUrls[id] &&
        !this.unavailableThumbIds.has(id)
      ) {
        seen.add(id);
        unique.push(id);
        if (unique.length >= MAX_THUMBNAIL_BATCH) break;
      }
    }
    if (unique.length === 0) return;

    this.queuedThumbIds = unique;
    if (this.thumbRequestTimer) return;

    this.thumbRequestTimer = setTimeout(() => {
      this.thumbRequestTimer = null;
      if (!this.dc || this.dc.readyState !== 'open') return;
      const needed = this.queuedThumbIds.filter(
        (id) =>
          !this.snapshot.fetchedThumbUrls[id] && !this.unavailableThumbIds.has(id),
      );
      if (needed.length === 0) return;
      const hasNewRequest = needed.some((id) => !this.inFlightThumbIds.has(id));
      if (!hasNewRequest) return;
      this.inFlightThumbIds = new Set(needed);
      this.sendCommand({ type: 'get_thumbnails', clipIds: needed });
    }, 20);
  }

  requestClipStream(clipId: string): void {
    if (this.snapshot.fetchedClipUrls[clipId]) return;
    if (
      this.activeIncomingTransfer ||
      this.expectedTransferId ||
      this.streamingPlayer
    ) {
      this.cancelActiveTransfer();
    }
    const transferId = generateRandomHex(6);
    this.expectedTransferId = transferId;
    this.expectedClipId = clipId;
    this.patch({ streamingClip: null, activeTransfer: null });
    if (
      !this.sendCommand({
        type: 'stream_clip',
        transferId,
        clipId,
      })
    ) {
      this.expectedTransferId = null;
      this.expectedClipId = null;
    }
  }

  deleteClip(clipId: string): void {
    this.sendCommand({ type: 'delete_clip', clipId });
  }

  toggleManualRecording(): void {
    if (this.snapshot.isRecording) {
      this.sendCommand({ type: 'stop_manual_record' });
    } else {
      this.sendCommand({ type: 'start_manual_record' });
    }
  }

  updateRemoteSettings(settings: Partial<RemoteDoorbellSettings>): void {
    this.sendCommand({ type: 'update_settings', settings });
  }
}

export const dongViewer = new DongWebRtcViewer();
