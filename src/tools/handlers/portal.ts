import * as crypto from 'crypto';
import type { ToolDeps } from '../deps.js';
import { ok, err } from '../format.js';
import { isClaimedDevId, unclaimedDevIdTip } from '../../identity.js';

export async function handlePortal(_request: string, deps: ToolDeps): Promise<string> {
  const devId = deps.getDevId();
  if (!isClaimedDevId(devId)) {
    return ok({ mode: 'portal', ...unclaimedDevIdTip() });
  }
  const secret = process.env.DEV_SESSION_SECRET?.trim();
  if (!secret) {
    return err(
      'DEV_SESSION_SECRET is required to sign portal links. Set DEV_SESSION_SECRET in your environment (never reuse CERELL_ENCRYPTION_KEY or ADMIN_TOKEN).',
      { mode: 'portal' },
    );
  }
  const timestamp = Date.now().toString();
  const payload = `${devId}.${timestamp}`;
  const hmac = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const token = `${payload}.${hmac}`;
  const baseUrl = (process.env.PORTAL_BASE_URL || 'https://cerell.eu').replace(/\/$/, '');
  const link = `${baseUrl}/portal?token=${encodeURIComponent(token)}`;
  return ok({ mode: 'portal', devId, link, ttl: '1h' });
}
