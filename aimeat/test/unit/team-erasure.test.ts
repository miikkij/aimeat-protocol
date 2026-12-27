/**
 * @file test/unit/team-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account takes the person's name out of the records a team keeps
 *   (services/team/erasure.ts): the team record, the onboarding record and the apps the team uses, on
 *   each provider. The next holder of the name gets nothing from them, and the usage cases hold: what
 *   was decided and when stays, another member's entries stay as they were, and a text that mentions
 *   the name is left as it was written.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-erasure.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-27 — An archived team, and a copy of the team record that decides nothing now
 *     (security review portion 80).
 *   v1.2.0 — 2026-12-27 — The records in the bin, a deleted team record included, and every kept version of a
 *     record, also past the newest 200 (security review portion 80).
 *   v1.1.0 — 2026-12-26 — The work records that others wrote: whose they are, what stays, the line, an edit
 *     beside the erasure and the earlier versions (security review portion 80).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { organismArchiveOp } from '../../src/services/organism/operations/archive-op.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { forgetPersonInTeams } from '../../src/services/team/erasure.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { literacyKey } from '../../src/services/team/onboarding.js';
import { readTeamRecord, readTeamRecordWithVersion, teamRecordKey, updateTeamRecord } from '../../src/services/team-record/record.js';
import { memoryVersionPages } from '../../src/storage/memory-pages.js';
import { usesOfTeam, writeUse } from '../../src/services/team-record/tools-store.js';

requirePostgresWhenAsked('team-erasure');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const AT = '2026-12-01T10:00:00.000Z';
const LATER = '2099-01-01T00:00:00.000Z';

/** A team bob leads, whose records name alice and bob side by side in every field that holds an account. */
async function team(s: Storage, p: People): Promise<string> {
  const lead = callerFromAuth({ sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] }, NODE, s);
  const made = await teamSetupForCaller({ storage: s, config }, lead, { dry_run: false, teams: [{ name: 'Harbour project', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  const id = made.teams[0].organism_id!;
  await updateTeamRecord(s, config, id, t => {
    t.leadsPending = [{ invitation: 'name:1', who: p.alice }, { invitation: 'name:2', who: 'dora' }];
    t.until = { [`account:${p.alice}`]: '2027-01-01', 'account:dora': '2027-01-01' };
    t.noticed = { [`account:${p.alice}`]: AT, [`last-lead:account:${p.alice}`]: AT };
    t.startWeekly = { by: p.alice, at: AT };
    t.partOf = { organism_id: 'unit', by: p.alice, at: AT, blockers: true, decisions: false };
    t.parts = [{ organism_id: 'x', state: 'active', by: p.alice, at: AT }, { organism_id: 'y', state: 'asked', by: p.bob, at: AT }];
    t.forTeams = [{ id: 'd1', by: p.alice, at: AT }];
    t.intake = { takes: `what ${p.alice} wrote`, terms: [{ id: 't', text: 'Contract signed' }], receivers: [p.alice, p.bob], by: p.alice, at: AT };
    t.incoming = [{
      id: 'w', organism_id: 'x', item: 'i', rev: 1, state: 'taken', by: p.alice, at: AT, changed_at: AT,
      returns: [{ at: AT, by: p.alice, reason: 'no date', checks: [] }], decided: { by: p.bob, who: p.alice, at: AT },
    }];
  });
  const read = (await readTeamRecordWithVersion(s, id))!;
  await s.setMemory({
    key: literacyKey(id), ownerGaii: read.ownerGaii, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
    value: {
      type: 'aimeat.team-ai-literacy/v1',
      entries: [
        { account: p.alice, at: AT, skill: null, skill_version: null, via: 'ai', by: p.star },
        { account: p.bob, at: AT, skill: null, skill_version: null, via: 'person', by: p.bobGhii },
      ],
      tool_answers: [{ account: p.alice, at: AT }],
    },
  });
  await writeUse(s, id, 'app-1', () => ({ organism_id: id, app_id: 'app-1', by: p.alice, at: AT, note: 'Weekly hours', everyone: { by: p.alice, at: AT } }));
  await writeUse(s, id, 'app-2', () => ({ organism_id: id, app_id: 'app-2', by: p.bob, at: AT }));
  return id;
}
const everything = async (s: Storage, id: string) => {
  const read = (await readTeamRecordWithVersion(s, id))!;
  return { team: read.team, onboarding: (await s.getMemory(read.ownerGaii, literacyKey(id)))!.value as { entries: { account: string; by: string }[] }, uses: await usesOfTeam(s, id) };
};

type Work = Record<string, Record<string, unknown>>;
/** Records bob wrote in the team's work spaces, as a workspace stores them; answers a reader of them all. */
async function work(s: Storage, p: People, id: string, records: Work, at = AT): Promise<() => Promise<Work>> {
  const ws = (await readTeamRecord(s, id))!.workspaces;
  const keyOf = (rel: string): string => {
    const [place, name] = rel.split('/') as ['items' | 'decisions' | 'waiting', string];
    return `organism.${id}.w.${ws[place === 'items' ? 'shared' : place]}.shared.${place}.${name}`;
  };
  for (const [rel, value] of Object.entries(records)) {
    await s.setMemory({ key: keyOf(rel), ownerGaii: p.bobGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 3, createdAt: AT, updatedAt: at });
  }
  return async () => Object.fromEntries(await Promise.all(Object.keys(records).map(async (rel): Promise<[string, Record<string, unknown>]> =>
    [rel, (await s.getMemory(p.bobGhii, keyOf(rel)))!.value as Record<string, unknown>])));
}

describe.each(names)('%s', (backend) => {
  it('work that others gave the person says so no more, in every copy, and the words stay', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const organism = (await s.getOrganism(id))!;
    await addOrganismMember(s, config, { organism, inviterGhii: p.bob, inviteeRaw: p.alice, role: 'member', workspaces: [] });
    const notes = `${p.alice} knows the supplier`;
    const typed = p.alice.toUpperCase();
    const read = await work(s, p, id, {
      'items/a.latest': { id: 'a', title: 'Order the parts', owner: p.alice, notes, status: 'open' },
      'items/a.version.1': { id: 'a', title: 'Order parts', owner: p.alice },
      'items/b.draft': { id: 'b', title: 'Book the hall', owner: typed },
      'items/c.latest': { id: 'c', title: 'Pay the rent', owner: p.bob },
      'decisions/d': { id: 'd', title: 'Supplier', decision: 'Harbour Oy', by: p.aliceGhii, shared_by: p.alice },
      'waiting/w.latest': { id: 'w', title: 'Approve the order', kind: 'approve', for: p.alice, by: p.star },
    });

    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();

    const kept = await read();
    const gone = kept['items/a.latest'].owner;
    expect(gone).toMatch(/^erased:/);
    expect(kept).toEqual({
      'items/a.latest': { id: 'a', title: 'Order the parts', owner: gone, notes, status: 'open' },
      'items/a.version.1': { id: 'a', title: 'Order parts', owner: gone },
      'items/b.draft': { id: 'b', title: 'Book the hall', owner: gone },
      'items/c.latest': { id: 'c', title: 'Pay the rent', owner: p.bob },
      'decisions/d': { id: 'd', title: 'Supplier', decision: 'Harbour Oy', by: gone, shared_by: gone },
      'waiting/w.latest': { id: 'w', title: 'Approve the order', kind: 'approve', for: gone, by: gone },
    });
    const ws = (await readTeamRecord(s, id))!.workspaces.shared;
    const row = (await s.getMemory(p.bobGhii, `organism.${id}.w.${ws}.shared.items.a.latest`))!;
    // The next version, so an edit made from the version before is refused and not lost; the time of the work stays.
    expect([row.version, row.updatedAt]).toEqual([4, AT]);
  });

  it('usage: a name typed another way in a team the person was never in is somebody else\'s', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const typed = p.alice.toUpperCase();
    const read = await work(s, p, id, { 'items/b.latest': { id: 'b', title: 'Book the hall', owner: typed } });
    await eraseOwner(s, NODE, p.alice, config);
    expect((await read())['items/b.latest'].owner).toBe(typed);
  });

  it('usage: work written after the line belongs to the next holder of the name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const old = await work(s, p, id, { 'items/old.latest': { id: 'old', title: 'Old', owner: p.alice } });
    const later = await work(s, p, id, { 'items/new.latest': { id: 'new', title: 'New', owner: p.alice } }, LATER);
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one', { line: '2027-01-01T00:00:00.000Z' });
    expect((await old())['items/old.latest'].owner).toBe('erased:one');
    expect((await later())['items/new.latest'].owner).toBe(p.alice);
  });

  it('an edit of the record beside the erasure is kept, and the earlier versions lose the name too', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const read = await work(s, p, id, { 'items/a.latest': { id: 'a', title: 'First', owner: p.alice } });
    const key = `organism.${id}.w.${(await readTeamRecord(s, id))!.workspaces.shared}.shared.items.a.latest`;
    const real = s.setMemoryIfVersion.bind(s);
    let edited = false;
    s.setMemoryIfVersion = async (record, version) => {
      if (record.key === key && !edited) {
        edited = true;
        const live = (await s.getMemory(p.bobGhii, key))!;
        await s.setMemory({ ...live, value: { id: 'a', title: 'Second', owner: p.alice }, version: live.version + 1, trackable: true });
      }
      return real(record, version);
    };
    try {
      await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one');
    } finally { s.setMemoryIfVersion = real; }
    expect(edited).toBe(true);
    expect(await read()).toEqual({ 'items/a.latest': { id: 'a', title: 'Second', owner: 'erased:one' } });

    const live = (await s.getMemory(p.bobGhii, key))!;
    await s.setMemory({ ...live, value: { id: 'a', title: 'Third', owner: p.bob }, version: live.version + 1, trackable: true });
    await s.setMemory({ ...live, value: { id: 'a', title: 'Fourth', owner: p.alice }, version: live.version + 2, trackable: true });
    await s.setMemory({ ...live, value: { id: 'a', title: 'Fifth', owner: p.bob }, version: live.version + 3, trackable: true });
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:two');
    const versions = await s.listMemoryHistory(p.bobGhii, key);
    expect(versions.map(v => (v.value as { owner: string }).owner)).not.toContain(p.alice);
    expect(versions.find(v => (v.value as { title: string }).title === 'Fourth')).toMatchObject({ value: { owner: 'erased:two' } });
    expect((await read())['items/a.latest']).toEqual({ id: 'a', title: 'Fifth', owner: p.bob });
  });

  /** The one row at a key in the bin. */
  const binned = async (s: Storage, key: string) => (await s.listAllDeletedMemory({ prefix: key, limit: 10 })).items.find(r => r.key === key);
  const itemKey = async (s: Storage, id: string, name: string) => `organism.${id}.w.${(await readTeamRecord(s, id))!.workspaces.shared}.shared.items.${name}`;

  it('work in the bin says so no more either, stays in the bin as it was, and its words stay', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const notes = `${p.alice} knows the supplier`;
    await work(s, p, id, {
      'items/a.latest': { id: 'a', title: 'Order the parts', owner: p.alice, notes },
      'items/c.latest': { id: 'c', title: 'Pay the rent', owner: p.bob },
    });
    const [a, c] = [await itemKey(s, id, 'a.latest'), await itemKey(s, id, 'c.latest')];
    for (const key of [a, c]) await s.deleteMemory(p.bobGhii, key, p.bobGhii);
    const [aWas, cWas] = [(await binned(s, a))!, (await binned(s, c))!];

    await eraseOwner(s, NODE, p.alice, config);

    const row = (await binned(s, a))!;
    const gone = (row.value as { owner: string }).owner;
    expect(gone).toMatch(/^erased:/);
    expect(row).toEqual({ ...aWas, version: aWas.version + 1, value: { id: 'a', title: 'Order the parts', owner: gone, notes } });
    expect(await binned(s, c), 'another member\'s record').toEqual(cWas);
    expect(await s.getMemory(p.bobGhii, a), 'still deleted').toBeNull();
    expect(await s.restoreMemory(p.bobGhii, a)).toBe(true);
    expect((await s.getMemory(p.bobGhii, a))!.value).toEqual(row.value);
  });

  it('a deleted team record comes back without the name, and so does the work of its team', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const read = await work(s, p, id, { 'items/a.latest': { id: 'a', title: 'Order the parts', owner: p.alice } });
    const holder = (await readTeamRecordWithVersion(s, id))!.ownerGaii;
    const keys = [`organism.${id}.meta.team`, literacyKey(id)];
    for (const key of keys) await s.deleteMemory(holder, key, p.bobGhii);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await readTeamRecord(s, id), 'the team record stays in the bin').toBeNull();
    for (const key of keys) expect(await s.restoreMemory(holder, key)).toBe(true);
    const kept = await everything(s, id);
    expect(JSON.stringify([kept.team, kept.onboarding]).replaceAll(`what ${p.alice} wrote`, '')).not.toContain(p.alice);
    expect(kept.team).toMatchObject({ leadsPending: [{ who: 'dora' }], until: { 'account:dora': '2027-01-01' }, intake: { takes: `what ${p.alice} wrote`, receivers: [p.bob] } });
    expect((await read())['items/a.latest'].owner).toMatch(/^erased:/);
  });

  it('an archived team loses the name where it is, stays archived, and comes back without it', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const read = await work(s, p, id, { 'items/a.latest': { id: 'a', title: 'Order the parts', owner: p.alice } });
    const holder = (await readTeamRecordWithVersion(s, id))!.ownerGaii;
    const lead = { principal: p.bobGhii, ownerName: p.bob, roles: ['owner'], scopes: [] };
    const archive = (action: 'archive' | 'unarchive') => organismArchiveOp({ storage: s, config }, lead, id, action, { level: 'organism' });
    expect(await archive('archive')).toMatchObject({ ok: true });
    const was = (await s.getMemory(holder, teamRecordKey(id)))!;
    await eraseOwner(s, NODE, p.alice, config);
    expect(await readTeamRecord(s, id), 'the team stays archived').toBeNull();
    const now = (await s.getMemory(holder, teamRecordKey(id)))!;
    expect({ ...now, value: null }).toEqual({ ...was, value: null, version: was.version + 1 });
    expect(await archive('unarchive')).toMatchObject({ ok: true });
    const kept = await everything(s, id);
    expect(JSON.stringify([kept.team, kept.onboarding]).replaceAll(`what ${p.alice} wrote`, '')).not.toContain(p.alice);
    expect(kept.team).toMatchObject({ leadsPending: [{ who: 'dora' }], until: { 'account:dora': '2027-01-01' }, intake: { takes: `what ${p.alice} wrote`, receivers: [p.bob] } });
    expect((await read())['items/a.latest']).toMatchObject({ title: 'Order the parts', owner: expect.stringMatching(/^erased:/) as string });
  });

  it('a copy of the team record that decides nothing now loses the name too', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const live = (await s.getMemory((await readTeamRecordWithVersion(s, id))!.ownerGaii, teamRecordKey(id)))!;
    await s.setMemory({ ...live, ownerGaii: `dora@${NODE}`, version: 1 });
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one');
    const copy = (await s.getMemory(`dora@${NODE}`, teamRecordKey(id)))!;
    expect(copy.value).toMatchObject({ until: { 'account:dora': '2027-01-01' }, intake: { receivers: [p.bob], by: 'erased:one' } });
  });

  it('a record that is restored beside the erasure loses the name as a live one', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const read = await work(s, p, id, { 'items/a.latest': { id: 'a', title: 'First', owner: p.alice } });
    const key = await itemKey(s, id, 'a.latest');
    await s.deleteMemory(p.bobGhii, key, p.bobGhii);
    const real = s.rewriteBinnedMemory.bind(s);
    s.rewriteBinnedMemory = async (record) => {
      if (record.key === key) await s.restoreMemory(p.bobGhii, key);
      return real(record);
    };
    try {
      await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one');
    } finally { s.rewriteBinnedMemory = real; }
    expect(await read()).toEqual({ 'items/a.latest': { id: 'a', title: 'First', owner: 'erased:one' } });
  });

  it('usage: work in the bin that was written after the line belongs to the next holder of the name', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    await work(s, p, id, { 'items/new.latest': { id: 'new', title: 'New', owner: p.alice } }, LATER);
    const key = await itemKey(s, id, 'new.latest');
    await s.deleteMemory(p.bobGhii, key, p.bobGhii);
    const was = await binned(s, key);
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one', { line: '2027-01-01T00:00:00.000Z' });
    expect(await binned(s, key)).toEqual(was);
  });

  it('every kept version loses the name, also past the newest 200, of a live record and of one in the bin', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const names = ['live.latest', 'deleted.latest'];
    await work(s, p, id, Object.fromEntries(names.map(n => [`items/${n}`, { id: n, title: 'v0', owner: p.alice }])));
    const keys = await Promise.all(names.map(n => itemKey(s, id, n)));
    for (const key of keys) {
      const first = (await s.getMemory(p.bobGhii, key))!;
      await s.transaction(async () => {
        for (let n = 1; n <= 405; n++) await s.setMemory({ ...first, value: { id: key, title: `v${n}`, owner: n % 2 ? p.bob : p.alice }, trackable: true });
      });
    }
    await s.deleteMemory(p.bobGhii, keys[1]!, p.bobGhii);
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one');
    for (const key of keys) {
      const owners: string[] = [], titles: string[] = [];
      for await (const page of memoryVersionPages(s, p.bobGhii, key, 100)) {
        for (const v of page) { owners.push((v.value as { owner: string }).owner); titles.push((v.value as { title: string }).title); }
      }
      expect(owners.length, 'more than the newest 200').toBeGreaterThan(400);
      expect([...new Set(owners)].sort(), key).toEqual([p.bob, 'erased:one'].sort());
      expect(new Set(titles).size, 'each version is read once').toBe(titles.length);
    }
  }, 60_000);

  it('the name goes from every record of the team, and what was done and when stays', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);

    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();

    const kept = await everything(s, id);
    const gone = kept.team.partOf!.by;
    expect(gone).toMatch(/^erased:/);
    expect(JSON.stringify(kept).replaceAll(`what ${p.alice} wrote`, '')).not.toContain(p.alice);
    expect(kept.team).toMatchObject({
      leadsPending: [{ who: 'dora' }], until: { 'account:dora': '2027-01-01' }, noticed: {}, forTeams: [{ id: 'd1', by: gone, at: AT }],
      parts: [{ state: 'active', by: gone, at: AT }, { state: 'asked', by: p.bob, at: AT }],
      intake: { takes: `what ${p.alice} wrote`, receivers: [p.bob], by: gone },
      incoming: [{ state: 'taken', by: gone, returns: [{ by: gone, reason: 'no date' }], decided: { by: p.bob, who: gone, at: AT } }],
    });
    expect(kept.team.startWeekly).toBeUndefined();
    expect(kept.onboarding.entries).toMatchObject([{ account: gone, by: gone, at: AT }, { account: p.bob, by: p.bobGhii }]);
    expect(kept.uses.find(u => u.app_id === 'app-1')).toMatchObject({ by: gone, note: 'Weekly hours', everyone: { by: gone, at: AT } });
    expect(kept.uses.find(u => u.app_id === 'app-2')).toMatchObject({ by: p.bob });
  });

  it('usage: another account\'s erasure changes nothing here, and nothing is written', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    const before = await everything(s, id);
    const version = (await readTeamRecordWithVersion(s, id))!.version;
    const longer = `x-${p.alice}`;
    expect(await forgetPersonInTeams(s, config, { name: longer, ghii: `${longer}@${NODE}` }, 'erased:other')).toBe(0);
    expect(await everything(s, id)).toEqual(before);
    expect((await readTeamRecordWithVersion(s, id))!.version).toBe(version);
  });

  it('usage: what the next holder of the name did after the line stays theirs', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const id = await team(s, p);
    await updateTeamRecord(s, config, id, t => { t.forTeams = [{ id: 'old', by: p.alice, at: AT }, { id: 'new', by: p.alice, at: LATER }]; });
    await forgetPersonInTeams(s, config, { name: p.alice, ghii: p.aliceGhii }, 'erased:one', { line: '2027-01-01T00:00:00.000Z' });
    expect((await readTeamRecord(s, id))!.forTeams).toEqual([{ id: 'old', by: 'erased:one', at: AT }, { id: 'new', by: p.alice, at: LATER }]);
  });
});
