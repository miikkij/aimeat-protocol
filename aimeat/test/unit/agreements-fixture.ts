/**
 * @file test/unit/agreements-fixture.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A small node for the tests of data processing agreements: the harness of the admin
 *   tests with the agreements endpoints and their MCP tool, a mail service that keeps what it was
 *   given, and the steps a test needs (make, read, sign in the signing app, move a time back).
 * @structure AgreementsNode · startAgreementsNode(name)
 * @usage const n = await startAgreementsNode('steps'); const id = await n.make();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { startAdminNode, type AdminNode, type Answer } from './admin-node-harness.js';
import { complianceAgreementsRouter } from '../../src/routes/compliance-agreements.js';
import { registerComplianceAgreementTools } from '../../src/mcp/compliance-agreements.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { setActiveEmailService } from '../../src/services/email.js';
import { listOwnerNotifications } from '../../src/services/notifications/sweeps.js';
import { systemGhiiFor } from '../../src/services/compliance-record/register.js';
import type { Agreement } from '../../src/services/compliance/internal/agreements-schemas.js';

export const A = '/v1/compliance/agreements';
export const DAY = 86_400_000;

export interface Mail { to: string; subject: string; text: string; attachments: { filename: string; content: Buffer }[] }

export interface AgreementsNode extends AdminNode {
  mails: Mail[];
  /** The mail service answers this: false is a mail that was refused. */
  mailWorks: { value: boolean };
  deps: { storage: AdminNode['storage']; config: AdminNode['config'] };
  counterparty(over?: Record<string, unknown>): Record<string, unknown>;
  make(over?: Record<string, unknown>): Promise<string>;
  op(method: string, path: string, body?: unknown): Promise<Answer>;
  alice(method: string, path: string, body?: unknown): Promise<Answer>;
  /** The stored record, as it is stored. */
  stored(id: string): Promise<Agreement>;
  /** Change the stored record directly: a time moved back, or the shape an older version of the node wrote. */
  rewrite(id: string, change: (a: Agreement) => Agreement): Promise<void>;
  /** The party's signature on the newest version's AIMEAT signing request. */
  signIn(id: string, identity: string): Promise<void>;
  /** Make, send and have both sides sign: version 1 is in force. */
  inForce(over?: Record<string, unknown>): Promise<string>;
  bells(ghii: string, type: string): Promise<number>;
}

const WORDS = ['compliance:read', 'compliance:write', 'storage:read', 'storage:write'];

export async function startAgreementsNode(name: string): Promise<AgreementsNode> {
  const node = await startAdminNode(name, (c, s) => [complianceAgreementsRouter(c, s)],
    (mcp, c, s, gaii) => registerComplianceAgreementTools(mcp, s, c, () => agentSessionCaller(gaii, 'opal', ['operator:admin', ...WORDS], c.nodeId, s)), WORDS);
  const { storage, config, nodeId } = node;
  config.docsignEnabled = true;
  config.testMode = false;
  config.devMode = false;
  const mails: Mail[] = [];
  const mailWorks = { value: true };
  const take = (to: string, subject: string, text: string, attachments: Mail['attachments'] = []): boolean => {
    if (!mailWorks.value) return false;
    mails.push({ to, subject, text, attachments });
    return true;
  };
  setActiveEmailService({
    enabled: true,
    sendRaw: async (to: string, subject: string, _html: string, text: string) => take(to, subject, text),
    sendWithAttachments: async (to: string, subject: string, _html: string, text: string, attachments: Mail['attachments']) => take(to, subject, text, attachments),
  } as never);

  const owner = systemGhiiFor(nodeId);
  const key = (id: string) => `compliance.agreement.${id}`;
  const must = (r: Answer, what: string): Answer => {
    if (r.status !== 200) throw new Error(`${what}: ${r.status} ${r.text.slice(0, 400)}`);
    return r;
  };
  const n: AgreementsNode = {
    ...node, mails, mailWorks, deps: { storage, config },
    counterparty: (over = {}) => ({ name: 'Alice Oy', contactEmail: 'alice@example.test', signerName: 'Alice Example', account: `alice@${nodeId}`, ...over }),
    make: async (over = {}) => must(await n.op('POST', A, { counterparty: n.counterparty(), product: 'custom', language: 'en', ...over }), 'make').body.data.id as string,
    op: (method, path, body) => node.call(method, path, node.opToken, body),
    alice: (method, path, body) => node.call(method, path, node.aliceToken, body),
    stored: async (id) => (await storage.getMemory(owner, key(id)))!.value as Agreement,
    rewrite: async (id, change) => {
      const rec = (await storage.getMemory(owner, key(id)))!;
      await storage.setMemory({ ...rec, value: change(rec.value as Agreement), version: rec.version + 1 });
    },
    signIn: async (id, identity) => {
      const a = await n.stored(id);
      const ds = a.versions[a.versions.length - 1]!.docsignId!;
      const rec = (await storage.getMemory('sys:docsign', `docsign.req.${ds}`))!;
      const value = rec.value as { signatures: Record<string, unknown> };
      value.signatures[identity] = { statement: { signedAt: new Date().toISOString(), method: 'session' } };
      await storage.setMemory({ ...rec, value, version: rec.version + 1 });
    },
    inForce: async (over = {}) => {
      const id = await n.make(over);
      must(await n.op('POST', `${A}/${id}/send`), 'send');
      await n.signIn(id, `alice@${nodeId}`);
      await n.signIn(id, node.opGhii);
      const r = must(await n.op('GET', `${A}/${id}`), 'read');
      if (r.body.data.status !== 'signed') throw new Error(`not in force: ${r.body.data.status}`);
      return id;
    },
    bells: async (ghii, type) => (await listOwnerNotifications(storage, ghii)).filter(x => x.value.type === type).length,
  };
  return n;
}
