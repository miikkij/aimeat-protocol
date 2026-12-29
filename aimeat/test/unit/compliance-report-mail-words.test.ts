/**
 * @file test/unit/compliance-report-mail-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which permissions the compliance report's mailing list asks, on the routes
 *   (routes/admin/compliance-mail.ts) and on the MCP tool (mcp/compliance.ts): sending the report to an
 *   address gives its content away, so adding an address and sending a test ask compliance:read beside
 *   compliance:write. Taking an address off asks write alone, and its answer holds the list only for a
 *   caller that may read it. The operator in person and an agent with both permissions do everything.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-report-mail-words.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: string[] = [];
vi.mock('../../src/services/node/context.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/node/context.js')>();
  return { ...real, nodeContext: () => ({ ...real.nodeContext(), email: { enabled: true } }) };
});
vi.mock('../../src/services/mail-gate.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  sendMail: async (_e: unknown, to: { to: string }) => { sent.push(to.to); return 'sent'; },
}));

const { startAdminNode } = await import('./admin-node-harness.js');
const { adminComplianceMailRouter } = await import('../../src/routes/admin/compliance-mail.js');
const { adminComplianceRouter } = await import('../../src/routes/admin/compliance.js');
const { registerComplianceTools } = await import('../../src/mcp/compliance.js');
const { REPORT_MAIL_KEY } = await import('../../src/services/compliance-report/report-mail.js');
const { securityOwner } = await import('../../src/services/security-incident.js');

const LIST = '/v1/admin/compliance/report-mail';
const DPO = 'dpo@example.test';
const OUTSIDE = 'mallory@example.test';
type Node = Awaited<ReturnType<typeof startAdminNode>>;
let node: Node;

const start = (words: string[]): Promise<Node> => startAdminNode(`mailwords${words.length}`,
  (c, s) => [adminComplianceMailRouter(c, s), adminComplianceRouter(c, s)],
  (mcp, c, s, gaii) => registerComplianceTools(mcp, s, c, () => gaii, undefined, undefined, words), words);
const addresses = async (): Promise<string[]> => ((await node.call('GET', LIST, node.opToken)).body.data.recipients as Array<{ email: string }>).map(r => r.email);
const snapshot = (args: Record<string, unknown>) => node.tool('aimeat_compliance_snapshot', args);

beforeEach(async () => {
  sent.length = 0;
  await node.storage.deleteMemory(securityOwner(node.config.nodeId), REPORT_MAIL_KEY);
  const put = await node.call('PUT', `${LIST}/recipients`, node.opToken, { email: DPO, every: 'week' });
  expect(put.status, put.text.slice(0, 300)).toBe(200);
});

describe('an agent of the operator that writes the register and does not read the report', () => {
  beforeAll(async () => { node = await start(['compliance:write']); }, 60_000);
  afterAll(async () => { await node.stop(); });

  it('adds no address and sends no report over REST, and the refusal names the permission it lacks', async () => {
    const add = await node.call('PUT', `${LIST}/recipients`, node.agentToken, { email: OUTSIDE, full: true });
    expect(add.status, add.text.slice(0, 300)).toBe(403);
    expect(add.body.error).toMatchObject({ code: 'SCOPE_DENIED', message: expect.stringContaining('compliance:read') });
    const test = await node.call('POST', `${LIST}/test`, node.agentToken, { who: DPO });
    expect(test.status).toBe(403);
    expect(test.body.error).toMatchObject({ code: 'SCOPE_DENIED', message: expect.stringContaining('compliance:read') });
    expect(add.text + test.text).not.toContain(DPO);
    expect(await addresses()).toEqual([DPO]);
    expect(sent).toEqual([]);
  });

  it('nor over MCP', async () => {
    for (const args of [{ action: 'mail_set', email: OUTSIDE, full: true }, { action: 'mail_test', email: DPO }]) {
      const r = await snapshot(args);
      expect(r.isError, r.text.slice(0, 300)).toBe(true);
      expect(r.text).toContain('SCOPE_DENIED');
      expect(r.text).toContain('compliance:read');
      expect(r.text).not.toContain(DPO);
    }
    expect(await addresses()).toEqual([DPO]);
    expect(sent).toEqual([]);
  });

  it('takes an address off, and the answer names no other address', async () => {
    for (const remove of [
      async () => { const r = await node.call('DELETE', `${LIST}/recipients/${encodeURIComponent(DPO)}`, node.agentToken); return { ok: r.status === 200, text: r.text }; },
      async () => { const r = await snapshot({ action: 'mail_remove', email: DPO }); return { ok: !r.isError, text: r.text }; },
    ]) {
      for (const email of [DPO, 'auditor@example.test']) await node.call('PUT', `${LIST}/recipients`, node.opToken, { email });
      const r = await remove();
      expect(r.ok, r.text.slice(0, 300)).toBe(true);
      expect(r.text).toContain('"removed":true');
      expect(r.text).not.toContain('auditor@example.test');
      expect(await addresses()).toEqual(['auditor@example.test']);
    }
  });

  it('still changes the register', async () => {
    const r = await node.call('PUT', '/v1/admin/compliance/usecases', node.agentToken, { usecases: [] });
    expect(r.status, r.text.slice(0, 300)).toBe(200);
  });
});

describe('an agent of the operator with both permissions, and the operator in person', () => {
  beforeAll(async () => { node = await start(['compliance:read', 'compliance:write']); }, 60_000);
  afterAll(async () => { await node.stop(); });

  it.each(['the agent', 'the operator'])('%s adds, tests and removes an address, and reads the list in each answer', async (who) => {
    const token = who === 'the agent' ? node.agentToken : node.opToken;
    const add = await node.call('PUT', `${LIST}/recipients`, token, { email: OUTSIDE, full: true });
    expect(add.status, add.text.slice(0, 300)).toBe(200);
    expect(add.body.data.recipients).toHaveLength(2);
    expect((await node.call('POST', `${LIST}/test`, token, { who: OUTSIDE })).body.data).toEqual({ email: OUTSIDE, sent: true });
    expect(sent).toEqual([OUTSIDE]);
    const gone = await node.call('DELETE', `${LIST}/recipients/${encodeURIComponent(OUTSIDE)}`, token);
    expect((gone.body.data.recipients as Array<{ email: string }>).map(r => r.email)).toEqual([DPO]);
  });

  it('the agent does the same over MCP', async () => {
    expect((await snapshot({ action: 'mail_set', email: OUTSIDE })).isError).toBe(false);
    expect((await snapshot({ action: 'mail_test', email: OUTSIDE })).isError).toBe(false);
    expect(sent).toEqual([OUTSIDE]);
    const gone = await snapshot({ action: 'mail_remove', email: OUTSIDE });
    expect((JSON.parse(gone.text) as { recipients: Array<{ email: string }> }).recipients.map(r => r.email)).toEqual([DPO]);
  });
});
