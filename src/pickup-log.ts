import * as fs from 'fs';
import * as path from 'path';
import { getCerellConfigDir } from './identity.js';

/** Fail-open append of one pickup event to ~/.cerell/pickup.jsonl (or CERELL_CONFIG_DIR). */
export function appendPickupEvent(event: Record<string, unknown>): void {
  try {
    const dir = getCerellConfigDir();
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ ts: Date.now(), ...event }) + '\n';
    fs.appendFileSync(path.join(dir, 'pickup.jsonl'), line, 'utf8');
  } catch {
    // fail-open: never break the agent
  }
}
