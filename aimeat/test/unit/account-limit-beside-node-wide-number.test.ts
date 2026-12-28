/**
 * @file test/unit/account-limit-beside-node-wide-number.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator gives one account its own number of extensions or cortexes. When that number
 *   reaches the number the whole node takes, and the node-wide number is the automatic one, the answer of
 *   the route and of the MCP tool warns, and so does the dialog. The number is stored either way. A smaller
 *   number, and a node-wide number the operator set by hand, give no warning.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/account-limit-beside-node-wide-number.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminAccountLimitsRouter } from '../../src/routes/admin/account-limits.js';
import { registerAccountLimitTools } from '../../src/mcp/account-limits.js';
import { extensionInstallRefusal, AUTOMATIC } from '../../src/services/quota/install-quotas.js';
import { createT, LOCALES } from '../../src/i18n.js';
import type { CallerContext } from '../../src/services/caller-context.js';
// @ts-expect-error a browser module without types
import { limitsThatTakeAll } from '../../public/views/admin/owners-tab.limits.model.js';

type Warning = { code: string; limit: string; node_wide: number; message: string };

let node: AdminNode;
const PATH = '/v1/admin/owners/alice/limits';
const put = async (limits: Record<string, number | null>) => {
  const res = await node.call('PUT', PATH, node.opToken, { limits });
  expect(res.status, res.text.slice(0, 300)).toBe(200);
  return res.body.data as { limits: Record<string, { own: number | null; node_wide?: number }>; warnings: Warning[] };
};

beforeAll(async () => {
  node = await startAdminNode('account-limit', (config, storage) => [adminAccountLimitsRouter(config, storage)],
    (mcp, config, storage, gaii) => registerAccountLimitTools(mcp, storage, config, () => ({ principal: gaii, operator: async () => true }) as unknown as CallerContext));
});
afterAll(async () => { await node.stop(); });
beforeEach(async () => {
  // Three accounts of 100 each: the extensions stay at their smallest node-wide number, 500, and the cortexes grow to 300.
  Object.assign(node.config, { extensionMaxInstalled: AUTOMATIC, cortexMaxInstalled: AUTOMATIC, maxExtensionsPerOwner: 100, maxCortexPerOwner: AUTOMATIC });
  await put({ extensions: null, cortexes: null, agents: null });
});

describe('the route and the MCP tool', () => {
  it('warn when the account can use up the automatic number of extensions, and store the number', async () => {
    const answer = await put({ extensions: 500 });
    expect(answer.warnings).toMatchObject([{ code: 'USES_UP_NODE_WIDE_LIMIT', limit: 'extensions', node_wide: 500 }]);
    expect(answer.warnings[0].message).toContain('500');
    expect(answer.warnings[0].message).toContain('extensions.max_installed');
    expect(answer.warnings[0].message).not.toMatch(/[{}]/);
    expect(answer.limits.extensions).toMatchObject({ own: 500, node_wide: 500 });
  });

  it('warn for the cortexes at the number that has grown with the accounts', async () => {
    expect((await put({ cortexes: 299 })).warnings).toEqual([]);
    expect((await put({ cortexes: 300 })).warnings).toMatchObject([{ limit: 'cortexes', node_wide: 300 }]);
  });

  it('warn of both in one answer, and again when the limits are read', async () => {
    expect((await put({ extensions: 900, cortexes: 900 })).warnings.map(w => w.limit)).toEqual(['extensions', 'cortexes']);
    const read = await node.call('GET', PATH, node.opToken);
    expect((read.body.data.warnings as Warning[]).map(w => w.limit)).toEqual(['extensions', 'cortexes']);
  });

  it('the MCP tool answers the same warning', async () => {
    const set = await node.tool('aimeat_admin_account_limits_set', { name: 'alice', limits: { extensions: 600 } });
    expect(set.isError).toBe(false);
    expect(JSON.parse(set.text).warnings).toMatchObject([{ code: 'USES_UP_NODE_WIDE_LIMIT', limit: 'extensions', node_wide: 500 }]);
    const read = await node.tool('aimeat_admin_account_limits', { name: 'alice' });
    expect(JSON.parse(read.text).warnings).toHaveLength(1);
  });

  it('the number the warning names is the one an install is refused at', async () => {
    const answer = await put({ extensions: 500 });
    const all = Array.from({ length: answer.warnings[0].node_wide }, (_, i) => ({ name: `e${i}`, installedBy: 'alice' }));
    const full = Object.assign(Object.create(node.storage) as typeof node.storage, { listExtensions: async () => all as never });
    expect(await extensionInstallRefusal({ storage: full, config: node.config }, 'bob', false)).toMatchObject({ code: 'LIMIT_EXCEEDED' });
    all.pop();
    expect(await extensionInstallRefusal({ storage: full, config: node.config }, 'bob', false)).toBeNull();
  });
});

describe('use kept: no warning', () => {
  it('under the node-wide number, for another limit, and for an account without a number of its own', async () => {
    expect((await put({ extensions: 499, agents: 1000 })).warnings).toEqual([]);
    expect((await put({ extensions: null, agents: null })).warnings).toEqual([]);
  });

  it('beside a node-wide number the operator set by hand', async () => {
    Object.assign(node.config, { extensionMaxInstalled: 50, cortexMaxInstalled: 50 });
    const answer = await put({ extensions: 500, cortexes: 500 });
    expect(answer.warnings).toEqual([]);
    expect(answer.limits.extensions).not.toHaveProperty('node_wide');
    expect(answer.limits.cortexes).not.toHaveProperty('node_wide');
  });
});

describe('the dialog', () => {
  const limits = {
    extensions: { own: null, min: 0, max: 100000, node_wide: 500 }, cortexes: { own: 300, min: 0, max: 100000, node_wide: 300 },
    agents: { own: 900, min: 0, max: 1000 },
  };

  it('warns of the number that is typed, or else of the one the account has', () => {
    expect(limitsThatTakeAll(limits, {})).toEqual([{ name: 'cortexes', total: 300 }]);
    expect(limitsThatTakeAll(limits, { extensions: ' 500 ', cortexes: '299' })).toEqual([{ name: 'extensions', total: 500 }]);
  });

  it('does not warn of an emptied field, of a text that is no number, or of a limit with no node-wide number', () => {
    expect(limitsThatTakeAll(limits, { extensions: 'many', cortexes: '', agents: '1000' })).toEqual([]);
  });

  it('has its sentence in every language, with the number and the setting', () => {
    for (const locale of LOCALES) {
      for (const [name, setting] of [['extensions', 'extensions.max_installed'], ['cortexes', 'cortex.max_installed']]) {
        const words = createT(locale)(`accountLimits.takesAll.${name}`);
        expect(words, `${locale} ${name}`).toContain('{total}');
        expect(words, `${locale} ${name}`).toContain(setting);
      }
    }
  });
});
