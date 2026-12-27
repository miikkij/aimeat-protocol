/**
 * @file src/services/approvals-export/internal/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files of an approvals export, from its rows: one CSV per source, the summary in
 *   the asker's language as summary.md and summary.pdf (the same lines, summary-pdf.ts), and
 *   checksums.txt, the SHA-256 of each of those files. The SHA-256 of checksums.txt is the export's
 *   checksum: the one value the node signs (services/attestation/attestation.ts createNodeAttestation, kind
 *   `approvals-export`).
 *
 *   THE FILES ARE SIGNED, NOT THE ZIP. The ZIP writer stamps the time on every entry, so two ZIPs of
 *   the same files differ byte for byte. A reader checks an export by hashing each file in it,
 *   comparing with checksums.txt, hashing checksums.txt and comparing with the signed record.
 *
 *   CSV. RFC 4180: a comma between cells, CRLF between rows, a cell with a comma, a quote or a line
 *   break in quotes. UTF-8 with a byte order mark, so a spreadsheet program reads ä and ñ. A cell
 *   that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading apostrophe, so a
 *   spreadsheet program shows it as text and never runs it as a formula.
 *
 *   WHAT THE CHECKSUM TELLS. A file's SHA-256 is one-way and its input holds times and ids nobody
 *   can list, so the checksum gives no row back. A source with no rows is the header line alone,
 *   whose checksum is the same in every export: it says "no rows", which the row count says too.
 * @structure ExportMeta · ExportFile · BuiltExport · csvCell · csvOf · summaryLines · buildExportFiles · sha256Hex
 * @usage const built = await buildExportFiles(rows, meta, createT(meta.lang));
 * @version-history
 *   v1.2.1 — 2026-12-26 — An organism's name is one line of text in the summary, whatever it holds: a line
 *     break or a Markdown sign in it adds no paragraph, heading or link (security review portion 72, F-9e11be1869).
 *   v1.1.1 — 2026-12-23 — The CSV cell rule moved to utils/csv-cell.ts, which every export uses. No
 *     behaviour change.
 *   v1.2.0 — 2026-12-23 — ExportMeta.answersFrom: the summary says from which time the workflow answers are complete.
 *   v1.1.0 — 2026-12-05 — ExportMeta.narrowedTo: the summary names the one organism a whole-node export was narrowed to.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import { createHash } from 'node:crypto';
import type { TFunction } from '../../../i18n.js';
import { COLUMNS, SOURCES, type ApprovalRow, type ApprovalSource } from './rows.js';
import { renderSummaryPdf, type SummaryLine } from './summary-pdf.js';
import { csvCell as sharedCell } from '../../../utils/csv-cell.js';

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

export interface ExportMeta {
  node: string;
  job: string;
  madeAt: string;
  reach: 'own' | 'organism' | 'node';
  /** With own: the account. With organism: its name and id. */
  subject: string;
  /** With node: the one organism (name and id) the operator narrowed the export to, when one was named. */
  narrowedTo?: string;
  from?: string;
  to?: string;
  /** The row limit in force for this export. */
  maxRows: number;
  cut: boolean;
  nextTo?: string;
  stopped: Array<{ source: ApprovalSource; reached: string }>;
  /** The workflow answers are complete from this time; older ones may be missing (workflow-answers.ts). */
  answersFrom?: string;
}

export interface ExportFile { name: string; data: Buffer; sha256: string; bytes: number }

export interface BuiltExport {
  /** The CSV files, the two summaries and checksums.txt, in the order they go into the ZIP. */
  files: ExportFile[];
  /** SHA-256 of checksums.txt. */
  checksumsSha256: string;
  bySource: Record<string, number>;
}

/** One CSV cell by the node's one rule (utils/csv-cell.ts). This export has no number columns, so a signed number is text. */
export const csvCell = (value: string): string => sharedCell(value, { signedNumbers: false });

/** The byte order mark a spreadsheet program reads as "this file is UTF-8". */
const BOM = String.fromCharCode(0xFEFF);

/** Rows as one CSV document with its header line. */
export function csvOf(rows: readonly ApprovalRow[]): string {
  const lines = [COLUMNS.join(',')];
  for (const r of rows) lines.push(COLUMNS.map(c => csvCell(String(r[c] ?? ''))).join(','));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

const fileOf = (name: string, data: Buffer | string): ExportFile => {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return { name, data: bytes, sha256: sha256Hex(bytes), bytes: bytes.length };
};

/** A name a person chose, on one line: a line break in it starts no line of the summary the node signs. */
const onOneLine = (name: string): string => name.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
/** The same name as text in Markdown: each sign that Markdown acts on is a sign of the name. */
const asMarkdownText = (name: string): string => name.replace(/[\\`*_[\]<>#|~]/g, '\\$&');

/** The summary as lines both formats print: what the export holds, what it leaves out, how to check it. */
export function summaryLines(meta: ExportMeta, rows: number, bySource: Record<string, number>, t: TFunction): SummaryLine[] {
  const k = (key: string, vars?: Record<string, string | number>): string => t(`approvalsExport.${key}`, vars);
  const span = meta.from && meta.to ? k('spanBoth', { from: meta.from, to: meta.to })
    : meta.from ? k('spanFrom', { from: meta.from })
      : meta.to ? k('spanTo', { to: meta.to }) : k('spanAll');
  const text = (s: string): SummaryLine => ({ kind: 'text', text: s });
  const out: SummaryLine[] = [
    { kind: 'title', text: k('title') },
    text(k('madeBy', { node: meta.node, made: meta.madeAt })),
    text(meta.narrowedTo ? k('reach.nodeOrganism', { who: onOneLine(meta.narrowedTo), node: onOneLine(meta.subject) }) : k(`reach.${meta.reach}`, { who: onOneLine(meta.subject) })),
    text(span),
    text(k('rows', { rows })),
    { kind: 'section', text: k('filesTitle') },
    ...SOURCES.map((s): SummaryLine => ({ kind: 'item', text: `${s}.csv (${bySource[s] ?? 0}): ${k(`file.${s}`)}` })),
    { kind: 'section', text: k('rowTitle') },
    text(k('rowSays')),
    { kind: 'section', text: k('notHereTitle') },
    text(k(`notHere.${meta.reach}`)),
  ];
  if (meta.cut) out.push(text(k('cut', { rows, limit: meta.maxRows, next: meta.nextTo ?? '' })));
  for (const s of meta.stopped) out.push(text(k('stopped', { source: `${s.source}.csv`, reached: s.reached })));
  if (meta.answersFrom) out.push(text(k('answersFrom', { from: meta.answersFrom })));
  out.push({ kind: 'section', text: k('checkTitle') }, text(k('check')));
  return out;
}

/** The summary's lines as Markdown. */
function summaryMarkdown(lines: readonly SummaryLine[]): string {
  const out: string[] = [];
  for (const l of lines) {
    if (l.kind === 'title') out.push(`# ${l.text}`, '');
    else if (l.kind === 'section') out.push('', `## ${l.text}`, '');
    else if (l.kind === 'item') out.push(`- ${l.text}`);
    else out.push(l.text, '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** The export's files and its checksum, from the rows as they were cut. */
export async function buildExportFiles(rows: readonly ApprovalRow[], meta: ExportMeta, t: TFunction): Promise<BuiltExport> {
  const bySource: Record<string, number> = {};
  const files: ExportFile[] = [];
  for (const source of SOURCES) {
    const own = rows.filter(r => r.source === source);
    bySource[source] = own.length;
    files.push(fileOf(`${source}.csv`, csvOf(own)));
  }
  const lines = summaryLines(meta, rows.length, bySource, t);
  const named: ExportMeta = {
    ...meta, subject: asMarkdownText(meta.subject), ...(meta.narrowedTo ? { narrowedTo: asMarkdownText(meta.narrowedTo) } : {}),
  };
  files.push(fileOf('summary.md', summaryMarkdown(summaryLines(named, rows.length, bySource, t))));
  files.push(fileOf('summary.pdf', await renderSummaryPdf(lines, meta.job)));
  const checksums = fileOf('checksums.txt', files.map(f => `${f.sha256}  ${f.name}`).join('\n') + '\n');
  files.push(checksums);
  return { files, checksumsSha256: checksums.sha256, bySource };
}
