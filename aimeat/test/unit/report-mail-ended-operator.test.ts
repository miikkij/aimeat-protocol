/**
 * @file test/unit/report-mail-ended-operator.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance report by email stops for an operator who stops being one: when the role is
 *   taken, or the account is closed or erased, the account's own address leaves the list and the operators
 *   that remain are told. An address of no account and an address a remaining operator has too stay on the
 *   list, and a removed one can be added again. Real routes on SQLite; the mails go to a list in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/report-mail-ended-operator.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, C-3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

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
const { adminMonitoringRouter } = await import('../../src/routes/admin/monitoring.js');
const { adminRouter } = await import('../../src/routes/admin.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { runReportMail } = await import('../../src/services/compliance-report/report-mail.js');

const LIST = '/v1/admin/compliance/report-mail';
const AUDITOR = 'auditor@example.test';
/** The first morning of a week and a month after today, so every address is due. */
const LATER = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 1, 1, 6));
let node: Awaited<ReturnType<typeof startAdminNode>>;

const add = async (email: string) => {
  const r = await node.call('PUT', `${LIST}/recipients`, node.opToken, { email, every: 'week' });
  expect(r.status, r.text.slice(0, 300)).toBe(200);
};
const onList = async (): Promise<string[]> => ((await node.call('GET', LIST, node.opToken)).body.data.recipients as Array<{ email: string }>).map(r => r.email).sort();
const setMail = (name: string, fields: Record<string, unknown>) => node.storage.updateGHII(`${name}@${node.nodeId}`, fields as never);
const operator = (name: string) => node.storage.updateOwner(name, { roles: ['owner', 'operator'] });
type Notice = { type?: string; title: string; body: string; link?: string; i18n?: { key: string; vars?: Record<string, string> } };
const told = async (): Promise<Notice[]> => (await node.storage.listMemory(node.opGhii, { prefix: 'notif.' }))
  .map(r => r.value as unknown as Notice).filter(n => n.type?.startsWith('compliance_report_mail'));

const ACTS = {
  role: () => node.call('POST', '/v1/admin/roles/revoke', node.opToken, { owner: 'bob', role: 'operator' }),
  closed: () => node.call('POST', '/v1/admin/owners/bob/disable', node.opToken, {}),
  // Bob erases his own account: an operator's erasure of another account asks for a closing first.
  erased: async () => { await eraseOwner(node.storage, node.nodeId, 'bob', node.config); return { status: await node.storage.getOwner('bob') ? 500 : 200, text: '' }; },
} as const;

beforeEach(async () => {
  sent.length = 0;
  node = await startAdminNode('mailended', (c, s) => [adminComplianceMailRouter(c, s), adminMonitoringRouter(c, s, new Map()), adminRouter(c, s)]);
  await operator('bob');
  await setMail('bob', { notificationEmail: 'Bob@Example.test' });
  await add('bob@example.test');
  await add(AUDITOR);
}, 60_000);
afterEach(() => node.stop());

describe.each(['role', 'closed', 'erased'] as const)('an operator stops being one: %s', (why) => {
  it('their address leaves the list, no report goes to it, and the remaining operator is told where to add it', async () => {
    const done = await ACTS[why]();
    expect(done.status, done.text.slice(0, 300)).toBe(200);
    expect(await onList()).toEqual([AUDITOR]);
    await runReportMail(node, LATER);
    expect(sent).toEqual([AUDITOR]);
    const notices = await told();
    expect(notices).toHaveLength(1);
    expect(notices[0]!.link).toBe('/v1/admin?tab=compliance');
    if (why === 'erased') expect(JSON.stringify(notices).toLowerCase()).not.toContain('bob');
    else expect(notices[0]!.i18n?.vars).toEqual({ name: 'bob', email: 'bob@example.test' });
  });

  it('an address known to the account by its hash alone leaves too', async () => {
    await setMail('bob', { notificationEmail: null, emailHash: createHash('sha256').update('bob@example.test').digest('hex') });
    expect((await ACTS[why]()).status).toBe(200);
    expect(await onList()).toEqual([AUDITOR]);
  });

  it('USE KEPT: an address a remaining operator has too stays, and nobody is told', async () => {
    await setMail('opal', { notificationEmail: 'BOB@example.test' });
    expect((await ACTS[why]()).status).toBe(200);
    expect(await onList()).toEqual([AUDITOR, 'bob@example.test']);
    expect(await told()).toEqual([]);
  });

  it('USE KEPT: the remaining operator adds the address again, and it gets the report', async () => {
    await ACTS[why]();
    await add('bob@example.test');
    await runReportMail(node, LATER);
    expect(sent.sort()).toEqual([AUDITOR, 'bob@example.test']);
  });
});

describe('USE KEPT: who was no operator', () => {
  it('an account the operators put on the list stays on it when the account is closed or loses the moderator role', async () => {
    await setMail('alice', { notificationEmail: 'alice@example.test' });
    await add('alice@example.test');
    expect((await node.call('POST', '/v1/admin/roles/grant', node.opToken, { owner: 'alice', role: 'moderator' })).status).toBe(200);
    expect((await node.call('POST', '/v1/admin/roles/revoke', node.opToken, { owner: 'alice', role: 'moderator' })).status).toBe(200);
    expect((await node.call('POST', '/v1/admin/owners/alice/disable', node.opToken, {})).status).toBe(200);
    expect(await onList()).toEqual(['alice@example.test', AUDITOR, 'bob@example.test']);
    expect(await told()).toEqual([]);
  });

  it('an address added again after a closing stays when the closed account is closed once more', async () => {
    await ACTS.closed();
    await add('bob@example.test');
    expect((await ACTS.closed()).status).toBe(200);
    expect(await onList()).toEqual([AUDITOR, 'bob@example.test']);
  });
});
