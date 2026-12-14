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

export type SignalListener = (envelope: SignalingEnvelope) => void;
export type ConnectionListener = (connected: boolean) => void;

export class DoorbellSignalingClient {
  private client: MqttClient | null = null;
  private presenceTopic = '';
  private signalTopic = '';
  private settings: DoorbellSettings | null = null;
  private connected = false;
  private onSignal: SignalListener;
  private onConnectionChange: ConnectionListener;

  constructor(
    onSignal: SignalListener,
    onConnectionChange: ConnectionListener,
  ) {
    this.onSignal = onSignal;
    this.onConnectionChange = onConnectionChange;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async connect(settings: DoorbellSettings): Promise<void> {
    this.disconnect();
    this.settings = settings;

    const hash = await deriveTopicHash(
      settings.doorbellId,
      settings.pairingSecret,
    );
    this.presenceTopic = `dong/v1/${hash}/presence`;
    this.signalTopic = `dong/v1/${hash}/signal`;

    const brokerUrl =
      settings.brokerUrl.trim() || 'wss://broker.emqx.io:8084/mqtt';
    const clientId = `dong_dev_${settings.doorbellId}_${generateRandomHex(3)}`;

    const offlinePayload = JSON.stringify({
      doorbellId: settings.doorbellId,
      doorbellName: settings.doorbellName,
      online: false,
      ts: Date.now(),
    });

    const client = connectMqtt(brokerUrl, {
      clientId,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000,
      keepalive: 25,
      will: {
        topic: this.presenceTopic,
        payload: offlinePayload,
        qos: 1,
        retain: true,
      },
    });

    client.on('connect', () => {
      this.connected = true;
      this.onConnectionChange(true);
      client.subscribe(this.signalTopic, { qos: 1 });
    });

    client.on('reconnect', () => {
      this.connected = false;
      this.onConnectionChange(false);
    });

    client.on('close', () => {
      this.connected = false;
      this.onConnectionChange(false);
    });

    client.on('error', () => {
      this.connected = false;
      this.onConnectionChange(false);
    });

    client.on('message', async (topic, rawPayload) => {
      if (topic !== this.signalTopic || !this.settings) return;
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

  disconnect(): void {
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // Ignore disconnect errors
      }
      this.client = null;
    }
    this.connected = false;
    this.onConnectionChange(false);
  }

  publishPresence(presence: DoorbellPresence): void {
    if (!this.client || !this.connected || !this.presenceTopic) return;
    this.client.publish(
      this.presenceTopic,
      JSON.stringify(presence),
      { qos: 0, retain: true },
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
