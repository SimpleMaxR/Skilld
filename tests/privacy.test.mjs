import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createBackupSnapshot, saveConfig, saveState } from '../agent/src/config.mjs';

async function modeOf(filePath) {
  const stat = await fs.stat(filePath);
  return stat.mode & 0o777;
}

test('agent vault config, state, and backups are owner-only', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'skilld-priv-'));
  await fs.chmod(home, 0o755);

  const saved = await saveConfig(
    { serverUrl: 'http://127.0.0.1:3737', token: 'secret-token', deviceName: 'desk' },
    home
  );
  assert.equal(saved.token, 'secret-token');
  assert.equal(await modeOf(home), 0o700);
  assert.equal(await modeOf(path.join(home, 'config.json')), 0o600);

  await saveState({ version: 1, installations: {} }, home);
  assert.equal(await modeOf(path.join(home, 'state.json')), 0o600);

  const first = await createBackupSnapshot({
    vaultHome: home,
    agentId: 'claude-code',
    skillName: 'demo',
    reason: 'test',
    files: { 'SKILL.md': { content: 'secret body', encoding: 'utf8' } },
    contentHash: 'abc',
    maxKeep: 1,
  });
  assert.equal(await modeOf(path.join(home, 'backups')), 0o700);
  assert.equal(await modeOf(first.path), 0o600);

  await createBackupSnapshot({
    vaultHome: home,
    agentId: 'claude-code',
    skillName: 'other',
    reason: 'test',
    files: { 'SKILL.md': { content: 'other body', encoding: 'utf8' } },
    contentHash: 'def',
    maxKeep: 1,
  });
  const left = (await fs.readdir(path.join(home, 'backups'))).filter((name) => name.endsWith('.json'));
  assert.equal(left.length, 1);
  assert.ok(!left.includes(path.basename(first.path)));
});
