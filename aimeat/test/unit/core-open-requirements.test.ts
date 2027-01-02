/**
 * @file test/unit/core-open-requirements.test.ts
 * @description The profiles the node claims and the evidence it publishes say the same thing.
 *   Core §0.3 lets a node claim a profile while a requirement of it is open only when discovery and
 *   the evidence file both list that requirement. Both are written from security/core-conformance.json
 *   (pnpm build:conformance), so this test reads neither the data file nor its generator for the first
 *   part: it reads the tables of docs/AIMEAT-Core-2027-02-evidence.md and the text of the edition as a
 *   reader does, and asks discovery. Every MUST that the page does not call met has to be in
 *   `profile_gaps` or say that nobody has read every code path.
 *   The second part holds the rules of the data file (scripts/lib/core-conformance.ts) on small rows.
 * @usage pnpm exec vitest run test/unit/core-open-requirements.test.ts
 * @version-history
 *   v2.1.0 — 2027-01-02 — Reads Core 2027-02, the edition discovery states. MCP-09 is open exactly on a node that
 *     runs its tools without the scope check.
 *   v2.0.0 — 2027-01-02 — Reads every row of the tables, not the numbered list of gaps. A partial row with a
 *     known difference was no gap in that list, and seven of them were missing from discovery.
 *   v1.3.0 — 2026-12-28 — Reads the evidence of Core 2027-01, the edition discovery states.
 *   v1.2.0 — 2026-12-25 — coreDiscoveryFields takes no version; the case for a 3.x node is gone.
 *   v1.1.0 — 2026-12-03 — Reads the evidence of Core 2026-12, the edition discovery states.
 *   v1.0.0 — 2026-10-16 — Initial (QA audit D3-06).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coreDiscoveryFields, CORE_PROFILES } from '../../src/services/node-docs/core-discovery.js';
import { conformanceProblems, openByProfile, shrinkUntested, type Conformance, type ConformanceRow, type Requirement } from '../../scripts/lib/core-conformance.js';

const doc = (name: string): string => readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', name), 'utf8');
const EVIDENCE = doc('AIMEAT-Core-2027-02-evidence.md');
const CORE = doc('AIMEAT-Core-2027-02.md');

/** Each requirement's status as the tables of sections 3 to 13 print it. */
const printed = new Map<string, string>();
for (const section of EVIDENCE.split(/^## /m).filter((s) => /^(?:[3-9]|1[0-3])\. /.test(s))) {
    for (const m of section.matchAll(/^\| ([A-Z]+-\d+) \| ([^|]+) \|/gm)) printed.set(m[1], m[2].replace(/\*\*/g, '').trim());
}
const musts = [...CORE.matchAll(/^- \*\*([A-Z]+-\d+)\*\* (.*)$/gm)].filter((m) => /\bMUST\b/.test(m[2])).map((m) => m[1]);

describe('the Core claim and its evidence', () => {
    // A node that serves personal nodes claims every profile, so every open requirement is in its answer.
    const fields = coreDiscoveryFields({ nodeType: 'full', personalNodesEnabled: true, commerceEnabled: false, x402Enabled: false });
    const declared = [...new Set(Object.values(fields.profile_gaps).flat())].sort();

    it('every MUST of the edition is met, or discovery lists it, or the page says that it is not verified', () => {
        expect(musts.length).toBeGreaterThan(200);
        const open = musts.filter((id) => !/^(met( \(4\.0\.0\))?|n\/a|partial, not verified)$/.test(printed.get(id) ?? 'no row'));
        expect(open.sort()).toEqual(declared);
    });

    it('the open list at the top of the page names the same requirements', () => {
        const list = EVIDENCE.slice(EVIDENCE.indexOf('## Open requirements'), EVIDENCE.indexOf('## Earlier counts'));
        expect([...list.matchAll(/^\| ([A-Z]+-\d+) \|/gm)].map((m) => m[1]).sort()).toEqual(declared);
    });

    it('each open requirement is under the profile the edition gives it', () => {
        expect(fields.profiles).toEqual([...CORE_PROFILES]);
        for (const [profile, ids] of Object.entries(fields.profile_gaps)) {
            expect(fields.profiles).toContain(profile);
            for (const id of ids) expect(CORE, id).toMatch(new RegExp(`^\\| ${id} \\| [\\d.]+ \\| [^|]*${profile}[^|]* \\|`, 'm'));
        }
    });

    it('a node that runs its MCP tools without the scope check says that it does not meet MCP-09', () => {
        const node = { nodeType: 'full', personalNodesEnabled: false, commerceEnabled: false, x402Enabled: false } as const;
        expect(coreDiscoveryFields({ ...node, mcpEnforceScopes: false }).profile_gaps.MCP).toContain('MCP-09');
        expect(coreDiscoveryFields({ ...node, mcpEnforceScopes: true }).profile_gaps.MCP ?? []).not.toContain('MCP-09');
    });

    it('a node publishes no open requirement of a profile it does not claim', () => {
        const plain = coreDiscoveryFields({ nodeType: 'full', personalNodesEnabled: false, commerceEnabled: false, x402Enabled: false });
        expect(plain.profiles).not.toContain('Personal Node');
        for (const p of Object.keys(plain.profile_gaps)) expect(plain.profiles).toContain(p);
    });
});

describe('the rules of the conformance rows', () => {
    const core: Requirement[] = [
        { id: 'ID-01', section: 3, profiles: ['Base'], should: false },
        { id: 'FED-01', section: 9, profiles: ['Federation', 'Agent Keys'], should: false },
        { id: 'MCP-01', section: 11, profiles: ['MCP'], should: true },
    ];
    const met = (id: string, section: number): ConformanceRow => ({ id, section, status: 'met', evidence: '`aimeat/test/unit/a.test.ts`', missing: '' });
    const data = (...rows: ConformanceRow[]): Conformance => ({ note: '', core: 'the edition', page: 'the page', rows });
    const good = [met('ID-01', 3), met('FED-01', 9), met('MCP-01', 11)];
    const withFirst = (change: Partial<ConformanceRow>): string[] => conformanceProblems(data({ ...good[0], ...change }, good[1], good[2]), core, []);

    it('takes rows that are complete', () => {
        expect(conformanceProblems(data(...good), core, [])).toEqual([]);
        expect(withFirst({ status: 'partial', shortfall: 'unverified' })).toEqual([]);
        expect(withFirst({ status: 'partial', shortfall: 'known', open: 'What is missing.' })).toEqual([]);
        expect(withFirst({ status: 'gap', open: 'What is missing.', wish: 'wish-a' })).toEqual([]);
    });

    it('refuses a requirement without a row, with two rows, or that the edition does not have', () => {
        expect(conformanceProblems(data(good[0], good[1]), core, [])).toEqual(['MCP-01 has no row']);
        expect(conformanceProblems(data(...good, good[0]), core, [])).toEqual(['ID-01 has two rows']);
        expect(conformanceProblems(data(...good, met('ID-99', 3)), core, [])).toEqual(['ID-99 is no requirement of the edition']);
    });

    it('refuses a partial row that does not say which kind it is, and an open row with no sentence or a gap with no wish', () => {
        expect(withFirst({ status: 'partial' }).join()).toContain('does not say whether the difference is known');
        expect(withFirst({ status: 'partial', shortfall: 'known' }).join()).toContain('no sentence for the open list');
        expect(withFirst({ status: 'gap', open: 'What is missing.' }).join()).toContain('names no wish');
    });

    it('refuses a new met row that names no test, and the list of old ones only gets shorter', () => {
        const read = data({ ...good[0], evidence: '`aimeat/src/a.ts`' }, good[1], good[2]);
        expect(conformanceProblems(read, core, []).join()).toContain('ID-01 is met and names no test');
        expect(conformanceProblems(read, core, ['ID-01'])).toEqual([]);
        expect(conformanceProblems(data(...good), core, ['ID-01']).join()).toContain('remove it');
        expect(shrinkUntested(data(...good), ['ID-01'])).toEqual([]);
        expect(shrinkUntested(read, [])).toEqual([]);
    });

    it('lists a known difference under each profile of its requirement, and a SHOULD under none', () => {
        const difference = { status: 'partial', shortfall: 'known', open: 'x' } as const;
        expect(openByProfile(data(good[0], { ...good[1], ...difference }, { ...good[2], ...difference }), core))
            .toEqual({ Federation: ['FED-01'], 'Agent Keys': ['FED-01'] });
    });
});
