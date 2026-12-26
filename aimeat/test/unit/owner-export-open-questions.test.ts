/**
 * @file test/unit/owner-export-open-questions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's data export holds the questions they asked an organism that nobody has decided
 *   (section organism_pending_approvals, security review portion 59, decision D8). The person's own
 *   question and one an agent of theirs asked are in it, with what was asked, of which organism, when and
 *   the state. Another member's question, a decided one, one an earlier holder of the name asked and the
 *   holder of a draft somebody else keeps are not. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-open-questions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import type { PendingApprovalRecord } from '../../src/storage/interface.js';
import { tableSections } from '../../src/services/owner-export/internal/erased-store-tables.js';
import { CASCADE_TABLES_IN_EXPORT, ERASURE_STEPS_IN_EXPORT } from '../../src/services/owner-export/erasure-map.js';

requirePostgresWhenAsked('owner-export-open-questions');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = loadConfig({}).config.nodeId;
const at = (min = 0): string => new Date(Date.now() + min * 60_000).toISOString();

/** An account made an hour ago. */
const account = async (s: TestStorage, name: string): Promise<{ name: string; ghii: string }> => {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at(-60) } as never);
  return { name, ghii: `${name}@${NODE}` };
};
const run = (): string => randomUUID().slice(0, 8);
const ask = async (s: TestStorage, actor: string, more: Partial<PendingApprovalRecord> = {}): Promise<PendingApprovalRecord> =>
  s.createPendingApproval({
    id: randomUUID(), organismId: 'choir', actor, action: 'egress', arguments: { to: 'printer', note: 'the spring songs' }, risk: 'medium',
    approverRole: 'admin', prompt: 'May I send the songs to the printer?', status: 'pending', createdAt: at(-5), updatedAt: at(-4), ...more,
  });

type Row = Record<string, unknown>;
const exported = async (s: TestStorage, who: { name: string; ghii: string }, agents: string[] = []): Promise<Row[] | undefined> => {
  for await (const [key, value] of tableSections(s, { ...who, agents }, [])) if (key === 'organism_pending_approvals') return value as Row[];
  return undefined;
};

describe.each(names)('the open questions in a data export: %s', which => {
  it('hold what the person asked, of which organism, when, and the state', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    const asked = await ask(s, alice.ghii, { flowGateId: 'print', stageId: 'out', deadline: at(600) });
    expect(await exported(s, alice)).toEqual([{
      id: asked.id, organism_id: 'choir', asked_by: alice.ghii, action: 'egress', question: 'May I send the songs to the printer?',
      asked_for: { to: 'printer', note: 'the spring songs' }, gate_id: 'print', stage_id: 'out', risk: 'medium', approver_role: 'admin',
      status: 'pending', deadline: asked.deadline, created_at: asked.createdAt, updated_at: asked.updatedAt,
    }]);
  });

  it('hold the questions of an agent and an outside app of the person, a removed agent included, oldest first', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    const second = await ask(s, `eco:drums#${alice.ghii}`, { createdAt: at(-10) });
    const first = await ask(s, `removed#${alice.ghii}`, { createdAt: at(-20), arguments: undefined, prompt: undefined });
    const rows = (await exported(s, alice))!;
    expect(rows.map(r => [r.id, r.asked_by])).toEqual([[first.id, `removed#${alice.ghii}`], [second.id, `eco:drums#${alice.ghii}`]]);
    expect(rows[0]).toMatchObject({ question: null, asked_for: null, gate_id: null, stage_id: null, deadline: null });
  });

  it('hold nothing of another member, also when the names are alike', async () => {
    const s = storageOf(which);
    const id = run();
    const alice = await account(s, `a_ice-${id}`);
    const bob = await account(s, `alice-${id}`);
    await ask(s, bob.ghii);
    await ask(s, `helper#${bob.ghii}`);
    await ask(s, `${alice.name}@elsewhere`);
    await ask(s, `helper#${alice.name}@elsewhere`);
    // A question of somebody else that names the person.
    await ask(s, bob.ghii, { arguments: { member: alice.ghii }, prompt: `Shall ${alice.ghii} sing?` });
    expect(await exported(s, alice)).toEqual([]);
    expect((await exported(s, bob))!.length).toBe(3);
  });

  it('hold no decided question, and nobody who decided', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    for (const status of ['approved', 'rejected', 'edited'] as const) await ask(s, alice.ghii, { status, decidedBy: 'carol', decidedAt: at(-1), resolutionNote: 'fine by me' });
    // One that was opened again keeps no decision in the export either.
    const open = await ask(s, alice.ghii, { decidedBy: 'carol', resolutionNote: 'fine by me' });
    const rows = (await exported(s, alice))!;
    expect(rows.map(r => r.id)).toEqual([open.id]);
    expect(JSON.stringify(rows)).not.toMatch(/carol|fine by me/);
  });

  it('do not name the holder of the draft the question is about', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    await ask(s, alice.ghii, { action: 'publish', arguments: { namespace: 'songs', instance: 'spring', draft: { owner: `bob@${NODE}`, version: 3, digest: 'sha256:aa' } } });
    // The same word in a question the person wrote is theirs.
    await ask(s, alice.ghii, { arguments: { draft: 'the first one' }, createdAt: at(-1) });
    expect((await exported(s, alice))!.map(r => r.asked_for)).toEqual([{ namespace: 'songs', instance: 'spring' }, { draft: 'the first one' }]);
  });

  it('hold nothing an earlier holder of the name asked', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    await ask(s, alice.ghii, { createdAt: at(-120), updatedAt: at(-120) });
    const own = await ask(s, alice.ghii);
    expect((await exported(s, alice))!.map(r => r.id)).toEqual([own.id]);
  });

  it('hold every question of an account with more than one page of them', async () => {
    const s = storageOf(which);
    const alice = await account(s, `alice-${run()}`);
    const ids: string[] = [];
    for (let i = 0; i < 510; i++) ids.push((await ask(s, alice.ghii, { createdAt: at(-5) })).id);
    expect((await exported(s, alice))!.map(r => r.id).sort()).toEqual(ids.sort());
  }, 60_000);
});

it('the erasure map names the section, and the marks on messages stay out', () => {
  expect(ERASURE_STEPS_IN_EXPORT.pending_approvals ?? CASCADE_TABLES_IN_EXPORT.pending_approvals).toEqual({ sections: ['organism_pending_approvals'] });
  expect(ERASURE_STEPS_IN_EXPORT.direct_message_reactions ?? CASCADE_TABLES_IN_EXPORT.direct_message_reactions).toHaveProperty('out');
});
