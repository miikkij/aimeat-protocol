/**
 * @file test/unit/package-apps-declare-scopes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every page of the example packages asks at sign-in for the permissions its own code uses.
 *   A page that declares fewer is refused by the node (403 SCOPE_DENIED) in a new installation. The
 *   calls are read by the function that the publish check uses (services/app/scope-needs.ts), from the
 *   page and from the cortex libraries of its package.
 * @structure the installed packages · the pages that no builder installs
 * @usage pnpm exec vitest run test/unit/package-apps-declare-scopes.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-12).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getExamplePackages } from '../../src/data/example-packages.js';
import { undeclaredScopeNeeds } from '../../src/services/app/scope-needs.js';

const file = (p: string) => readFileSync(new URL(`../../../packages/${p}`, import.meta.url), 'utf8');

const installed = getExamplePackages().flatMap((p) => {
    const libs = p.components.filter((c) => c.type === 'cortex').map((c) => ({ source: `${p.name}/${c.id}`, text: String(c.content) }));
    return p.components.filter((c) => c.type === 'app').map((c) => [`${p.name}/${c.id}`, String(c.content), libs] as const);
});

const byHand = [
    ['agent-kanban', 'agent-kanban/app-agent-kanban.html'],
    ['club-board', 'club-board/app-club-board.html'],
    ['data-appraisal', 'data-appraisal/app-data-appraisal.html'],
    ['workspace-notes', 'workspace-notes/app-workspace-notes.html'],
].map(([name, path]) => [name!, file(path!), []] as const);

describe('a package page asks for the permissions it uses', () => {
    it('reads the pages this test is about', () => { expect(installed.length).toBeGreaterThanOrEqual(5); });

    it.each([...installed, ...byHand])('%s', (_name, html, libs) => {
        const { missing, evidence } = undeclaredScopeNeeds(html, libs, { publish: true });
        expect(missing, evidence.map((e) => `${e.word}: ${e.evidence}`).join('\n')).toEqual([]);
    });
});
