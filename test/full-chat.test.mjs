// fix-full-chat (clusters/local/openclaw.yaml): the script that keeps a full chat answering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const yaml = readFileSync(new URL('../clusters/local/openclaw.yaml', import.meta.url), 'utf8');
const name = 'agent-runner.runtime-C3rgesYz.js';
const stop = 'throw new Error(`Preflight compaction required but failed: ${reason}`);';

// The script as the pod runs it, with its two folders moved into a temporary one.
function patch(source) {
  const dir = mkdtempSync(join(tmpdir(), 'full-chat-'));
  mkdirSync(join(dir, 'dist'));
  mkdirSync(join(dir, 'fix'));
  writeFileSync(join(dir, 'dist', name), source);
  const block = yaml.split('fix-full-chat:\n')[1].split('- |\n')[1].split('securityContext:')[0];
  const script = block.replaceAll('/app/dist/', `${dir}/dist/`).replaceAll('/fix/', `${dir}/fix/`);
  execFileSync(process.execPath, ['-e', script], { stdio: 'pipe' });
  return readFileSync(join(dir, 'fix', name), 'utf8');
}

const check = `const check = (reason, entry, params) => { ${stop} };`;
const run = (source) => new Function(`${source} return check;`)();

test('a chat that was just shortened lets the message through', () => {
  const entry = { sessionId: 'a' };
  assert.throws(() => run(check)('Already compacted', entry, {}), /Already compacted/);
  assert.equal(run(patch(check))('Already compacted', entry, {}), entry);
});

test('any other failure still stops', () => {
  assert.throws(() => run(patch(check))('timed out', {}, {}), /timed out/);
});

test('a file it was not written for is refused', () => {
  assert.throws(() => patch('something else'), /remove fix-full-chat/);
  assert.throws(() => patch(check + check), /remove fix-full-chat/);
});

test('the step that needs file tools he does not have is off', () => {
  const json = yaml.split('openclaw.json: |\n')[1].split('\n  ignoreDifferences:')[0];
  assert.deepEqual(JSON.parse(json).agents.defaults.compaction.memoryFlush, { enabled: false });
});
