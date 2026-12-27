/**
 * @file test/unit/setup-setting-outcomes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the setup routes report and decide for each node setting (services/node/setup-env.ts
 *   setupSettingOutcomes, setupMessage, changedSetupSettings, lockedSetupSettings). QA audit F1-03:
 *   the answer said "Node setup complete" while the node id, node type, port and genesis URL were
 *   dropped or waited for a restart. The save and the restart are driven end to end in
 *   e2e-setup-and-verification.ts tests 10 and 10b.
 * @version-history
 *   v1.1.0 — 2026-12-16 — changedSetupSettings and lockedSetupSettings; the node id outcome no longer
 *     says the account was created on the old id, because the account is now created after the restart.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit F1-03).
 */
import { describe, it, expect } from 'vitest';
import { setupSettingOutcomes, setupMessage, changedSetupSettings, lockedSetupSettings } from '../../src/services/node/setup-env.js';

const running = { nodeId: 'aimeat-local-001-dev', port: 40050, nodeType: 'full' as const, genesisUrl: null };

describe('setup setting outcomes', () => {
  it('a setting equal to the running value, or not sent, is unchanged, and the message says complete', () => {
    const out = setupSettingOutcomes({ nodeId: 'aimeat-local-001-dev', nodeType: 'full' }, running, { written: true });
    expect(out.map(o => o.status)).toEqual(['unchanged', 'unchanged', 'unchanged', 'unchanged']);
    expect(setupMessage(out)).toMatch(/Node setup complete/);
  });

  it('a changed setting written to a new .env waits for a restart, and the message names it', () => {
    const out = setupSettingOutcomes({ nodeId: 'my-node', port: 40100 }, running, { written: true });
    const id = out.find(o => o.setting === 'node_id')!;
    expect(id).toMatchObject({ status: 'written', requested: 'my-node', running: 'aimeat-local-001-dev', restart_required: true });
    expect(id.reason).toBeUndefined();
    expect(out.find(o => o.setting === 'port')!.status).toBe('written');
    const msg = setupMessage(out);
    expect(msg).not.toMatch(/setup complete/i);
    expect(msg).toMatch(/restart the node: node id, port/);
  });

  it('a changed setting that was not written says so, with the reason, and the message does not say complete', () => {
    const reason = 'A .env configuration file already exists, and setup does not overwrite it.';
    const out = setupSettingOutcomes({ genesisUrl: 'https://genesis.example', nodeType: 'personal' }, running, { written: false, reason });
    expect(out.find(o => o.setting === 'genesis_url')).toMatchObject({ status: 'not_written', running: null, restart_required: false, reason });
    expect(out.find(o => o.setting === 'node_type')).toMatchObject({ status: 'not_written', requested: 'personal', running: 'full' });
    const msg = setupMessage(out);
    expect(msg).not.toMatch(/setup complete/i);
    expect(msg).toContain('NOT saved');
    expect(msg).toContain(reason);
  });
});

describe('changed setup settings', () => {
  it('names only the settings that were sent and differ from the running ones', () => {
    expect(changedSetupSettings({ nodeId: 'aimeat-local-001-dev', port: 40050 }, running)).toEqual([]);
    expect(changedSetupSettings({}, running)).toEqual([]);
    expect(changedSetupSettings({ nodeId: 'my-node', nodeType: 'full', genesisUrl: 'https://genesis.example' }, running))
      .toEqual(['node_id', 'genesis_url']);
  });
});

describe('locked setup settings', () => {
  const noEnvFile = { loaded: null };

  it('a node that read no .env and has nothing in its environment may change every setting', () => {
    expect(lockedSetupSettings({}, noEnvFile, true)).toEqual({});
  });

  it('a setting its environment, a start option or a configuration file sets is locked, and the reason names the variable', () => {
    const locked = lockedSetupSettings({ AIMEAT_NODE_ID: 'from-env', AIMEAT_PORT: '40291' }, noEnvFile, true);
    expect(Object.keys(locked).sort()).toEqual(['node_id', 'port']);
    expect(locked.node_id).toContain('AIMEAT_NODE_ID');
  });

  it('a node that read a .env keeps every setting, because the setup does not change that file', () => {
    const locked = lockedSetupSettings({}, { loaded: '/srv/aimeat/.env' }, true);
    expect(Object.keys(locked).sort()).toEqual(['genesis_url', 'node_id', 'node_type', 'port']);
    expect(locked.node_id).toMatch(/\.env/);
    // The reason is shown to a caller who is not signed in: it does not give the file's path.
    expect(locked.node_id).not.toContain('/srv/aimeat');
  });

  it('a node that cannot restart itself, or was not started by aimeat start, keeps every setting', () => {
    expect(Object.keys(lockedSetupSettings({}, noEnvFile, false))).toHaveLength(4);
    expect(Object.keys(lockedSetupSettings({}, null, true))).toHaveLength(4);
  });
});
