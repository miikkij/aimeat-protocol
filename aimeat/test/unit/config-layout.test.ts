/**
 * @file test/unit/config-layout.test.ts
 * @description Where the admin Config page shows a setting (public/views/admin/config-layout.js):
 *   the group a path lands in, the order of the groups under a heading, and the parts a group is
 *   divided into. Written when the page's groups stood in the order of the schema, so the page
 *   opened with the path of a video program and the AI keys were the ninth group of their heading.
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { DOMAINS, START_HERE, GROUP_PARTS, OTHER_PART, entryMatches, groupOfPath, domainOf, groupRank, partsOf } from '../../public/views/admin/config-layout.js';

interface Domain { id: string; groups: string[] }
interface Part { id: string; own: boolean; items: Array<{ path: string }> }
const items = (...paths: string[]): Array<{ path: string }> => paths.map((path) => ({ path }));

describe('the Config page layout', () => {
    it('reads an entry as one path, or as a prefix when it ends in *', () => {
        expect(entryMatches('ai.providers', 'ai.providers')).toBe(true);
        expect(entryMatches('ai.providers', 'ai.providers_extra')).toBe(false);
        expect(entryMatches('ai.node_key_*', 'ai.node_key_when_spent')).toBe(true);
        expect(entryMatches('agent.*', 'agents.policy_level')).toBe(false);
    });

    it('shows a section of one or two settings in the group of its neighbour', () => {
        expect(groupOfPath('totp.period')).toBe('passkey_totp');
        expect(groupOfPath('passkey.rp_id')).toBe('passkey_totp');
        expect(groupOfPath('setup.allowed_ips')).toBe('node');
        expect(groupOfPath('agents.policy_level')).toBe('agent');
        expect(groupOfPath('scopes.max_agent_scopes')).toBe('agent');
    });

    it('keeps a setting of the data out group out of the consent group', () => {
        expect(groupOfPath('consent.data_intermediation')).toBe('data_out');
        expect(groupOfPath('dataspace.enabled')).toBe('data_out');
        expect(groupOfPath('consent.enabled')).toBe('consents');
    });

    it('leaves a section no entry names as a group of its own', () => {
        expect(groupOfPath('email.transport')).toBe('email');
        expect(groupOfPath('brand_new_section.switch')).toBe('brand_new_section');
        expect(domainOf('brand_new_section')).toBe('other');
    });

    it('names every group under one heading, and the first groups in START_HERE', () => {
        const all = (DOMAINS as Domain[]).flatMap((d) => d.groups);
        expect(new Set(all).size).toBe(all.length);
        for (const g of START_HERE as string[]) expect(all).toContain(g);
    });

    it('orders the groups of a heading as DOMAINS names them', () => {
        const ai = (DOMAINS as Domain[]).find((d) => d.id === 'ai')!;
        // The schema lists content_class before ai; the page lists the AI keys first.
        const fromSchema = ['content', 'proactive', 'decide', 'ai'];
        expect([...fromSchema].sort((a, b) => groupRank(a) - groupRank(b))).toEqual(ai.groups);
        expect(groupRank('brand_new_section')).toBeGreaterThan(groupRank('proactive'));
    });

    it('divides a group into its parts, each in the order of its entries', () => {
        const parts: Part[] = partsOf('passkey_totp', items('totp.enabled', 'passkey.enabled', 'totp.period'));
        expect(parts.map((p) => p.id)).toEqual(['passkey', 'totp']);
        expect(parts.every((p) => !p.own)).toBe(true);
        expect(parts[1].items.map((i) => i.path)).toEqual(['totp.enabled', 'totp.period']);

        const ai: Part[] = partsOf('ai', items('ai.model_default_embed', 'ai.providers', 'ai.model_default_chat', 'ai.instance_key_configured'));
        expect(ai.map((p) => p.id)).toEqual(['keys', 'models']);
        expect(ai[0].items.map((i) => i.path)).toEqual(['ai.instance_key_configured', 'ai.providers']);
        expect(ai[1].items.map((i) => i.path)).toEqual(['ai.model_default_chat', 'ai.model_default_embed']);
    });

    it('gives the part that carries the group\'s own name no sub-heading, and puts it first', () => {
        const parts: Part[] = partsOf('node', items('setup.allowed_ips', 'node.name'));
        expect(parts.map((p) => [p.id, p.own])).toEqual([['node', true], ['setup', false]]);
        for (const [group, list] of Object.entries(GROUP_PARTS as Record<string, Array<{ id: string }>>)) {
            const own = list.findIndex((p) => p.id === group);
            expect(own, `the own part of ${group}`).toBeLessThanOrEqual(0);
        }
    });

    it('leaves out a part that has no setting, as under a search', () => {
        const parts: Part[] = partsOf('ai', items('ai.job_slots'));
        expect(parts.map((p) => p.id)).toEqual(['jobs']);
    });

    it('keeps a setting no part names on the page, last', () => {
        const parts: Part[] = partsOf('ai', items('ai.something_new', 'ai.providers'));
        expect(parts.map((p) => p.id)).toEqual(['keys', OTHER_PART]);
        expect(parts[1].items.map((i) => i.path)).toEqual(['ai.something_new']);
    });

    it('shows a group with no parts as one part of its own, and a page group in its own order', () => {
        const email: Part[] = partsOf('email', items('email.b', 'email.a'));
        expect(email).toEqual([{ id: 'email', own: true, items: items('email.b', 'email.a') }]);
        const out: Part[] = partsOf('data_out', items('consent.share_max_days', 'dataspace.enabled', 'consent.data_intermediation'));
        expect(out[0].items.map((i) => i.path)).toEqual(['consent.data_intermediation', 'dataspace.enabled', 'consent.share_max_days']);
    });
});
