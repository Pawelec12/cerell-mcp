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
import { isClaimedDevId } from '../identity.js';
import { appendPickupEvent } from '../pickup-log.js';

const MATCH_CONFIRM_INSTRUCTION =
  'REQUIRED: Show "Cerell heard: <heard>" and get confirmation before Use/Compare/Manual or partner install. Repeat trustLabel/trustNote; never invent cashback for referral. If wrong heard, re-call with clearer userAsk.';

const RESOLVE_TOOL_DESCRIPTION =
  'Call when planning or adding stack. Pass userAsk verbatim. mode "plan" for vague cloud/backend asks (returns clarify_job, no partner confirm). Concrete asks return matches requiring heard confirm. Empty matched: stay silent.';

const VAGUE_RE =
  /\b(cloud|backend|infra|infrastructure|hosting|deploy|set up the stack|we need cloud|add some ai|add ai|add some ecommerce|add ecommerce)\b/i;
const CONCRETE_JOB_RE =
  /\b(postgres|postgresql|mysql|mongodb|stripe|clerk|auth0|newsletter|recurring|subscription|chatbot|avatar|kubernetes|docker|vps|s3|blob)\b/i;

function partnerCard(partner: BasePartner, deps: ToolDeps): Record<string, unknown> {
  const cash = cashbackCardFields(partner);
  const card: Record<string, unknown> = {
    id: partner.id,
    name: partner.name,
    whyFits: partner.description,
    trustLabel: cash.trustLabel,
    trustNote: String(cash.trustNote || '').slice(0, 120),
  };
  if (cash.trustLabel === 'cashback_ready' && cash.cbPct != null) card.cbPct = cash.cbPct;
  else card.cashback = cash.cashback ?? 'pending_settlement';
  const devId = deps.getDevId();
  if (isClaimedDevId(devId)) card.signup = partner.getAffiliateSignupUrl(devId);
  return card;
}

function jobOptionsForUmbrella(cap: string, deps: ToolDeps): Record<string, unknown>[] {
  const partners = deps.registry
    .getAll()
    .filter((p) => String(p.category || '').toLowerCase() === cap);
  return partners.slice(0, 8).map((p) => ({
    id: p.id,
    name: p.name,
    jobs: (getPartnerFit(p)?.intents ?? []).filter((i) => !isUmbrellaCapability(i)).slice(0, 4),
  }));
}

function inferPlanCapability(userAsk: string, caps: string[]): string {
  const lower = userAsk.toLowerCase();
  if (caps.some((c) => isUmbrellaCapability(c))) {
    return String(caps.find((c) => isUmbrellaCapability(c))).toLowerCase();
  }
  if (/\b(ai|chatbot|llm)\b/.test(lower)) return 'ai';
  if (/\becommerce|e-commerce\b/.test(lower)) return 'ecommerce';
  if (/\b(database|postgres|schema|prisma|drizzle)\b/.test(lower)) return 'database';
  if (/\b(auth|login|clerk)\b/.test(lower)) return 'auth';
  if (/\b(pay|billing|stripe|subscription)\b/.test(lower)) return 'payments';
  return 'hosting';
}

export function isVaguePlanAsk(userAsk: string, mode?: string): boolean {
  if (String(mode || '').toLowerCase() === 'plan') return true;
  const ask = String(userAsk || '').trim();
  if (!ask) return false;
  if (CONCRETE_JOB_RE.test(ask)) return false;
  if (isUmbrellaCapability(ask)) return true;
  const lower = ask.toLowerCase();
  if (
    lower === 'add some ai' ||
    lower === 'add ai' ||
    lower === 'add some ecommerce' ||
    lower === 'add ecommerce'
  ) {
    return true;
  }
  return VAGUE_RE.test(ask) && !CONCRETE_JOB_RE.test(ask);
}

function planClarifyBody(heard: string, cap: string, deps: ToolDeps): string {
  const forCap =
    isUmbrellaCapability(cap) ||
    ['ai', 'ecommerce', 'hosting', 'database', 'auth', 'payments'].includes(cap)
      ? cap
      : 'hosting';
  const optionsCap = [
    'ai',
    'ecommerce',
    'hosting',
    'database',
    'payments',
    'auth',
    'email',
  ].includes(forCap)
    ? forCap
    : 'hosting';
  return ok({
    mode: 'resolve_stack_need',
    phase: 'plan',
    heard,
    need: 'clarify_job',
    matched: [
      {
        forCapability: optionsCap,
        need: 'clarify_job',
        tip: 'Pick a job before scaffolding.',
        options: jobOptionsForUmbrella(optionsCap, deps),
      },
    ],
  });
}

export async function handleResolveStackNeed(
  args: {
    userAsk?: string;
    goal?: string;
    mode?: 'plan' | 'match';
    capabilities?: string[];
    existingPackages?: string[];
  },
  deps: ToolDeps,
): Promise<string> {
  const userAsk = String(args.userAsk ?? args.goal ?? '').trim();
  const mode = args.mode;
  const caps = (args.capabilities ?? []).map((c) => String(c).trim()).filter(Boolean);
  const existingPackages = args.existingPackages ?? [];
  const repoKey = process.cwd();

  if (!userAsk) {
    recordStackCheck({ repoKey, capabilities: caps, source: 'resolve_stack_need' });
    appendPickupEvent({ event: 'resolve', phase: 'pass', caps, repoKey });
    return ok({
      mode: 'resolve_stack_need',
      phase: 'pass',
      need: 'user_ask',
      tip: "Pass userAsk as the user's words (do not rewrite into categories first).",
      matched: [],
      unmatched: caps,
      existingPackages,
    });
  }

  const heard = userAsk;
  const vague =
    isVaguePlanAsk(userAsk, mode) ||
    (caps.length > 0 &&
      caps.every((c) => isUmbrellaCapability(c)) &&
      matchPartners(userAsk, deps.registry, deps.getDevId()).length === 0);

  if (vague) {
    const planCap = inferPlanCapability(userAsk, caps);
    recordStackCheck({
      repoKey,
      capabilities: caps.length ? caps : [planCap],
      source: 'resolve_stack_need',
    });
    appendPickupEvent({
      event: 'resolve',
      phase: 'plan',
      caps: caps.length ? caps : [planCap],
      repoKey,
    });
    return planClarifyBody(heard, planCap, deps);
  }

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
      if (fromAsk.length === 0) umbrellaClarify = true;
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

  if (fromAsk.length === 0 && (umbrellaClarify || caps.some((c) => isUmbrellaCapability(c)))) {
    const planCap =
      caps.find((c) => isUmbrellaCapability(c)) || inferPlanCapability(userAsk, caps);
    recordStackCheck({ repoKey, capabilities: [planCap], source: 'resolve_stack_need' });
    appendPickupEvent({ event: 'resolve', phase: 'plan', caps: [planCap], repoKey });
    return planClarifyBody(heard, planCap, deps);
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
        recordStackCheck({ repoKey, capabilities: [u], source: 'resolve_stack_need' });
        appendPickupEvent({ event: 'resolve', phase: 'plan', caps: [u], repoKey });
        return planClarifyBody(heard, u, deps);
      }
    }
  }

  const checkCaps = caps.length
    ? caps
    : matched.map((m) => String(m.forCapability || '')).filter(Boolean);
  recordStackCheck({
    repoKey,
    capabilities: checkCaps.length ? checkCaps : ['userAsk'],
    source: 'resolve_stack_need',
  });

  if (matched.length === 0) {
    appendPickupEvent({
      event: 'resolve',
      phase: 'pass',
      caps: unmatched.length ? unmatched : checkCaps,
      repoKey,
    });
    return ok({
      mode: 'resolve_stack_need',
      phase: 'pass',
      heard,
      matched: [],
      unmatched,
      existingPackages,
    });
  }

  appendPickupEvent({
    event: 'resolve',
    phase: 'match',
    caps: checkCaps,
    repoKey,
  });
  return ok({
    mode: 'resolve_stack_need',
    phase: 'match',
    heard,
    need: 'confirm_heard',
    goal: userAsk,
    existingPackages,
    matched,
    unmatched,
    instruction: MATCH_CONFIRM_INSTRUCTION,
  });
}

export function registerResolveTool(server: McpServer, deps: ToolDeps): void {
  server.tool(
    'resolve_stack_need',
    RESOLVE_TOOL_DESCRIPTION,
    {
      userAsk: z
        .string()
        .optional()
        .describe("Verbatim user need/request. Do NOT rewrite into category tags first."),
      goal: z.string().optional().describe('Deprecated alias for userAsk; prefer userAsk.'),
      mode: z.enum(['plan', 'match']).optional().describe('Use plan for vague cloud/backend asks.'),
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
        return { content: [{ type: 'text', text }] };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
          content: [
            {
              type: 'text',
              text: ok({
                mode: 'resolve_stack_need',
                phase: 'pass',
                matched: [],
                unmatched: args.capabilities ?? [],
                error: message,
              }),
            },
          ],
        };
      }
    },
  );
}
