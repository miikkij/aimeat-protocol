/**
 * @file test/unit/settings-change-trail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A saved setting leaves the same record whichever endpoint or tool saved it: one line on
 *   the operator trail with the exact principal, the old value and the new one, and the setting shown
 *   as saved on this node, so the Config page offers its reset. Asked of the classification switch and
 *   of the theme policy, over REST and over MCP, beside the Config page. The usage cases: the value
 *   is saved as before, a switch to the mode it already has writes nothing, and a refused change
 *   writes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/settings-change-trail.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C2).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { classificationRouter } from '../../src/routes/classification.js';
import { themesRouter } from '../../src/routes/themes.js';
import { registerThemeTools } from '../../src/mcp/themes.js';
import { registerClassificationTools } from '../../src/mcp/classification.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import { resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';

const WORDS = ['memory:read', 'memory:write', 'site:theme-write'];
let node: AdminNode;
let provenance: ConfigProvenance;

beforeAll(async () => {
  node = await startAdminNode('settings-trail', (config, storage) => {
    provenance = new ConfigProvenance();
    bindConfigProvenance(config, provenance);
    return [adminConfigRouter(config, storage, provenance, null), classificationRouter(config, storage), themesRouter(config, storage)];
  }, (mcp, config, storage, gaii) => {
    const session = () => ({
      principal: gaii, owner: 'opal', ownerGhii: `opal@${config.nodeId}`, kind: 'agent',
      auth: { sub: gaii, owner: 'opal', roles: ['agent'], scopes: ['operator:admin', ...WORDS] }, scopes: ['operator:admin', ...WORDS],
    }) as never;
    registerThemeTools(mcp, storage, config, () => gaii, ['operator:admin', ...WORDS], session);
    registerClassificationTools(mcp, storage, config, () => gaii, ['operator:admin', ...WORDS], session);
  }, WORDS);
}, 60_000);
afterAll(async () => { await node.stop(); });

beforeEach(async () => {
  for (const path of ['classification.mode', 'themes.personal_choice', 'themes.offered', 'themes.default']) await node.storage.deleteConfigValue(path);
  provenance.initDefaults(CONFIG_FIELDS.map(f => f.dotPath));
  node.config.classificationMode = 'off';
  node.config.themesPersonalChoice = true;
  resetUsageBuffer();
});

/** What the Config page shows of a setting, and what the trail holds. */
async function record(path: string) {
  const view = (await node.call('GET', `/v1/admin/config?q=${path}`, node.opToken)).body.data.schema[path];
  const lines = await node.nodeActs('config.set');
  return {
    source: view.source, canReset: view.canReset, value: view.value,
    lines: lines.map(l => ({ actor: l.actorGaii, change: (JSON.parse(String(l.meta!.changes)) as Array<{ path: string; old: string; new: string }>).find(c => c.path === path) })),
  };
}

describe('the classification switch', () => {
  const expected = (actor: string) => ({
    source: 'database', canReset: true, value: 'owner', lines: [{ actor, change: { path: 'classification.mode', old: 'off', new: 'owner' } }],
  });

  it('leaves the line and the source on the Config page', async () => {
    expect((await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path: 'classification.mode', value: 'owner' }] })).status).toBe(200);
    expect(await record('classification.mode')).toEqual(expected(node.opGhii));
  });

  it('leaves them on PUT /v1/classification/switch', async () => {
    const r = await node.call('PUT', '/v1/classification/switch', node.opToken, { mode: 'owner' });
    expect(r.body.data).toMatchObject({ applied: true, mode: 'owner', from: 'off' });
    expect(await record('classification.mode')).toEqual(expected(node.opGhii));
  });

  it('leaves them on aimeat_classification switch_set, in the name of the agent', async () => {
    const r = await node.tool('aimeat_classification', { action: 'switch_set', mode: 'owner' });
    expect(r.isError, r.text).toBe(false);
    expect(await record('classification.mode')).toEqual(expected(node.agentGaii));
  });

  it('writes nothing for the mode it already has, and nothing for a refused change', async () => {
    expect((await node.call('PUT', '/v1/classification/switch', node.opToken, { mode: 'off' })).body.data.applied).toBe(false);
    expect((await node.call('PUT', '/v1/classification/switch', node.aliceToken, { mode: 'owner' })).status).toBe(403);
    expect(await record('classification.mode')).toEqual({ source: 'default', canReset: false, value: 'off', lines: [] });
  });
});

describe('the theme policy', () => {
  const expected = (actor: string) => ({
    source: 'database', canReset: true, value: false, lines: [{ actor, change: { path: 'themes.personal_choice', old: 'true', new: 'false' } }],
  });

  it('leaves the line and the source on PUT /v1/themes/policy', async () => {
    expect((await node.call('PUT', '/v1/themes/policy', node.opToken, { personalChoice: false })).status).toBe(200);
    expect(await record('themes.personal_choice')).toEqual(expected(node.opGhii));
  });

  it('leaves them on aimeat_theme_policy_set, in the name of the agent', async () => {
    const r = await node.tool('aimeat_theme_policy_set', { personalChoice: false });
    expect(r.isError, r.text).toBe(false);
    expect(await record('themes.personal_choice')).toEqual(expected(node.agentGaii));
  });

  it('writes nothing for a person who does not run the node', async () => {
    expect((await node.call('PUT', '/v1/themes/policy', node.aliceToken, { personalChoice: false })).status).toBe(403);
    expect(await record('themes.personal_choice')).toEqual({ source: 'default', canReset: false, value: true, lines: [] });
  });
});
