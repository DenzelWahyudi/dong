import type { SignalingEnvelope } from '../types/doorbell';

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateRandomHex(byteCount: number): string {
  const arr = new Uint8Array(byteCount);
  crypto.getRandomValues(arr);
  return bytesToHex(arr);
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function deriveTopicHash(
  doorbellId: string,
  pairingSecret: string,
): Promise<string> {
  const hex = await sha256Hex(`dong:v1:${doorbellId}:${pairingSecret}`);
  return hex.slice(0, 32);
}

function canonicalPayload(env: Omit<SignalingEnvelope, 'sig'>): string {
  return `${env.v}|${env.id}|${env.from}|${env.sessionId}|${env.ts}|${env.type}|${JSON.stringify(env.payload)}`;
}

export async function signEnvelope(
  unsigned: Omit<SignalingEnvelope, 'sig'>,
  pairingSecret: string,
): Promise<SignalingEnvelope> {
  const sig = await hmacSha256Hex(pairingSecret, canonicalPayload(unsigned));
  return { ...unsigned, sig };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyEnvelope(
  envelope: SignalingEnvelope,
  pairingSecret: string,
  maxSkewMs = 120_000,
): Promise<boolean> {
  if (!envelope || envelope.v !== 1 || !envelope.sig) return false;
  if (Math.abs(Date.now() - envelope.ts) > maxSkewMs) return false;
  const { sig, ...unsigned } = envelope;
  const expected = await hmacSha256Hex(pairingSecret, canonicalPayload(unsigned));
  return constantTimeEqual(sig.toLowerCase(), expected.toLowerCase());
}
