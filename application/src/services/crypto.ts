import * as Crypto from 'expo-crypto';
import type { SignalingEnvelope } from '@/types/doorbell';

const SHA256_BLOCK_SIZE = 64;

function utf8ToBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  return await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    input,
    { encoding: Crypto.CryptoEncoding.HEX },
  );
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  let keyBytes = utf8ToBytes(secret);
  if (keyBytes.length > SHA256_BLOCK_SIZE) {
    const hashed = await Crypto.digest(
      Crypto.CryptoDigestAlgorithm.SHA256,
      keyBytes as unknown as BufferSource,
    );
    keyBytes = new Uint8Array(hashed);
  }

  const paddedKey = new Uint8Array(SHA256_BLOCK_SIZE);
  paddedKey.set(keyBytes);

  const oKeyPad = new Uint8Array(SHA256_BLOCK_SIZE);
  const iKeyPad = new Uint8Array(SHA256_BLOCK_SIZE);
  for (let i = 0; i < SHA256_BLOCK_SIZE; i++) {
    oKeyPad[i] = paddedKey[i] ^ 0x5c;
    iKeyPad[i] = paddedKey[i] ^ 0x36;
  }

  const msgBytes = utf8ToBytes(message);
  const inner = new Uint8Array(SHA256_BLOCK_SIZE + msgBytes.length);
  inner.set(iKeyPad);
  inner.set(msgBytes, SHA256_BLOCK_SIZE);

  const innerDigest = new Uint8Array(
    await Crypto.digest(
      Crypto.CryptoDigestAlgorithm.SHA256,
      inner as unknown as BufferSource,
    ),
  );

  const outer = new Uint8Array(SHA256_BLOCK_SIZE + innerDigest.length);
  outer.set(oKeyPad);
  outer.set(innerDigest, SHA256_BLOCK_SIZE);

  const finalDigest = new Uint8Array(
    await Crypto.digest(
      Crypto.CryptoDigestAlgorithm.SHA256,
      outer as unknown as BufferSource,
    ),
  );
  return bytesToHex(finalDigest);
}

export function generateRandomHex(byteCount: number): string {
  return bytesToHex(Crypto.getRandomBytes(byteCount));
}

export async function deriveTopicHash(
  doorbellId: string,
  pairingSecret: string,
): Promise<string> {
  const digest = await sha256Hex(`dong:v1:${doorbellId}:${pairingSecret}`);
  return digest.slice(0, 32);
}

function canonicalPayload(
  env: Omit<SignalingEnvelope, 'sig'>,
): string {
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
