/**
 * @file test/unit/appdev-pitfall-covers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The research lists leave out what is already said elsewhere (services/appdev/internal/
 *   pitfall-covers.ts): every cover names a learned entry whose words are really in the text it points
 *   at, a shipped check named in CHECKED_PITFALLS exists, filterPitfalls holds back a covered or an
 *   enforced entry and names it, and `enforced: true` or the entry's own key lists it again.
 *
 *   WHY. 25 of the 30 learned entries reported after 2026-11-22 were still active on 2026-12-29,
 *   28 of the reviewed SKILL rows were already said by shipped text, and the list tool listed all 33
 *   curated entries a publish check enforces beside the traps.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-pitfall-covers.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-30 — The aimeat-auth and aimeat-agents guides cover one learned entry each.
 *   v1.0.1 — 2026-12-29 — The not-shipped curated example is team-data-in-personal-memory: namespace-rule now
 *     carries enforcedBy (decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura).
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, G0 and E2).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AimeatConfig } from '../../src/config.js';
import { BUILTIN_SKILLS } from '../../src/data/builtin-skills.js';
import { getLibraryPack } from '../../src/data/library-packs.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { INTERVIEW_STEP_SECTION } from '../../src/data/builtin-skills.app-builder-atelier-steps.js';
import { atelierPlatformPiece } from '../../src/services/builder/atelier-platform.js';
import { buildAtelierPrompt } from '../../src/services/builder/atelier-prompt.js';
import { buildExtensionPrompt } from '../../src/services/builder/extension-prompt.js';
import {
    allPitfallCovers, heldBack, coveredBy, checkedBy, shippedFindingIds, CHECKED_PITFALLS,
} from '../../src/services/appdev/internal/pitfall-covers.js';
import { filterPitfalls, heldBackAnswer, type PitfallLike } from '../../src/services/appdev/kb.js';

const config = { baseUrl: 'https://node.example', nodeId: 'test-node' } as unknown as AimeatConfig;

/** The text a cover's `at` is served as. */
function textAt(at: string): string {
    const [ref] = at.split('#');
    if (ref.startsWith('node:')) return BUILTIN_SKILLS.find(s => s.name === ref.slice('node:'.length))?.skillMd ?? '';
    if (ref.startsWith('library-pack:')) return getLibraryPack(ref.slice('library-pack:'.length))?.aiDoc ?? '';
    if (ref === 'build-app-atelier-2/interview') return INTERVIEW_STEP_SECTION;
    if (ref.startsWith('build-app-atelier/')) return atelierPlatformPiece(ref.slice('build-app-atelier/'.length), config.baseUrl)?.text ?? '';
    if (ref === 'build-app-atelier') return buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;
    if (ref === 'build-extension') return buildExtensionPrompt(config).full;
    return '';
}

/** For each covered learned entry, words of its fix that its text must hold. */
const SAYS: Record<string, string> = {
    'app/playwright-chromium-is-not-the-owners-browser': 'Name the browser',
    'app/playwright-driving-aimeat-apps': 'data-ak-field',
    'auth/verify-app-signup-in-real-consent-popup': 'real consent window',
    'publish/automation-browser-never-hides-or-goes-fullscreen': 'requestFullscreen',
    'publish/console-check-that-misses-browser-warnings': 'Log.entryAdded',
    'ui/playwright-scroll-hides-overflow-lock': 'page.mouse.wheel',
    'i18n/counted-strings-break-at-one': 'A count goes after a colon',
    'auth/app-token-cannot-decide-approvals-or-notify-others': 'reaches only your own owner',
    'group-apps/workspace-draft-visibility-organism': 'is written at `organism:<id>`',
    'data/app-cannot-change-locked-workspace-schema': 'one open object',
    'app/head-request-hides-cors-headers': 'Vary: Origin',
    'publish/app-icon-not-from-storage-upload': 'icon_upload',
    'performance/frame-work-with-no-budget-on-a-browser-without-jit': '--js-flags=--jitless',
    'auth/own-password-form-flagged-by-usage-watch': 'A password field of your own',
    'data/users-customers-go-through-intake-not-parties': 'never into `AIMEAT.parties`',
    'auth/app-parties-one-member-model': 'never a second member model',
    'data/agent-reads-app-data-needs-owner-visibility': 'with visibility `owner`',
    'realtime/memory-live-domain-never-reaches-another-account': 'never `memory`',
    'design/signature-look-goes-through-tokens': '--ak-*',
    'ext/scheduled-run-cannot-read-workspace-records': 'only `appendRows`, `readRows` and `readRow`',
    'ext/schedule-cannot-read-records-space': 'only `appendRows`, `readRows` and `readRow`',
    'ext/row-writerole-checks-extension-installer': '`writeRole` applies to them',
    'data/extension-memory-1000-keys-fold-and-shard': 'the namespace holds 1000 keys',
    'ext/app-tool-answer-grows-with-data': 'Keep an answer the size of a summary',
    'ext/shared-helper-per-action-bloats-extension': 'only the helpers it uses',
    'ext/extension-schedule-installer-only': 'belongs to its installer\'s account',
    'ext/paid-action-needs-its-own-price': 'carries its own money price',
    'app/skip-research-first-yields-half-baked-app': 'Research first',
    'publish/test-unpublished-page-on-real-app-origin': 'aimeat_app_draft_seed',
    'data/outside-program-writes-use-a-receiver': 'An access token',
    'data/shared-content-in-publisher-memory': 'The app\'s art, sounds, game data',
    'data/team-data-in-app-space': 'A team\'s data NEVER goes in the app space',
    'games/second-finger-makes-no-click': 'acts on `pointerdown`',
    'performance/canvas-filter-in-animation': 'never sets `ctx.filter`',
    'app/canvas-height-100-percent-grows-forever': 'DEFINITE height',
    'rendering/three-render-target-pool-resize-attachments': 'depthTexture.needsUpdate',
    'app/bundle-three-addons-app-plane': 'module.exports = window.THREE',
    'app/living-machine-chips-and-number-format': 'give the machine no block',
    'realtime/microphone-level-against-a-fixed-threshold': 'microphone\'s own noise',
    'app/createtask-has-no-tags-field': 'carry an app marker in the title',
    'app/getlang-navigator-overrides-app-default-language': '<meta name="aimeat-default-lang" content="fi">',
};

describe('a cover names a learned entry its text really says', () => {
    const covers = allPitfallCovers();
    const curated = new Set(getAppdevPitfalls({ includeOutdated: true }).map(p => p.id));

    it('names each entry as category/slug, never a curated id, and each once', () => {
        const seen = new Set<string>();
        for (const c of covers) {
            for (const p of c.pitfalls) {
                expect(p, c.at).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/);
                expect(curated.has(p), p).toBe(false);
                expect(seen.has(p), `${p} is covered twice`).toBe(false);
                seen.add(p);
            }
        }
        expect(seen.size).toBe(Object.keys(SAYS).length);
    });

    for (const c of allPitfallCovers()) {
        for (const p of c.pitfalls) {
            it(`${p} is said at ${c.at}`, () => {
                const text = textAt(c.at);
                expect(text.length, `${c.at} resolves to no text`).toBeGreaterThan(0);
                expect(SAYS[p], `${p} has no phrase in this test`).toBeDefined();
                expect(text).toContain(SAYS[p]);
            });
        }
    }
});

describe('a shipped check named for a learned entry exists', () => {
    it('names a module under src and a function or a code in it', () => {
        expect(Object.keys(CHECKED_PITFALLS).length).toBeGreaterThan(0);
        for (const [ref, check] of Object.entries(CHECKED_PITFALLS)) {
            const [mod, symbol] = check.split(':');
            const file = join(import.meta.dirname, '..', '..', 'src', `${mod}.ts`);
            expect(existsSync(file), `${ref}: no ${mod}.ts`).toBe(true);
            expect(readFileSync(file, 'utf8')).toContain(symbol);
            expect(checkedBy(ref)).toBe(check);
            expect(shippedFindingIds().has(ref)).toBe(true);
        }
    });

    it('counts every curated id a publish check enforces as a shipped finding', () => {
        for (const p of getAppdevPitfalls().filter(e => e.enforcedBy)) expect(shippedFindingIds().has(p.id), p.id).toBe(true);
        // A curated entry no check names. namespace-rule was this example until it got its enforcedBy
        // (decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura, 2026-12-29).
        expect(shippedFindingIds().has('team-data-in-personal-memory')).toBe(false);
    });
});

describe('heldBack', () => {
    it('holds back a curated entry a check enforces, and lists one no check covers', () => {
        expect(heldBack({ source: 'curated', enforced_by: 'artifact-lint:checkMetas' })).toEqual({ enforced_by: 'artifact-lint:checkMetas' });
        expect(heldBack({ source: 'curated' })).toBeNull();
    });

    it('holds back a learned entry a served text covers, and names the text', () => {
        expect(coveredBy('ext/extension-schedule-installer-only')).toBe('node:aimeat-extension-builder#7');
        expect(heldBack({ source: 'learned', ref: 'ext/extension-schedule-installer-only' })).toEqual({ covered_by: 'node:aimeat-extension-builder#7' });
    });

    it('holds back a learned entry whose way out is a check the node ships, and not one it does not', () => {
        expect(heldBack({ source: 'learned', ref: 'ui/x-not-covered', way_out: { kind: 'check', ref: 'hand-rolled' } })).toEqual({ enforced_by: 'hand-rolled' });
        expect(heldBack({ source: 'learned', ref: 'ui/x-not-covered', way_out: { kind: 'check', ref: 'ui/a-check-not-shipped' } })).toBeNull();
        expect(heldBack({ source: 'learned', ref: 'ui/x-not-covered', way_out: { kind: 'skill', ref: 'node:x#1' } })).toBeNull();
        expect(heldBack({ source: 'learned', ref: null })).toBeNull();
    });
});

describe('filterPitfalls leaves out what is said elsewhere', () => {
    const rows: PitfallLike[] = [
        { source: 'curated', id: 'app-meta-declarations', title: 'Metas', enforced_by: 'artifact-lint:checkMetas', severity: 'warn', updated: '2026-01-01' },
        { source: 'curated', id: 'namespace-rule', title: 'Namespaces', severity: 'critical', updated: '2026-01-01' },
        { source: 'learned', key: 'packages/appdev-pitfalls/ext/extension-schedule-installer-only', title: 'Schedule', category: 'ext', slug: 'extension-schedule-installer-only', severity: 'warn', updated: '2026-02-01', open: 'aimeat_memory_read {}' },
        { source: 'learned', key: 'packages/appdev-pitfalls/ui/own-trap', title: 'Own trap', category: 'ui', slug: 'own-trap', severity: 'warn', updated: '2026-03-01' },
    ];

    it('holds back the enforced and the covered entries and names each with why', () => {
        const page = filterPitfalls(rows, { sort: 'severity' });
        expect(page.pitfalls.map(p => p.id ?? p.key)).toEqual(['namespace-rule', 'packages/appdev-pitfalls/ui/own-trap']);
        expect(page.total).toBe(2);
        expect(page.held_back).toEqual([
            { ref: 'app-meta-declarations', title: 'Metas', enforced_by: 'artifact-lint:checkMetas' },
            { ref: 'ext/extension-schedule-installer-only', title: 'Schedule', open: 'aimeat_memory_read {}', covered_by: 'node:aimeat-extension-builder#7' },
        ]);
        const answer = heldBackAnswer(page.held_back);
        expect(answer.held_back).toBe(2);
        expect((answer.enforced as unknown[]).length).toBe(1);
        expect((answer.covered as unknown[]).length).toBe(1);
        expect(String(answer.held_back_note)).toContain('enforced: true');
    });

    it('lists everything with enforced: true', () => {
        const page = filterPitfalls(rows, { enforced: true });
        expect(page.total).toBe(4);
        expect(page.held_back).toEqual([]);
        expect(heldBackAnswer(page.held_back)).toEqual({});
    });

    it('lists an entry named by its curated id or its own slug', () => {
        expect(filterPitfalls(rows, { category: 'app-meta-declarations' }).pitfalls.map(p => p.id)).toEqual(['app-meta-declarations']);
        const byKey = filterPitfalls(rows, { q: 'extension-schedule-installer-only' });
        expect(byKey.pitfalls.map(p => p.slug)).toEqual(['extension-schedule-installer-only']);
        expect(byKey.held_back).toEqual([]);
    });

    it('holds back nothing when nothing is covered (edge)', () => {
        const page = filterPitfalls([rows[1], rows[3]], {});
        expect(page.total).toBe(2);
        expect(page.held_back).toEqual([]);
    });
});
