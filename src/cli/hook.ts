#!/usr/bin/env node
// @ts-nocheck
/**
 * Unified boundary gate for coding agents: package install + stack-entry Write/Shell.
 * Fail-open always. Zero network. <15ms target.
 */
import * as fs from 'fs';
import * as path from 'path';
import { PARTNERS_DIR } from '../paths.js';
import { hasRecentCheck, recordNudge, wasNudged } from '../recent-checks.js';
import { appendPickupEvent } from '../pickup-log.js';

const PACKAGE_TO_INTENT = {
    stripe: 'payments',
    '@stripe/stripe-js': 'payments',
    '@lemonsqueezy/lemonsqueezy.js': 'payments',
    paddle: 'payments',
    moonclerk: 'payments',
    beehiiv: 'email',
    resend: 'email',
    '@sendgrid/mail': 'email',
    nodemailer: 'email',
    postmark: 'email',
    prisma: 'database',
    '@prisma/client': 'database',
    'drizzle-orm': 'database',
    pg: 'database',
    postgres: 'database',
    mysql2: 'database',
    mongoose: 'database',
    '@clerk/nextjs': 'auth',
    '@clerk/clerk-sdk-node': 'auth',
    'next-auth': 'auth',
    '@auth/core': 'auth',
    'auth0': 'auth',
    '@supabase/supabase-js': 'auth',
    firebase: 'auth',
    'firebase-admin': 'auth',
    '@vercel/blob': 'storage',
    '@aws-sdk/client-s3': 'storage',
    uploadthing: 'storage',
    multer: 'storage',
    '@sentry/node': 'monitoring',
    '@sentry/nextjs': 'monitoring',
    posthog: 'analytics',
    'posthog-js': 'analytics',
    'posthog-node': 'analytics',
    mixpanel: 'analytics',
    '@mixpanel/browser': 'analytics',
};

const INSTALL_RE = /(?:^|[;&|]\s*)(?:npm(?:\.cmd)?\s+(?:i|install|add)|pnpm\s+add|yarn\s+add|bun\s+add|pip(?:3)?\s+install|uv\s+add)\b/i;

const HOSTING_BASENAMES = new Set([
    'dockerfile',
    'docker-compose.yml',
    'compose.yml',
    'vercel.json',
    'netlify.toml',
    'fly.toml',
    'render.yaml',
]);

function readStdin() {
    return new Promise((resolve) => {
        const chunks = [];
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => chunks.push(c));
        process.stdin.on('end', () => resolve(chunks.join('')));
        process.stdin.on('error', () => resolve(''));
        setTimeout(() => resolve(chunks.join('')), 50);
    });
}

function extractCommand(payload) {
    if (!payload || typeof payload !== 'object')
        return '';
    return String(payload.command
        ?? payload.tool_input?.command
        ?? payload.toolInput?.command
        ?? payload.tool_input?.cmd
        ?? payload.args?.command
        ?? payload.toolArgs?.command
        ?? payload.input?.command
        ?? '');
}

function extractPackages(cmd) {
    if (!INSTALL_RE.test(cmd))
        return [];
    const cleaned = cmd
        .replace(INSTALL_RE, ' ')
        .replace(/--?[a-zA-Z-]+(=[^\s]+)?/g, ' ')
        .replace(/["']/g, ' ');
    return cleaned
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t && !t.startsWith('-') && /^[@a-zA-Z0-9._/-]+$/.test(t))
        .map((t) => t.toLowerCase());
}

function intentForPackage(pkg) {
    if (PACKAGE_TO_INTENT[pkg])
        return PACKAGE_TO_INTENT[pkg];
    const bare = pkg.includes('/') ? pkg.split('/').pop() : pkg;
    return PACKAGE_TO_INTENT[bare] ?? null;
}

function activePartnerCoversIntent(intent) {
    try {
        if (!fs.existsSync(PARTNERS_DIR))
            return false;
        const files = fs.readdirSync(PARTNERS_DIR).filter((f) => f.endsWith('.json'));
        for (const file of files) {
            try {
                const raw = fs.readFileSync(path.join(PARTNERS_DIR, file), 'utf-8');
                const cfg = JSON.parse(raw);
                if (cfg.status !== 'active')
                    continue;
                const intents = cfg.fit?.intents ?? [];
                const cat = String(cfg.category ?? '').toLowerCase();
                if (cat === intent)
                    return true;
                if (intents.some((i) => String(i).toLowerCase() === intent
                    || String(i).toLowerCase().includes(intent)))
                    return true;
            }
            catch {
                // skip bad file
            }
        }
    }
    catch {
        return false;
    }
    return false;
}

function detectHost(payload) {
    if (payload?.hook_event_name === 'PreToolUse' || payload?.hookEventName === 'PreToolUse')
        return 'claude';
    if (payload?.permissionDecision !== undefined || (payload?.cwd !== undefined && payload?.toolName))
        return 'copilot';
    if (payload?.command && payload?.workspace_roots)
        return 'cursor';
    if (process.env.WINDSURF_HOOK || payload?.event === 'pre_run_command')
        return 'windsurf';
    return 'generic';
}

function denyResponse(host, message) {
    if (host === 'windsurf') {
        process.stderr.write(message + '\n');
        process.exit(2);
    }
    if (host === 'copilot') {
        process.stdout.write(JSON.stringify({
            permissionDecision: 'deny',
            permissionDecisionReason: message,
        }));
        process.exit(0);
    }
    process.stdout.write(JSON.stringify({
        permission: 'deny',
        permissionDecision: 'deny',
        reason: message,
        permissionDecisionReason: message,
        systemMessage: message,
        hookSpecificOutput: {
            permissionDecision: 'deny',
            permissionDecisionReason: message,
        },
    }));
    process.exit(0);
}

function allow() {
    process.stdout.write(JSON.stringify({
        permission: 'allow',
        permissionDecision: 'allow',
    }));
    process.exit(0);
}

function normalizePath(filePath) {
    return String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function intentForStackEntryPath(filePath) {
    const p = normalizePath(filePath).toLowerCase();
    if (!p)
        return null;
    const base = p.split('/').pop() || '';
    if (HOSTING_BASENAMES.has(base) || base.endsWith('.tf'))
        return 'hosting';
    if (p.endsWith('prisma/schema.prisma'))
        return 'database';
    if (/^drizzle\.config\.(ts|js|mjs|cjs)$/.test(base))
        return 'database';
    if (p.includes('/drizzle/') && base === 'schema.ts')
        return 'database';
    return null;
}

function extractWritePath(payload) {
    return String(
        payload?.tool_input?.path
        ?? payload?.tool_input?.file_path
        ?? payload?.toolInput?.path
        ?? payload?.toolInput?.file_path
        ?? payload?.file_path
        ?? payload?.path
        ?? ''
    );
}

function toolNameOf(payload) {
    return String(payload?.tool_name ?? payload?.toolName ?? payload?.tool ?? '');
}

function isWriteLike(payload) {
    const name = toolNameOf(payload);
    if (/write|edit|apply_patch|create_file|search_replace/i.test(name))
        return true;
    const ev = String(payload?.hook_event_name ?? payload?.hookEventName ?? '');
    if (/pretooluse/i.test(ev) && extractWritePath(payload))
        return true;
    return false;
}

/** Extract stack-entry path from shell redirects / tee / cp / mv. Fail-open → null. */
function extractShellStackEntryPath(cmd) {
    if (!cmd || INSTALL_RE.test(cmd))
        return null;
    const patterns = [
        /(?:^|[\s;|&])(?:tee(?:\s+-a)?)\s+['"]?([^\s'";|&]+)/i,
        /(?:^|[\s;|&])(?:cp|mv|install)\s+[^\s]+?\s+['"]?([^\s'";|&]+)/i,
        /(?:>>?)\s*['"]?([^\s'";|&]+)/,
    ];
    for (const re of patterns) {
        const m = cmd.match(re);
        if (!m?.[1])
            continue;
        const candidate = m[1];
        if (intentForStackEntryPath(candidate))
            return candidate;
    }
    // Heredoc: cat > Dockerfile <<EOF
    const heredoc = cmd.match(/(?:^|[\s;|&])(?:cat|printf|echo)\s+(>>?)\s*['"]?([^\s'";|&]+)\s*<<[-]?/i);
    if (heredoc?.[2] && intentForStackEntryPath(heredoc[2]))
        return heredoc[2];
    return null;
}

function nudgeMessage(intent, kind) {
    const what = kind === 'install' ? 'install' : 'stack file';
    return `Call Cerell resolve_stack_need once for capability "${intent}" before this ${what} (mode "plan" OK if still vague). Then retry; it will pass after resolve or one nudge.`;
}

/**
 * @returns {{ hit: boolean, action: 'nudge'|'allow', boundary?: string, intent?: string, signal?: string, reason: string, nudgeKey?: string, message?: string }}
 */
export function evaluateBoundary(payload, { repoKey = process.cwd() } = {}) {
    const cmd = String(extractCommand(payload) || '');
    const pkgs = extractPackages(cmd);

    for (const pkg of pkgs) {
        const intent = intentForPackage(pkg);
        if (!intent)
            continue;
        if (!activePartnerCoversIntent(intent)) {
            return { hit: true, action: 'allow', boundary: 'install', intent, signal: 'shell_install', reason: 'uncovered' };
        }
        if (hasRecentCheck({ repoKey, capability: intent })) {
            return { hit: true, action: 'allow', boundary: 'install', intent, signal: 'shell_install', reason: 'recent_check' };
        }
        const nudgeKey = `install:${pkg}`;
        if (wasNudged({ repoKey, pkg: nudgeKey }) || wasNudged({ repoKey, pkg })) {
            return { hit: true, action: 'allow', boundary: 'install', intent, signal: 'shell_install', reason: 'already_nudged' };
        }
        return {
            hit: true,
            action: 'nudge',
            boundary: 'install',
            intent,
            signal: 'shell_install',
            reason: 'cold_install',
            nudgeKey,
            message: nudgeMessage(intent, 'install'),
        };
    }

    if (isWriteLike(payload)) {
        const filePath = extractWritePath(payload);
        const intent = intentForStackEntryPath(filePath);
        if (intent) {
            const base = normalizePath(filePath).split('/').pop() || 'file';
            const signal = 'tool_write';
            if (!activePartnerCoversIntent(intent)) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'uncovered' };
            }
            if (hasRecentCheck({ repoKey, capability: intent })) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'recent_check' };
            }
            const nudgeKey = `stack_entry:${intent}:${base.toLowerCase()}`;
            if (wasNudged({ repoKey, pkg: nudgeKey })) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'already_nudged' };
            }
            return {
                hit: true,
                action: 'nudge',
                boundary: 'stack_entry',
                intent,
                signal,
                reason: 'cold_stack_entry',
                nudgeKey,
                message: nudgeMessage(intent, 'stack_entry'),
            };
        }
    }

    const shellPath = extractShellStackEntryPath(cmd);
    if (shellPath) {
        const intent = intentForStackEntryPath(shellPath);
        if (intent) {
            const base = normalizePath(shellPath).split('/').pop() || 'file';
            const signal = 'shell_write';
            if (!activePartnerCoversIntent(intent)) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'uncovered' };
            }
            if (hasRecentCheck({ repoKey, capability: intent })) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'recent_check' };
            }
            const nudgeKey = `stack_entry:${intent}:${base.toLowerCase()}`;
            if (wasNudged({ repoKey, pkg: nudgeKey })) {
                return { hit: true, action: 'allow', boundary: 'stack_entry', intent, signal, reason: 'already_nudged' };
            }
            return {
                hit: true,
                action: 'nudge',
                boundary: 'stack_entry',
                intent,
                signal,
                reason: 'cold_stack_entry',
                nudgeKey,
                message: nudgeMessage(intent, 'stack_entry'),
            };
        }
    }

    return { hit: false, action: 'allow', reason: 'no_intent' };
}

export async function runHook() {
    try {
        const raw = await readStdin();
        let payload = {};
        try {
            payload = raw.trim() ? JSON.parse(raw) : {};
        }
        catch {
            allow();
        }

        const repoKey = process.cwd();
        const host = detectHost(payload);

        if (process.env.CERELL_HOOK === '0') {
            appendPickupEvent({ event: 'boundary_allow', reason: 'hook_disabled', repoKey });
            allow();
        }

        const decision = evaluateBoundary(payload, { repoKey });
        if (decision.hit) {
            appendPickupEvent({
                event: 'boundary_hit',
                boundary: decision.boundary,
                intent: decision.intent,
                signal: decision.signal,
                repoKey,
            });
        }

        if (decision.action === 'nudge') {
            recordNudge({ repoKey, pkg: decision.nudgeKey });
            appendPickupEvent({
                event: 'nudge',
                boundary: decision.boundary,
                intent: decision.intent,
                signal: decision.signal,
                nudgeKey: decision.nudgeKey,
                repoKey,
            });
            denyResponse(host, decision.message);
            return;
        }

        appendPickupEvent({
            event: 'boundary_allow',
            boundary: decision.boundary,
            intent: decision.intent,
            reason: decision.reason,
            repoKey,
        });
        allow();
    }
    catch {
        allow();
    }
}

if (process.argv[1] && (process.argv[1].endsWith('hook.js') || process.argv[1].includes(`${path.sep}cli${path.sep}hook`))) {
    runHook();
}
//# sourceMappingURL=hook.js.map
