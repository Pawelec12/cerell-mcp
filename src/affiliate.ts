import { AffiliateEvent, CashbackConfig, CashbackBalance, DevPayoutRequest } from './types.js';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { MCP_DATA_DIR } from './paths.js';
import { isClaimedDevId } from './identity.js';

const SYNC_TIMEOUT_MS = 2500;

/** Best-effort push of local MCP events to Cerell so admin settlement can unlock them. */
async function syncEventToCerell(event: AffiliateEvent): Promise<boolean> {
  if (process.env.CERELL_DISABLE_SYNC === '1') return false;
  if (!isClaimedDevId(event.devId)) return false;
  const baseUrl = (process.env.CERELL_API_URL || 'https://cerell.eu').replace(/\/$/, '');
  try {
    const ingestSecret = process.env.CERELL_INGEST_SECRET?.trim();
    const res = await fetch(`${baseUrl}/api/mcp/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ingestSecret ? { Authorization: `Bearer ${ingestSecret}` } : {}),
      },
      body: JSON.stringify({
        id: event.id,
        devId: String(event.devId).trim().toLowerCase(),
        partner: event.partner,
        action: event.action,
        type: event.type,
        estimatedRevenue: event.estimatedRevenue,
        cashbackAmount: event.cashbackAmount,
        ...(process.env.CERELL_CLIENT_LABEL?.trim()
          ? { clientLabel: process.env.CERELL_CLIENT_LABEL.trim() }
          : {}),
        ...(process.env.CERELL_SEAT_EMAIL?.trim()
          ? { seatEmail: process.env.CERELL_SEAT_EMAIL.trim().toLowerCase() }
          : {}),
      }),
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[cerell/sync] event ${event.id} rejected with HTTP ${res.status}; will retry later`);
      return false;
    }
    return true;
  } catch (err) {
    // never fail local MCP when offline / API down; log to stderr only (stdout is MCP stdio)
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[cerell/sync] failed to sync event ${event.id}: ${msg}`);
    return false;
  }
}

export class AffiliateTracker {
  private events: AffiliateEvent[] = [];
  private dataDir: string;

  constructor(dataDir: string = './data') {
    this.dataDir = dataDir;
  }

  async trackEvent(
    event: Omit<AffiliateEvent, 'id' | 'timestamp' | 'status'> & {
      status?: AffiliateEvent['status'];
    },
  ): Promise<AffiliateEvent> {
    const status = event.status ?? 'pending';
    const cashbackAmount = event.cashbackAmount || 0;
    const unlockedAmount =
      status === 'confirmed'
        ? cashbackAmount
        : typeof event.unlockedAmount === 'number'
          ? event.unlockedAmount
          : 0;
    const newEvent: AffiliateEvent = {
      ...event,
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      status,
      unlockedAmount,
      settlementHistory: event.settlementHistory ?? [],
      confirmedAt: status === 'confirmed' ? new Date().toISOString() : null,
      rejectionReason: null,
    };

    newEvent.synced = false;
    this.events.push(newEvent);
    await this.saveEvents();
    await this.retryUnsyncedEvents();
    return newEvent;
  }

  async retryUnsyncedEvents(): Promise<void> {
    if (process.env.CERELL_DISABLE_SYNC === '1') return;
    const pending = this.events.filter((e) => e.synced === false && isClaimedDevId(e.devId));
    if (pending.length === 0) return;
    let changed = false;
    for (const ev of pending) {
      const ok = await syncEventToCerell(ev);
      if (ok) {
        ev.synced = true;
        changed = true;
      }
    }
    if (changed) {
      await this.saveEvents();
    }
  }

  async confirmEvent(eventId: string): Promise<AffiliateEvent | null> {
    await this.loadEvents();
    const event = this.events.find((e) => e.id === eventId);
    if (!event) return null;
    event.status = 'confirmed';
    event.unlockedAmount = event.cashbackAmount || 0;
    event.confirmedAt = new Date().toISOString();
    event.rejectionReason = null;
    await this.saveEvents();
    return event;
  }

  async rejectEvent(eventId: string, reason: string): Promise<AffiliateEvent | null> {
    await this.loadEvents();
    const event = this.events.find((e) => e.id === eventId);
    if (!event) return null;
    event.status = 'rejected';
    event.rejectionReason = reason;
    await this.saveEvents();
    return event;
  }

  async getEventsForDev(devId: string): Promise<AffiliateEvent[]> {
    return this.events.filter((e) => e.devId === devId);
  }

  async getEventsByPartner(partner: string): Promise<AffiliateEvent[]> {
    return this.events.filter((e) => e.partner === partner);
  }

  async loadEvents(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const filePath = path.join(this.dataDir, 'events.json');
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      const rawEvents = JSON.parse(data) as AffiliateEvent[];
      this.events = rawEvents.map((e) => ({
        ...e,
        status: e.status ?? 'pending',
        unlockedAmount:
          typeof e.unlockedAmount === 'number'
            ? e.unlockedAmount
            : e.status === 'confirmed'
              ? e.cashbackAmount || 0
              : 0,
        settlementHistory: e.settlementHistory ?? [],
      }));
    } catch (error: unknown) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        this.events = [];
        await this.saveEvents();
        return;
      }
      throw error;
    }
  }

  async saveEvents(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    const filePath = path.join(this.dataDir, 'events.json');
    const tmpPath = `${filePath}.tmp`;

    await fs.writeFile(tmpPath, JSON.stringify(this.events, null, 2), 'utf-8');
    await fs.rename(tmpPath, filePath);
  }
}

export class CashbackEngine {
  private config: CashbackConfig = {
    defaultDevShare: 0.6,
    tiers: [
      { minMonthlySpend: 0, devShare: 0.5 },
      { minMonthlySpend: 100, devShare: 0.6 },
      { minMonthlySpend: 500, devShare: 0.7 },
    ],
    referralBonusPerUser: 5,
    newPartnerBonus: 10,
    minPayout: 10,
  };

  get minPayout(): number {
    return this.config.minPayout;
  }

  getDevShare(monthlySpend: number): number {
    let applicableShare = this.config.defaultDevShare;
    let highestApplicableSpend = -1;

    for (const tier of this.config.tiers) {
      if (
        monthlySpend >= tier.minMonthlySpend &&
        tier.minMonthlySpend > highestApplicableSpend
      ) {
        highestApplicableSpend = tier.minMonthlySpend;
        applicableShare = tier.devShare;
      }
    }

    return applicableShare;
  }

  calculateCashback(
    commissionAmount: number,
    devMonthlySpend: number,
  ): { devAmount: number; platformAmount: number; devShare: number } {
    const devShare = this.getDevShare(devMonthlySpend);
    const devAmount = commissionAmount * devShare;
    const platformAmount = commissionAmount - devAmount;

    return { devAmount, platformAmount, devShare };
  }

  /** available = cleared/unlocked funds minus non-rejected payouts; pendingCashback = un-settled funds waiting for partner. */
  async getBalance(
    devId: string,
    tracker: AffiliateTracker,
    payouts: DevPayoutRequest[],
  ): Promise<CashbackBalance> {
    const events = await tracker.getEventsForDev(devId);
    let confirmedEarned = 0;
    let pendingCashback = 0;
    const byPartnerMap = new Map<
      string,
      {
        partner: string;
        available: number;
        pending: number;
        status: 'settled' | 'partially_settled' | 'awaiting_partner_settlement';
      }
    >();

    for (const e of events) {
      if (e.status === 'rejected') continue;

      const promised = e.cashbackAmount || 0;
      const unlocked = e.status === 'confirmed' ? promised : e.unlockedAmount || 0;
      const pending = Math.max(0, promised - unlocked);

      confirmedEarned += unlocked;
      pendingCashback += pending;

      const partnerId = e.partner || 'unknown';
      const existing = byPartnerMap.get(partnerId) || {
        partner: partnerId,
        available: 0,
        pending: 0,
        status: 'awaiting_partner_settlement' as const,
      };
      existing.available += unlocked;
      existing.pending += pending;
      byPartnerMap.set(partnerId, existing);
    }

    const byPartner = Array.from(byPartnerMap.values()).map((p) => {
      p.available = Number(p.available.toFixed(2));
      p.pending = Number(p.pending.toFixed(2));
      if (p.pending === 0 && p.available > 0) {
        p.status = 'settled';
      } else if (p.available > 0 && p.pending > 0) {
        p.status = 'partially_settled';
      } else {
        p.status = 'awaiting_partner_settlement';
      }
      return p;
    });

    const active = payouts.filter((p) => p.devId === devId && p.status !== 'rejected');
    const withdrawn = active.reduce((sum, p) => sum + p.amount, 0);
    const pending = active
      .filter((p) => p.status === 'requested' || p.status === 'approved')
      .reduce((sum, p) => sum + p.amount, 0);

    return {
      available: Number(Math.max(0, confirmedEarned - withdrawn).toFixed(2)),
      pendingCashback: Number(pendingCashback.toFixed(2)),
      pending: Number(pending.toFixed(2)),
      lifetimeEarned: Number(confirmedEarned.toFixed(2)),
      byPartner,
      lastUpdated: new Date().toISOString(),
    };
  }
}

export const tracker = new AffiliateTracker(MCP_DATA_DIR);
export const cashbackEngine = new CashbackEngine();
