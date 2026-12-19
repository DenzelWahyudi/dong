import { connect as connectMqtt, type MqttClient } from 'mqtt';
import {
  deriveTopicHash,
  generateRandomHex,
  signEnvelope,
  verifyEnvelope,
} from '@/services/crypto';
import type {
  DoorbellPresence,
  DoorbellSettings,
  SignalMessageType,
  SignalingEnvelope,
} from '@/types/doorbell';

type SignalListener = (envelope: SignalingEnvelope) => void;
type ConnectionListener = (connected: boolean) => void;
type NetworkStateEvent = {
  connected: boolean;
  networkId: string;
  validated: boolean;
};

const DEFAULT_BROKER_URL = 'wss://broker.emqx.io:8084/mqtt';
const MQTT_KEEPALIVE_SEC = 15;
const MQTT_CONNECT_TIMEOUT_MS = 7_000;
const MQTT_RECONNECT_PERIOD_MS = 2_000;
const WATCHDOG_INTERVAL_MS = 5_000;
const STALE_CONNECTION_MS = 32_000;
const REBUILD_BACKOFF_MS = [4_000, 6_000, 10_000, 15_000] as const;

export class DoorbellSignalingClient {
  private client: MqttClient | null = null;
  private presenceTopic = '';
  private signalTopic = '';
  private credentialsKey = '';
  private settings: DoorbellSettings | null = null;
  private connected = false;
  private connectAttemptId = 0;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastInboundPacketAt = 0;
  private lastConnectStartAt = 0;
  private nextForcedReconnectAt = 0;
  private rebuildAttempt = 0;
  private networkAvailable = true;
  private lastNetworkId = '';
  private lastNetworkValidated = false;
  private onSignal: SignalListener;
  private onConnectionChange: ConnectionListener;

  constructor(
    onSignal: SignalListener,
    onConnectionChange: ConnectionListener,
  ) {
    this.onSignal = onSignal;
    this.onConnectionChange = onConnectionChange;
  }

  private setConnected(next: boolean): void {
    if (this.connected === next) return;
    this.connected = next;
    this.onConnectionChange(next);
  }

  private teardownClient(): void {
    const oldClient = this.client;
    this.client = null;
    if (oldClient) {
      oldClient.removeAllListeners();
      // Keep a no-op error handler so async socket errors during end() cannot crash.
      oldClient.on('error', () => {});
      try {
        oldClient.end(true);
      } catch {
        // Ignore disconnect errors
      }
    }
    this.setConnected(false);
  }

  private startWatchdog(): void {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => {
      if (!this.settings || !this.networkAvailable) return;

      const now = Date.now();
      const clientAlive = Boolean(this.client && this.client.connected);

      if (this.client && clientAlive !== this.connected) {
        this.setConnected(clientAlive);
      }

      const stale =
        clientAlive && now - this.lastInboundPacketAt > STALE_CONNECTION_MS;

      if (clientAlive && !stale) {
        return;
      }

      if (!stale && now - this.lastConnectStartAt < MQTT_CONNECT_TIMEOUT_MS + 1_000) {
        return;
      }

      if (now < this.nextForcedReconnectAt) {
        return;
      }

      const delay =
        REBUILD_BACKOFF_MS[
          Math.min(this.rebuildAttempt, REBUILD_BACKOFF_MS.length - 1)
        ];
      this.rebuildAttempt += 1;
      this.nextForcedReconnectAt = now + delay;
      this.forceReconnect();
    }, WATCHDOG_INTERVAL_MS);
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private forceReconnect(): void {
    if (!this.settings || !this.presenceTopic || !this.signalTopic) return;
    const attemptId = ++this.connectAttemptId;
    this.openClient(attemptId);
  }

  private openClient(attemptId: number): void {
    if (attemptId !== this.connectAttemptId || !this.settings) return;
    const settings = this.settings;

    this.teardownClient();

    const now = Date.now();
    this.lastConnectStartAt = now;
    this.lastInboundPacketAt = now;

    const brokerUrl = settings.brokerUrl.trim() || DEFAULT_BROKER_URL;
    // Stable clientId lets the broker replace a half-open session without firing its stale LWT.
    const clientId = `dong_dev_${settings.doorbellId}`;

    const offlinePayload = JSON.stringify({
      doorbellId: settings.doorbellId,
      doorbellName: settings.doorbellName,
      online: false,
      ts: now,
    });

    const client = connectMqtt(brokerUrl, {
      clientId,
      clean: true,
      connectTimeout: MQTT_CONNECT_TIMEOUT_MS,
      reconnectPeriod: MQTT_RECONNECT_PERIOD_MS,
      reconnectOnConnackError: true,
      keepalive: MQTT_KEEPALIVE_SEC,
      will: {
        topic: this.presenceTopic,
        payload: offlinePayload,
        qos: 1,
        retain: true,
      },
    });

    client.on('connect', () => {
      if (this.client !== client) return;
      this.lastInboundPacketAt = Date.now();
      this.rebuildAttempt = 0;
      this.nextForcedReconnectAt = 0;
      this.setConnected(true);
      client.subscribe(this.signalTopic, { qos: 1 });
    });

    client.on('packetreceive', () => {
      if (this.client !== client) return;
      this.lastInboundPacketAt = Date.now();
    });

    client.on('reconnect', () => {
      if (this.client !== client) return;
      this.setConnected(false);
    });

    client.on('offline', () => {
      if (this.client !== client) return;
      this.setConnected(false);
    });

    client.on('close', () => {
      if (this.client !== client) return;
      this.setConnected(false);
    });

    client.on('end', () => {
      if (this.client !== client) return;
      this.setConnected(false);
    });

    client.on('error', () => {
      if (this.client !== client) return;
      this.setConnected(Boolean(client.connected));
    });

    client.on('message', async (topic, rawPayload) => {
      if (this.client !== client || topic !== this.signalTopic || !this.settings) {
        return;
      }
      try {
        const parsed = JSON.parse(
          rawPayload.toString(),
        ) as SignalingEnvelope;
        if (parsed.from === 'doorbell') return;
        const valid = await verifyEnvelope(
          parsed,
          this.settings.pairingSecret,
        );
        if (!valid) return;
        this.onSignal(parsed);
      } catch {
        // Ignore malformed packets
      }
    });

    this.client = client;
  }

  async connect(settings: DoorbellSettings): Promise<void> {
    const attemptId = ++this.connectAttemptId;
    this.teardownClient();
    this.settings = settings;

    const nextCredentialsKey = `${settings.doorbellId}:${settings.pairingSecret}`;
    if (
      nextCredentialsKey !== this.credentialsKey ||
      !this.presenceTopic ||
      !this.signalTopic
    ) {
      const hash = await deriveTopicHash(
        settings.doorbellId,
        settings.pairingSecret,
      );
      if (attemptId !== this.connectAttemptId || !this.settings) {
        return;
      }
      this.credentialsKey = nextCredentialsKey;
      this.presenceTopic = `dong/v1/${hash}/presence`;
      this.signalTopic = `dong/v1/${hash}/signal`;
    }

    this.rebuildAttempt = 0;
    this.nextForcedReconnectAt = 0;
    this.startWatchdog();
    if (this.networkAvailable) {
      this.openClient(attemptId);
    }
  }

  handleNetworkChange(event: NetworkStateEvent): void {
    const wasAvailable = this.networkAvailable;
    const prevNetworkId = this.lastNetworkId;
    const prevValidated = this.lastNetworkValidated;

    this.networkAvailable = event.connected;
    this.lastNetworkId = event.networkId;
    this.lastNetworkValidated = event.validated;

    if (!this.settings) return;

    if (!event.connected) {
      this.teardownClient();
      return;
    }

    const networkSwitched =
      Boolean(prevNetworkId) &&
      Boolean(event.networkId) &&
      event.networkId !== prevNetworkId;
    const becameAvailable = !wasAvailable;
    const becameValidated = !prevValidated && event.validated;

    if (
      becameAvailable ||
      networkSwitched ||
      (becameValidated && !this.connected)
    ) {
      this.rebuildAttempt = 0;
      this.nextForcedReconnectAt = 0;
      this.forceReconnect();
    }
  }

  ensureConnected(): void {
    if (!this.settings || !this.networkAvailable) return;
    if (
      this.connected &&
      this.client?.connected &&
      Date.now() - this.lastInboundPacketAt <= STALE_CONNECTION_MS
    ) {
      return;
    }
    this.rebuildAttempt = 0;
    this.nextForcedReconnectAt = 0;
    this.forceReconnect();
  }

  disconnect(): void {
    this.connectAttemptId += 1;
    this.settings = null;
    this.stopWatchdog();
    this.teardownClient();
  }

  publishPresence(presence: DoorbellPresence): void {
    if (!this.client || !this.connected || !this.presenceTopic) return;
    this.client.publish(
      this.presenceTopic,
      JSON.stringify(presence),
      { qos: 1, retain: true },
    );
  }

  async sendSignal(
    type: SignalMessageType,
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.client || !this.connected || !this.signalTopic || !this.settings) {
      return;
    }
    const envelope = await signEnvelope(
      {
        v: 1,
        id: generateRandomHex(6),
        from: 'doorbell',
        sessionId,
        ts: Date.now(),
        type,
        payload,
      },
      this.settings.pairingSecret,
    );
    this.client.publish(this.signalTopic, JSON.stringify(envelope), { qos: 1 });
  }
}
