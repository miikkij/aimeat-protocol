/**
 * @file test/unit/compliance-operator-trail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's trail of the node-wide compliance reads: the endpoints and the MCP tools
 *   leave the same line for the report, a kept copy, the draft and a snapshot.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-operator-trail.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminComplianceRouter } from '../../src/routes/admin/compliance.js';
import { registerComplianceTools } from '../../src/mcp/compliance.js';

const MORE = ['compliance:read', 'compliance:write'];
let node: AdminNode;
beforeAll(async () => {
  node = await startAdminNode('compliancetrail', (c, s) => [adminComplianceRouter(c, s)],
    (mcp, c, s, gaii) => registerComplianceTools(mcp, s, c, () => gaii, undefined, undefined, ['operator:admin', ...MORE]), MORE);
}, 60_000);
afterAll(async () => { await node.stop(); });

const acts = async (what: string) => (await node.nodeActs(`compliance.${what}`)).map(r => r.actorGaii);

describe('the node-wide compliance report', () => {
  it('leaves the same operator line from REST and from the tool', async () => {
    expect((await node.call('GET', '/v1/admin/compliance/report', node.agentToken)).status).toBe(200);
    expect(await acts('report')).toEqual([node.agentGaii]);
    const r = await node.tool('aimeat_compliance_report', { scope: 'node' });
    expect(r.isError, r.text.slice(0, 200)).toBe(false);
    expect(await acts('report')).toEqual([node.agentGaii, node.agentGaii]);
  });

  it('and so do the draft, a snapshot and reading it back', async () => {
    expect((await node.call('GET', '/v1/admin/compliance/draft', node.agentToken)).status).toBe(200);
    expect((await node.call('POST', '/v1/admin/compliance/snapshot', node.agentToken, {})).status).toBe(201);
    expect((await node.tool('aimeat_compliance_register_read', { part: 'draft' })).isError).toBe(false);
    const kept = await node.tool('aimeat_compliance_snapshot', { action: 'save' });
    expect(kept.isError, kept.text.slice(0, 200)).toBe(false);
    expect(await acts('draft')).toHaveLength(2);
    expect(await acts('snapshot')).toHaveLength(2);
    const before = (await acts('report')).length;
    const id = (JSON.parse(kept.text) as { id: string }).id;
    expect((await node.call('GET', `/v1/admin/compliance/reports?id=${id}`, node.agentToken)).status).toBe(200);
    expect((await node.tool('aimeat_compliance_snapshot', { action: 'read', id })).isError).toBe(false);
    expect((await acts('report')).length - before).toBe(2);
  });

  it('a read that finds nothing leaves no line', async () => {
    const before = (await acts('report')).length;
    expect((await node.call('GET', '/v1/admin/compliance/reports?id=2020-01', node.agentToken)).status).toBe(404);
    expect((await node.tool('aimeat_compliance_snapshot', { action: 'read', id: '2020-01' })).isError).toBe(true);
    expect((await acts('report')).length).toBe(before);
  });
});
