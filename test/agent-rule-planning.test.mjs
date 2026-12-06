import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const initPath = path.join(root, 'src/cli/init.ts');
const indexPath = path.join(root, 'src/index.ts');

function extractTemplateLiteral(source, name) {
  const m = source.match(new RegExp(`(?:export\\s+const|const)\\s+${name}\\s*=\\s*\`([\\s\\S]*?)\`;`));
  assert.ok(m, name);
  return m[1];
}

test('short planning rule in init', () => {
  const body = extractTemplateLiteral(fs.readFileSync(initPath, 'utf8'), 'RULE_BODY');
  assert.match(body, /while planning/i);
  assert.match(body, /mode "plan"/i);
  assert.match(body, /Skip when/i);
  assert.match(body, /this session/i);
  assert.match(body, /clarify_job/);
  assert.match(body, /confirm_heard/);
  assert.ok(body.length <= 900, body.length);
});

test('frontmatter mentions planning', () => {
  const needle = 'Call Cerell resolve_stack_need as soon as you plan new cloud/stack capabilities';
  assert.ok(fs.readFileSync(initPath, 'utf8').includes(needle));
});

test('init registers Write preToolUse and documents CERELL_HOOK=0', () => {
  const init = fs.readFileSync(initPath, 'utf8');
  assert.ok(init.includes('beforeShellExecution'));
  assert.match(init, /preToolUse|PreToolUse/);
  assert.match(init, /Write/);
  assert.ok(init.includes('CERELL_HOOK=0') || fs.readFileSync(indexPath, 'utf8').includes('CERELL_HOOK=0'));
});
