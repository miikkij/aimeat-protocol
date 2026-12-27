/**
 * @file test/unit/compliance-lia-node.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The balancing test of one of the node's own registers, without a server:
 *     - the rule: a personal register of the node on legitimate interests needs a test, whoever sees
 *       the data, special category data gets none, any other basis is not asked;
 *     - an approved node test has no reach, and only new regulated data in its register opens it again;
 *     - the facts are read from the register (recipients, retention) and the server's settings (its
 *       privacy notice, its safeguards), and nothing is said about AI use or who sees the data;
 *     - the files name the server and the operator's agent, and print recipients and retention;
 *     - a write stores a draft with facts the node read and never the owner's choice, an approval
 *       records what it was approved on, and the node's gaps name a missing or unapproved test only
 *       when the operator requires the test.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-lia-node.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { LIA_QUESTION_IDS } from '../../src/data/compliance-lia.js';
import { liaStanding, nodeLiaNeedOf } from '../../src/services/compliance/lia-need.js';
import { factAnswers, nodeLiaFacts } from '../../src/services/compliance/internal/lia-draft.js';
import { liaMarkdown } from '../../src/services/compliance/lia-render.js';
import type { ComplianceLia } from '../../src/services/compliance-record/lia-schemas.js';
import { approveLiaAs, prepareLiasWrite } from '../../src/services/compliance/lia-write.js';
import { readDoc, writeDoc } from '../../src/services/compliance-record/docs.js';
import { scopeGaps } from '../../src/services/compliance/scope-gaps.js';
import type { ComplianceRegister } from '../../src/services/compliance-record/docs-schemas.js';

const reg = (over: Partial<ComplianceRegister> = {}): ComplianceRegister => ({
  id: 'node-usage-watch', title: 'Usage watch', type: 'personal', legalBasis: ['legitimate-interests'],
  purposeText: 'Watch callers for attacks on the server.', dataCategories: ['IP address', 'account name', 'the acts judged harmful'],
  subjects: ['callers of the server'], recipients: ['the operator'], retentionMonths: 6, ...over,
});

describe('when a register of the node needs a balancing test', () => {
  it('a personal register on legitimate interests needs one; another basis or no personal data is not asked', () => {
    expect(nodeLiaNeedOf(reg())).toMatchObject({ need: 'required', reason: 'legitimate-interests', domains: [] });
    expect(nodeLiaNeedOf(reg())?.reach).toBeUndefined();
    expect(nodeLiaNeedOf(reg({ legalBasis: ['contract'] }))).toBeNull();
    expect(nodeLiaNeedOf(reg({ type: 'none' }))).toBeNull();
  });

  it('special category data gets no test', () => {
    for (const d of ['health', 'biometric-genetic', 'special-category']) {
      expect(nodeLiaNeedOf(reg({ domains: [d] }))).toMatchObject({ need: 'not-allowed', reason: 'special-category' });
    }
  });
});

describe('where an approved node test stands', () => {
  const now = Date.parse('2026-12-17T00:00:00Z');
  const approved: ComplianceLia = { id: 'lia-node-usage-watch', registerId: 'node-usage-watch', status: 'approved', approvedOn: { domains: [] }, reviewAt: '2027-12-17T00:00:00Z' };

  it('it stays approved while the register is as it was, and new regulated data opens it again', () => {
    expect(liaStanding(approved, now, { domains: [] }).state).toBe('approved');
    expect(liaStanding(approved, now, { domains: ['children'] })).toEqual({ state: 'reopened', changed: { newDomains: ['children'] } });
  });

  it('no reach on either side is never read as a wider reach', () => {
    expect(liaStanding(approved, now, { reach: 'exposed', domains: [] }).state).toBe('approved');
    expect(liaStanding({ ...approved, approvedOn: { reach: 'shared', domains: [] } }, now, { domains: [] }).state).toBe('approved');
  });
});

describe('the facts of a node test', () => {
  const base = loadConfig().config;
  const operator = {
    ...base.operator, name: 'Example Oy', address: 'Street 1', country: 'FI', email: 'privacy@example.test', hostingName: 'Host', hostingLocation: 'FI',
    supervisoryName: 'Authority', supervisoryUrl: 'https://authority.example', effectiveDate: '2026-01-01',
  };

  it('are read from the register and the settings, with no AI use and no reach', () => {
    const f = nodeLiaFacts({ ...base, operator }, reg(), 'en');
    expect(f).toMatchObject({
      purposeText: 'Watch callers for attacks on the server.', legalBasis: ['legitimate-interests'], subjects: ['callers of the server'],
      recipients: ['the operator'], retention: '6 months', privacyNotice: true, minimisation: [], aiEvidence: [],
    });
    expect(f.usesAi).toBeUndefined();
    expect(f.reach).toBeUndefined();
    expect(f.nodeSafeguards.length).toBeGreaterThan(0);
    expect(nodeLiaFacts({ ...base, operator }, reg({ retentionText: 'Until the case is closed.' }), 'fi').retention).toBe('Until the case is closed.');
    expect(nodeLiaFacts({ ...base, operator }, reg(), 'fi').retention).toBe('6 kuukautta');
  });

  it('say no privacy notice while the operator\'s details are missing, and then the draft does not answer that question', () => {
    const f = nodeLiaFacts({ ...base, operator: { ...operator, email: '' } }, reg(), 'en');
    expect(f.privacyNotice).toBe(false);
    expect(factAnswers(f)).toEqual({});
    expect(factAnswers(nodeLiaFacts({ ...base, operator }, reg(), 'en'))).toEqual({ 'balance-informed': 'yes' });
  });

  it('the file names the server and the operator\'s agent, prints recipients and retention, and no reach or AI row', () => {
    const lia: ComplianceLia = {
      id: 'lia-node-usage-watch', registerId: 'node-usage-watch', status: 'approved', language: 'en', facts: nodeLiaFacts({ ...base, operator }, reg(), 'en'),
      answers: Object.fromEntries(LIA_QUESTION_IDS.map(q => [q, 'yes' as const])), outcome: { result: 'suitable', summary: 'Needed to keep the server safe.' },
      approvedBy: 'claude#op@node', approvedByKind: 'agent', answerSources: { facts: 'evidence' },
    };
    const md = liaMarkdown(lia, { app: 'Example Oy (node)', node: true, registerTitle: 'Usage watch', standing: 'approved' });
    expect(md).toContain('Server');
    expect(md).toContain('Recipients');
    expect(md).toContain('Kept for');
    expect(md).toContain("an AI agent acting for the server's operator");
    expect(md).toContain('read from the register');
    expect(md).not.toContain('**Visibility of the data:**');
    expect(md).not.toContain('**AI use:**');
    expect(md).not.toContain("app's owner");
    // POSITIVE CONTROL: an app's facts print both rows in the same format.
    const app = liaMarkdown({ ...lia, facts: { ...lia.facts!, usesAi: false, reach: 'shared' } }, { app: 'crm.html', registerTitle: 'Team', standing: 'approved' });
    expect(app).toContain('**Visibility of the data:**');
    expect(app).toContain('**AI use:**');
    expect(app).toContain('**App:**');
  });
});

describe('a node test written, approved and missed', () => {
  const NODE = 'lia-node-node';
  const scope = { kind: 'node' as const };
  let storage: Storage;
  let config: AimeatConfig;
  const operatorInPerson = { sub: 'op', owner: 'op', roles: ['owner', 'operator'] };
  const operatorsAgent = { sub: `claude#op@${NODE}`, owner: 'op', roles: ['agent'], scopes: ['compliance:write'] };
  const answers = () => Object.fromEntries(LIA_QUESTION_IDS.map(q => [q, 'yes' as const]));

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', balancingTest: 'required' };
    await writeDoc(storage, NODE, 'registers', scope, { items: [reg(), reg({ id: 'node-accounts', title: 'Accounts', legalBasis: ['contract'] })] }, 'op');
  });

  const kinds = async (cfg = config) => (await scopeGaps({ storage, config: cfg }, scope)).filter(g => g.kind.startsWith('lia-')).map(g => g.kind);

  it('a register on legitimate interests with no test is a gap of the node; optional asks nothing', async () => {
    expect(await kinds()).toEqual(['lia-missing']);
    expect(await kinds({ ...config, balancingTest: 'optional' })).toEqual([]);
  });

  it('a write stores a draft with facts the node read, marks an agent\'s answers ai, and never stores the owner\'s choice', async () => {
    const p = await prepareLiasWrite({ storage, config }, operatorsAgent, scope, {
      items: [{ id: 'lia-node-usage-watch', registerId: 'node-usage-watch', status: 'approved', ownerApproves: true, answers: answers(), outcome: { result: 'suitable', summary: 'Needed.' }, facts: { forged: true } as never }],
    });
    if (!p.ok) throw new Error(p.message);
    const it0 = p.doc.items[0]!;
    expect(it0.status).toBe('draft');
    expect(it0.ownerApproves).toBeUndefined();
    expect(it0.facts?.recipients).toEqual(['the operator']);
    expect(it0.answerSources?.['answers.interest-lawful']).toBe('ai');
    expect(it0.answerSources?.outcome).toBe('ai');
    await writeDoc(storage, NODE, 'lias', scope, p.doc, operatorsAgent.sub);
    expect(await kinds()).toEqual(['lia-incomplete']);
  });

  it('a test of a register on another basis, or of no register of the node, is refused', async () => {
    expect(await prepareLiasWrite({ storage, config }, operatorInPerson, scope, { items: [{ id: 'x', registerId: 'node-accounts', status: 'draft' }] }))
      .toMatchObject({ ok: false, code: 'LIA_NOT_APPLICABLE' });
    expect(await prepareLiasWrite({ storage, config }, operatorInPerson, scope, { items: [{ id: 'x', registerId: 'nope', status: 'draft' }] }))
      .toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('an approval records the agent and what it was approved on, without reach, and closes the gap', async () => {
    const done = await approveLiaAs({ storage, config }, scope, 'lia-node-usage-watch', { approvedBy: operatorsAgent.sub, kind: 'agent' });
    if (!done.ok) throw new Error(done.message);
    expect(done.item).toMatchObject({ status: 'approved', approvedBy: operatorsAgent.sub, approvedByKind: 'agent', approvedOn: { domains: [] } });
    expect(done.item.approvedOn?.reach).toBeUndefined();
    expect(await kinds()).toEqual([]);
    expect((await readDoc(storage, NODE, 'lias', { kind: 'app', ownerName: 'op', app: 'x.html' })).items).toEqual([]);
  });

  it('new regulated data in the register opens it again', async () => {
    await writeDoc(storage, NODE, 'registers', scope, { items: [reg({ domains: ['children'] })] }, 'op');
    expect(await kinds()).toEqual(['lia-reopened']);
  });
});
