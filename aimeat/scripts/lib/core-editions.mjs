/**
 * @file scripts/lib/core-editions.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds the published editions of AIMEAT Core to their published requirements. Core
 *   §0.2 rule 1: an edition is not edited in place after publication, except for errata. Until
 *   2026-12-28 nothing checked it, and 36 requirements were added to 2026-12 after it was published,
 *   so two texts had one name. security/core-editions.json holds, for each edition, the number of its
 *   requirements and one hash over their text; check:docs refuses an edition whose requirements
 *   differ from it. The text around the requirements is free: status, notes and examples change
 *   nothing a node must do.
 * @structure coreRequirements, coreFingerprint, coreEditionProblems.
 * @usage import { coreEditionProblems } from './lib/core-editions.mjs' (check-docs.mjs)
 * @version-history
 *   v1.0.0 - 2026-12-28 - Initial.
 */
import { createHash } from 'node:crypto';

export const CORE_LEDGER = 'aimeat/security/core-editions.json';

/**
 * The numbered requirements of an edition, each the whole line that starts with its id, sorted so
 * that moving a requirement to another section changes nothing.
 * @param {string} content
 * @returns {string[]}
 */
export function coreRequirements(content) {
  return content.replace(/\r\n/g, '\n').split('\n')
    .filter(line => /^- \*\*[A-Z]+-\d+\*\*/.test(line))
    .map(line => line.trimEnd())
    .sort();
}

/**
 * @param {string} content
 * @returns {{ requirements: number, sha256: string }}
 */
export function coreFingerprint(content) {
  const lines = coreRequirements(content);
  return { requirements: lines.length, sha256: createHash('sha256').update(lines.join('\n')).digest('hex') };
}

/**
 * @param {{ files: string[], read: (path: string) => string, ledger: { editions: Record<string, { published: string, requirements: number, sha256: string }> } }} input
 *   files: the tracked and new files under docs/.
 * @returns {string[]} one sentence for each edition that differs from the ledger
 */
export function coreEditionProblems({ files, read, ledger }) {
  const problems = [];
  const present = new Set();
  for (const path of files) {
    const edition = /^docs\/AIMEAT-Core-(\d{4}-\d{2})\.md$/.exec(path)?.[1];
    if (!edition) continue;
    present.add(edition);
    const now = coreFingerprint(read(path));
    const kept = ledger.editions[path];
    if (!kept) {
      problems.push(`${path}: a new Core edition needs its row in ${CORE_LEDGER}: ${JSON.stringify({ [path]: { published: 'YYYY-MM-DD', ...now } })}`);
    } else if (now.sha256 !== kept.sha256 || now.requirements !== kept.requirements) {
      problems.push(`${path}: the requirements differ from the edition published on ${kept.published} (${kept.requirements} then, ${now.requirements} now; git diff shows which). `
        + 'A published edition is not edited in place (Core §0.2). Write a new or changed requirement in docs/AIMEAT-Core-proposal-<topic>.md, from which the next dated edition takes it, and put a correction in the edition\'s errata. '
        + `Change the hash in ${CORE_LEDGER} only for an erratum that the edition applies in its text.`);
    }
  }
  for (const path of Object.keys(ledger.editions)) {
    if (!present.has(/(\d{4}-\d{2})\.md$/.exec(path)?.[1] ?? '')) problems.push(`${CORE_LEDGER} names ${path}, which does not exist: a published edition stays in docs/`);
  }
  return problems;
}
