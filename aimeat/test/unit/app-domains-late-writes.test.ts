/**
 * @file test/unit/app-domains-late-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What happens to an app's own domain when another act comes in the middle of a long step:
 *   an operator's resume while a proof is looked up in DNS, and an owner's removal while the certificate
 *   task's report is applied. And what the refusal of a taken name promises to the account that holds
 *   its DNS (services/app-domains/).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-domains-late-writes.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The same shapes in the kept suspension, the transfer and the app deletion.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AppDomainRecord } from '../../src/services/app-domains/internal/contract.js';

/** The TXT tokens in DNS by name, and what else happens while the proof is looked up. */
const dns = vi.hoisted(() => ({ txt: new Map<string, string[]>(), during: null as null | (() => Promise<unknown>) }));
vi.mock('../../src/services/app-domains/internal/dns.js', async (original) => ({
  ...(await original<object>()),
  ownershipTxt: async (_config: unknown, domain: string) => {
    const during = dns.during;
    dns.during = null;
    if (during) await during();
    return new Set(dns.txt.get(domain) ?? []);
  },
  checkDns: async () => ({ checkedAt: new Date().toISOString(), txt: true, pointsHere: true, a: ['192.0.2.10'], aaaa: [], cname: null, foreign: [] }),
}));

const { taskWork, taskReport } = await import('../../src/services/app-domains/cert-task.js');
const { addDomain, removeDomain } = await import('../../src/services/app-domains/service.js');
const { suspendDomain, resumeDomain } = await import('../../src/services/app-domains/operator.js');
const { removeDomainsOfApp } = await import('../../src/services/app-domains/remove-all.js');
const { listKeptSuspensions } = await import('../../src/services/app-domains/internal/suspensions.js');

const NODE = 'domains-node';
const NAME = 'shop.example.com';
const FILE = 'shop.html';
const OPERATOR = { principal: `oscar@${NODE}`, owner: 'oscar', operator: true };
const owner = (name: string) => ({ principal: `${name}@${NODE}`, owner: name, operator: false });

let config: AimeatConfig;
let storage: Storage;
const ctx = () => ({ storage, config });

beforeAll(() => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE, appHost: 'apps.domains.test', appOriginEnabled: true, appDomainsIpv4: ['192.0.2.10'], appDomainsPolicy: 'self' as const, appDomainsTaskToken: 'x'.repeat(40) };
});
afterAll(() => { setThisNodeId(null); });

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  dns.txt.clear();
  dns.during = null;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    await storage.createApp({
      ownerGaii: `${name}@${NODE}`, ownerName: name, filename: FILE, versionNumber: 1,
      manifest: { name: 'shop', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: name, usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
    });
  }
});

const stored = async (domain = NAME) => (await storage.getAppDomain(domain))?.record as unknown as AppDomainRecord | undefined;
const add = (name: string, domain = NAME) => addDomain(ctx(), owner(name), { filename: FILE, domain });
const issued = (domain: string) => ({ domain, outcome: 'issued' as const, expires_at: '2099-03-01T00:00:00.000Z' });

describe('an operator resumes a domain while another account\'s proof is looked up', () => {
  it('the lifted suspension does not come back', async () => {
    expect((await add('alice')).ok).toBe(true);
    await suspendDomain(ctx(), OPERATOR, { domain: NAME, reason: 'A complaint about this page' });
    const refused = await add('bob');
    const token = /aimeat-verify=([0-9a-f]+)/.exec(refused.ok ? '' : refused.message)![1];
    dns.txt.set(NAME, [token]);

    dns.during = () => resumeDomain(ctx(), OPERATOR, { domain: NAME });
    await add('bob');

    expect((await stored())?.suspended).toBeUndefined();
    expect(await listKeptSuspensions(ctx())).toEqual([]);
    expect((await removeDomain(ctx(), owner('alice'), { filename: FILE, domain: NAME })).ok).toBe(true);
    const again = await add('alice');
    expect(again.ok && again.data.domain.suspended).toBeFalsy();
  });
});

describe('an owner removes a domain while the certificate task\'s report is applied', () => {
  /** The storage where the owner's removal of NAME comes just before or just after the report's write on it. */
  const removedAt = (when: 'before' | 'after'): Storage => {
    let done = false;
    const removal = async () => { done = true; await removeDomain(ctx(), owner('alice'), { filename: FILE, domain: NAME }); };
    const updateAppDomain: Storage['updateAppDomain'] = async (row, version) => {
      const ours = !done && row.domain === NAME && (row.record as unknown as AppDomainRecord).cert.status === 'issued';
      if (ours && when === 'before') await removal();
      const ok = await storage.updateAppDomain(row, version);
      if (ours && when === 'after') await removal();
      return ok;
    };
    return new Proxy(storage, { get: (t, k, r) => (k === 'updateAppDomain' ? updateAppDomain : Reflect.get(t, k, r) as unknown) });
  };

  it.each(['before', 'after'] as const)('its certificate is on the task\'s removal list (removed just %s the write)', async (when) => {
    expect((await add('alice')).ok).toBe(true);
    expect((await taskWork(ctx())).issue).toEqual([NAME]);
    await taskReport({ config, storage: removedAt(when) }, [issued(NAME)]);
    expect(await storage.getAppDomain(NAME)).toBeNull();
    expect((await taskWork(ctx())).remove).toEqual([NAME]);
  });

  it('USE: removed after the report, it is on the list', async () => {
    await add('alice');
    await taskWork(ctx());
    await taskReport(ctx(), [issued(NAME)]);
    await removeDomain(ctx(), owner('alice'), { filename: FILE, domain: NAME });
    expect((await taskWork(ctx())).remove).toEqual([NAME]);
  });
});

describe('the refusal of a taken name', () => {
  it('its steps give the name to the account that carries them out, also after an app transfer moved the domain', async () => {
    expect((await add('alice')).ok).toBe(true);
    await storage.moveAppDomains(`alice/${FILE}`, `bob/${FILE}`, `bob@${NODE}`);
    const refused = await add('alice');
    expect(refused).toMatchObject({ ok: false, code: 'DOMAIN_TAKEN' });
    const said = refused.ok ? '' : refused.message;
    expect(said).toContain('It is then yours.');
    // The only aimeat-verify record of the name is the one the refusal names.
    dns.txt.set(NAME, [/aimeat-verify=([0-9a-f]+)/.exec(said)![1]]);
    const out = await add('alice');
    expect(out.ok ? 'added' : out.code).toBe('added');
  });

  it('USE: after an app transfer the new owner keeps the domain while the record that moved with it stands in DNS', async () => {
    const first = await add('alice');
    const moved = first.ok ? first.data.domain.token : '';
    await storage.moveAppDomains(`alice/${FILE}`, `bob/${FILE}`, `bob@${NODE}`);
    for (const inDns of [[moved], [], [moved, 'another-value']]) {
      dns.txt.set(NAME, inDns);
      expect(await add('alice')).toMatchObject({ ok: false, code: 'DOMAIN_TAKEN' });
    }
    // The steps name one value, the same each time, and it is not the one that proves bob's domain.
    const [a, b] = [await add('alice'), await add('alice')].map(r => (r.ok ? '' : r.details?.proof.value));
    expect(a).toBe(b);
    expect(a).not.toBe(`aimeat-verify=${moved}`);
    // Both values in DNS: the domain stays where it is.
    dns.txt.set(NAME, [moved, String(a).replace('aimeat-verify=', '')]);
    expect(await add('alice')).toMatchObject({ ok: false, code: 'DOMAIN_TAKEN' });
    expect((await storage.getAppDomain(NAME))?.ownerGhii).toBe(`bob@${NODE}`);
    expect((await removeDomain(ctx(), owner('bob'), { filename: FILE, domain: NAME })).ok).toBe(true);
  });
});

/** The storage where `act` runs once, just before the first call of `method` on it. */
const storageThat = (method: keyof Storage, act: () => Promise<unknown>): Storage => {
  let done = false;
  return new Proxy(storage, {
    get: (t, k, r) => {
      const real = Reflect.get(t, k, r) as unknown;
      if (k !== method || typeof real !== 'function') return real;
      return async (...args: unknown[]) => {
        if (!done) { done = true; await act(); }
        return (real as (...a: unknown[]) => unknown).apply(t, args);
      };
    },
  });
};

describe('the same shape in the other paths', () => {
  it('an operator lifts a kept suspension while the name is added again: the new address is not suspended', async () => {
    await add('alice');
    await suspendDomain(ctx(), OPERATOR, { domain: NAME, reason: 'A complaint about this page' });
    await removeDomain(ctx(), owner('alice'), { filename: FILE, domain: NAME });
    let answer: unknown;
    const late = storageThat('insertAppDomainCapped', async () => { answer = await resumeDomain(ctx(), OPERATOR, { domain: NAME }); });
    const out = await addDomain({ config, storage: late }, owner('bob'), { filename: FILE, domain: NAME });
    expect(answer).toMatchObject({ ok: true, data: { released: NAME } });
    expect(out.ok && out.data.domain.suspended).toBeFalsy();
    expect((await stored())?.suspended).toBeUndefined();
  });

  it('a former owner\'s removal that began before the app moved does not take the new owner\'s domain', async () => {
    await add('alice');
    const late = storageThat('deleteAppDomain', () => storage.moveAppDomains(`alice/${FILE}`, `bob/${FILE}`, `bob@${NODE}`));
    const out = await removeDomain({ config, storage: late }, owner('alice'), { filename: FILE, domain: NAME });
    expect(out).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect((await storage.getAppDomain(NAME))?.ownerGhii).toBe(`bob@${NODE}`);
  });

  it('an app\'s deletion leaves a name that another account got meanwhile, and keeps an operator\'s suspension', async () => {
    await add('alice');
    await add('alice', 'second.example.com');
    await suspendDomain(ctx(), OPERATOR, { domain: 'second.example.com', reason: 'A complaint about this page' });
    const late = storageThat('getAppDomain', async () => {
      await removeDomain(ctx(), owner('alice'), { filename: FILE, domain: NAME });
      await add('bob');
    });
    await removeDomainsOfApp({ config, storage: late }, 'alice', FILE);
    expect((await storage.getAppDomain(NAME))?.ownerGhii).toBe(`bob@${NODE}`);
    expect(await storage.getAppDomain('second.example.com')).toBeNull();
    expect((await listKeptSuspensions(ctx())).map(k => k.domain)).toEqual(['second.example.com']);
  });
});
