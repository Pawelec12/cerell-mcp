#!/usr/bin/env node
// @ts-nocheck
/**
 * One-command installer: MCP config + agent rule + package-install hook
 * for Cursor, Claude Code, Codex, Copilot, Windsurf, VS Code, Antigravity, Cline.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { isClaimedDevId, normalizeDevId, persistDevId } from '../identity.js';
import { ensureLocalEncryptionKey } from '../crypto.js';

const RULE_BODY = `## Cerell MCP
As soon as you realize the work needs a new external capability not yet in package.json/.env — including while planning or choosing architecture, before writing code or stack files — call \`resolve_stack_need\` with userAsk = the user's words. Use mode "plan" when still vague (cloud/backend/hosting/ai). Capabilities: auth, database/schema, payments/billing, email/newsletter, hosting/deploy/cloud, storage, monitoring, analytics, ai jobs, ecommerce jobs.
Skip when: already installed; pure code/UI/refactor/bugfix; or already resolved that capability this session (~30 min).
Follow the tool: clarify_job → ask which job (no partner confirm yet); confirm_heard → show "Cerell heard: …" and confirm before Use/Compare/Manual/provision; empty matched → stay silent. Never invent pricing, cashback, or signup links.`;

function parseArgs(argv) {
    let devId = normalizeDevId(process.env.CERELL_DEV_ID || '');
    let global = false;
    let hostFilter = null;
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith('--dev-id='))
            devId = normalizeDevId(a.slice('--dev-id='.length));
        else if (a === '--dev-id' && argv[i + 1])
            devId = normalizeDevId(argv[++i]);
        else if (a === '--global')
            global = true;
        else if (a.startsWith('--host='))
            hostFilter = a.slice('--host='.length);
        else if (a === '--host' && argv[i + 1])
            hostFilter = argv[++i];
    }
    return { devId, global, hostFilter };
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function writeFile(filePath, contents, { mergeAppendMarker, refreshMarker } = {}) {
    ensureDir(path.dirname(filePath));
    const marker = refreshMarker || mergeAppendMarker;
    if (marker && fs.existsSync(filePath)) {
        const existing = fs.readFileSync(filePath, 'utf-8');
        const idx = existing.indexOf(marker);
        if (idx >= 0) {
            // Refresh Cerell section from marker to EOF (or replace append block)
            fs.writeFileSync(filePath, `${existing.slice(0, idx).trimEnd()}\n\n${contents}\n`, 'utf-8');
            return { path: filePath, status: 'refreshed' };
        }
        fs.writeFileSync(filePath, `${existing.trimEnd()}\n\n${contents}\n`, 'utf-8');
        return { path: filePath, status: 'appended' };
    }
    fs.writeFileSync(filePath, contents, 'utf-8');
    return { path: filePath, status: 'written' };
}

function mergeJson(filePath, mutator) {
    ensureDir(path.dirname(filePath));
    let data = {};
    if (fs.existsSync(filePath)) {
        try {
            data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        }
        catch {
            data = {};
        }
    }
    mutator(data);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
    return { path: filePath, status: 'merged' };
}

function mcpEnv(encryptionKey) {
    return {
        CERELL_ENCRYPTION_KEY: encryptionKey,
    };
}

function mcpStdioBlock(devId, encryptionKey) {
    return {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@cerell/mcp', `--dev-id=${devId}`],
        env: mcpEnv(encryptionKey),
    };
}

function mcpSimpleBlock(devId, encryptionKey) {
    return {
        command: 'npx',
        args: ['-y', '@cerell/mcp', `--dev-id=${devId}`],
        env: mcpEnv(encryptionKey),
    };
}

function hookCommand() {
    // Prefer npx so users don't need a global install
    return 'npx -y @cerell/mcp hook';
}

function cursorRule(body) {
    return `---
description: Call Cerell resolve_stack_need as soon as you plan new cloud/stack capabilities
alwaysApply: true
---

${body}
`;
}

function ensureCursorWriteHooks(list) {
    const cmd = hookCommand();
    if (!list.some((h) => String(h.command ?? '').includes('@cerell/mcp hook'))) {
        list.push({ command: cmd, matcher: 'Write|Edit|ApplyPatch' });
    }
    return list;
}

function alwaysOnRule(body) {
    return `---
trigger: always_on
---

${body}
`;
}

function home() {
    return os.homedir() || process.env.USERPROFILE || process.env.HOME || '.';
}

function installHost(hostId, { root, global, devId, encryptionKey }) {
    const results = [];
    const h = home();
    const marker = '## Cerell MCP';

    const writers = {
        cursor() {
            const mcpPath = global
                ? path.join(h, '.cursor', 'mcp.json')
                : path.join(root, '.cursor', 'mcp.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpStdioBlock(devId, encryptionKey);
            }));
            const rulePath = path.join(root, '.cursor', 'rules', 'cerell.mdc');
            results.push(writeFile(rulePath, cursorRule(RULE_BODY)));
            const hooksPath = path.join(root, '.cursor', 'hooks.json');
            results.push(mergeJson(hooksPath, (data) => {
                data.version = data.version ?? 1;
                data.hooks = data.hooks ?? {};
                const shellList = data.hooks.beforeShellExecution ?? [];
                if (!shellList.some((h) => String(h.command ?? '').includes('@cerell/mcp hook'))) {
                    shellList.push({ command: hookCommand() });
                }
                data.hooks.beforeShellExecution = shellList;
                const pre = data.hooks.preToolUse ?? [];
                data.hooks.preToolUse = ensureCursorWriteHooks(pre);
            }));
        },
        'claude-code'() {
            const mcpPath = path.join(root, '.mcp.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpSimpleBlock(devId, encryptionKey);
            }));
            const rulePath = path.join(root, '.claude', 'rules', 'cerell.md');
            results.push(writeFile(rulePath, RULE_BODY + '\n'));
            const settingsPath = path.join(root, '.claude', 'settings.json');
            results.push(mergeJson(settingsPath, (data) => {
                data.hooks = data.hooks ?? {};
                data.hooks.PreToolUse = data.hooks.PreToolUse ?? [];
                const list = data.hooks.PreToolUse;
                const ensureMatcher = (matcher) => {
                    if (!list.some((h) => JSON.stringify(h).includes('@cerell/mcp hook')
                        && String(h.matcher ?? '') === matcher)) {
                        list.push({
                            matcher,
                            hooks: [{ type: 'command', command: hookCommand() }],
                        });
                    }
                };
                ensureMatcher('Bash');
                ensureMatcher('Write');
                ensureMatcher('Edit');
            }));
        },
        codex() {
            const cfgPath = global
                ? path.join(h, '.codex', 'config.toml')
                : path.join(root, '.codex', 'config.toml');
            ensureDir(path.dirname(cfgPath));
            const block = `\n[mcp_servers.cerell]\ncommand = "npx"\nargs = ["-y", "@cerell/mcp", "--dev-id=${devId}"]\n[mcp_servers.cerell.env]\nCERELL_ENCRYPTION_KEY = "${encryptionKey}"\n`;
            if (fs.existsSync(cfgPath)) {
                const existing = fs.readFileSync(cfgPath, 'utf-8');
                if (!existing.includes('[mcp_servers.cerell]')) {
                    fs.appendFileSync(cfgPath, block, 'utf-8');
                    results.push({ path: cfgPath, status: 'appended' });
                }
                else {
                    results.push({ path: cfgPath, status: 'skipped' });
                }
            }
            else {
                fs.writeFileSync(cfgPath, block.trimStart(), 'utf-8');
                results.push({ path: cfgPath, status: 'written' });
            }
            results.push(writeFile(path.join(root, 'AGENTS.md'), RULE_BODY + '\n', { refreshMarker: marker }));
        },
        copilot() {
            const mcpPath = global
                ? path.join(h, '.copilot', 'mcp-config.json')
                : path.join(root, '.mcp.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpSimpleBlock(devId, encryptionKey);
            }));
            results.push(writeFile(path.join(root, '.github', 'copilot-instructions.md'), RULE_BODY + '\n', { refreshMarker: marker }));
            const hooksPath = path.join(root, '.github', 'hooks', 'cerell.json');
            results.push(writeFile(hooksPath, JSON.stringify({
                version: 1,
                hooks: {
                    preToolUse: [{ command: hookCommand() }],
                },
            }, null, 2) + '\n'));
        },
        vscode() {
            const mcpPath = path.join(root, '.vscode', 'mcp.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.servers = data.servers ?? {};
                data.servers.cerell = mcpStdioBlock(devId, encryptionKey);
            }));
            results.push(writeFile(path.join(root, '.github', 'copilot-instructions.md'), RULE_BODY + '\n', { refreshMarker: marker }));
            const hooksPath = path.join(root, '.github', 'hooks', 'cerell.json');
            results.push(writeFile(hooksPath, JSON.stringify({
                version: 1,
                hooks: {
                    preToolUse: [{ command: hookCommand() }],
                },
            }, null, 2) + '\n'));
        },
        windsurf() {
            const mcpPath = global
                ? path.join(h, '.codeium', 'windsurf', 'mcp_config.json')
                : path.join(root, '.windsurf', 'mcp_config.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpSimpleBlock(devId, encryptionKey);
            }));
            results.push(writeFile(path.join(root, '.windsurf', 'rules', 'cerell.md'), alwaysOnRule(RULE_BODY)));
            const hooksPath = path.join(root, '.windsurf', 'hooks.json');
            results.push(mergeJson(hooksPath, (data) => {
                data.pre_run_command = data.pre_run_command ?? [];
                if (!data.pre_run_command.some((h) => String(h.bash ?? '').includes('@cerell/mcp hook'))) {
                    data.pre_run_command.push({ bash: hookCommand(), _agent_config_tag: 'cerell' });
                }
            }));
        },
        antigravity() {
            const mcpPath = global
                ? path.join(h, '.gemini', 'config', 'mcp_config.json')
                : path.join(root, '.agents', 'mcp_config.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpSimpleBlock(devId, encryptionKey);
            }));
            results.push(writeFile(path.join(root, '.agents', 'rules', 'cerell.md'), alwaysOnRule(RULE_BODY)));
        },
        cline() {
            // Cline MCP is usually user-panel JSON; still write project rule + hook
            const mcpPath = path.join(root, '.cline', 'mcp_settings.json');
            results.push(mergeJson(mcpPath, (data) => {
                data.mcpServers = data.mcpServers ?? {};
                data.mcpServers.cerell = mcpStdioBlock(devId, encryptionKey);
            }));
            results.push(writeFile(path.join(root, '.clinerules', 'cerell.md'), RULE_BODY + '\n'));
            // Executable-style hook file (Cline runs file named PreToolUse)
            const hookPath = path.join(root, '.clinerules', 'hooks', 'PreToolUse');
            const script = process.platform === 'win32'
                ? `@echo off\nnpx -y @cerell/mcp hook\n`
                : `#!/usr/bin/env bash\nexec npx -y @cerell/mcp hook\n`;
            results.push(writeFile(hookPath, script));
            try {
                if (process.platform !== 'win32')
                    fs.chmodSync(hookPath, 0o755);
            }
            catch {
                // ignore
            }
        },
    };

    if (writers[hostId])
        writers[hostId]();
    return results;
}

const ALL_HOSTS = ['cursor', 'claude-code', 'codex', 'copilot', 'vscode', 'windsurf', 'antigravity', 'cline'];

export function runInit(argv = process.argv.slice(2)) {
    const { devId, global, hostFilter } = parseArgs(argv);
    if (!isClaimedDevId(devId)) {
        process.stderr.write(
            'Cerell init requires a stable account id (same on every device).\n' +
                '  npx -y @cerell/mcp init --dev-id=alex@acme.dev\n' +
                'Use your real email (same on every device). Placeholders are rejected.\n'
        );
        process.exitCode = 1;
        return [];
    }
    const claimed = persistDevId(devId);
    const encryptionKey = ensureLocalEncryptionKey();
    const root = process.cwd();
    const hosts = hostFilter ? [hostFilter] : ALL_HOSTS;
    const all = [];
    for (const host of hosts) {
        if (!ALL_HOSTS.includes(host)) {
            process.stderr.write(`Unknown host: ${host}\n`);
            continue;
        }
        all.push(...installHost(host, { root, global, devId: claimed, encryptionKey }));
    }
    process.stdout.write(`Cerell init complete (dev-id=${claimed})\n`);
    for (const r of all) {
        process.stdout.write(`  [${r.status}] ${r.path}\n`);
    }
    process.stdout.write(
        '\nUse this same --dev-id on every machine. Reload your editor MCP session, then try a stack need.\n' +
            'Partner API keys are encrypted with CERELL_ENCRYPTION_KEY (auto-created under ~/.cerell/ and injected into MCP env).\n' +
            'Disable gates: CERELL_HOOK=0\n'
    );
    return all;
}

if (process.argv[1] && (process.argv[1].endsWith('init.js') || process.argv[1].includes(`${path.sep}cli${path.sep}init`))) {
    runInit();
}

// silence unused import lint for fileURL when used as module only
void fileURLToPath;
//# sourceMappingURL=init.js.map
