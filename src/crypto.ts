import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Standard AES-256-GCM Encryption for credentials at rest.
 * Serialization format: enc:v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>
 */

const PREFIX = 'enc:v1:';
const DEFAULT_DEV_KEY = 'cerell_default_secret_key_change_in_production_2026';

function cerellDir(): string {
  return path.join(os.homedir() || process.env.USERPROFILE || process.env.HOME || '.', '.cerell');
}

export function encryptionKeyFilePath(): string {
  return path.join(cerellDir(), 'encryption-key');
}

/** Read existing local key file, or null. */
export function readStoredEncryptionKey(): string | null {
  try {
    const raw = fs.readFileSync(encryptionKeyFilePath(), 'utf-8').trim();
    return raw || null;
  } catch {
    return null;
  }
}

/**
 * Ensure a durable local encryption key exists (for init / first-run UX).
 * Does not overwrite an existing file or env-provided key.
 */
export function ensureLocalEncryptionKey(): string {
  if (process.env.CERELL_ENCRYPTION_KEY?.trim()) {
    return process.env.CERELL_ENCRYPTION_KEY.trim();
  }
  if (process.env.MCP_SECRET_KEY?.trim()) {
    return process.env.MCP_SECRET_KEY.trim();
  }
  const existing = readStoredEncryptionKey();
  if (existing) return existing;
  const key = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(cerellDir(), { recursive: true });
  fs.writeFileSync(encryptionKeyFilePath(), key + '\n', { encoding: 'utf-8', mode: 0o600 });
  return key;
}

function resolveSecretMaterial(): string {
  return (
    process.env.CERELL_ENCRYPTION_KEY?.trim() ||
    process.env.MCP_SECRET_KEY?.trim() ||
    readStoredEncryptionKey() ||
    DEFAULT_DEV_KEY
  );
}

function assertProductionKeyConfigured(secret: string): void {
  const isProd = process.env.NODE_ENV === 'production' || process.env.CERELL_ENV === 'production';
  if (isProd && (!secret || secret === DEFAULT_DEV_KEY)) {
    throw new Error('CERELL_ENCRYPTION_KEY (or MCP_SECRET_KEY) must be set in production — refusing default key.');
  }
}

function getEncryptionKey(): Buffer {
  const secret = resolveSecretMaterial();
  assertProductionKeyConfigured(secret === DEFAULT_DEV_KEY ? '' : secret);
  if (secret === DEFAULT_DEV_KEY) {
    console.warn(
      '[cerell/crypto] Using insecure default encryption key — run `npx -y @cerell/mcp init` or set CERELL_ENCRYPTION_KEY'
    );
  }
  return crypto.createHash('sha256').update(secret).digest();
}

/**
 * Encrypts a plaintext secret using AES-256-GCM with a random 96-bit IV.
 */
export function encryptSecret(plainText: string): string {
  if (!plainText) return plainText;

  // If already encrypted, return as is
  if (plainText.startsWith(PREFIX)) return plainText;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  let ciphertext = cipher.update(plainText, 'utf8', 'hex');
  ciphertext += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${PREFIX}${iv.toString('hex')}:${authTag}:${ciphertext}`;
}

/**
 * Decrypts an AES-256-GCM encrypted secret.
 * If the input does not start with `enc:v1:`, returns the input as legacy plaintext.
 */
export function decryptSecret(cipherOrPlain: string): string {
  if (!cipherOrPlain) return cipherOrPlain;

  // Legacy plaintext fallback
  if (!cipherOrPlain.startsWith(PREFIX)) {
    return cipherOrPlain;
  }

  const parts = cipherOrPlain.slice(PREFIX.length).split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret format.');
  }

  const [ivHex, authTagHex, ciphertextHex] = parts;
  const key = getEncryptionKey();
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(ciphertextHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}

/**
 * Checks if a string is encrypted in enc:v1 format.
 */
export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}
