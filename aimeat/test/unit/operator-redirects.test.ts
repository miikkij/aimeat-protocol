/**
 * @file test/unit/operator-redirects.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An operator's redirect whose app is deleted, and a label an operator chose whose
 *   publisher is erased (services/subdomain/internal/app-redirects.ts, services/subdomain/held-app-labels.ts; Jouni,
 *   2026-12-22), on real storage:
 *   - the redirect stays as the operator set it, carries when the app went, and each operator gets one
 *     notice; the app's label is released neither by age nor by the owner's limit while it leads there;
 *   - an owner's own forward goes with the app, as before, and no app starts on the node's own domain;
 *   - a label an operator chose for an erased account's app is a publisher's label.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-redirects.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, SubdomainSiteRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import { addressedLabel } from '../../src/services/subdomain/internal/app-redirects.js';
import { apexServesSite } from '../../src/services/subdomain/site-origin.js';
import { createSubdomainSite, deleteSubdomainSite, updateSubdomainSite } from '../../src/services/subdomain/sites.js';
import { holdAppLabels, holdAppLabelsOfErasedAccount, sweepHeldAppLabels } from '../../src/services/subdomain/held-app-labels.js';
import { deleteOwnedApp } from '../../src/services/app/lifecycle.js';
import { moveAppFor } from '../../src/services/app/move-ops.js';

const NODE = 'redirect-node';
const APEX = 'node.redirect.test';
const APPS = `apps.${APEX}`;
const OP = `oscar@${NODE}`;
const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;

async function publish(owner: string, filename: string): Promise<void> {
  const data = Buffer.from(`<!doctype html><title>t</title>${owner}/${filename}`);
  await storage.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename.replace('.html', ''), description: 'd', version: '1.0.0', author: owner, category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  } as never);
}
const label = async (owner: string, filename: string): Promise<string> => (await ensureAppSubdomain(storage, config, owner, filename))!;
const drop = async (owner: string, filename: string) => {
  const gone = await deleteOwnedApp(storage, { ownerName: owner, ownerGhii: `${owner}@${NODE}`, callerGaii: `${owner}@${NODE}`, filename, config });
  expect('refusal' in gone).toBe(false);
};
const redirect = async (subdomain: string, to: string) => {
  const made = await createSubdomainSite(storage, config, { subdomain, kind: 'redirect', target: to }, OP);
  expect(made.ok).toBe(true);
};
const row = (l: string) => storage.getSubdomainSite(l) as Promise<SubdomainSiteRecord>;
const later = (days: number) => new Date(Date.now() + days * DAY);
/** The notices about an empty redirect in one person's bell. */
const notices = async (ghii: string): Promise<Array<{ title: string; body: string; link?: string }>> =>
  (await storage.listMemory(ghii, { prefix: 'notif.' })).map(m => m.value as { type: string; title: string; body: string; link?: string })
    .filter(n => n.type === 'subdomain_redirect_empty');

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true,
    contentAccess: 'open', appHeldLabelDays: 90, appHeldLabelsPerOwner: 20,
  } as AimeatConfig;
  const at = new Date(Date.now() - DAY).toISOString();
  for (const name of ['alice', 'bob', 'oscar', 'olga']) {
    const roles = name.startsWith('o') ? ['owner', 'operator'] : ['owner'];
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
});
afterAll(() => setThisNodeId(null));

describe('an operator\'s redirect to an app that is deleted', () => {
  it('stays as the operator set it, says since when, and each operator gets one notice', async () => {
    await publish('alice', 'calendar.html');
    const own = await label('alice', 'calendar.html');
    await redirect('team', `https://${own}.${APPS}/`);
    await drop('alice', 'calendar.html');

    expect(await row('team')).toMatchObject({ kind: 'redirect', target: `https://${own}.${APPS}/`, origin: 'operator', enabled: true });
    expect((await row('team')).heldSince).toBeTruthy();
    for (const op of [OP, `olga@${NODE}`]) {
      const got = await notices(op);
      expect(got).toHaveLength(1);
      expect(got[0]!.title).toContain('"team"');
      expect(got[0]!.body).toContain(`https://${own}.${APPS}/`);
      expect(got[0]!.body).toContain('Subdomains page');
      expect(got[0]!.link).toBe('/v1/admin?tab=subdomains');
    }
    expect(await notices(`alice@${NODE}`)).toEqual([]);
    // The daily sweep finds it told already.
    await sweepHeldAppLabels(storage, config);
    await sweepHeldAppLabels(storage, config, later(1));
    expect(await notices(OP)).toHaveLength(1);
  });

  it('keeps the app\'s label from release by age and by the owner\'s limit; nobody else gets the redirect\'s visitors', async () => {
    config.appHeldLabelsPerOwner = 1;
    for (const f of ['calendar.html', 'one.html', 'two.html']) { await publish('alice', f); await label('alice', f); }
    await redirect('team', `https://calendar.${APPS}/`);
    for (const f of ['calendar.html', 'one.html', 'two.html']) await drop('alice', f);
    await holdAppLabels(storage, 'alice', 'two.html', config);
    const out = await sweepHeldAppLabels(storage, config, later(1));
    expect(await row('calendar'), 'held longest, and over the limit').toMatchObject({ target: 'alice/calendar.html' });
    expect([(await row('one')) === null, out.released.includes('calendar')]).toEqual([true, false]);
    await sweepHeldAppLabels(storage, config, later(400));
    expect(await row('calendar')).toMatchObject({ target: 'alice/calendar.html' });
    expect(await row('two'), 'USE: a label nothing leads to is released').toBeNull();
    await publish('bob', 'calendar.html');
    expect(await label('bob', 'calendar.html')).not.toBe('calendar');

    // The operator removes the redirect: the label goes at the next sweep.
    expect((await deleteSubdomainSite(storage, config, 'team')).ok).toBe(true);
    await sweepHeldAppLabels(storage, config, later(401));
    expect(await row('calendar')).toBeNull();
  });

  it('works again when the app is published again, and a later delete is told again', async () => {
    await publish('alice', 'calendar.html');
    await redirect('team', `https://${await label('alice', 'calendar.html')}.${APPS}/`);
    await drop('alice', 'calendar.html');
    await publish('alice', 'calendar.html');
    expect(await label('alice', 'calendar.html')).toBe('calendar');
    expect(await row('team')).toMatchObject({ kind: 'redirect', heldSince: null });
    expect(apexServesSite(await row('calendar'), 'calendar', config), 'no app on the node\'s own domain').toBe(false);
    await drop('alice', 'calendar.html');
    expect(await notices(OP)).toHaveLength(2);
  });

  it('an app deleted another way is found by the daily sweep, once', async () => {
    await publish('alice', 'calendar.html');
    await redirect('team', `https://${await label('alice', 'calendar.html')}.${APPS}/start?x=1`);
    await storage.deleteApp(`alice@${NODE}`, 'calendar.html');
    await sweepHeldAppLabels(storage, config);
    await sweepHeldAppLabels(storage, config, later(200));
    expect(await notices(OP)).toHaveLength(1);
    expect((await row('team')).heldSince).toBeTruthy();
    expect(await row('calendar')).not.toBeNull();
    await publish('alice', 'calendar.html');
    await sweepHeldAppLabels(storage, config, later(201));
    expect((await row('team')).heldSince).toBeNull();
  });

  it('a redirect to an address on the node\'s own domain is the same, and the operator\'s new target takes the mark off', async () => {
    await publish('alice', 'shop.html');
    await createSubdomainSite(storage, config, { subdomain: 'store', target: 'alice/shop.html' }, OP);
    await redirect('buy', `https://store.${APEX}/`);
    await drop('alice', 'shop.html');
    expect((await row('buy')).heldSince).toBeTruthy();
    const out = await updateSubdomainSite(storage, config, 'buy', { target: 'https://elsewhere.example/' });
    expect(out.ok && out.site).toMatchObject({ kind: 'redirect', target: 'https://elsewhere.example/', heldSince: null });
    expect(await notices(OP)).toHaveLength(1);
  });

  it('a redirect the operator made of a publisher\'s label is the operator\'s too, and made an app again it stays off the node\'s domain', async () => {
    await publish('alice', 'old.html');
    await publish('alice', 'calendar.html');
    const old = await label('alice', 'old.html');
    const own = await label('alice', 'calendar.html');
    expect((await updateSubdomainSite(storage, config, old, { kind: 'redirect', target: `https://${own}.${APPS}/` })).ok).toBe(true);
    await drop('alice', 'calendar.html');
    expect(await row(old)).toMatchObject({ kind: 'redirect', origin: 'operator' });
    expect(await notices(OP)).toHaveLength(1);
    expect((await updateSubdomainSite(storage, config, old, { kind: 'app', target: 'alice/old.html' })).ok).toBe(true);
    expect(apexServesSite(await row(old), old, config)).toBe(false);
    // USE: a redirect the operator added themselves, turned into an app, runs there as before.
    await redirect('news', 'https://elsewhere.example/');
    await updateSubdomainSite(storage, config, 'news', { kind: 'app', target: 'alice/old.html' });
    expect(apexServesSite(await row('news'), 'news', config)).toBe(true);
  });

  it('USE: a forward an owner made by moving an app still goes with the app it leads to, and nobody is told', async () => {
    await publish('alice', 'first.html');
    await publish('alice', 'second.html');
    const first = await label('alice', 'first.html');
    await label('alice', 'second.html');
    const moved = await moveAppFor(storage, config, { sub: 'alice', owner: 'alice', roles: ['owner'] }, { owner: 'me', filename: 'first.html' }, { to: 'second.html' });
    expect(JSON.stringify(moved)).toContain('"deleted":true');
    expect(await row(first)).toMatchObject({ kind: 'redirect' });
    await drop('alice', 'second.html');
    expect(await row(first)).toMatchObject({ kind: 'app', target: 'alice/second.html', origin: 'publisher' });
    expect(await notices(OP)).toEqual([]);
  });

  it('reads the label a URL addresses, and no other address', () => {
    expect(addressedLabel(`https://calendar.${APPS}:8443/a?b=1`, config)).toBe('calendar');
    expect(addressedLabel(`https://store.${APEX}/`, config)).toBe('store');
    for (const other of [`https://${APEX}/v1/apps/alice/x.html`, `https://a.b.${APPS}/`, `https://calendar.${APPS}.example/`, 'https://calendar.example/', 'not a url']) {
      expect(addressedLabel(other, config), other).toBeNull();
    }
  });
});

describe('a label an operator chose, when its publisher\'s account is erased', () => {
  it('is a publisher\'s label: the next holder of the name does not run on the node\'s own domain', async () => {
    await publish('alice', 'shop.html');
    const own = await label('alice', 'shop.html');
    await createSubdomainSite(storage, config, { subdomain: 'store', target: 'alice/shop.html' }, OP);
    await storage.deleteApp(`alice@${NODE}`, 'shop.html');
    expect(await holdAppLabelsOfErasedAccount(storage, 'alice', 'erased:abc')).toBe(2);
    expect(await row(own), 'USE: the label a publish gave is held for nobody, as before').toMatchObject({ target: 'erased:abc/shop.html', origin: 'publisher' });
    expect(await row('store')).toMatchObject({ target: 'alice/shop.html', origin: 'publisher' });
    for (const l of [own, 'store']) expect((await row(l)).heldSince).toBeTruthy();
    // A later alice publishes the same file: the label a publish gave is not hers, and what the
    // operator's label serves is served at the app address only.
    await publish('alice', 'shop.html');
    expect(await label('alice', 'shop.html')).not.toBe(own);
    expect(apexServesSite(await row('store'), 'store', config)).toBe(false);
  });

  it('one left by an account erased earlier follows at the daily sweep; one of an account that is here stays', async () => {
    await publish('alice', 'shop.html');
    await createSubdomainSite(storage, config, { subdomain: 'store', target: 'alice/shop.html' }, OP);
    await publish('bob', 'list.html');
    await createSubdomainSite(storage, config, { subdomain: 'todo', target: 'bob/list.html' }, OP);
    await storage.deleteApp(`alice@${NODE}`, 'shop.html');
    await storage.deleteApp(`bob@${NODE}`, 'list.html');
    await storage.deleteOwner('alice');
    await sweepHeldAppLabels(storage, config);
    expect(await row('store')).toMatchObject({ target: 'alice/shop.html', origin: 'publisher' });
    expect(await row('todo'), 'USE: a deleted app\'s owner is here, so the operator\'s choice stays').toMatchObject({ target: 'bob/list.html', origin: 'operator' });
  });
});
