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
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { forgetPersonInTeams } from '../../src/services/team/erasure.js';
import { literacyKey } from '../../src/services/team/onboarding.js';
import { readTeamRecord, readTeamRecordWithVersion, updateTeamRecord } from '../../src/services/team/record.js';
import { usesOfTeam, writeUse } from '../../src/services/team/tools-store.js';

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

describe.each(names)('%s', (backend) => {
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
