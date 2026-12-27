/**
 * @file test/unit/subdomain-site-origin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A label a publish gives an app is served only on the app origin, never on the apex
 *   namespace where the node's own pages answer (secaudit2026oct22): apexServesSite decides it from
 *   the row's origin, classifySiteOrigin classifies an older row only on positive evidence, and the
 *   once-only start step writes the classified origins and names the rest on the Security page,
 *   once, leaving them as they were.
 * @usage pnpm exec vitest run test/unit/subdomain-site-origin.test.ts
 * @version-history
 *   v1.3.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.3.0 — 2026-10-28 — A redirect and an operator's own app are kept as they are without a question, and an incident with nothing left to decide resolves (Jouni, 2026-10-28). The assertions above are unchanged.
 *   v1.2.0 — 2026-10-27 — Each undecided address is an entry of the incident, decided with "app_only" or "keep", and an incident recorded before entries gets them once (Jouni, 2026-10-27).
 *   v1.1.0 — 2026-10-27 — The incident also carries `params` for the page's plain sentence; the detail assertions are unchanged.
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OwnerRecord, SubdomainSiteRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { apexServesSite, autoLabelCandidates, classifySiteOrigin } from '../../src/services/subdomain/site-origin.js';
import { classifySubdomainSiteOriginsOnce, addSubdomainIncidentEntriesOnce, keepOperatorOwnAddressesOnce } from '../../src/services/subdomain/site-origin-keep.js';
import { listSecurityIncidents, recordSecurityIncident } from '../../src/services/security-incident.js';
import { decideIncidentCase } from '../../src/services/incident-acts/decisions.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const NODE = 'test-node';
const config = { nodeId: NODE } as AimeatConfig;
const HOSTS = { baseUrl: 'https://aimeat.io', appHost: 'apps.aimeat.io', portfolioHost: 'portfolio.aimeat.io', coHost: 'co.aimeat.io', pageHost: 'pages.aimeat.io' };
const AT = '2026-09-01T00:00:00.000Z';

function row(subdomain: string, target: string, createdBy: string, kind: SubdomainSiteRecord['kind'] = 'app'): SubdomainSiteRecord {
    return { subdomain, kind, target, enabled: true, createdBy, createdAt: AT, updatedAt: AT };
}

describe('apexServesSite', () => {
    it('does not serve a publisher\'s label or a node name on the apex', () => {
        expect(apexServesSite({ kind: 'app', origin: 'publisher' }, 'notes', HOSTS)).toBe(false);
        expect(apexServesSite({ kind: 'app', origin: 'operator' }, 'login', HOSTS)).toBe(false);
    });
    it('serves an operator\'s site, an unclassified row and every redirect on the apex', () => {
        expect(apexServesSite({ kind: 'app', origin: 'operator' }, 'notes', HOSTS)).toBe(true);
        expect(apexServesSite({ kind: 'app', origin: null }, 'notes', HOSTS)).toBe(true);
        expect(apexServesSite({ kind: 'app' }, 'notes', HOSTS)).toBe(true);
        expect(apexServesSite({ kind: 'redirect', origin: 'publisher' }, 'login', HOSTS)).toBe(true);
    });
});

describe('autoLabelCandidates', () => {
    it('tries the base, the owner-prefixed base, then numbered bases', () => {
        const c = autoLabelCandidates('alice', 'Notes App.html');
        expect(c.slice(0, 3)).toEqual(['notes-app', 'alice-notes-app', 'notes-app-2']);
        expect(c).toHaveLength(52);
        expect(autoLabelCandidates('alice', 'x.html')[0]).toBe('app-x');
    });
    it('trims leading and trailing dashes as before', () => {
        expect(autoLabelCandidates('alice', '--Notes--.html').slice(0, 2)).toEqual(['notes', 'alice-notes']);
        expect(autoLabelCandidates('-', '!!!.html').slice(0, 2)).toEqual(['app', 'app']);
        expect(autoLabelCandidates('alice', 'a - b.html')[0]).toBe('a---b');
    });
    it('a filename made of a long run of dashes is answered in linear time (CodeQL js/polynomial-redos)', () => {
        const filename = `a${'-'.repeat(40_000)}a.html`;
        const started = threadCpuMs();
        const c = autoLabelCandidates('alice', filename);
        expect(threadCpuMs() - started).toBeLessThan(200);
        expect(c[0]).toBe(`a${'-'.repeat(49)}`);
    });
});

describe('classifySiteOrigin', () => {
    const operators = new Set(['op']);
    const isOp = (n: string) => operators.has(n);
    it('a row only the auto-assign writes is the publisher\'s', () => {
        expect(classifySiteOrigin(row('notes', 'alice/notes.html', `alice@${NODE}`), NODE, isOp)).toBe('publisher');
        expect(classifySiteOrigin(row('alice-notes', 'alice/notes.html', `alice@${NODE}`), NODE, isOp)).toBe('publisher');
        expect(classifySiteOrigin(row('notes-7', 'alice/notes.html', `alice@${NODE}`), NODE, isOp)).toBe('publisher');
    });
    it('a row the operator routes wrote is the operator\'s, a redirect included', () => {
        expect(classifySiteOrigin(row('shop', 'alice/notes.html', `op@${NODE}`), NODE, isOp)).toBe('operator');
        expect(classifySiteOrigin(row('shop', 'op/notes.html', `claude#op@${NODE}`), NODE, isOp)).toBe('operator');
        expect(classifySiteOrigin(row('go', 'https://example.com/', `alice@${NODE}`, 'redirect'), NODE, isOp)).toBe('operator');
    });
    it('leaves a row it cannot tell apart unclassified', () => {
        // An operator's own app: the operator could have mapped it by hand with the same values.
        expect(classifySiteOrigin(row('notes', 'op/notes.html', `op@${NODE}`), NODE, isOp)).toBeNull();
        // A label the auto-assign never makes.
        expect(classifySiteOrigin(row('brand', 'alice/notes.html', `alice@${NODE}`), NODE, isOp)).toBeNull();
        // A createdBy an account erasure replaced.
        expect(classifySiteOrigin(row('notes', 'alice/notes.html', 'erased:0a1b2c'), NODE, isOp)).toBeNull();
    });
});

describe('classifySubdomainSiteOriginsOnce', () => {
    let storage: SqliteStorage;
    beforeEach(async () => {
        storage = new SqliteStorage(':memory:');
        await storage.createOwner({ name: 'op', publicKey: 'a2V5', roles: ['owner', 'operator'], createdAt: AT } as OwnerRecord);
        await storage.createOwner({ name: 'alice', publicKey: 'a2V5', roles: ['owner'], createdAt: AT } as OwnerRecord);
    });

    it('writes the classified origins, names the rest once, and changes nothing on a second start', async () => {
        await storage.createSubdomainSite(row('notes', 'alice/notes.html', `alice@${NODE}`));
        await storage.createSubdomainSite(row('shop', 'alice/notes.html', `op@${NODE}`));
        await storage.createSubdomainSite(row('opnotes', 'op/opnotes.html', `op@${NODE}`));
        await storage.createSubdomainSite({ ...row('fixed', 'alice/fixed.html', `op@${NODE}`), origin: 'operator' });

        const out = await classifySubdomainSiteOriginsOnce(storage, config);
        expect(out).toEqual({ operator: 1, publisher: 1, unclassified: ['opnotes'] });
        expect((await storage.getSubdomainSite('notes'))?.origin).toBe('publisher');
        expect((await storage.getSubdomainSite('notes'))?.updatedAt).toBe(AT);
        expect((await storage.getSubdomainSite('shop'))?.origin).toBe('operator');
        expect((await storage.getSubdomainSite('opnotes'))?.origin).toBeNull();
        expect((await storage.getSubdomainSite('fixed'))?.origin).toBe('operator');

        const incidents = (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'subdomain_site_origin');
        expect(incidents).toHaveLength(1);
        expect(incidents[0]!.detail).toContain('opnotes');
        expect(incidents[0]!.detail).toContain('PATCH /v1/admin/subdomains/{label}');
        // The page's own plain sentence takes these (Jouni, 2026-10-27).
        expect(incidents[0]!.params).toEqual({ count: '1', labels: 'opnotes' });

        expect(await classifySubdomainSiteOriginsOnce(storage, config)).toBeNull();
        expect((await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'subdomain_site_origin')).toHaveLength(1);
    });

    it('reads past one page of rows', async () => {
        for (let i = 0; i < 205; i++) await storage.createSubdomainSite(row(`notes-${i + 2}`, 'alice/notes.html', `alice@${NODE}`));
        await storage.createSubdomainSite(row('zz-shop', 'alice/notes.html', `op@${NODE}`));
        const out = await classifySubdomainSiteOriginsOnce(storage, config);
        // notes-2 .. notes-51 are auto-assign labels; notes-52 and up are not, so they stay undecided.
        expect(out?.publisher).toBe(50);
        expect(out?.unclassified).toHaveLength(155);
        expect(out?.operator).toBe(1);
        expect((await storage.getSubdomainSite('zz-shop'))?.origin).toBe('operator');
    });

    it('opens no incident when every row is classified', async () => {
        await storage.createSubdomainSite(row('notes', 'alice/notes.html', `alice@${NODE}`));
        expect(await classifySubdomainSiteOriginsOnce(storage, config)).toEqual({ operator: 0, publisher: 1, unclassified: [] });
        expect((await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'subdomain_site_origin')).toHaveLength(0);
    });
});

// The operator decides each address on the Security page with one press (Jouni, 2026-10-27).
describe('the subdomain incident, one entry per address', () => {
    let storage: SqliteStorage;
    const by = { principal: `op@${NODE}`, kind: 'human' as const };
    const incident = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'subdomain_site_origin');
    beforeEach(async () => {
        storage = new SqliteStorage(':memory:');
        await storage.createOwner({ name: 'op', publicKey: 'a2V5', roles: ['owner', 'operator'], createdAt: AT } as OwnerRecord);
        await storage.createSubdomainSite(row('opnotes', 'op/opnotes.html', `op@${NODE}`));
        await storage.createSubdomainSite(row('brand', 'op/brand.html', `op@${NODE}`));
    });

    it('names each address as an entry, and "app_only" serves it only at its app address', async () => {
        await classifySubdomainSiteOriginsOnce(storage, config);
        const [i] = await incident();
        expect(i!.entries?.map(e => [e.id, e.kind, e.action, e.status])).toEqual([
            ['brand', 'subdomain', 'app_only', 'open'], ['opnotes', 'subdomain', 'app_only', 'open'],
        ]);
        expect(i!.entries?.[1]?.params).toEqual({ label: 'opnotes', target: 'op/opnotes.html' });

        const r = await decideIncidentCase(config, storage, { incidentId: i!.id, name: 'opnotes', resolution: 'app_only', by });
        expect(r.ok).toBe(true);
        expect((await storage.getSubdomainSite('opnotes'))?.origin).toBe('publisher');

        // Keep leaves the address served as before, at both addresses.
        const k = await decideIncidentCase(config, storage, { incidentId: i!.id, name: 'brand', resolution: 'keep', by });
        expect(k.ok && k.data.incident_status).toBe('resolved');
        expect((await storage.getSubdomainSite('brand'))?.origin).toBeNull();
    });

    it('gives an incident recorded before entries existed one entry per address still undecided, once', async () => {
        await recordSecurityIncident(storage, config, {
            type: 'subdomain_site_origin', code: 'SUBDOMAIN_ORIGIN_UNKNOWN', actorGhii: `system@${NODE}`, actorName: 'node', source: 'boot',
            detail: '2 subdomain address(es) could not be told apart: brand, opnotes.',
        });
        await storage.updateSubdomainSite('brand', { origin: 'operator' });
        expect(await addSubdomainIncidentEntriesOnce(storage, config)).toEqual(['opnotes']);
        const [i] = await incident();
        expect(i!.entries?.map(e => e.id)).toEqual(['opnotes']);
        expect(await addSubdomainIncidentEntriesOnce(storage, config)).toBeNull();
    });
});

// The question was asked of the operator's own apps, where neither answer protects anyone (Jouni, 2026-10-28).
describe('the operator\'s own addresses need no decision', () => {
    let storage: SqliteStorage;
    const incident = async () => (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'subdomain_site_origin');
    beforeEach(async () => {
        storage = new SqliteStorage(':memory:');
        await storage.createOwner({ name: 'op', publicKey: 'a2V5', roles: ['owner', 'operator'], createdAt: AT } as OwnerRecord);
        await storage.createOwner({ name: 'alice', publicKey: 'a2V5', roles: ['owner'], createdAt: AT } as OwnerRecord);
        await storage.createSubdomainSite(row('opnotes', 'op/opnotes.html', `op@${NODE}`));
        await storage.createSubdomainSite(row('go', 'https://example.com/', 'erased:0a1b2c', 'redirect'));
    });

    it('keeps them as they are, takes them off the list, and leaves another account\'s app to decide', async () => {
        await storage.createSubdomainSite(row('brand', 'alice/notes.html', `alice@${NODE}`));
        await classifySubdomainSiteOriginsOnce(storage, config);
        expect((await incident())[0]!.entries?.map(e => e.id)).toEqual(['brand', 'go', 'opnotes']);

        expect(await keepOperatorOwnAddressesOnce(storage, config)).toEqual(['go', 'opnotes']);
        expect((await storage.getSubdomainSite('opnotes'))?.origin).toBe('operator');
        expect((await storage.getSubdomainSite('opnotes'))?.updatedAt).toBe(AT);
        expect((await storage.getSubdomainSite('go'))?.origin).toBe('operator');
        expect((await storage.getSubdomainSite('brand'))?.origin).toBeNull();
        expect(apexServesSite({ kind: 'app', origin: (await storage.getSubdomainSite('opnotes'))?.origin }, 'opnotes', HOSTS)).toBe(true);

        const [i] = await incident();
        expect(i!.status).toBe('open');
        expect(i!.entries?.map(e => [e.id, e.status])).toEqual([['brand', 'open']]);
        expect(await keepOperatorOwnAddressesOnce(storage, config)).toBeNull();
    });

    it('removes an incident that asked only about such addresses, entries or none', async () => {
        await classifySubdomainSiteOriginsOnce(storage, config);
        await recordSecurityIncident(storage, config, {
            type: 'subdomain_site_origin', code: 'SUBDOMAIN_ORIGIN_UNKNOWN', actorGhii: `system@${NODE}`, actorName: 'node', source: 'boot',
            detail: '1 subdomain address(es) could not be told apart: opnotes.',
        });
        expect(await incident()).toHaveLength(2);
        expect(await keepOperatorOwnAddressesOnce(storage, config)).toEqual(['go', 'opnotes']);
        expect(await incident()).toHaveLength(0);
    });

    it('resolves an incident whose other addresses the operator decided already', async () => {
        await storage.createSubdomainSite(row('brand', 'alice/notes.html', `alice@${NODE}`));
        await classifySubdomainSiteOriginsOnce(storage, config);
        const [before] = await incident();
        await decideIncidentCase(config, storage, { incidentId: before!.id, name: 'brand', resolution: 'app_only', by: { principal: `op@${NODE}`, kind: 'human' } });
        expect((await incident())[0]!.status).toBe('open');
        await keepOperatorOwnAddressesOnce(storage, config);
        const [after] = await incident();
        expect(after!.status).toBe('resolved');
        expect(after!.entries?.map(e => [e.id, e.status])).toEqual([['brand', 'done']]);
    });
});
