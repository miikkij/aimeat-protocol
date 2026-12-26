/**
 * @file include.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The script that several package pages share. A package page is a single file with nothing
 *   to import from, so the shared source stays in this folder and each package's builder puts it into
 *   the page, where the page has the marker line. In the node's source it is one generated module,
 *   aimeat/src/data/package-workspace-choice.ts, that the generated pages take in.
 *   aimeat/test/unit/package-shared-parts.test.ts holds the module and every installed page to it.
 * @structure esc · pageLiteral(source, name) · writeWorkspaceChoice(root) · CHOICE_IMPORT
 * @usage import { esc, pageLiteral, writeWorkspaceChoice, CHOICE_IMPORT } from './shared/include.mjs';
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MARKER = '    // WORKSPACE-CHOICE\n';

/** Escape a string for safe embedding inside a JS template literal. */
export const esc = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');

/** The import line of a generated module whose page takes the shared script in. */
export const CHOICE_IMPORT = "import { WORKSPACE_CHOICE } from './package-workspace-choice.js';";

/** A page as the inside of a template literal, with the shared script where its marker line stands. */
export function pageLiteral(source, name) {
    const [before, after, ...more] = source.split(MARKER);
    if (after === undefined || more.length) throw new Error(`${name} must have exactly one WORKSPACE-CHOICE line`);
    return `${esc(before)}\${WORKSPACE_CHOICE}${esc(after)}`;
}

/** Write the generated module of the shared script. Every builder that uses it writes the same bytes. */
export function writeWorkspaceChoice(root) {
    const choice = readFileSync(new URL('./workspace-choice.js', import.meta.url), 'utf8');
    writeFileSync(resolve(root, 'aimeat/src/data/package-workspace-choice.ts'), `/**
 * @file package-workspace-choice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose workspace a package page opens: the script that the pages of digital-signage,
 *   businesslauncher and company-brain share, as a part of each page's own script.
 *
 *   GENERATED FILE — do not edit by hand. Edit packages/shared/workspace-choice.js and re-run
 *   \`node packages/build-digital-signage-pkg.mjs\`, \`node packages/build-businesslauncher-pkg.mjs\` and
 *   \`node packages/build-company-brain-pkg.mjs\`.
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
export const WORKSPACE_CHOICE = \`${esc(choice)}\`;
`);
}
