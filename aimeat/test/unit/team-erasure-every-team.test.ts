/**
 * @file test/unit/team-erasure-every-team.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of a person's name in the teams' records (services/team/erasure.ts) and the
 *   reader of a team record (services/team-record/record.ts). A record of one team whose parts are of
 *   the wrong type leaves the other teams' records to be done, and a record that could not be written
 *   still makes the step fail.
 * @structure the reader · the erasure over two teams · a write that fails · the kept use
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/team-erasure-every-team.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { forgetPersonInTeams } from '../../src/services/team/erasure.js';
import { asTeam } from '../../src/services/team-record/record.js';
import { AT, NODE, memoryRow, organismOf } from './organism-content-test-kit.js';

const CAROL = { name: 'carol', ghii: `carol@${NODE}`, emailHash: null };

const team = (parts: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'aimeat.team/v1', language: 'en', kind: 'team', names: { en: 'Harbour 我能吞下玻璃' }, skill: null,
  workspaces: { shared: 'ws-a', decisions: 'ws-b', waiting: 'ws-c' }, leadsPending: [], createdBy: 'bob', createdAt: AT, updatedAt: AT, ...parts,
});

/** Each is a part of the wrong type in an otherwise good record. */
const WRONG: [string, Record<string, unknown>][] = [
  ['leadsPending holds null', { leadsPending: [null] }],
  ['leadsPending holds a text', { leadsPending: ['carol'] }],
  ['intake has no receivers', { intake: {} }],
  ['the receivers are a text', { intake: { receivers: 'carol' } }],
  ['the last days are a text', { until: 'soon' }],
  ['a last day is an object', { until: { 'account:carol': { day: 1 } } }],
  ['incoming holds null', { incoming: [null, { id: 'w' }] }],
  ['parts holds null', { parts: [null, 5] }],
  ['workspaces is a text', { workspaces: 'all' }],
];

let s: SqliteStorage;
const put = (owner: string, org: string, value: unknown) => s.setMemory(memoryRow(owner, `organism.${org}.meta.team`, value, { tags: ['team'] }));
const stored = async (owner: string, org: string) => (await s.getMemory(`${owner}@${NODE}`, `organism.${org}.meta.team`))!.value as Record<string, unknown>;

beforeEach(async () => {
  s = new SqliteStorage(':memory:');
  for (const [id, owner] of [['org-1', 'bob'], ['org-2', 'alice']]) {
    await s.createOrganism(organismOf(id, owner, [], { type: 'team' }));
  }
  await put('alice', 'org-2', team({ createdBy: 'alice', leadsPending: [{ who: 'carol', invitation: 'name:1' }, { who: 'dave', invitation: 'name:2' }] }));
});
afterEach(() => { s.close(); });

const erase = () => forgetPersonInTeams(s, { nodeId: NODE }, CAROL, 'erased:1');

describe('a team record with a part of the wrong type', () => {
  it.each(WRONG)('%s: the person is named in no team record after the erasure', async (_what, parts) => {
    await put('bob', 'org-1', team({ startWeekly: { by: 'carol', at: AT }, ...parts }));
    await erase();
    expect(JSON.stringify(await stored('alice', 'org-2'))).not.toContain('carol');
    expect((await stored('alice', 'org-2')).leadsPending).toEqual([{ who: 'dave', invitation: 'name:2' }]);
    expect(JSON.stringify((await stored('bob', 'org-1')).startWeekly ?? null)).not.toContain('carol');
  });

  it('an entry the reader leaves out does not keep the name in the stored record', async () => {
    await put('bob', 'org-1', team({ moving: [{ item: 5, by: 'carol' }] }));
    await erase();
    expect(JSON.stringify(await stored('bob', 'org-1'))).not.toContain('carol');
  });

  it('the reader keeps the good entries beside a bad one, and every field of a good record', () => {
    const good = team({
      leadsPending: [{ who: 'dave', invitation: 'name:2' }], until: { 'account:dave': '2027-01-01' }, noticed: { 'account:dave': AT },
      untilFor: { 'account:dave': { day: '2027-01-01', at: AT, seat: 's' } }, dependsOn: [{ organism_id: 'x', what: 'الخطة' }],
      partOf: { organism_id: 'u', by: 'bob', at: AT, blockers: true, decisions: false }, parts: [{ organism_id: 'x', state: 'active', by: 'bob', at: AT }],
      startWeekly: { by: 'bob', at: AT }, forTeams: [{ id: 'd', by: 'bob', at: AT }], unitAnswers: [{ unit: 'u', decision: 'd', adopt: true, at: AT, record: 'r', words: 'w' }],
      intake: { takes: 'Orders 👩‍👩‍👧', terms: [{ id: 't', text: 'Signed' }], receivers: ['bob'], by: 'bob', at: AT },
      incoming: [{ id: 'w', organism_id: 'x', item: 'i', rev: 1, state: 'taken', by: 'dave', at: AT, changed_at: AT,
        returns: [{ at: AT, by: 'bob', reason: 'no date', checks: [{ term: 't', text: 'Signed', state: 'missing', basis: '' }] }], decided: { by: 'bob', who: 'dave', at: AT } }],
      sentTo: ['x'], moving: [{ item: 'i', token: 't', at: AT }], approvalGate: false, own: { any: 'field' },
    });
    expect(asTeam(good)).toEqual(good);
    const mixed = asTeam({ ...good, leadsPending: [null, ...(good.leadsPending as unknown[])], incoming: [5, ...(good.incoming as unknown[])], parts: [null, ...(good.parts as unknown[])] });
    expect(mixed).toEqual(good);
  });
});

describe('a team whose record could not be written', () => {
  it('the other team is done, and the step still fails', async () => {
    await put('bob', 'org-1', team({ leadsPending: [{ who: 'carol', invitation: 'name:3' }] }));
    const real = s.setMemoryIfVersion.bind(s);
    s.setMemoryIfVersion = (async (rec: { key: string }, v: number) => {
      if (rec.key.includes('org-1')) throw new Error('the disk said no');
      return real(rec as never, v);
    }) as never;
    await expect(erase()).rejects.toThrow('the disk said no');
    expect(JSON.stringify(await stored('alice', 'org-2'))).not.toContain('carol');
  });
});
