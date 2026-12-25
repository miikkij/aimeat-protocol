/**
 * @file scripts/check-mcp-others-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every tool in the tool catalog says whether its answer can hold text that another account
 *   wrote (`othersText`, src/tool-catalog/others-text.ts), and the class agrees with what the tool takes.
 *
 *   WHY. The MCP servers mark such an answer as data and not instructions (src/mcp/others-text-notice.ts),
 *   and they read the class to know which answers. A new tool with a wrong or a missing class hands a
 *   stranger's words to a person's AI without the mark.
 *
 *   WHAT FAILS:
 *     - a tool with no class, or with a word that is no class;
 *     - `shared` on a tool that takes no organism and no account: the class reads which one the call names;
 *     - `none` on a read-only tool that takes an organism or another account's name, unless NO_TEXT says
 *       why its answer holds no text of theirs;
 *     - an entry of NO_TEXT whose tool is gone, or is no longer such a tool.
 *   Whether `named` is right (each item names its writer in a field the node writes) is a question for the
 *   reader of the change; test/e2e-others-text.ts asks it of the tools a stranger reaches most.
 * @structure NO_TEXT · othersTextProblems(defs) · main
 * @usage cd aimeat && pnpm check:mcp-others-text
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { pathToFileURL } from 'node:url';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../src/tool-catalog/definitions.js';
import type { AimeatToolDefinition } from '../src/tool-catalog/definitions/types.js';
import { OTHERS_TEXT_CLASSES } from '../src/tool-catalog/others-text.js';
import { ACCOUNT_ARGUMENTS, ORGANISM_ARGUMENTS } from '../src/tool-catalog/organism-arguments.js';

/** Input names that point at another account's data. */
const NAMES_ANOTHER = [...ACCOUNT_ARGUMENTS, 'gaii', 'agent_gaii', 'ghii'];

/** A read-only tool of class `none` that names an organism or an account, and why its answer has no text of theirs. */
export const NO_TEXT: Readonly<Record<string, string>> = {
    aimeat_workspace_rows_stats: 'Counts, sizes and times of a row space; no row is in the answer.',
};

type Entry = Pick<AimeatToolDefinition, 'name' | 'input' | 'annotations' | 'othersText'>;

const takes = (t: Entry, names: readonly string[]): boolean => names.some(n => n in (t.input ?? {}));

/** The problems, one line each. */
export function othersTextProblems(defs: readonly Entry[], noText: Readonly<Record<string, string>> = NO_TEXT): string[] {
    const problems: string[] = [];
    const asked = new Set<string>();
    for (const t of defs) {
        if (!(OTHERS_TEXT_CLASSES as readonly string[]).includes(t.othersText)) {
            problems.push(`${t.name}: othersText is ${JSON.stringify(t.othersText)}; it is one of ${OTHERS_TEXT_CLASSES.join(', ')}`);
            continue;
        }
        if (t.othersText === 'shared' && !takes(t, [...ORGANISM_ARGUMENTS, ...ACCOUNT_ARGUMENTS])) {
            problems.push(`${t.name}: 'shared' reads the organism or the account the call names, and the tool takes neither (${[...ORGANISM_ARGUMENTS, ...ACCOUNT_ARGUMENTS].join(', ')}). Use 'named' or 'always'`);
        }
        if (t.othersText === 'none' && t.annotations?.readOnlyHint === true && takes(t, [...ORGANISM_ARGUMENTS, ...NAMES_ANOTHER])) {
            asked.add(t.name);
            if (!noText[t.name]?.trim()) {
                problems.push(`${t.name}: a read of an organism's or another account's data with class 'none'. Give it 'shared', 'named' or 'always', or say in NO_TEXT why its answer holds no text of theirs`);
            }
        }
    }
    for (const name of Object.keys(noText)) {
        if (!asked.has(name)) problems.push(`${name}: listed in NO_TEXT and no longer a read-only tool of class 'none' that names an organism or an account. Delete the entry`);
    }
    return problems;
}

function main(): void {
    const defs = CLI_FALLBACK_TOOL_DEFINITIONS;
    const problems = othersTextProblems(defs);
    const of = (cls: string): number => defs.filter(t => t.othersText === cls).length;
    console.log(`[mcp-others-text] ${defs.length} tools: ${OTHERS_TEXT_CLASSES.map(c => `${c} ${of(c)}`).join(', ')}`);
    if (!problems.length) return;
    console.error(`[mcp-others-text] ${problems.length} problem(s). The classes are described in src/tool-catalog/others-text.ts:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
