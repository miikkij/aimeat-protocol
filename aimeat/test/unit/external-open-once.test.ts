/**
 * @file test/unit/external-open-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that names the outsider accounts open past their last day (security review
 *   portion 72, item 8): one incident on the Security page with each account and the address of the page
 *   where it is closed, and no account changed. The usage case: a node with none gets no incident. The
 *   edge cases: an account the operator opened with more days, one still closed, one the hourly round has
 *   not closed yet, one that was erased, and a second start.
 * @usage cd aimeat && pnpm exec vitest run test/unit/external-open-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72, item 8).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { EXTERNAL_GAII, markExternal } from '../../src/services/account/external.js';
import { closeEndedExternals } from '../../src/services/account/external-round.js';
import { EXTERNAL_OPEN_KEY, reportOpenExternalsOnce } from '../../src/services/account/external-open-once.js';
import { reactivateOwner } from '../../src/services/owner/lifecycle.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { forgetPersonInIncidents } from '../../src/services/incident/erasure.js';

const NODE = 'here.example';
const config = { nodeId: NODE, baseUrl: 'https://here.example' } as AimeatConfig;
const DAY = 86_400_000;
const PAST = new Date(Date.now() - 3 * DAY).toISOString();
let s: Storage;

const account = (name: string) => s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: PAST } as never);
/** An outsider whose last day was PAST, as an older version stored it. */
const outsider = async (name: string) => {
  await account(name);
  await s.setMemory({
    key: `external.${name}`, ownerGaii: EXTERNAL_GAII, value: { organisms: ['org-1'], at: PAST, until: PAST }, visibility: 'private',
    tags: ['external-account'], ttlHours: null, version: 1, createdAt: PAST, updatedAt: PAST,
  });
};
const incidents = async () => (await listSecurityIncidents(s, config)).items;

beforeEach(() => { s = new SqliteStorage(':memory:') as unknown as Storage; });

describe('outsider accounts open past their last day', () => {
  it('one incident names each of them and the page, and closes none', async () => {
    for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await outsider(name);
    await account('frank');
    await closeEndedExternals(s);
    // Opened again after their last day, as an older version let another party do.
    for (const name of ['alice', 'bob', 'carol']) await reactivateOwner(s, name);
    // Carol has more days now, erin's account is gone, dave stays closed.
    await markExternal(s, 'carol', { days: 30, organismId: null });
    await s.deleteOwner('erin');

    expect(await reportOpenExternalsOnce(s, config)).toEqual([`alice@${NODE}`, `bob@${NODE}`]);
    const [i, ...rest] = await incidents();
    expect(rest).toHaveLength(0);
    expect(i).toMatchObject({ type: 'external_accounts_open', source: 'boot', status: 'open', params: { count: '2', page: 'https://here.example/v1/admin?tab=owners' } });
    expect(i!.params!.accounts).toBe(`alice@${NODE} (${PAST.slice(0, 10)}), bob@${NODE} (${PAST.slice(0, 10)})`);
    expect(i!.detail).toContain('https://here.example/v1/admin?tab=owners');
    for (const name of ['alice', 'bob', 'carol']) expect((await s.getOwner(name))?.disabledAt ?? null).toBeNull();
    expect((await s.getOwner('dave'))?.disabledAt).toBeTruthy();

    // The next start asks nothing, also when the operator deleted the incident.
    expect(await reportOpenExternalsOnce(s, config)).toBeNull();
    expect(await incidents()).toHaveLength(1);

    // An erasure takes the name out of both texts.
    await forgetPersonInIncidents(s, { nodeId: NODE }, { name: 'alice', ghii: `alice@${NODE}` }, 'erased:abc');
    expect(JSON.stringify(await incidents())).not.toContain(`alice@${NODE}`);
  });

  it('usage: a node with none gets no incident, and the step has run', async () => {
    await account('frank');
    await outsider('dave');
    // Dave's day has passed and no round has run yet: the round closes him, and there is nothing to ask.
    expect(await reportOpenExternalsOnce(s, config)).toEqual([]);
    expect(await incidents()).toHaveLength(0);
    expect(await s.getMemory(`system@${NODE}`, EXTERNAL_OPEN_KEY)).toBeTruthy();
    expect(await closeEndedExternals(s)).toBe(1);
  });
});
