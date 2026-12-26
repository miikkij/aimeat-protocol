/**
 * @file test/unit/internet-opening-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opening one app to the internet on a node that shows its content to signed-in accounts
 *   (services/internet-opening/), on real storage:
 *     - an operator's approval opens the forms the request showed, and a decision that names a request
 *       which another one replaced is refused;
 *     - an opening that moved with its app opens the moved app, not the former owner's next one;
 *     - the list of openings holds every opening, whatever other accounts store under the same prefix;
 *     - the hourly pass leaves an opening that was approved while the pass ran;
 *     - the right to open without an operator ends with the account that got it.
 *   Each has its designed use beside it.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/internet-opening-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-4f6c1f22be, F-8820449fa7, F-ca569e37a0,
 *     F-0ceccabec0 and F-f94ca0f520).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { NotifAction } from '../../src/services/notify.js';
import { decideOpening, requestOpening, setTrustedOpener, directOpening, type OpeningActor } from '../../src/services/internet-opening/opening-service.js';
import { onAppVersionPublished, sweepOpenings } from '../../src/services/internet-opening/opening-version.js';
import { isAppOpenToInternet, openingOfApp, refreshOpenings } from '../../src/services/internet-opening/opening-registry.js';
import { operatorOpeningsList } from '../../src/services/internet-opening/opening-view.js';
import { listOpenings, readOpeners, readOpening } from '../../src/services/internet-opening/opening-store.js';
import { openingKey, openingOwner, type IntakeFormRef } from '../../src/services/internet-opening/opening-types.js';
import { attachUnder } from '../../src/services/app-domains/internal/policy.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'closed.example', FILE = 'page.html', ORG = 'org-1', WS = 'ws-1';
const OLD = '2026-01-01T00:00:00.000Z';
const config = {
  nodeId: NODE, baseUrl: 'https://closed.example', contentAccess: 'signed-in', appInternetOpening: 'operator',
  appInternetOpeningMaxDays: 90, appDomainsPolicy: 'operator',
} as unknown as AimeatConfig;
const consent: IntakeFormRef = { org: ORG, ws: WS, formId: 'consent' };
const survey: IntakeFormRef = { org: ORG, ws: WS, formId: 'survey' };
const actorOf = (name: string, operator = false): OpeningActor => ({ principal: `${name}@${NODE}`, owner: name, operator });
const alice = actorOf('alice'), opal = actorOf('opal', true);
let s: Storage;
const ctx = () => ({ storage: s, config });

async function account(name: string, createdAt = OLD, roles = ['owner']): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt });
  await s.createGHII({
    ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt,
  });
}

const publish = (owner: string, versionNumber: number, intake: IntakeFormRef[] = [], filename = FILE) => s.createApp({
  ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber,
  manifest: { name: filename, description: 'x', version: String(versionNumber), category: 'tool', tags: [], authorDisplay: owner, usesCortex: [], intake },
  mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(),
});
/** Publish a version the way the publish service does: the version, then what happens to its opening. */
async function publishVersion(owner: string, version: number, intake: IntakeFormRef[]): Promise<void> {
  await publish(owner, version, intake);
  await onAppVersionPublished(ctx(), { ownerName: owner, filename: FILE, version, by: `${owner}@${NODE}`, intake });
}
const ask = (reason = 'For the event guests', days = 10) => requestOpening(ctx(), alice, { filename: FILE, reason, days });
/** An operator's decision, with a body as the route takes it (`requested_at`). */
const decide = ({ requested_at: requestedAt, ...input }: Record<string, unknown> = {}) =>
  decideOpening(ctx(), opal, { owner: 'alice', filename: FILE, decision: 'approve', ...input, ...(requestedAt ? { requestedAt } : {}) });
const formIds = (forms: IntakeFormRef[] | undefined) => (forms ?? []).map(f => f.formId);
/** The Approve button's body in each notice of `type` that the operator has, the oldest first. */
async function approveBodies(type: string): Promise<Array<Record<string, unknown>>> {
  return (await s.listMemory(`opal@${NODE}`, { prefix: 'notif.' }))
    .map(r => r.value as { type: string; createdAt?: string; actions?: NotifAction[] })
    .filter(v => v.type === type)
    .flatMap(v => (v.actions ?? []).flatMap(a => (a.kind === 'api' && a.id === 'approve' ? [a.body ?? {}] : [])));
}

beforeEach(async () => {
  setThisNodeId(NODE);
  s = new SqliteStorage(':memory:') as unknown as Storage;
  await account('alice');
  await account('bob');
  await account('opal', OLD, ['owner', 'operator']);
  await s.createOrganism({
    id: ORG, name: 'Club', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: OLD, updatedAt: OLD,
  } as never);
  await s.createMembership({ id: 'm-1', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: OLD } as never);
  await s.setMemory({
    key: `organism.${ORG}.meta.workspaces`, ownerGaii: `alice@${NODE}`, value: { workspaces: [{ id: WS, name: 'Work', createdBy: 'alice' }] },
    visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: OLD, updatedAt: OLD,
  });
  await refreshOpenings(ctx());
});

describe('an operator approves what the request showed', () => {
  it('forms that a version added while the request waited wait for a decision of their own', async () => {
    await publish('alice', 1, [consent]);
    expect((await ask()).ok).toBe(true);
    await publishVersion('alice', 2, [consent, survey]);

    const done = await decide();
    expect(done.ok && done.data.opening.state).toBe('open');
    const o = (await readOpening(ctx(), 'alice', FILE))!;
    expect(formIds(o.forms)).toEqual(['consent']);
    expect(formIds(o.formsRequest?.forms)).toEqual(['survey']);
    // The operators hear of the forms that wait, and one more decision opens them.
    expect(await approveBodies('internet_opening_forms')).toHaveLength(1);
    expect((await decide({ which: 'forms' })).ok).toBe(true);
    expect(formIds((await readOpening(ctx(), 'alice', FILE))!.forms)).toEqual(['consent', 'survey']);
  });

  it('a form that the newer version left out does not open', async () => {
    await publish('alice', 1, [consent, survey]);
    await ask();
    await publishVersion('alice', 2, [consent]);
    await decide();
    const o = (await readOpening(ctx(), 'alice', FILE))!;
    expect(formIds(o.forms)).toEqual(['consent']);
    expect(o.formsRequest).toBeUndefined();
  });

  it('the button of an earlier notice does not approve a later request', async () => {
    await publish('alice', 1);
    await ask('For the event guests', 5);
    const [first] = await approveBodies('internet_opening_requested');
    await new Promise(r => setTimeout(r, 5));
    await ask('For everybody, much longer', 90);

    const refused = await decide(first);
    expect(refused).toMatchObject({ ok: false, status: 409, code: 'REQUEST_CHANGED' });
    expect((await readOpening(ctx(), 'alice', FILE))!.state).toBe('requested');
    const now = (await readOpening(ctx(), 'alice', FILE))!.request!;
    expect((await decide({ requested_at: now.at })).ok).toBe(true);
    expect((await readOpening(ctx(), 'alice', FILE))!).toMatchObject({ state: 'open', days: 90 });
  });

  it('the button of an approved request approves neither an extension nor added forms', async () => {
    await publish('alice', 1, [consent]);
    await ask();
    const [first] = await approveBodies('internet_opening_requested');
    expect((await decide(first)).ok).toBe(true);
    await new Promise(r => setTimeout(r, 5));
    await publishVersion('alice', 2, [consent, survey]);
    expect(await decide(first)).toMatchObject({ ok: false, status: 409 });
    expect(formIds((await readOpening(ctx(), 'alice', FILE))!.forms)).toEqual(['consent']);
    const [forms] = await approveBodies('internet_opening_forms');
    expect((await decide(forms)).ok).toBe(true);
    expect(formIds((await readOpening(ctx(), 'alice', FILE))!.forms)).toEqual(['consent', 'survey']);
  });

  it('a decision that names no request decides what waits, as before', async () => {
    await publish('alice', 1, [consent]);
    await ask();
    expect(await decide({ decision: 'decline', note: 'Not this week' })).toMatchObject({ ok: true, data: { decided: 'open' } });
    expect(await decide()).toMatchObject({ ok: false, code: 'NOTHING_TO_DECIDE' });
  });
});

describe('an opening that is kept when its app moves', () => {
  const move = () => TRANSFER_STEPS.find(x => x.name === 'internet opening')!.run({
    storage: s, config, from: { ownerGhii: `alice@${NODE}`, ownerName: 'alice' }, to: { ownerGhii: `bob@${NODE}`, ownerName: 'bob' },
    filename: FILE, stableId: 'app_x', choices: { domains: 'remove', opening: 'keep', formerOwner: 'none' }, by: 'x', nodeId: NODE,
    fromRef: `alice/${FILE}`, toRef: `bob/${FILE}`, remaining: [],
  } as MoveCtx);

  it('opens the moved app and not the former owner\'s next app of the same name', async () => {
    await publish('alice', 1);
    await ask();
    await decide();
    expect(isAppOpenToInternet('alice', FILE)).toBe(true);
    await move();
    expect(isAppOpenToInternet('alice', FILE)).toBe(false);
    expect(openingOfApp('bob', FILE)?.id).toBe(`bob/${FILE}`);
    expect((await operatorOpeningsList(ctx())).openings.map(o => o.id)).toEqual([`bob/${FILE}`]);
  });

  it('reads an opening that an earlier move left with the former owner\'s id as the new owner\'s', async () => {
    const at = new Date().toISOString();
    await s.setMemory({
      key: openingKey('bob', FILE), ownerGaii: openingOwner(NODE), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { spec: 'aimeat.internet-opening/v1', id: `alice/${FILE}`, owner: 'bob', filename: FILE, state: 'open', reason: 'x', requestedBy: `alice@${NODE}`,
        requestedAt: at, forms: [], days: 10, until: new Date(Date.now() + 86_400_000).toISOString(), history: [] },
    });
    await refreshOpenings(ctx());
    expect(isAppOpenToInternet('alice', FILE)).toBe(false);
    expect(isAppOpenToInternet('bob', FILE)).toBe(true);
  });
});

it('5000 records of another account under the same prefix hide no opening', async () => {
  await publish('alice', 1);
  await ask();
  await decide();
  const at = new Date().toISOString();
  // 5000 is the most the list read at one time; the default limit of keys is 1000 for each principal.
  await s.transaction(async () => {
    for (let i = 0; i < 5000; i++) {
      await s.setMemory({
        key: `internet.opening.0.${String(i).padStart(4, '0')}`, ownerGaii: `bob@${NODE}`, value: 1, visibility: 'private',
        tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      });
    }
  });
  expect((await listOpenings(ctx())).map(o => o.id)).toEqual([`alice/${FILE}`]);
  await refreshOpenings(ctx());
  expect(isAppOpenToInternet('alice', FILE)).toBe(true);
  expect((await operatorOpeningsList(ctx())).counts.open).toBe(1);
}, 60_000);

describe('the hourly pass', () => {
  it('leaves an opening that an operator approved after the pass read it', async () => {
    await publish('alice', 1);
    await ask();
    const real = s.listAllMemory.bind(s);
    let first = true;
    s.listAllMemory = (async (...a: Parameters<typeof real>) => {
      const page = await real(...a);
      if (first) { first = false; await decide(); }
      return page;
    }) as typeof s.listAllMemory;
    expect(await sweepOpenings(ctx())).toMatchObject({ closed: 0 });
    expect((await readOpening(ctx(), 'alice', FILE))!.state).toBe('open');
  });

  it('closes an opening whose app is gone', async () => {
    await publish('alice', 1);
    await ask();
    await decide();
    await s.deleteApp(`alice@${NODE}`, FILE);
    expect(await sweepOpenings(ctx())).toMatchObject({ closed: 1 });
    expect((await readOpening(ctx(), 'alice', FILE))!).toMatchObject({ state: 'closed', closeReason: 'The app was deleted.' });
  });
});

describe('the right to open without an operator', () => {
  const trust = (owner = 'alice') => setTrustedOpener(ctx(), opal, { owner, allowed: true, reason: 'Runs the campaign pages' });
  const rights = async () => [await directOpening(ctx(), 'alice', false), await attachUnder(ctx(), 'alice', false)];

  it('the account that got it opens an app and adds a domain on its own', async () => {
    expect(await rights()).toEqual([null, null]);
    expect(await trust()).toMatchObject({ ok: true, data: { openers: [{ owner: 'alice' }] } });
    expect(await rights()).toEqual(['trusted-opener', 'trusted-opener']);
    expect((await operatorOpeningsList(ctx())).openers.map(o => o.owner)).toEqual(['alice']);
  });

  it('is removed when the account is erased, and the next holder of the name does not have it', async () => {
    await trust();
    await trust('bob');
    await eraseOwner(s, NODE, 'alice', config);
    expect((await readOpeners(ctx())).openers.map(o => o.owner)).toEqual(['bob']);
    await account('alice', new Date().toISOString());
    expect(await rights()).toEqual([null, null]);
  });

  it('left by an earlier erasure, it is not the next holder\'s and the operators do not read it as theirs', async () => {
    await trust();
    await s.deleteGHII(`alice@${NODE}`);
    await s.deleteOwner('alice');
    await new Promise(r => setTimeout(r, 5));
    await account('alice', new Date().toISOString());
    expect(await rights()).toEqual([null, null]);
    expect((await operatorOpeningsList(ctx())).openers).toEqual([]);
    // An operator who trusts the new holder gives the right to that account.
    await trust();
    expect(await rights()).toEqual(['trusted-opener', 'trusted-opener']);
  });

  it('is not given to an account that is erased while the operator gives it', async () => {
    const real = s.getOwner.bind(s);
    let first = true;
    s.getOwner = async (name: string) => {
      const row = await real(name);
      if (first && name === 'alice') { first = false; await eraseOwner(s, NODE, 'alice', config); }
      return row;
    };
    expect(await trust()).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect((await readOpeners(ctx())).openers).toEqual([]);
  });
});
