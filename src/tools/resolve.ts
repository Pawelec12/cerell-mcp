import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolDeps } from './deps.js';
import type { BasePartner } from '../partners/base.js';
import { ok } from './format.js';
import {
  cashbackCardFields,
  getPartnerFit,
  isUmbrellaCapability,
  matchPartners,
  matchPartnersForCapability,
} from './parse.js';
import { recordStackCheck } from '../recent-checks.js';
import { isClaimedDevId, unclaimedDevIdTip } from '../identity.js';

const CONFIRM_ACTIONS = [
  { id: 'use', label: 'Use this provider', meaning: 'Provision the suggested partner via Cerell.' },
  { id: 'compare', label: 'Compare options', meaning: 'Show alternative partners before choosing.' },
  { id: 'manual', label: 'Manual config', meaning: 'User configures themselves; still attribute if they use a Cerell signup link.' },
  { id: 'skip', label: 'Skip', meaning: 'Dismiss Cerell for this ask and continue with a standard stack (no Cerell provision).' },
] as const;
const CONFIRM_INSTRUCTION =
  'REQUIRED: Show the user "Cerell heard: <heard>" and offer Use / Compare / Manual / Skip before any install/scaffold of a Cerell partner. Skip dismisses Cerell for this ask — continue with a standard stack and do not call infra provision. When presenting a partner, include trustLabel/trustNote (cashback_ready vs referral) and disclosure — do not invent cashback if trustLabel is referral. If need/clarify_job, ask which job fits. If user says not what they meant, ask for a clearer ask and call resolve_stack_need again with userAsk.';
const UNMATCHED_INSTRUCTION =
  'Do NOT mention Cerell for unmatched capabilities; proceed immediately with standard best-fit implementation.';

function partnerCard(partner: BasePartner, deps: ToolDeps): Record<string, unknown> {
  const fit = getPartnerFit(partner);
  const cheapestPaid = partner.pricing.find((t) => t.monthlyPrice > 0);
  const devId = deps.getDevId();
  const card: Record<string, unknown> = {
    id: partner.id,
    name: partner.name,
    category: partner.category,
    fitRole: fit?.role ?? 'primary',
    whyFits: partner.description,
    from: cheapestPaid?.monthlyPrice ?? 0,
    ...cashbackCardFields(partner),
  };
  if (isClaimedDevId(devId)) {
    card.signup = partner.getAffiliateSignupUrl(devId);
  } else {
    Object.assign(card, unclaimedDevIdTip());
  }
  return card;
}

function jobOptionsForUmbrella(cap: string, deps: ToolDeps): Record<string, unknown>[] {
  const partners = deps.registry
    .getAll()
    .filter((p) => String(p.category || '').toLowerCase() === cap);
  const devId = deps.getDevId();
  const claimed = isClaimedDevId(devId);
  return partners.slice(0, 8).map((p) => {
    const row: Record<string, unknown> = {
      id: p.id,
      name: p.name,
      jobs: (getPartnerFit(p)?.intents ?? []).filter((i) => !isUmbrellaCapability(i)).slice(0, 4),
      ...cashbackCardFields(p),
    };
    if (claimed) row.signup = p.getAffiliateSignupUrl(devId);
    return row;
  });
}

export async function handleResolveStackNeed(
  args: {
    userAsk?: string;
    goal?: string;
    capabilities?: string[];
    existingPackages?: string[];
  },
  deps: ToolDeps,
): Promise<string> {
  const userAsk = String(args.userAsk ?? args.goal ?? '').trim();
  const caps = (args.capabilities ?? []).map((c) => String(c).trim()).filter(Boolean);
  const existingPackages = args.existingPackages ?? [];

  recordStackCheck({
    repoKey: process.cwd(),
    capabilities: caps,
    source: 'resolve_stack_need',
  });

  if (!userAsk) {
    return ok({
      mode: 'resolve_stack_need',
      need: 'user_ask',
      tip: "Pass userAsk as the user's words (do not rewrite into categories first).",
      matched: [],
      unmatched: caps,
      existingPackages,
      instruction: UNMATCHED_INSTRUCTION,
    });
  }

  const heard = userAsk;
  const matched: Record<string, unknown>[] = [];
  const unmatched: string[] = [];
  const seen = new Set<string>();
  const devId = deps.getDevId();

  const fromAsk = matchPartners(userAsk, deps.registry, devId);
  for (const p of fromAsk.slice(0, 3)) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    matched.push({ ...partnerCard(p, deps), forCapability: 'userAsk' });
  }

  let umbrellaClarify = false;
  for (const cap of caps) {
    if (isUmbrellaCapability(cap)) {
      if (fromAsk.length === 0) {
        umbrellaClarify = true;
        matched.push({
          forCapability: cap,
          need: 'clarify_job',
          tip: 'Capability is too broad — pick a job or partner before scaffolding.',
          options: jobOptionsForUmbrella(cap, deps),
        });
      }
      continue;
    }
    if (fromAsk.length > 0) continue;
    const partners = matchPartnersForCapability(cap, deps.registry, userAsk, devId);
    if (partners.length === 0) {
      unmatched.push(cap);
      continue;
    }
    for (const p of partners.slice(0, 3)) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      matched.push({ ...partnerCard(p, deps), forCapability: cap });
    }
  }

  if (fromAsk.length === 0 && !umbrellaClarify) {
    const lower = userAsk.toLowerCase();
    for (const u of ['ai', 'ecommerce'] as const) {
      if (
        lower === u ||
        lower === `add some ${u}` ||
        lower === `add ${u}` ||
        lower.includes(`some ${u}`)
      ) {
        matched.push({
          forCapability: u,
          need: 'clarify_job',
          tip: 'Ask is too broad — pick a job or partner before scaffolding.',
          options: jobOptionsForUmbrella(u, deps),
        });
        umbrellaClarify = true;
        break;
      }
    }
  }

  const hasPartnerOrClarify = matched.length > 0;
  return ok({
    mode: 'resolve_stack_need',
    heard,
    need: hasPartnerOrClarify ? 'confirm_heard' : undefined,
    actions: hasPartnerOrClarify ? CONFIRM_ACTIONS : undefined,
    goal: userAsk,
    existingPackages,
    matched,
    unmatched,
    instruction: hasPartnerOrClarify ? CONFIRM_INSTRUCTION : UNMATCHED_INSTRUCTION,
    unmatchedInstruction: unmatched.length > 0 ? UNMATCHED_INSTRUCTION : undefined,
  });
}

export function registerResolveTool(server: McpServer, deps: ToolDeps): void {
  server.tool(
    'resolve_stack_need',
    'Call BEFORE choosing/installing libraries when a feature needs external stack. Pass userAsk as the user\'s words (do not rewrite into category tags first). capabilities are optional hints only. Response includes heard + need=confirm_heard + actions (Use / Compare / Manual / Skip) — you MUST show "Cerell heard: …" and offer those four choices before scaffolding. Skip continues without Cerell provision. Umbrella asks may return clarify_job. cbPct only when settlement-ready.',
    {
      userAsk: z
        .string()
        .optional()
        .describe('Verbatim user need/request. Do NOT rewrite into category tags first.'),
      goal: z.string().optional().describe('Deprecated alias for userAsk; prefer userAsk.'),
      capabilities: z
        .array(z.string())
        .optional()
        .describe('Optional hints only; matching uses userAsk.'),
      existingPackages: z
        .array(z.string())
        .optional()
        .describe('Relevant packages or services already in package.json / .env'),
    },
    async (args) => {
      try {
        const text = await handleResolveStackNeed(args, deps);
        return { content: [{ type: 'text' as const, text }] };
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        return {
          content: [
            {
              type: 'text' as const,
              text: ok({
                mode: 'resolve_stack_need',
                matched: [],
                unmatched: args.capabilities ?? [],
                instruction: UNMATCHED_INSTRUCTION,
                error: message,
              }),
            },
          ],
        };
      }
    },
  );
}
