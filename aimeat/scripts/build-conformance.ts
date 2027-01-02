/**
 * @file scripts/build-conformance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes what the node says about its conformance to AIMEAT Core from one data file,
 *   security/core-conformance.json: the tables, the counts and the open list of the evidence page, and the
 *   list discovery publishes as `profile_gaps`. To change a row, edit the data file and run the build; the
 *   text of the page outside those parts is written by hand.
 *
 *   It writes nothing when the rows are wrong: a requirement without a row, a partial row that does not say
 *   whether its difference is known, an open row without its sentence, or a met row that names no test and is
 *   not in security/core-untested-baseline.json (scripts/lib/core-conformance.ts conformanceProblems).
 * @structure main
 * @usage
 *   pnpm build:conformance    # write the page and the discovery list; take proved ids off the baseline
 *   pnpm check:conformance    # fail when the rows are wrong or a written file is stale
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DATA, DISCOVERY, UNTESTED, checklist, conformanceProblems, renderDiscovery, renderPage, shrinkUntested, type Conformance,
} from './lib/core-conformance.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n');
const check = process.argv.includes('--check');

const data = JSON.parse(read(DATA)) as Conformance;
const baseline = JSON.parse(read(UNTESTED)) as { note: string; untested: string[] };
const core = checklist(read(data.core));

const untested = check ? baseline.untested : shrinkUntested(data, baseline.untested);
const problems = conformanceProblems(data, core, untested);
if (problems.length > 0) {
  console.error(`The conformance rows (${DATA}) are wrong:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}

const files: [string, string][] = [
  [data.page, renderPage(read(data.page), data, core)],
  [DISCOVERY, renderDiscovery(data, core)],
  [UNTESTED, `${JSON.stringify({ ...baseline, untested }, null, 2)}\n`],
];
const stale = files.filter(([path, text]) => { try { return read(path) !== text; } catch { return true; } }); // a file that is not there yet is stale
if (check) {
  if (stale.length > 0) {
    console.error(`Not what ${DATA} says: ${stale.map(([p]) => p).join(', ')}. Edit the data file, not these, and run: pnpm build:conformance`);
    process.exit(1);
  }
  console.log(`✓ Core conformance: ${core.length} requirements, ${untested.length} met without a named test`);
} else {
  for (const [path, text] of stale) { writeFileSync(join(ROOT, path), text); console.log(`wrote ${path}`); }
  if (stale.length === 0) console.log('nothing to write');
}
