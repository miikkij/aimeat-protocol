/**
 * @file test/unit/app-domains-lifecycle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's own round over apps' domains, its served list and the certificate task's work,
 *   on a real SQLite storage with rows of known ages (services/app-domains/, security review portion
 *   30). What only time or a race shows, and test/e2e-app-domains-holder.ts cannot: a write of the sweep
 *   from an old read, two reads of the table that end in the wrong order, a removed primary, a
 *   verified domain that lost its DNS, a label that went to another app, a table longer than one page,
 *   and slow name servers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-domains-lifecycle.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';
import type { DnsSeen, AppDomainRecord } from '../../src/services/app-domains/contract.js';

/** What the next DNS checks see, by name, and how long each takes. */
const seen = vi.hoisted(() => ({ answers: new Map<string, Record<string, unknown>>(), delayMs: 0, running: 0, most: 0 }));
vi.mock('../../src/services/app-domains/dns.js', async (original) => ({
  ...(await original<object>()),
  checkDns: async (_config: unknown, domain: string) => {
    seen.running++;
    seen.most = Math.max(seen.most, seen.running);
    if (seen.delayMs) await new Promise(r => setTimeout(r, seen.delayMs));
    seen.running--;
    return { checkedAt: new Date().toISOString(), txt: false, pointsHere: false, a: [], aaaa: [], cname: null, foreign: [], ...seen.answers.get(domain) };
  },
}));

const { sweepAppDomains } = await import('../../src/services/app-domains/sweep.js');
const { taskWork } = await import('../../src/services/app-domains/cert-task.js');
const { removeDomainsOfApp } = await import('../../src/services/app-domains/remove-all.js');
const { refreshAppDomains, servedDomain, isUnservedDomain, primaryDomainOf } = await import('../../src/services/app-domains/registry.js');
const { addDomain } = await import('../../src/services/app-domains/service.js');
const { suspendDomain } = await import('../../src/services/app-domains/operator.js');

const NODE = 'domains-node';
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const HERE: Partial<DnsSeen> = { txt: true, pointsHere: true, a: ['192.0.2.10'] };
const AWAY: Partial<DnsSeen> = { txt: true, pointsHere: false, a: ['198.51.100.7'], foreign: ['198.51.100.7'] };
const OPERATOR = { principal: `oscar@${NODE}`, owner: 'oscar', operator: true };

let config: AimeatConfig;
let storage: Storage;
const ctx = () => ({ storage, config });

beforeAll(() => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE, appHost: 'apps.domains.test', appOriginEnabled: true, appDomainsIpv4: ['192.0.2.10'] };
});
afterAll(() => { setThisNodeId(null); });

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  seen.answers.clear();
  Object.assign(seen, { delayMs: 0, running: 0, most: 0 });
  for (const name of ['alice', 'bob']) {
    const now = ago(100);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createSubdomainSite({ subdomain: `${name}-shop`, kind: 'app', target: `${name}/shop.html`, enabled: true, createdBy: `${name}@${NODE}`, createdAt: now, updatedAt: now, origin: 'publisher' });
  }
});

/** A row as the service writes it: live since 60 days unless `over` says otherwise. */
async function row(domain: string, over: Partial<AppDomainRecord> = {}): Promise<void> {
  const owner = over.owner ?? 'alice';
  const at = over.addedAt ?? ago(60);
  const record: AppDomainRecord = {
    spec: 'aimeat.app-domain/v1', domain, display: domain, owner, filename: 'shop.html', label: `${owner}-shop`, primary: true, others: 'redirect',
    token: `tok-${domain}`, addedBy: `${owner}@${NODE}`, addedAt: at, approval: { required: false, status: 'not_needed', under: 'self' },
    dns: { checkedAt: at, cname: null, aaaa: [], foreign: [], a: [], txt: true, pointsHere: true, ...HERE }, nextCheckAt: new Date(Date.now() + DAY).toISOString(), verifiedAt: at,
    cert: { status: 'issued', issuedAt: at, expiresAt: new Date(Date.now() + 60 * DAY).toISOString(), attempts: 0 }, history: [], ...over,
  };
  await storage.insertAppDomain({
    domain, ownerGhii: `${owner}@${NODE}`, appId: `${owner}/shop.html`, state: 'live', record: record as unknown as Record<string, unknown>, createdAt: at, updatedAt: at, version: 1,
  });
}
const stored = async (domain: string) => (await storage.getAppDomain(domain))?.record as unknown as AppDomainRecord | undefined;

/** The storage with one method changed, for a race the test times itself. */
function storageWith(over: Partial<Storage>): Storage {
  return new Proxy(storage, { get: (t, k, r) => (k in over ? (over as Record<PropertyKey, unknown>)[k] : Reflect.get(t, k, r) as unknown) });
}
const audits = async (action: string) => JSON.stringify(await storage.listMemory(`alice@${NODE}`, {})).includes(action);

describe('the certificate task deletes only what it got (F-a7bee05be2)', () => {
  it('ATTACK: an app deleted with an unproven domain names nothing to delete; USE: a real certificate is named', async () => {
    await row('other-site.example.com', { verifiedAt: undefined, dns: null, cert: { status: 'none', attempts: 0 } });
    await row('own.example.com', { primary: false });
    expect(await removeDomainsOfApp(ctx(), 'alice', 'shop.html')).toBe(2);
    expect((await taskWork(ctx())).remove).toEqual(['own.example.com']);
  });

  it('ATTACK: the sweep removes an unproven claim after 30 days and names nothing to delete', async () => {
    await row('other-site.example.com', { verifiedAt: undefined, dns: null, cert: { status: 'none', attempts: 0 }, addedAt: ago(31) });
    expect((await sweepAppDomains(ctx())).removed).toBe(1);
    expect(await storage.getAppDomain('other-site.example.com')).toBeNull();
    expect((await taskWork(ctx())).remove).toEqual([]);
  });

  it('every removed certificate stays on the list, however many there are', async () => {
    await storage.transaction(async () => { for (let i = 0; i < 2100; i++) await row(`c${String(i).padStart(4, '0')}.example.com`); });
    await removeDomainsOfApp(ctx(), 'alice', 'shop.html');
    const first = await taskWork(ctx());
    expect(first.remove).toContain('c0000.example.com');
  }, 60_000);
});

describe('the sweep writes on the record as it is now (F-07530c3f46)', () => {
  it('ATTACK: an operator suspends a failing domain during the round; the suspension stays the operator\'s', async () => {
    await row('failing.example.com', { failingSince: ago(8), dns: { ...(AWAY as DnsSeen), checkedAt: ago(0), aaaa: [], cname: null } });
    const listAppDomains: Storage['listAppDomains'] = async (opts) => {
      const rows = await storage.listAppDomains(opts);
      if ((await stored('failing.example.com')) && !(await stored('failing.example.com'))!.suspended && (opts?.limit ?? 0) > 1) {
        await suspendDomain(ctx(), OPERATOR, { domain: 'failing.example.com', reason: 'Phishing' });
      }
      return rows;
    };
    await sweepAppDomains({ config, storage: storageWith({ listAppDomains }) });
    expect((await stored('failing.example.com'))?.suspended).toMatchObject({ by: OPERATOR.principal, reason: 'Phishing' });
  });

  it('a name removed and added by another owner during the round is not removed', async () => {
    await row('name.example.com', { failingSince: ago(31), dns: { ...(AWAY as DnsSeen), checkedAt: ago(0), aaaa: [], cname: null } });
    let swapped = false;
    const listAppDomains: Storage['listAppDomains'] = async (opts) => {
      const rows = await storage.listAppDomains(opts);
      if (!swapped && (opts?.limit ?? 0) > 1) {
        swapped = true;
        await storage.deleteAppDomain('name.example.com');
        await row('name.example.com', { owner: 'bob', addedAt: ago(0) });
      }
      return rows;
    };
    await sweepAppDomains({ config, storage: storageWith({ listAppDomains }) });
    expect((await storage.getAppDomain('name.example.com'))?.ownerGhii).toBe(`bob@${NODE}`);
  });

  it('USE: a failing domain is suspended after 7 days, served again when its DNS returns, and removed after 30', async () => {
    await row('late.example.com', { failingSince: ago(8), nextCheckAt: ago(0), dns: { ...(AWAY as DnsSeen), checkedAt: ago(0), aaaa: [], cname: null } });
    seen.answers.set('late.example.com', AWAY);
    expect((await sweepAppDomains(ctx())).suspended).toBe(1);
    expect((await stored('late.example.com'))?.suspended?.by).toBe('node');
    seen.answers.set('late.example.com', HERE);
    await storage.updateAppDomain({ ...(await storage.getAppDomain('late.example.com'))!, record: { ...(await stored('late.example.com')), nextCheckAt: ago(0) } as Record<string, unknown> }, (await storage.getAppDomain('late.example.com'))!.version);
    await sweepAppDomains(ctx());
    expect((await stored('late.example.com'))?.suspended).toBeUndefined();
    await row('gone.example.com', { failingSince: ago(31), primary: false, dns: { ...(AWAY as DnsSeen), checkedAt: ago(0), aaaa: [], cname: null } });
    expect((await sweepAppDomains(ctx())).removed).toBe(1);
    expect((await taskWork(ctx())).remove).toEqual(['gone.example.com']);
  });

  it('a lookup that fails takes no served domain down', async () => {
    await row('steady.example.com', { nextCheckAt: ago(0) });
    seen.answers.set('steady.example.com', { error: 'ETIMEOUT' });
    await sweepAppDomains(ctx());
    expect((await stored('steady.example.com'))?.failingSince).toBeUndefined();
    expect(servedDomain('steady.example.com')?.owner).toBe('alice');
  });
});

describe('what the node removes by itself', () => {
  it('the oldest domain left becomes primary, and the app\'s audit log names the removal (coherence C3)', async () => {
    await row('old.example.com', { failingSince: ago(31), dns: { ...(AWAY as DnsSeen), checkedAt: ago(0), aaaa: [], cname: null } });
    await row('new.example.com', { primary: false, addedAt: ago(20) });
    await sweepAppDomains(ctx());
    expect((await stored('new.example.com'))?.primary).toBe(true);
    expect(primaryDomainOf('alice', 'shop.html')).toBe('new.example.com');
    await vi.waitFor(async () => expect(await audits('domain.removed')).toBe(true));
  });

  it('a verified domain that lost its DNS and has no valid certificate goes 30 days after; a served one never by this rule (F-66ab7bc7e5)', async () => {
    await row('lapsed.example.com', { cert: { status: 'none', attempts: 0 }, nextCheckAt: ago(0) });
    await row('served.example.com', { primary: false });
    seen.answers.set('lapsed.example.com', { a: [] });
    await sweepAppDomains(ctx());
    const lost = await stored('lapsed.example.com');
    expect(lost).toBeDefined();
    expect(Date.parse(lost!.lostSince!)).toBeGreaterThan(Date.now() - 60_000);
    vi.useFakeTimers({ now: Date.now() + 31 * DAY, toFake: ['Date'] });
    try {
      await sweepAppDomains(ctx());
    } finally { vi.useRealTimers(); }
    expect(await storage.getAppDomain('lapsed.example.com')).toBeNull();
    expect(await storage.getAppDomain('served.example.com')).not.toBeNull();
  });

  it('slow name servers of one owner do not hold the others up (F-faa06e4c06)', async () => {
    for (let i = 0; i < 12; i++) await row(`slow${i}.example.com`, { primary: false, nextCheckAt: ago(0) });
    seen.delayMs = 40;
    expect((await sweepAppDomains(ctx())).checked).toBe(12);
    expect(seen.most).toBe(10);
  });
});

describe('the limits', () => {
  it('ATTACK: adds at the same moment do not pass the limit of domains per app; USE: every place is given (F-14ae24c5f0)', async () => {
    await storage.createApp({
      ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename: 'shop.html', versionNumber: 1,
      manifest: { name: 'shop', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: ago(1),
    });
    const strict = { storage, config: { ...config, appDomainsPolicy: 'self' as const, appDomainsMaxPerApp: 3 } };
    const alice = { principal: `alice@${NODE}`, owner: 'alice', operator: false };
    const out = await Promise.all(Array.from({ length: 12 }, (_, i) => addDomain(strict, alice, { filename: 'shop.html', domain: `burst${i}.example.com` })));
    const held = (await storage.listAppDomainsOfApp('alice/shop.html')).map(r => r.record as unknown as AppDomainRecord);
    expect(held.length).toBe(3);
    expect(held.filter(r => r.primary).length).toBe(1);
    expect(out.filter(r => r.ok).length).toBe(3);
    expect(out.filter(r => !r.ok && r.code === 'TOO_MANY_DOMAINS').length).toBe(9);
  });
});

describe('the served list', () => {
  it('ATTACK: a read that started before a suspension and ends after it does not bring the address back (F-6ed2af6168)', async () => {
    await row('stopped.example.com');
    let release = () => {};
    const held = new Promise<void>(r => { release = r; });
    let first = true;
    const slow = storageWith({
      getMemory: async (owner, key) => {
        if (first && key === 'app-domains.retired') { first = false; await held; }
        return storage.getMemory(owner, key);
      },
    });
    const early = refreshAppDomains({ storage: slow, config });
    await vi.waitFor(() => expect(first).toBe(false));
    await suspendDomain(ctx(), OPERATOR, { domain: 'stopped.example.com', reason: 'Phishing' });
    expect(servedDomain('stopped.example.com')).toBeNull();
    release();
    await early;
    expect(servedDomain('stopped.example.com')).toBeNull();
    expect(isUnservedDomain('stopped.example.com')).toBe(true);
  });

  it('ATTACK: a label that went to another owner\'s app is not followed; USE: the app\'s present label is (F-c2f9235fd1)', async () => {
    await row('shop.example.com');
    await refreshAppDomains(ctx());
    expect(servedDomain('shop.example.com')?.label).toBe('alice-shop');
    await storage.updateSubdomainSite('alice-shop', { target: 'bob/other.html', updatedAt: ago(0) });
    await refreshAppDomains(ctx());
    expect(servedDomain('shop.example.com')).toBeNull();
    expect(isUnservedDomain('shop.example.com')).toBe(true);
    await storage.createSubdomainSite({ subdomain: 'alice-shop-2', kind: 'app', target: 'alice/shop.html', enabled: true, createdBy: `alice@${NODE}`, createdAt: ago(0), updatedAt: ago(0), origin: 'publisher' });
    await refreshAppDomains(ctx());
    expect(servedDomain('shop.example.com')?.label).toBe('alice-shop-2');
  });

  it('a row moved by an app transfer names its new owner, also one moved before (F-bf85bf7c4b)', async () => {
    await row('moved.example.com');
    await storage.moveAppDomains('alice/shop.html', 'bob/shop.html', `bob@${NODE}`);
    await refreshAppDomains(ctx());
    expect(servedDomain('moved.example.com')).toMatchObject({ owner: 'bob', label: 'bob-shop' });
    expect(primaryDomainOf('alice', 'shop.html')).toBeNull();
  });

  it('an unproven name is on neither list while it leads somewhere; one that leads nowhere is silent (F-c6a89c8cb3)', async () => {
    const claim = { verifiedAt: undefined, cert: { status: 'none' as const, attempts: 0 }, primary: false };
    const nothing = { checkedAt: ago(0), txt: false, pointsHere: false, a: [], aaaa: [], cname: null, foreign: [] };
    await row('alias.example.com', { ...claim, dns: { ...nothing, a: ['10.0.0.7'], foreign: ['10.0.0.7'] } });
    await row('unasked.example.com', { ...claim, dns: null });
    await row('failed.example.com', { ...claim, dns: { ...nothing, error: 'ESERVFAIL' } });
    await row('nowhere.example.com', { ...claim, dns: nothing });
    await refreshAppDomains(ctx());
    expect(['alias', 'unasked', 'failed', 'nowhere'].map(n => isUnservedDomain(`${n}.example.com`))).toEqual([false, false, false, true]);
  });

  it('a domain past the first 5000 names is served (F-2067368c8b)', async () => {
    const claim = { verifiedAt: undefined, dns: null, cert: { status: 'none' as const, attempts: 0 }, primary: false };
    await storage.transaction(async () => { for (let i = 0; i < 5001; i++) await row(`a${String(i).padStart(4, '0')}.example.com`, claim); });
    await row('zebra.example.com');
    await refreshAppDomains(ctx());
    expect(servedDomain('zebra.example.com')?.owner).toBe('alice');
  }, 60_000);
});
