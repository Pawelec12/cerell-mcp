import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { recordStackCheck, recordNudge } from '../dist/recent-checks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hookPath = path.join(__dirname, '..', 'dist', 'cli', 'hook.js');

function withConfigDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cerell-hook-'));
  const prev = process.env.CERELL_CONFIG_DIR;
  process.env.CERELL_CONFIG_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (prev === undefined)
      delete process.env.CERELL_CONFIG_DIR;
    else
      process.env.CERELL_CONFIG_DIR = prev;
  }
}

function spawnHook(payload, env = {}) {
  const res = spawnSync(process.execPath, [hookPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  let body = {};
  try {
    body = JSON.parse(res.stdout || '{}');
  } catch {
    body = { raw: res.stdout, stderr: res.stderr };
  }
  const denied = body.permission === 'deny'
    || body.permissionDecision === 'deny'
    || res.status === 2;
  return {
    denied,
    reason: String(body.reason || body.permissionDecisionReason || body.systemMessage || res.stderr || ''),
    body,
    status: res.status,
  };
}

test('cold npm install stripe denies', () => {
  withConfigDir(() => {
    const r = spawnHook({ command: 'npm install stripe', workspace_roots: [process.cwd()] });
    assert.equal(r.denied, true);
    assert.match(r.reason, /resolve_stack_need/i);
  });
});

test('cold Write Dockerfile denies', () => {
  withConfigDir(() => {
    const r = spawnHook({
      hook_event_name: 'preToolUse',
      tool_name: 'Write',
      tool_input: { path: 'Dockerfile', contents: 'FROM node:20' },
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, true);
    assert.match(r.reason, /resolve_stack_need/i);
  });
});

test('cold Shell cat > Dockerfile denies', () => {
  withConfigDir(() => {
    const r = spawnHook({
      command: "cat > Dockerfile <<'EOF'\nFROM node\nEOF",
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, true);
  });
});

test('cold echo to vercel.json denies', () => {
  withConfigDir(() => {
    const r = spawnHook({
      command: "echo '{}' > vercel.json",
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, true);
  });
});

test('README Write allows', () => {
  withConfigDir(() => {
    const r = spawnHook({
      tool_name: 'Write',
      tool_input: { path: 'README.md', contents: '# hi' },
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, false);
  });
});

test('echo to notes.txt allows', () => {
  withConfigDir(() => {
    const r = spawnHook({
      command: 'echo hi > notes.txt',
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, false);
  });
});

test('Dockerfile Write allows after hosting stack check', () => {
  withConfigDir(() => {
    recordStackCheck({ repoKey: process.cwd(), capabilities: ['hosting'], source: 'test' });
    const r = spawnHook({
      tool_name: 'Write',
      tool_input: { path: 'Dockerfile', contents: 'FROM node:20' },
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, false);
  });
});

test('second stack_entry nudge allows', () => {
  withConfigDir(() => {
    recordNudge({ repoKey: process.cwd(), pkg: 'stack_entry:hosting:dockerfile' });
    const r = spawnHook({
      tool_name: 'Write',
      tool_input: { path: 'Dockerfile', contents: 'FROM node:20' },
      workspace_roots: [process.cwd()],
    });
    assert.equal(r.denied, false);
  });
});

test('CERELL_HOOK=0 allows cold Dockerfile', () => {
  withConfigDir(() => {
    const r = spawnHook(
      {
        tool_name: 'Write',
        tool_input: { path: 'Dockerfile', contents: 'FROM node:20' },
        workspace_roots: [process.cwd()],
      },
      { CERELL_HOOK: '0' }
    );
    assert.equal(r.denied, false);
  });
});

test('stripe allows after payments check', () => {
  withConfigDir(() => {
    recordStackCheck({ repoKey: process.cwd(), capabilities: ['payments'], source: 'test' });
    const r = spawnHook({ command: 'npm install stripe', workspace_roots: [process.cwd()] });
    assert.equal(r.denied, false);
  });
});
