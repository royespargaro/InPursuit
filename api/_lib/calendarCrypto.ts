import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const CIPHER_ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;
const ENVELOPE_VERSION = 'v1';

/**
 * Decodes GOOGLE_TOKEN_ENCRYPTION_KEY from base64 (preferred) or 64-char hex.
 * Must resolve to exactly 32 bytes for AES-256-GCM.
 */
export function resolveEncryptionKey(rawKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY): Buffer {
  const trimmed = rawKey?.trim() ?? '';
  if (!trimmed) {
    throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY is not configured.');
  }
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');

  if (key.length !== KEY_BYTES) {
    throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.');
  }
  return key;
}

export function isEncryptionKeyConfigured(rawKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY): boolean {
  try {
    resolveEncryptionKey(rawKey);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts a secret string (e.g. Google refresh token) using AES-256-GCM.
 * Format: v1:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>
 */
export function encryptSecret(plaintext: string, rawKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY): string {
  if (!plaintext) {
    throw new Error('Cannot encrypt empty secret.');
  }
  const key = resolveEncryptionKey(rawKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER_ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [
    ENVELOPE_VERSION,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join(':');
}

/**
 * Decrypts a secret produced by encryptSecret().
 * Fails closed on malformed envelopes, wrong keys, or tampered ciphertext/tag.
 */
export function decryptSecret(envelope: string, rawKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY): string {
  const parts = envelope.split(':');
  if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error('Malformed encrypted token envelope.');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const key = resolveEncryptionKey(rawKey);
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');

  if (iv.length !== IV_BYTES || authTag.length !== 16) {
    throw new Error('Invalid encrypted token parameters.');
  }

  const decipher = createDecipheriv(CIPHER_ALGO, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Constant-time string comparison for webhook channel tokens and CSRF state checks.
 */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against itself to keep branch timing consistent for length mismatches
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(48).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
