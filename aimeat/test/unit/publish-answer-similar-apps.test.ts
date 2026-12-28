/**
 * @file test/unit/publish-answer-similar-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The similar apps in the answer of an app's first publish (services/app/similar.ts
 *   similarStep) are the ones the publisher may see: an agent the organism does not admit and a builder
 *   who is not a member get no app that is opened to the organism only, while the owner in person, an
 *   admitted agent and an app that publishes for the owner get it as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-answer-similar-apps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88, F-1).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { publishApp } from '../../src/services/app/publish.js';
import { APP_DEV_LEVELS, putBlanketGrant } from '../../src/services/app-rights/dev-grant.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const WORDS = 'Log the working hours of a customer project.';
const PAGE = Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Hours</title></head><body><main>Hours</main></body></html>');
let w: TeamWorld;
let org = '';

async function app(owner: string, filename: string, access: string): Promise<void> {
  const at = new Date().toISOString();
  await w.storage.createApp({
    ownerGaii: w.ghii(owner), ownerName: owner, filename, versionNumber: 1, manifest: { name: 'Hour log', description: WORDS, tags: [] },
    mimeType: 'text/html', size: 6, payload: Buffer.from('<html>').toString('base64'), publicRead: true, access, createdAt: at, updatedAt: at,
  } as never);
}

/** The apps the answer names when `caller` publishes a new app of `owner`. */
async function named(caller: string, owner = 'alice', over: { publishingApp?: string } = {}): Promise<string[]> {
  const out = await publishApp(w.storage, w.config, {
    ownerName: owner, ownerGhii: w.ghii(owner), callerGaii: caller, ...over, filename: 'my-hours.html', data: PAGE, mimeType: 'text/html',
    requested: { name: 'Hours', description: WORDS }, roadmap: 'The first version.', source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
  if (!('nextSteps' in out)) throw new Error(JSON.stringify(out));
  return ((out.nextSteps?.similar_apps ?? []) as { app: string }[]).map(r => r.app).sort();
}
const admits = (agents: string[]) => w.storage.updateOrganism(org, { agentAccess: 'listed', agentGaiis: agents });

/** alice leads the organism, where carol is a member; bob is not. carol opened one app to it and one to everybody signed in. */
beforeEach(async () => {
  w = await makeTeamWorld({ contentRiskMode: 'off', appAssetProbe: false } as never);
  org = await w.team('alice', 'Harbour project');
  await w.join(org, 'alice', 'carol');
  await app('carol', 'team-hours.html', `organism:${org}`);
  await app('carol', 'open-hours.html', 'signed-in');
});

describe('the similar apps in the answer of a first publish', () => {
  it('leave out an organism\'s app for an agent the organism does not admit', async () => {
    await admits([]);
    expect(await named(`claude#${w.ghii('alice')}`)).toEqual(['carol/open-hours.html']);
  });

  it('leave out an organism\'s app for a builder who is not a member, and for the builder\'s agent', async () => {
    await putBlanketGrant(w.storage, { owner: 'alice', grantee: 'bob', level: APP_DEV_LEVELS.publisher,grantedBy: 'alice' });
    expect(await named(w.ghii('bob'))).toEqual(['carol/open-hours.html']);
    await w.join(org, 'alice', 'dave');
    await putBlanketGrant(w.storage, { owner: 'dave', grantee: 'bob', level: APP_DEV_LEVELS.publisher,grantedBy: 'dave' });
    expect(await named(`claude#${w.ghii('bob')}`, 'dave')).toEqual(['alice/my-hours.html', 'carol/open-hours.html']);
  });

  it('name no other app of the app\'s owner to a builder, as they name none to the owner', async () => {
    await app('alice', 'old-hours.html', 'signed-in');
    await putBlanketGrant(w.storage, { owner: 'alice', grantee: 'bob', level: APP_DEV_LEVELS.publisher,grantedBy: 'alice' });
    expect(await named(w.ghii('bob'))).toEqual(['carol/open-hours.html']);
  });

  it('name the organism\'s app to the owner in person', async () => {
    await admits([]);
    expect(await named(w.ghii('alice'))).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
  });

  it('name it to an agent on the organism\'s list, and to every agent of a member when the organism keeps no list', async () => {
    await admits([`claude#${w.ghii('alice')}`]);
    expect(await named(`claude#${w.ghii('alice')}`)).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
    await w.storage.updateOrganism(org, { agentAccess: 'all', agentGaiis: [] });
    await w.storage.deleteApp(w.ghii('alice'), 'my-hours.html');
    expect(await named(`claude#${w.ghii('alice')}`)).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
  });

  it('name it to an app that publishes for the owner, under a grant or as an ecosystem app', async () => {
    await admits([]);
    expect(await named(w.ghii('alice'), 'alice', { publishingApp: 'bob/tool.html' })).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
    await w.storage.deleteApp(w.ghii('alice'), 'my-hours.html');
    expect(await named(`eco:desk#${w.ghii('alice')}`)).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
  });

  it('name it to a builder who is a member of the organism', async () => {
    await putBlanketGrant(w.storage, { owner: 'alice', grantee: 'bob', level: APP_DEV_LEVELS.publisher,grantedBy: 'alice' });
    await w.join(org, 'alice', 'bob');
    expect(await named(w.ghii('bob'))).toEqual(['carol/open-hours.html', 'carol/team-hours.html']);
  });
});
