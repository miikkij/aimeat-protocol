/**
 * @file test/unit/dev-grant-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notice of an invitation to build an app (services/app/dev-grant-notice.ts): once for a
 *   new right, again when the level changes, not again for the same right, not to a person who blocked the
 *   inviter, and at most DEV_GRANT_NOTICE_LIMIT from one account to one person. The right itself is given
 *   every time.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dev-grant-notice.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { setAppBuilder, removeAppBuilder } from '../../src/services/app/dev-grant-ops.js';
import { getDevGrant } from '../../src/services/app-rights/dev-grant.js';
import { DEV_GRANT_NOTICE_LIMIT } from '../../src/services/app/dev-grant-notice.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const REF = { owner: 'alice', filename: 'club.html' };
let w: TeamWorld;
beforeEach(async () => {
  w = await makeTeamWorld();
  await w.app('alice', REF.filename, 'Club');
});

const invite = async (level: string, who = 'bob'): Promise<void> => {
  const out = await setAppBuilder(w.storage, w.config, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, REF, who, { level });
  expect(out.ok).toBe(true);
};
const told = async (who = 'bob'): Promise<number> => (await w.notices(who, 'app_dev_grant')).length;

describe('the invitation to build an app', () => {
  it('rings once for the same right given again', async () => {
    for (let i = 0; i < 5; i++) await invite('drafter');
    expect(await told()).toBe(1);
    expect(await getDevGrant(w.storage, 'alice/club.html', 'bob')).toBe(20);
  });

  it('usage: a change of level is told, and so is a right given again after it was taken back', async () => {
    await invite('drafter');
    await invite('publisher');
    expect(await told()).toBe(2);
    await removeAppBuilder(w.storage, w.config, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, REF, 'bob');
    await invite('publisher');
    expect(await told()).toBe(3);
  });

  it('usage: each invited person is told', async () => {
    await invite('drafter', 'bob');
    await invite('drafter', 'carol');
    expect([await told('bob'), await told('carol')]).toEqual([1, 1]);
  });

  it('a person who blocked the inviter gets the right and no notice', async () => {
    await w.storage.setContactState(w.ghii('bob'), w.ghii('alice'), 'blocked');
    await invite('drafter');
    expect(await told()).toBe(0);
    expect(await getDevGrant(w.storage, 'alice/club.html', 'bob')).toBe(20);
  });

  it('two levels in turns ring at most as many times as the limit says', async () => {
    for (let i = 0; i < DEV_GRANT_NOTICE_LIMIT.max + 4; i++) await invite(i % 2 ? 'drafter' : 'publisher', 'dave');
    expect(await told('dave')).toBe(DEV_GRANT_NOTICE_LIMIT.max);
    expect(await getDevGrant(w.storage, 'alice/club.html', 'dave')).toBe(20);
  });
});
