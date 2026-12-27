/**
 * @file test/unit/compliance-integrity-keeper.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: who may name a container in a register, and what the index
 *   of regulated content does with it.
 *     F-212261fd73  a container confirmed by a person who manages it stays regulated as they confirmed it;
 *                   the gap list judges it as the write did (coherence review, decision 3)
 *     F-617bb1944d  what one build of the index reads, and when it is built again
 *     F-4cc63dfc0a  what holds when the index cannot be built
 *     F-cde7e75b53  what one read of a register list reads of its containers
 * @usage pnpm vitest run test/unit/compliance-integrity-keeper.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gapsOp, patchItemOp, readDocOp, writeDocOp } from '../../src/services/compliance/docs-ops.js';
import { writeDoc } from '../../src/services/compliance-record/docs.js';
import { regulatedOf, resetRegulatedIndex } from '../../src/services/compliance/regulated-ai.js';
import { regulatedGate, regulatedRefusalMessage, setRegulatedSource } from '../../src/services/classification/regulated-gate.js';
import { organismTarget } from '../../src/services/classification/containers.js';
import { NODE, addApp, addMember, addOrganism, agentOf, node, person, type TestNode } from './compliance-integrity-fixture.js';

type Items = Array<Record<string, any>>;
const alice = person('alice');
const bob = person('bob');
const inA = { scope: 'organism', organism_id: 'org-a' };
const scopeA = { kind: 'organism' as const, organismId: 'org-a' };
const orgB = organismTarget('org-b');
const register = (over: Record<string, unknown> = {}) => ({
  id: 'staff', title: 'Staff', type: 'personal', domains: ['health'], aiMode: 'block', containers: [{ kind: 'organism', organism_id: 'org-b' }], ...over,
});

let n: TestNode;
const fact = async (target = orgB) => (await regulatedOf(n.deps, [target]))[0];
const gaps = async (kind: string): Promise<Items> => ((await gapsOp(n.deps, alice, inA)).gaps as Items).filter(g => g.kind === kind);
const loseB = (role: string) => n.storage.updateMembership('m-org-b-alice', { role } as never);

beforeEach(async () => {
  resetRegulatedIndex();
  n = await node({ classificationMode: 'all', regulatedAiModes: [] });
  await addOrganism(n.storage, 'org-a', 'alice');
  await addOrganism(n.storage, 'org-b', 'alice');
  await addMember(n.storage, 'org-a', 'bob', 'admin');
});
afterEach(() => { vi.restoreAllMocks(); setRegulatedSource(null); resetRegulatedIndex(); });

describe('a container a register names (F-212261fd73)', () => {
  it('stays regulated when an administrator without the right to it saves the register, and a gap says who confirms', async () => {
    await writeDocOp(n.deps, alice, 'registers', inA, { items: [register()] });
    expect(await fact()).toMatchObject({ mode: 'block', domains: ['health'] });
    await patchItemOp(n.deps, bob, 'registers', inA, 'staff', { title: 'Our staff' });
    expect(await fact()).toMatchObject({ mode: 'block', domains: ['health'] });
    expect(await gaps('register-container-unconfirmed')).toEqual([]);

    // A looser mode and other data from bob change the entry, and not what holds for alice's organism.
    await writeDocOp(n.deps, agentOf('bob'), 'registers', inA, { items: [register({ aiMode: 'notify', domains: ['children'], containers: [{ kind: 'organism', organism_id: 'org-b', confirmed: { by: `alice@${NODE}`, at: new Date().toISOString(), domains: ['children'] } }] })] });
    expect(await fact()).toMatchObject({ mode: 'block', domains: ['health'] });
    const [gap] = await gaps('register-container-unconfirmed');
    expect(gap!.detail).toContain('org-b');
    expect(gap!.evidence).toMatchObject({ register: 'staff', confirmedBy: `alice@${NODE}`, confirmedDomains: ['health'] });

    // The person who manages both saves it: what the register says now holds, and the gap closes.
    const stored = (await readDocOp(n.deps, alice, 'registers', inA)).items as Items;
    await writeDocOp(n.deps, alice, 'registers', inA, { items: stored });
    expect(await fact()).toMatchObject({ mode: 'notify', domains: ['children'] });
    expect(await gaps('register-container-unconfirmed')).toEqual([]);
  });

  it('stays regulated when the person who confirmed it no longer manages it', async () => {
    await writeDocOp(n.deps, alice, 'registers', inA, { items: [register()] });
    await loseB('member');
    resetRegulatedIndex();
    expect(await fact()).toMatchObject({ mode: 'block' });
    expect(await gaps('register-container-unconfirmed')).toHaveLength(1);
  });

  it('a register stored before the confirmation was kept holds, and keeps holding after another administrator changes it', async () => {
    await writeDoc(n.storage, NODE, 'registers', scopeA, { items: [register()] } as never, alice.sub);
    expect(await fact()).toMatchObject({ mode: 'block' });
    await patchItemOp(n.deps, bob, 'registers', inA, 'staff', { purposeText: 'Occupational health.' });
    expect(await fact()).toMatchObject({ mode: 'block' });
  });

  it('a container named by nobody who manages it stays outside, whatever the entry says', async () => {
    await writeDocOp(n.deps, bob, 'registers', inA, { items: [register({ containers: [{ kind: 'organism', organism_id: 'org-b', confirmed: { by: `alice@${NODE}`, at: new Date().toISOString(), domains: ['health'] } }] })] });
    expect(await fact()).toBeNull();
    const [item] = (await readDocOp(n.deps, bob, 'registers', inA)).items as Items;
    expect(item!.containers).toEqual([{ kind: 'organism', organism_id: 'org-b' }]);
  });

  it('the gap list judges the container as the write did', async () => {
    const out = await writeDocOp(n.deps, alice, 'registers', inA, { items: [register()] });
    expect((out.floors as Items).map(f => f.outcome)).toEqual(['raised']);
    expect(await gaps('domain-label-below-floor')).toEqual([]);
  });
});

describe('building the index (F-617bb1944d)', () => {
  const many = async (): Promise<void> => {
    await addApp(n.storage, 'carol', 'crm.html');
    await writeDocOp(n.deps, person('carol'), 'registers', { scope: 'app', app: 'crm.html' }, {
      items: Array.from({ length: 20 }, (_, r) => register({ id: `r${r}`, containers: Array.from({ length: 20 }, (_, c) => ({ kind: 'organism', organism_id: `far-${r}-${c}` })) })),
    });
  };

  it('reads the memberships of a register\'s keeper once, however many containers they name', async () => {
    await many();
    resetRegulatedIndex();
    const one = vi.spyOn(n.storage, 'getMembership');
    const all = vi.spyOn(n.storage, 'listMembershipsByGhii');
    expect(await fact()).toBeNull();
    expect(one.mock.calls.length + all.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('runs one build at a time, keeps the index over other compliance documents, and has a stored register at once', async () => {
    const real = n.storage.listAllMemory.bind(n.storage);
    let running = 0, most = 0, builds = 0;
    vi.spyOn(n.storage, 'listAllMemory').mockImplementation(async (q: any) => {
      if (q?.prefix !== 'compliance.registers') return real(q);
      builds++; running++; most = Math.max(most, running);
      await new Promise(r => setTimeout(r, 30));
      try { return await real(q); } finally { running--; }
    });
    const first = fact();
    await writeDocOp(n.deps, alice, 'registers', inA, { items: [register()] });
    const reads = await Promise.all([first, fact(), fact(), fact()]);
    expect(most).toBe(1);
    expect(reads.slice(1).map(f => f?.mode)).toEqual(['block', 'block', 'block']);
    const before = builds;
    await writeDocOp(n.deps, alice, 'requests', inA, { items: [{ id: 'r1', kind: 'access', subject: 'carol', receivedAt: new Date().toISOString(), status: 'open' }] });
    expect(await fact()).toMatchObject({ mode: 'block' });
    expect(builds).toBe(before);
    await writeDocOp(n.deps, alice, 'registers', inA, { items: [] });
    expect(await fact()).toBeNull();
  });
});

describe('an index that cannot be built (F-4cc63dfc0a)', () => {
  const fail = (): void => {
    const real = n.storage.listAllMemory.bind(n.storage);
    vi.spyOn(n.storage, 'listAllMemory').mockImplementation(async (q: any) => { if (q?.prefix === 'compliance.registers') throw new Error('storage is busy'); return real(q); });
  };

  it('the last index that was built holds', async () => {
    await writeDocOp(n.deps, alice, 'registers', inA, { items: [register()] });
    expect(await fact()).toMatchObject({ mode: 'block' });
    fail();
    await patchItemOp(n.deps, alice, 'registers', inA, 'staff', { title: 'Our staff' });
    expect(await fact()).toMatchObject({ mode: 'block' });
  });

  it('with none, content waits for an outside model where the operator set a stricter mode, and says to try again', async () => {
    fail();
    const strict = { storage: n.storage, config: { ...n.config, regulatedAiModes: ['health=protect'] } };
    setRegulatedSource((d, t) => regulatedOf(d as never, t));
    const gate = regulatedGate(strict, { kind: 'ai', principal: `claude#alice@${NODE}` }, { isOutside: async () => true } as never);
    const outside = await gate.use([orgB], { capability: 'text', model: 'vendor/model', redacts: true }, () => true);
    expect(regulatedRefusalMessage(outside.refused)).toMatch(/try again/i);
    expect((await gate.use([orgB], { capability: 'text', model: 'local:llama' }, () => true)).refused).toEqual([]);
    expect((await gate.leave([orgB], () => true))[0]).toMatch(/try again/i);
  });

  it('with none, a node whose modes are all notify works as before', async () => {
    fail();
    expect(await fact()).toBeNull();
  });
});

describe('the label state of a register list\'s containers (F-cde7e75b53)', () => {
  it('each container is read once for a list, and one read has an upper number of them', async () => {
    const orgs = Array.from({ length: 3 }, (_, i) => `mine-${i}`);
    for (const id of orgs) await addOrganism(n.storage, id, 'alice');
    const containers = orgs.map(organism_id => ({ kind: 'organism', organism_id }));
    await writeDocOp(n.deps, alice, 'registers', inA, { items: Array.from({ length: 30 }, (_, i) => register({ id: `r${i}`, containers })) });
    const labels = vi.spyOn(n.storage, 'getContentLabel');
    const members = vi.spyOn(n.storage, 'getMembership');
    const out = await readDocOp(n.deps, alice, 'registers', inA);
    expect(out.floors as Items).toHaveLength(90);
    expect((out.floors as Items).every(f => f.outcome === 'held')).toBe(true);
    expect(labels.mock.calls.length).toBeLessThanOrEqual(10);
    expect(members.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('past the number, the answer and the gap list say how many were not checked', async () => {
    // Workspaces of the register's own organism, each a container of its own.
    const ws = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ kind: 'workspace', organism_id: 'org-a', ws: `w-${from + i}` }));
    await writeDoc(n.storage, NODE, 'registers', scopeA, { items: Array.from({ length: 11 }, (_, r) => register({ id: `r${r}`, containers: ws(r * 50, 50) })) } as never, alice.sub);
    const floors = (await readDocOp(n.deps, alice, 'registers', inA)).floors as Items;
    expect(floors.filter(f => f.outcome === 'not-checked')).toEqual([expect.objectContaining({ count: 50 })]);
    expect((await gaps('domain-label-below-floor')).some(g => g.detail.includes('50 containers'))).toBe(true);
  });
});
