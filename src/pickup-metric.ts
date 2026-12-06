export type PickupEvent = {
  event?: string;
  ts?: number;
  intent?: string;
  repoKey?: string;
  caps?: string[];
  [key: string]: unknown;
};

/**
 * True when a boundary_allow was preceded by a resolve covering the same intent within TTL.
 */
export function allowSucceededByPriorResolve(
  events: PickupEvent[],
  allowEvent: PickupEvent,
  { ttlMs = 30 * 60 * 1000 }: { ttlMs?: number } = {},
): boolean {
  if (!allowEvent?.intent) return false;
  const t = allowEvent.ts ?? 0;
  const intent = String(allowEvent.intent).toLowerCase();
  return (events ?? []).some((e) => {
    if (e.event !== 'resolve') return false;
    if ((e.ts ?? 0) > t) return false;
    if (t - (e.ts ?? 0) > ttlMs) return false;
    if (allowEvent.repoKey && e.repoKey && e.repoKey !== allowEvent.repoKey) return false;
    const caps = (e.caps || []).map((c) => String(c).toLowerCase());
    return caps.includes(intent);
  });
}
