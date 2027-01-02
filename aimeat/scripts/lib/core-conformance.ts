/**
 * @file scripts/lib/core-conformance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reference node's conformance to AIMEAT Core, read from one data file
 *   (security/core-conformance.json): one row for each numbered requirement of the current edition. The
 *   tables, the counts and the open list of the evidence page and the list that discovery publishes as
 *   `profile_gaps` are made from the rows, so they cannot say different things.
 *
 *   WHAT IS OPEN. Core §0.3 lets a node claim a profile while a MUST of it is not met only when discovery
 *   and the evidence both list that requirement. A row is open when its status is `gap`, or `partial` with
 *   `shortfall: "known"`: somebody read the code and found a difference from the text. `partial` with
 *   `shortfall: "unverified"` says that nobody has read every code path, and no difference is known. Until
 *   2027-01-02 both kinds were "partial", and seven known differences were missing from discovery.
 *
 *   WHAT IS PROVED. A row that is met names a test, or its id is in security/core-untested-baseline.json.
 *   That list only gets shorter: a requirement cannot become met on a reading of the code alone.
 *
 *   The requirement text, its profile and whether it is a SHOULD come from the edition itself (Appendix A).
 * @structure ConformanceRow · FactRow · checklist() · namesTest() · isOpen() · openByProfile() ·
 *   conformanceProblems() · renderPage() · renderDiscovery()
 * @usage import { conformanceProblems, renderPage } from './lib/core-conformance.js'; (scripts/build-conformance.ts)
 * @version-history
 *   v1.0.1 — 2027-01-02 — An open list with nothing in it says "None."
 *   v1.0.0 — 2027-01-02 — Initial.
 */

export const DATA = 'aimeat/security/core-conformance.json';
export const UNTESTED = 'aimeat/security/core-untested-baseline.json';
export const DISCOVERY = 'aimeat/src/services/node-docs/core-open-requirements.generated.ts';

export type Status = 'met' | 'partial' | 'gap' | 'n/a';

/** One numbered requirement. `evidence` and `missing` are the Markdown of the two cells on the page. */
export interface ConformanceRow {
  id: string;
  section: number;
  status: Status;
  /** The release a met requirement is met from, when the edition names one. */
  from?: string;
  /** Required on `partial`: a difference somebody found, or a reading nobody has finished. */
  shortfall?: 'known' | 'unverified';
  /** Required on an open row: the difference in one or two sentences, for the open list. */
  open?: string;
  /** The wish that tracks the fix. Required on a gap. */
  wish?: string;
  evidence: string;
  missing: string;
}

/** A row that states a fact beside the requirements of its section and is no requirement. */
export interface FactRow { fact: string; section: number; evidence: string; missing: string }

export interface Conformance { note: string; core: string; page: string; rows: (ConformanceRow | FactRow)[] }

/** A line of the edition's Appendix A. */
export interface Requirement { id: string; section: number; profiles: string[]; should: boolean }

export const isFact = (r: ConformanceRow | FactRow): r is FactRow => 'fact' in r;
export const requirementRows = (data: Conformance): ConformanceRow[] => data.rows.filter((r): r is ConformanceRow => !isFact(r));

/** Appendix A of the edition. A line whose requirement has no MUST is a SHOULD, by the edition's own text. */
export function checklist(core: string): Requirement[] {
  const text = new Map<string, string>();
  for (const m of core.matchAll(/^- \*\*([A-Z]+-\d+)\*\* (.*)$/gm)) text.set(m[1], m[2]);
  const out: Requirement[] = [];
  for (const m of core.matchAll(/^\| ([A-Z]+-\d+) \| (\d+)[.\d]* \| ([^|]+) \|/gm)) {
    const body = text.get(m[1]);
    if (body === undefined) throw new Error(`${m[1]} is in Appendix A of the edition and has no requirement text`);
    out.push({ id: m[1], section: Number(m[2]), profiles: m[3].split('+').map((p) => p.trim()), should: !/\bMUST\b/.test(body) });
  }
  return out;
}

/** Whether a row names a test: a file under aimeat/test/, or a test file by its name. */
export function namesTest(row: Pick<ConformanceRow, 'evidence' | 'missing'>): boolean {
  return /aimeat\/test\/|`[\w./-]+\.test\.ts`|`e2e-[\w-]+\.ts`/.test(`${row.evidence} ${row.missing}`);
}

/** A MUST the node is known not to meet in full: a client reads it as not met. */
export function isOpen(row: ConformanceRow, req: Requirement): boolean {
  return !req.should && (row.status === 'gap' || (row.status === 'partial' && row.shortfall === 'known'));
}

const byId = (core: Requirement[]): Map<string, Requirement> => new Map(core.map((r) => [r.id, r]));

/** The open requirements by profile, in the order of the edition: what discovery states as `profile_gaps`. */
export function openByProfile(data: Conformance, core: Requirement[]): Record<string, string[]> {
  const rows = new Map(requirementRows(data).map((r) => [r.id, r]));
  const out: Record<string, string[]> = {};
  for (const req of core) {
    const row = rows.get(req.id);
    if (row && isOpen(row, req)) for (const p of req.profiles) (out[p] ??= []).push(req.id);
  }
  return out;
}

/** What is wrong with the rows themselves, one sentence each. */
export function conformanceProblems(data: Conformance, core: Requirement[], untested: readonly string[]): string[] {
  const problems: string[] = [];
  const reqs = byId(core);
  const seen = new Set<string>();
  const unproved = new Set<string>();
  for (const row of requirementRows(data)) {
    const req = reqs.get(row.id);
    if (seen.has(row.id)) problems.push(`${row.id} has two rows`);
    seen.add(row.id);
    if (!req) { problems.push(`${row.id} is no requirement of ${data.core}`); continue; }
    if (row.section !== req.section) problems.push(`${row.id} is in section ${req.section} of the edition, not ${row.section}`);
    if (!['met', 'partial', 'gap', 'n/a'].includes(row.status)) problems.push(`${row.id}: unknown status "${row.status}"`);
    if (!row.evidence.trim()) problems.push(`${row.id} has no evidence`);
    if (row.status === 'partial' && row.shortfall !== 'known' && row.shortfall !== 'unverified') {
      problems.push(`${row.id} is partial and does not say whether the difference is known or the reading is unfinished (shortfall: "known" or "unverified")`);
    }
    if (row.status !== 'partial' && row.shortfall) problems.push(`${row.id} has a shortfall and its status is ${row.status}`);
    if (isOpen(row, req) && !row.open?.trim()) problems.push(`${row.id} is open and has no sentence for the open list (open)`);
    if (!isOpen(row, req) && row.open) problems.push(`${row.id} is not open and has a sentence for the open list (open)`);
    if (row.status === 'gap' && !row.wish) problems.push(`${row.id} is a gap and names no wish`);
    if (row.status === 'met' && !namesTest(row)) {
      unproved.add(row.id);
      if (!untested.includes(row.id)) problems.push(`${row.id} is met and names no test. Name the test that holds it in its evidence; ${UNTESTED} takes no new id`);
    }
    for (const cell of [row.evidence, row.missing]) if (/\n/.test(cell)) problems.push(`${row.id}: a cell is one line`);
  }
  for (const req of core) if (!seen.has(req.id)) problems.push(`${req.id} has no row`);
  for (const id of untested) if (!unproved.has(id)) problems.push(`${UNTESTED} lists ${id}, which now names a test or is not met: remove it (pnpm build:conformance does)`);
  return problems;
}

/** The ids of `untested` that still are met without a test: the list can only lose entries. */
export function shrinkUntested(data: Conformance, untested: readonly string[]): string[] {
  const unproved = new Set(requirementRows(data).filter((r) => r.status === 'met' && !namesTest(r)).map((r) => r.id));
  return untested.filter((id) => unproved.has(id));
}

/** The status cell of a row. */
export function statusCell(row: ConformanceRow, req: Requirement): string {
  if (row.status === 'gap') return '**gap**';
  if (row.status === 'n/a') return 'n/a';
  const should = req.should ? ' (SHOULD)' : '';
  if (row.status === 'met') return `met${row.from ? ` (${row.from})` : should}`;
  if (req.should) return 'partial (SHOULD)';
  return row.shortfall === 'known' ? '**partial, open**' : 'partial, not verified';
}

const HEAD = ['| ID | Status | Evidence | What is missing |', '|---|---|---|---|'];
const line = (...cells: string[]): string => `| ${cells.join(' | ')} |`.replace(/ {2}\|/g, ' |');

function sectionTable(data: Conformance, reqs: Map<string, Requirement>, section: number): string[] {
  return [...HEAD, ...data.rows.filter((r) => r.section === section).map((r) => (isFact(r)
    ? line(r.fact, 'fact', r.evidence, r.missing)
    : line(r.id, statusCell(r, reqs.get(r.id)!), r.evidence, r.missing)))];
}

function counts(data: Conformance, core: Requirement[], reqs: Map<string, Requirement>): string[] {
  const rows = requirementRows(data);
  const n = (f: (r: ConformanceRow) => boolean): number => rows.filter(f).length;
  const met = rows.filter((r) => r.status === 'met');
  const should = core.filter((r) => r.should).map((r) => r.id);
  const open = Object.entries(openByProfile(data, core));
  return [
    `Core has ${core.length} numbered requirements. ${core.length - should.length} of them contain a MUST or MUST NOT, and ${should.length} are SHOULD only (${should.join(', ')}).`,
    '',
    `- **${met.length} are met.** ${met.filter(namesTest).length} of those rows name the test that holds them. The other ${met.filter((r) => !namesTest(r)).length} were read in the code and name no test.`,
    `- **${n((r) => isOpen(r, reqs.get(r.id)!))} are open**${open.length > 0 ? `: ${open.map(([p, ids]) => `${ids.join(', ')} (${p})`).join('; ')}. A client reads each of them as not met.` : '.'}`,
    `- **${n((r) => r.status === 'partial' && !reqs.get(r.id)!.should && r.shortfall === 'unverified')} are not verified on every code path.** No difference from the text is known.`,
    `- **${n((r) => r.status === 'partial' && reqs.get(r.id)!.should)} are SHOULD** requirements with a stated shortfall.`,
    `- **${n((r) => r.status === 'n/a')} are n/a**: rules for readers or editors, with no node behaviour to check.`,
  ];
}

function openTable(data: Conformance, reqs: Map<string, Requirement>): string[] {
  const open = requirementRows(data).filter((r) => isOpen(r, reqs.get(r.id)!));
  if (open.length === 0) return ['None.'];
  return ['| ID | Profile | What the node does not do | Wish |', '|---|---|---|---|',
    ...open.map((r) => line(r.id, reqs.get(r.id)!.profiles.join(', '), r.open ?? '', r.wish ? `\`${r.wish}\`` : 'none yet'))];
}

/** Replace what stands between `<!-- generated:NAME -->` and `<!-- /generated:NAME -->`. */
function between(page: string, name: string, body: string[]): string {
  const start = `<!-- generated:${name} -->`;
  const end = `<!-- /generated:${name} -->`;
  const a = page.indexOf(start);
  const b = page.indexOf(end);
  if (a < 0 || b < a) throw new Error(`the evidence page has no ${start} … ${end}`);
  return `${page.slice(0, a + start.length)}\n\n${body.join('\n')}\n\n${page.slice(b)}`;
}

/** The evidence page with its counts, its open list and its eleven tables written from the rows. */
export function renderPage(page: string, data: Conformance, core: Requirement[]): string {
  const reqs = byId(core);
  let out = between(page, 'counts', counts(data, core, reqs));
  out = between(out, 'open', openTable(data, reqs));
  for (const section of new Set(core.map((r) => r.section))) {
    const lines = out.split('\n');
    const at = lines.findIndex((l) => l.startsWith(`## ${section}. `));
    const from = at < 0 ? -1 : lines.findIndex((l, i) => i > at && l === HEAD[0]);
    const next = lines.findIndex((l, i) => i > at && l.startsWith('## '));
    if (from < 0 || (next > 0 && from > next)) throw new Error(`the evidence page has no requirement table under "## ${section}."`);
    let to = from;
    while (to < lines.length && lines[to].startsWith('|')) to++;
    lines.splice(from, to - from, ...sectionTable(data, reqs, section));
    out = lines.join('\n');
  }
  return out;
}

/** The module discovery reads. */
export function renderDiscovery(data: Conformance, core: Requirement[]): string {
  const open = Object.entries(openByProfile(data, core));
  return `/**
 * @file src/services/node-docs/core-open-requirements.generated.ts
 * @description GENERATED by scripts/build-conformance.ts from security/core-conformance.json — do not edit.
 *   The Core requirements this node does not meet in full, by profile. \`pnpm build:conformance\` rewrites
 *   it; \`pnpm check:conformance\` refuses a stale copy.
 */
export const CORE_OPEN_REQUIREMENTS = {
${open.map(([p, ids]) => `  ${JSON.stringify(p).replace(/^"(\w+)"$/, '$1').replace(/"/g, "'")}: [${ids.map((i) => `'${i}'`).join(', ')}],`).join('\n')}
} as const;
`;
}
