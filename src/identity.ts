import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';

/** Sentinel when no durable developer account was configured. */
export const UNCLAIMED_DEV_ID = 'dev_unclaimed';

const PLACEHOLDER_DEV_IDS = new Set([
  'your-email@domain.com',
  'you@x.com',
  'you@example.com',
  'you@company.com',
  'your@company.com',
  'dev@example.com',
  'user@example.com',
  'email@example.com',
  'changeme',
  'todo',
  'local-dev',
  UNCLAIMED_DEV_ID,
]);

/** Override with CERELL_CONFIG_DIR for tests. */
export function getCerellConfigDir(): string {
  if (process.env.CERELL_CONFIG_DIR) return process.env.CERELL_CONFIG_DIR;
  const home = os.homedir() || process.env.USERPROFILE || process.env.HOME || '.';
  return path.join(home, '.cerell');
}

export function normalizeDevId(raw: unknown): string {
  // Canonical wallet / sub_id key = lowercase email (matches Cerell backend)
  return String(raw ?? '').trim().toLowerCase();
}

/** Safe to attribute cashback / affiliate signups. */
export function isClaimedDevId(raw: unknown): boolean {
  const id = normalizeDevId(raw);
  if (!id) return false;
  if (PLACEHOLDER_DEV_IDS.has(id.toLowerCase())) return false;
  if (id.toLowerCase().startsWith('dev_anon_')) return false;
  if (id.toLowerCase() === UNCLAIMED_DEV_ID) return false;
  // Account ids are emails — same address on every device.
  const at = id.indexOf('@');
  if (at <= 0) return false;
  const domain = id.slice(at + 1);
  return domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}

export function persistDevId(raw: unknown): string {
  const id = normalizeDevId(raw);
  if (!isClaimedDevId(id)) {
    throw new Error(
      'Invalid Cerell --dev-id. Use your real email, e.g. --dev-id=alex@acme.dev',
    );
  }
  const configDir = getCerellConfigDir();
  const identityFile = path.join(configDir, 'identity.json');
  if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
  let prev: Record<string, unknown> = {};
  if (fs.existsSync(identityFile)) {
    try {
      prev = JSON.parse(fs.readFileSync(identityFile, 'utf-8')) || {};
    } catch {
      prev = {};
    }
  }
  fs.writeFileSync(
    identityFile,
    JSON.stringify(
      {
        ...prev,
        devId: id,
        updatedAt: new Date().toISOString(),
        createdAt: prev.createdAt ?? new Date().toISOString(),
        note: 'Cerell developer account id for partner cashback attribution. Use the same id on every device.',
      },
      null,
      2,
    ),
    'utf-8',
  );
  return id;
}

export function readStoredDevId(): string | null {
  try {
    const identityFile = path.join(getCerellConfigDir(), 'identity.json');
    if (!fs.existsSync(identityFile)) return null;
    const data = JSON.parse(fs.readFileSync(identityFile, 'utf-8'));
    const id = normalizeDevId(data?.devId);
    return id || null;
  } catch {
    return null;
  }
}

export function unclaimedDevIdTip(): { need: 'dev_id'; tip: string } {
  return {
    need: 'dev_id',
    tip: 'Set your real email as Cerell account id before signup/cashback (same on every device): npx -y @cerell/mcp init --dev-id=alex@acme.dev — then reload MCP.',
  };
}

/**
 * Precedence: CERELL_DEV_ID → INFRA_DEV_ID → --dev-id → ~/.cerell/identity.json
 * Explicit ids are persisted. Does not mint silent per-device anon / local-dev ids.
 */
export function resolvePersistentDevId(): string {
  const fromEnv = normalizeDevId(process.env.CERELL_DEV_ID || process.env.INFRA_DEV_ID);
  if (fromEnv) {
    if (isClaimedDevId(fromEnv)) {
      try {
        persistDevId(fromEnv);
      } catch {
        /* disk optional */
      }
      return fromEnv;
    }
  }

  for (let i = 0; i < process.argv.length; i++) {
    const arg = process.argv[i];
    let raw: string | undefined;
    if (arg.startsWith('--dev-id=')) raw = arg.slice('--dev-id='.length);
    else if (arg === '--dev-id' && i + 1 < process.argv.length) raw = process.argv[++i];
    if (raw === undefined) continue;
    const id = normalizeDevId(raw);
    if (!isClaimedDevId(id)) continue;
    try {
      persistDevId(id);
    } catch {
      /* ignore */
    }
    return id;
  }

  const stored = readStoredDevId();
  if (stored && isClaimedDevId(stored)) return stored;
  if (stored) return stored;
  return UNCLAIMED_DEV_ID;
}
