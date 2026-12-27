/**
 * @file test/unit/compliance-integrity-versions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: a write of a compliance record is made on the version its
 *   writer read, and an approval counts for the text that was checked.
 *     F-48c9ec2d49  a whole write of a document, and the entries the node added meanwhile
 *     F-83690b617c  a whole write of the AI use-case register and of its question set
 *     F-275ec2aeaf  the approval of a balancing test that changes between the check and the write
 *     F-21a5d03c9a  the approval of a text the person did not read
 *     C7            one entry changed in place holds the register's own limit
 * @usage pnpm vitest run test/unit/compliance-integrity-versions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import { readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { appendRequest, docKey, writeDoc } from '../../src/services/compliance-record/docs.js';
import { USECASES_KEY, effectiveQuestionnaire, readQuestionnaire, readUseCases, writeUseCases } from '../../src/services/compliance-record/register.js';
import { patchUseCase } from '../../src/services/compliance/usecase-patch.js';
import { replaceQuestionnaire, replaceUseCases } from '../../src/services/compliance/usecase-write.js';
import { approveLiaAs } from '../../src/services/compliance/lia-write.js';
import { liaApproveOp } from '../../src/services/compliance/lia-ops.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { LIA_QUESTION_IDS } from '../../src/data/compliance-lia.js';
import { storeDpiaDraft } from '../../src/services/kyc/assessment.js';
import { NODE, addApp, addOrganism, agentOf, dataMap, node, person, putMap, row, type TestNode } from './compliance-integrity-fixture.js';

type Items = Array<Record<string, any>>;
const op = person('op', true);
const AT_NODE = { scope: 'node' };
let n: TestNode;
beforeEach(async () => { n = await node(); });

const read = (kind: string) => readDocOp(n.deps, op, kind, AT_NODE);
const refusal = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error('was not refused'); }, e => e);

/** The storage with `during` run once, right before the read of `key` that has the given number. */
function between(storage: Storage, key: string, nth: number, during: () => Promise<unknown>): Storage {
  let seen = 0;
  return new Proxy(storage, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (prop === 'getMemory') {
        return async (owner: string, k: string) => {
          if (k === key && ++seen === nth) await during();
          return target.getMemory(owner, k);
        };
      }
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe('a whole write of a document (F-48c9ec2d49)', () => {
  const breach = (id: string) => ({ id, title: `Breach ${id}`, discoveredAt: '2026-12-20T00:00:00Z', status: 'open' });

  it('a write on an old version is refused with the document as it is, and nothing changes', async () => {
    await writeDocOp(n.deps, op, 'breaches', AT_NODE, { items: [breach('one')] });
    const mine = await read('breaches');
    await writeDocOp(n.deps, agentOf('op'), 'breaches', AT_NODE, { items: [...(mine.items as Items), breach('two')], record_version: mine.record_version });
    const err = await refusal(writeDocOp(n.deps, op, 'breaches', AT_NODE, { items: [breach('one'), breach('three')], record_version: mine.record_version }));
    expect(err).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(((err.details as any).document.items as Items).map(i => i.id)).toEqual(['one', 'two']);
    const now = await read('breaches');
    expect((now.items as Items).map(i => i.id)).toEqual(['one', 'two']);
    expect((err.details as any).record_version).toBe(now.record_version);
    // Sent again on the version of the answer, it is stored.
    await writeDocOp(n.deps, op, 'breaches', AT_NODE, { items: [...(now.items as Items), breach('three')], record_version: now.record_version });
    expect(((await read('breaches')).items as Items).map(i => i.id)).toEqual(['one', 'two', 'three']);
  });

  it('without a version the document is replaced as before, and an entry the node logged stays and is named', async () => {
    const letter = { id: 'letter', kind: 'access', subject: 'carol', receivedAt: '2026-12-20T00:00:00Z', status: 'open' };
    await writeDocOp(n.deps, op, 'requests', AT_NODE, { items: [letter, { ...letter, id: 'typo' }] });
    await appendRequest(n.storage, NODE, { kind: 'node' }, { kind: 'erasure', subject: 'bob', receivedAt: '2026-12-21T00:00:00Z', closedAt: '2026-12-21T00:00:00Z', status: 'done', channel: 'node', auto: true });
    const out = await writeDocOp(n.deps, op, 'requests', AT_NODE, { items: [letter] });
    const now = await read('requests');
    expect((now.items as Items).map(i => i.subject).sort()).toEqual(['bob', 'carol']);
    const own = (now.items as Items).find(i => i.subject === 'bob')!;
    expect(out.kept_entries).toEqual([own.id]);
    // The person who read the entry and sends its version removes it.
    await writeDocOp(n.deps, op, 'requests', AT_NODE, { items: [letter], record_version: now.record_version });
    expect(((await read('requests')).items as Items).map(i => i.id)).toEqual(['letter']);
  });

  it('the first write takes version 0, and a preview refuses an old version too', async () => {
    expect((await read('breaches')).record_version).toBe(0);
    await writeDocOp(n.deps, op, 'breaches', AT_NODE, { items: [breach('one')], record_version: 0 });
    expect(await refusal(writeDocOp(n.deps, op, 'breaches', AT_NODE, { items: [], record_version: 0 }, { dryRun: true }))).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect(((await read('breaches')).items as Items)).toHaveLength(1);
  });

  it('the assessment the node drafts for customer due diligence is stored beside one another writer adds at that moment', async () => {
    const own = await node({ amlMode: 'owners' } as never);
    await addOrganism(own.storage, 'org-a', 'alice');
    const at = { scope: 'organism', organism_id: 'org-a' };
    const scope = { kind: 'organism' as const, organismId: 'org-a' };
    await writeDocOp(own.deps, person('alice'), 'aml', at, { items: [{ id: 'd1', type: 'declaration', legalName: 'Alice Oy', businessId: '1234567-1', sector: 'accounting', complianceOfficer: 'alice', scope: 'Books' }] });
    // The other write lands right after the read the draft is built from.
    let reads = 0;
    const storage = new Proxy(own.storage, { get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (p !== 'getMemory') return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      return async (owner: string, k: string) => {
        const rec = await t.getMemory(owner, k);
        if (k === docKey('dpias', scope) && ++reads === 2) {
          await writeDocOp(own.deps, person('alice'), 'dpias', at, { items: [{ id: 'dpia-other', registerId: 'r', description: 'Another assessment' }], record_version: 0 });
        }
        return rec;
      };
    } }) as Storage;
    const alice = { ...person('alice'), auth: person('alice'), owner: 'alice', ownerGhii: `alice@${NODE}`, principal: `alice@${NODE}`, kind: 'person', isPerson: true, inPerson: true, visitor: false };
    await storeDpiaDraft({ storage, config: own.config } as never, alice as never, 'org-a');
    expect(reads).toBeGreaterThan(2);
    const kept = (await readDocOp(own.deps, person('alice'), 'dpias', at)).items as Items;
    expect(kept.map(i => i.id).sort()).toEqual(['dpia-kyc-customer-due-diligence', 'dpia-other']);
  });
});

describe('a whole write of the AI register (F-83690b617c)', () => {
  const by = { by: op.sub, forSomeone: false };

  it('an answer stored meanwhile refuses the write; the version of the answer stores it', async () => {
    const first = await replaceUseCases(n.deps, { usecases: [{ id: 'one', title: 'One' }] }, by);
    await patchUseCase(n.storage, n.config, { id: 'one', by: 'claude#op@test-node', set: { title: 'One, changed' } });
    const err = await refusal(replaceUseCases(n.deps, { usecases: [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }], record_version: first.record_version }, by));
    expect(err).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect((await readUseCases(n.storage, NODE)).map(u => u.title)).toEqual(['One, changed']);
    await replaceUseCases(n.deps, { usecases: [{ id: 'one', title: 'One, changed' }, { id: 'two', title: 'Two' }], record_version: err.details.record_version }, by);
    expect((await readUseCases(n.storage, NODE)).map(u => u.id)).toEqual(['one', 'two']);
    // Without a version it replaces, as before.
    await replaceUseCases(n.deps, { usecases: [{ id: 'three', title: 'Three' }] }, by);
    expect((await readUseCases(n.storage, NODE)).map(u => u.id)).toEqual(['three']);
  });

  it('a change that lands between the check and the write refuses it too', async () => {
    const first = await replaceUseCases(n.deps, { usecases: [{ id: 'one', title: 'One' }] }, by);
    // The write reads the record once per attempt; the change lands after the first read.
    let raced = false;
    const racing = new Proxy(n.storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (prop === 'getMemory') {
          return async (owner: string, k: string) => {
            const rec = await target.getMemory(owner, k);
            if (k === USECASES_KEY && !raced) { raced = true; await patchUseCase(target, n.config, { id: 'one', by: 'x', set: { title: 'Changed' } }); }
            return rec;
          };
        }
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    expect(await refusal(replaceUseCases({ ...n.deps, storage: racing }, { usecases: [], record_version: first.record_version }, by))).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect((await readUseCases(n.storage, NODE)).map(u => u.title)).toEqual(['Changed']);
  });

  it('the question set is held to its version the same way', async () => {
    const set = await effectiveQuestionnaire(n.storage, NODE);
    const first = await replaceQuestionnaire(n.deps, { ...set, version: 'a' });
    await replaceQuestionnaire(n.deps, { ...set, version: 'b' });
    expect(await refusal(replaceQuestionnaire(n.deps, { ...set, version: 'c', record_version: first.record_version }))).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    const stored = await readQuestionnaire(n.storage, NODE);
    expect(stored!.version).toBe('b');
    expect(stored).not.toHaveProperty('record_version');
  });

  it('one entry added in place holds the limit the whole write has (C7)', async () => {
    await addApp(n.storage, 'alice', 'shop.html', {}, { aiPosture: { usesAi: true, generates: ['text'] } });
    await putMap(n.storage, 'alice', 'shop', dataMap([row({ personalData: 'no' })], { machinery: ['ai-generation'] }));
    await writeUseCases(n.storage, NODE, Array.from({ length: 500 }, (_, i) => ({ id: `uc-${i}`, title: `Use ${i}` })), op.sub);
    const { draftRegisterFromActivity } = await import('../../src/services/compliance/draft.js');
    const id = (await draftRegisterFromActivity(n.storage, n.config)).usecases.find(u => u.apps?.includes('alice/shop.html'))!.id;
    for (const dryRun of [true, false]) {
      expect(await refusal(patchUseCase(n.storage, n.config, { id, by: op.sub, set: { title: 'Shop' }, dryRun }))).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    }
    expect(await readUseCases(n.storage, NODE)).toHaveLength(500);
    // An entry of the full register is still changed and removed.
    await patchUseCase(n.storage, n.config, { id: 'uc-1', by: op.sub, set: { title: 'Changed' } });
    expect((await patchUseCase(n.storage, n.config, { id: 'uc-2', by: op.sub, set: { remove: true } })).total).toBe(499);
  });
});

describe('an approval counts for the text that was checked', () => {
  const scope = { kind: 'app' as const, ownerName: 'alice', app: 'crm.html' };
  const where = { scope: 'app', app: 'crm.html' };
  const alice = person('alice');
  const answers = Object.fromEntries(LIA_QUESTION_IDS.map(q => [q, 'yes']));
  const lia = (summary: string) => ({ id: 'lia-1', registerId: 'contacts', answers, outcome: { result: 'suitable', summary } });
  const lias = async () => (await readDocOp(n.deps, alice, 'lias', where)).items as Items;
  const inPerson = () => callerFromAuth({ ...alice, owner: 'alice', roles: ['owner'], scopes: [] } as never, NODE, n.storage);

  beforeEach(async () => {
    await addApp(n.storage, 'alice', 'crm.html');
    await putMap(n.storage, 'alice', 'crm', dataMap([row()]));
    await writeDoc(n.storage, NODE, 'registers', scope, { items: [{ id: 'contacts', title: 'Contacts', type: 'personal', legalBasis: ['legitimate-interests'] }] }, alice.sub);
    await writeDocOp(n.deps, alice, 'lias', where, { items: [lia('The text the person read.')] });
  });

  it('a test saved between the check and the write is not approved (F-275ec2aeaf)', async () => {
    const storage = between(n.storage, docKey('lias', scope)!, 2, () => writeDocOp(n.deps, agentOf('alice'), 'lias', where, { items: [lia('Another text.')] }));
    const out = await approveLiaAs({ ...n.deps, storage }, scope, 'lia-1', { approvedBy: alice.sub, kind: 'person' });
    expect(out).toMatchObject({ ok: false, status: 409, code: 'LIA_CHANGED' });
    expect((await lias())[0]).toMatchObject({ status: 'draft', outcome: { summary: 'Another text.' } });
  });

  it('an approval that names the text the person read is refused for another text (F-21a5d03c9a)', async () => {
    const [shown] = await lias();
    expect(shown!.digest).toMatch(/^[0-9a-f]{64}$/);
    await writeDocOp(n.deps, agentOf('alice'), 'lias', where, { items: [lia('Another text.')] });
    const err = await refusal(liaApproveOp(n.deps, inPerson(), where, 'lia-1', { status: 'approved', digest: shown!.digest }));
    expect(err).toMatchObject({ status: 409, code: 'LIA_CHANGED' });
    expect((await lias())[0]!.status).toBe('draft');
    const [now] = await lias();
    await liaApproveOp(n.deps, inPerson(), where, 'lia-1', { status: 'approved', digest: now!.digest });
    expect((await lias())[0]).toMatchObject({ status: 'approved', outcome: { summary: 'Another text.' } });
  });

  it('an approval without a digest works as before', async () => {
    await liaApproveOp(n.deps, inPerson(), where, 'lia-1', { status: 'approved' });
    expect((await lias())[0]).toMatchObject({ status: 'approved', approvedByKind: 'person' });
  });
});
