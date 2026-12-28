/**
 * @file test/unit/readme-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What check:docs holds the root README.md to (scripts/lib/readme-rules.mjs): its links
 *   and pictures name files and headings that exist, every screenshot in the repository is shown, the
 *   Node version is the package's, and a new area of the feature list is named or left out on purpose.
 * @usage pnpm exec vitest run test/unit/readme-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { headingAnchors, LEFT_OUT_SECTIONS, readmeProblems } from '../../scripts/lib/readme-rules.mjs';

const BLOB = 'https://github.com/miikkij/aimeat-protocol/blob/main';
const RAW = 'https://raw.githubusercontent.com/miikkij/aimeat-protocol/main';
const leftOut = [...LEFT_OUT_SECTIONS.keys()].map(n => `## ${n}. Left out ${n}`).join('\n');
const files: Record<string, string> = {
    'docs/AIMEAT-Feature-List.md': `# Features\n## 5. Memory, files and search\n${leftOut}\n`,
    'docs/guide.md': '# Guide\n## 6b. A company node, step by step\n```\n## not a heading\n```\n## Twice\n## Twice\n',
    'assets/screenshots/page.png': '',
    'aimeat/package.json': '{}',
};
const good = [
    '# AIMEAT',
    `[memory](${BLOB}/docs/AIMEAT-Feature-List.md#5-memory-files-and-search)`,
    `[guide](${BLOB}/docs/guide.md#6b-a-company-node-step-by-step), [below](#more), [folder](${BLOB.replace('blob', 'tree')}/aimeat)`,
    `<img src="${RAW}/assets/screenshots/page.png" />`,
    'You need Node.js 24.22.3 or later.',
    '## More',
].join('\n');
const check = (content: string, over: Record<string, string> = {}) => {
    const all = { ...files, ...over };
    return readmeProblems({ content, tracked: new Set(Object.keys(all)), read: (p: string) => all[p], nodeVersion: '24.22.3' });
};

describe('headingAnchors', () => {
    it('makes the anchors GitHub makes, numbers a repeated heading and skips fenced blocks', () => {
        expect([...headingAnchors(files['docs/guide.md'])]).toEqual(['guide', '6b-a-company-node-step-by-step', 'twice', 'twice-1']);
        expect([...headingAnchors('## 8. Automation: schedules, workflows and [extensions](x.md)')]).toEqual(['8-automation-schedules-workflows-and-extensions']);
    });
});

describe('readmeProblems', () => {
    it('accepts a README whose links, pictures and version are right', () => {
        expect(check(good)).toEqual([]);
    });

    it('refuses a link and a picture that name no tracked file', () => {
        expect(check(`${good}\n[x](${BLOB}/docs/gone.md)\n<img src="${RAW}/assets/screenshots/old.png" />`)).toEqual([
            'links docs/gone.md, which is not in the repository',
            'links assets/screenshots/old.png, which is not in the repository',
        ]);
    });

    it('refuses a heading that does not exist, in another file and in the README itself', () => {
        const problems = check(`${good}\n[x](${BLOB}/docs/guide.md#not-a-heading) [y](#gone)`);
        expect(problems).toHaveLength(2);
        expect(problems[0]).toContain('docs/guide.md#not-a-heading');
        expect(problems[1]).toContain('#gone');
    });

    it('refuses a screenshot in the repository that the README does not show', () => {
        expect(check(good, { 'assets/screenshots/unused.png': '' })).toEqual([
            'does not show assets/screenshots/unused.png; use the picture or remove the file',
        ]);
    });

    it('refuses another Node version than the package asks for, and no version at all', () => {
        expect(check(good.replace('24.22.3', '22.1.0'))).toEqual(['says Node.js 22.1.0, and aimeat/package.json asks for 24.22.3']);
        expect(check(good.replace('24.22.3 or later', '24'))[0]).toContain('does not say which Node.js version');
    });

    it('asks about a new area of the feature list, and about a list entry that is no longer true', () => {
        const list = files['docs/AIMEAT-Feature-List.md'];
        expect(check(good, { 'docs/AIMEAT-Feature-List.md': `${list}## 99. Something new\n` })[0]).toContain('"99. Something new"');
        const [first] = LEFT_OUT_SECTIONS.keys();
        expect(check(`${good}\n[x](${BLOB}/docs/AIMEAT-Feature-List.md#${first}-left-out-${first})`)[0]).toContain('take it off that list');
        expect(check(good, { 'docs/AIMEAT-Feature-List.md': list.replace(`## ${first}. Left out ${first}\n`, '') })[0]).toContain(`section ${first} `);
    });
});
