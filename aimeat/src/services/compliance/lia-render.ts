/**
 * @file src/services/compliance/lia-render.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A balancing test as a document a person files or sends on: Markdown, a PDF and an
 *   Excel workbook. All three print the same rows (liaRows), in the five sections of the question set
 *   (data/compliance-lia.ts) and the outcome, so no format says something another leaves out.
 *
 *   EVERY ROW SAYS WHERE IT CAME FROM: read from the app, an AI, a person, or a proposal of the
 *   server. A reader of the file sees which answers a model drafted and which a person gave, and the
 *   last rows say who approved the test and when.
 *
 *   THE WORKBOOK is one sheet of text cells, written by utils/xlsx.ts without a spreadsheet library.
 *   Excel, LibreOffice and the node's own reader (services/table-file) open it.
 * @structure LiaRenderContext · LiaRow · liaRows() · liaMarkdown() · printable() · renderLiaPdf() · renderLiaXlsx()
 * @usage const pdf = await renderLiaPdf(lia, { app: 'crm.html', registerTitle: 'Customers', standing: 'approved' });
 * @version-history
 *   v1.3.0 — 2026-12-24 — Security review portion 52: in Markdown a value stays on its row and a longer
 *     text is a quotation (F-5b77963a60); the last row prints who prepared the text (F-4ea32d1a7a), and
 *     the status row a register that changed after the approval (F-df6df630bc).
 *   v1.2.2 — 2026-12-23 — The workbook writer moved to utils/xlsx.ts, which the e-mailed compliance report uses too.
 *   v1.2.1 — 2026-12-23 — The AI use row is printed in the document's language, for stored tests too.
 *   v1.2.0 — 2026-12-17 — A test of the node's own register (`node` in the context): the server in place
 *     of the app, the rows recipients and retention, and no AI use or reach row when the facts have none.
 *   v1.1.1 — 2026-12-05 — printable() is exported: the approvals export's PDF summary sets its text
 *     with the same filter (services/approvals-export/internal/summary-pdf.ts).
 *   v1.1.0 — 2026-11-14 — An approval by an agent or an app says so beside the approver, and the one who
 *     asked for an owner's approval has a row.
 *   v1.0.0 — 2026-11-13 — Initial.
 */
import PDFDocument from 'pdfkit';
import { LIA_LABELS, LIA_SECTIONS, type LiaLang } from '../../data/compliance-lia.js';
import { complianceDomainById } from '../../data/compliance-domains.js';
import { renderXlsx, type XlsxCell } from '../../utils/xlsx.js';
import { aiEvidenceInLanguage } from '../data-map-record/app-signals.js';
import type { ComplianceLia } from '../compliance-record/lia-schemas.js';

export interface LiaRenderContext {
  /** The app, or for a test of the node's own register the server's name. */
  app: string;
  /** A test of the node's own register: the first row names the server, and the operator approves. */
  node?: boolean;
  registerTitle: string;
  /** Where the test stands now (lia-need.ts liaStanding). */
  standing: 'draft' | 'approved' | 'reopened' | 'review-due';
  /** The register changed after the approval (lia-need.ts liaStanding): the status row says so. */
  registerChanged?: boolean;
  lang?: LiaLang;
}

/** One printed row. `kind` decides how a format sets it: a heading, a fact, a question or free text. */
export interface LiaRow {
  kind: 'title' | 'section' | 'fact' | 'question' | 'text' | 'footer';
  label: string;
  value?: string;
  note?: string;
  source?: string;
}

const day = (iso: string | undefined): string => (iso ? iso.slice(0, 10) : '');

/** The rows of a test, in reading order. */
export function liaRows(lia: ComplianceLia, ctx: LiaRenderContext): LiaRow[] {
  const lang = ctx.lang ?? lia.language ?? 'en';
  const base = LIA_LABELS[lang];
  // A test of the node's own register reads from the register, and its approver acts for the operator.
  const t = ctx.node
    ? {
      ...base, app: base.node.server, appSafeguards: base.node.ownSafeguards, byAgent: base.node.byAgent, byApp: base.node.byApp,
      notLegalAdvice: base.node.notLegalAdvice, sources: { ...base.sources, evidence: base.node.evidence },
    }
    : base;
  const f = lia.facts;
  const src = (key: string): string => {
    const s = lia.answerSources?.[key];
    return s ? t.sources[s] : '';
  };
  const evidence = t.sources.evidence;
  const join = (xs: string[] | undefined): string => (xs?.length ? xs.join('; ') : t.none);
  const rows: LiaRow[] = [
    { kind: 'title', label: t.title },
    { kind: 'fact', label: t.app, value: ctx.app },
    { kind: 'fact', label: t.register, value: ctx.registerTitle },
    { kind: 'fact', label: t.status, value: ctx.standing === 'draft' ? t.draft : ctx.standing === 'reopened' ? t.reopened : ctx.registerChanged ? `${t.approved}. ${t.registerChanged}` : t.approved },
  ];
  const facts: Record<string, LiaRow[]> = f ? {
    basis: [
      { kind: 'fact', label: t.purpose, value: f.purposeText || t.none, source: evidence },
      { kind: 'fact', label: t.basis, value: join(f.legalBasis.map(b => t.bases[b] ?? b)), source: evidence },
    ],
    interest: [{ kind: 'fact', label: t.purpose, value: f.purposeText || t.none, source: evidence }],
    necessity: [
      { kind: 'fact', label: t.categories, value: join(f.dataCategories), source: evidence },
      { kind: 'fact', label: t.minimisation, value: f.minimisation.length ? f.minimisation.map(m => `${m.what} (${m.why})`).join('; ') : t.none, source: t.sources.proposed },
    ],
    balancing: [
      { kind: 'fact', label: t.categories, value: join(f.dataCategories), source: evidence },
      { kind: 'fact', label: t.domains, value: join(f.domains.map(d => complianceDomainById(d)?.name[lang] ?? d)), source: evidence },
      { kind: 'fact', label: t.subjects, value: join(f.subjects), source: evidence },
      // AI use and who sees the data are read from an app's data map; a node register states recipients and retention.
      ...(f.usesAi !== undefined ? [{ kind: 'fact' as const, label: t.ai, value: f.usesAi ? `${t.yes}: ${f.aiEvidence.map(s => aiEvidenceInLanguage(s, lang)).join('; ')}` : t.none, source: evidence }] : []),
      ...(f.reach ? [{ kind: 'fact' as const, label: t.reach, value: t.reaches[f.reach], source: evidence }] : []),
      ...(f.recipients ? [{ kind: 'fact' as const, label: base.node.recipients, value: join(f.recipients), source: evidence }] : []),
      ...(f.retention ? [{ kind: 'fact' as const, label: base.node.retention, value: f.retention, source: evidence }] : []),
      ...(f.reminders.length ? [{ kind: 'fact' as const, label: t.reminders, value: f.reminders.join(' '), source: evidence }] : []),
    ],
    safeguards: [{ kind: 'fact', label: t.nodeSafeguards, value: f.nodeSafeguards.length ? f.nodeSafeguards.map(m => m.text).join(' ') : t.none, source: evidence }],
  } : {};
  for (const s of LIA_SECTIONS) {
    rows.push({ kind: 'section', label: s.title[lang] });
    rows.push(...(facts[s.id] ?? []));
    for (const q of s.questions) {
      const a = lia.answers?.[q.id];
      rows.push({ kind: 'question', label: q.text[lang], value: a === 'yes' ? t.yes : a === 'no' ? t.no : t.unanswered, note: lia.notes?.[q.id] ?? '', source: a ? src(`answers.${q.id}`) : '' });
    }
    rows.push({ kind: 'text', label: s.id === 'safeguards' ? t.appSafeguards : `${t.reasoning}: ${s.asks[lang]}`, value: lia.notes?.[s.id] ?? '', source: lia.notes?.[s.id] ? src(`notes.${s.id}`) : '' });
  }
  rows.push({ kind: 'section', label: t.outcome });
  rows.push({ kind: 'fact', label: t.outcome, value: lia.outcome?.result === 'suitable' ? t.suitable : lia.outcome?.result === 'not-suitable' ? t.notSuitable : t.unanswered, source: lia.outcome ? src('outcome') : '' });
  rows.push({ kind: 'text', label: t.summary, value: lia.outcome?.summary ?? '', source: lia.outcome?.summary ? src('outcome') : '' });
  // An agent's or an app's approval says so beside its name, so the file never reads as a person's.
  const byWhat = lia.approvedByKind === 'agent' ? ` (${t.byAgent})` : lia.approvedByKind === 'app' ? ` (${t.byApp})` : '';
  rows.push({ kind: 'fact', label: t.approvedBy, value: lia.approvedBy ? `${lia.approvedBy}${byWhat}` : '' });
  if (lia.requestedBy) rows.push({ kind: 'fact', label: t.requestedBy, value: lia.requestedBy });
  rows.push({ kind: 'fact', label: t.approvedAt, value: day(lia.approvedAt) });
  rows.push({ kind: 'fact', label: t.reviewAt, value: day(lia.reviewAt) });
  // An approval is a write of the entry too, so an approved test without the record of who prepared it says that.
  const prepared = lia.preparedBy ? [lia.preparedBy, day(lia.preparedAt)] : lia.status === 'approved' ? [t.notRecorded] : [lia.updatedBy, day(lia.updatedAt)];
  rows.push({ kind: 'fact', label: t.preparedBy, value: prepared.filter(Boolean).join(', ') });
  rows.push({ kind: 'footer', label: t.notLegalAdvice });
  return rows;
}

const LINE_BREAK = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/;
/** A value that stands beside its label: on one line, so it cannot open a row of its own. */
const oneLine = (s: string): string => s.split(LINE_BREAK).map(x => x.trim()).filter(Boolean).join(' ');
/** A text of its own, set as a quotation: every line of it starts with the quotation mark. */
const quoted = (s: string): string => s.split(LINE_BREAK).map(x => `> ${x}`.trimEnd()).join('\n');

/**
 * The test as Markdown. The labels are the node's; a value is whatever its writer sent, so no value
 * begins a line that a reader takes for a row of the file. The text itself is not changed.
 */
export function liaMarkdown(lia: ComplianceLia, ctx: LiaRenderContext): string {
  const t = LIA_LABELS[ctx.lang ?? lia.language ?? 'en'];
  const out: string[] = [];
  const tail = (r: LiaRow): string => (r.source ? ` _(${t.source}: ${r.source})_` : '');
  for (const r of liaRows(lia, ctx)) {
    if (r.kind === 'title') out.push(`# ${r.label}`, '');
    else if (r.kind === 'section') out.push('', `## ${r.label}`, '');
    else if (r.kind === 'fact') out.push(`- **${r.label}:** ${oneLine(r.value ?? '') || '…'}${tail(r)}`);
    else if (r.kind === 'question') out.push(`- ${r.label} **${r.value}**${r.note ? ` ${oneLine(r.note)}` : ''}${tail(r)}`);
    else if (r.kind === 'text') out.push('', `**${r.label}**`, '', r.value ? `${quoted(r.value)}${tail(r)}` : '…', '');
    else out.push('', '---', '', r.label);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** The characters Windows-1252 has beyond Latin-1, which Helvetica prints too. */
const CP1252_EXTRA = new Set([0x20AC, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017D,
  0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0x017E, 0x0178]);

/** Helvetica prints Windows-1252; another character becomes '?' in the PDF only. */
export function printable(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    out += (c >= 0x20 && c <= 0x7E) || (c >= 0xA0 && c <= 0xFF) || CP1252_EXTRA.has(c) ? ch : c === 0x0A ? ' ' : '?';
  }
  return out;
}

const M = 56;

/** The test as a PDF: the rows typeset, with the test's id and the page number on every page. */
export function renderLiaPdf(lia: ComplianceLia, ctx: LiaRenderContext): Promise<Buffer> {
  const t = LIA_LABELS[ctx.lang ?? lia.language ?? 'en'];
  const rows = liaRows(lia, ctx);
  return new Promise((resolvePdf, rejectPdf) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${t.title}: ${ctx.app}`, Subject: ctx.registerTitle, Keywords: lia.id } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)));
    doc.on('error', rejectPdf);
    const width = doc.page.width - 2 * M;
    const grey = '#555555';
    const source = (r: LiaRow): void => {
      if (r.source) doc.font('Helvetica-Oblique').fontSize(8).fillColor(grey).text(printable(`${t.source}: ${r.source}`), { width }).fillColor('black');
    };
    for (const r of rows) {
      if (r.kind === 'title') doc.font('Helvetica-Bold').fontSize(18).text(printable(r.label), { width }).moveDown(0.4);
      else if (r.kind === 'section') doc.moveDown(0.6).font('Helvetica-Bold').fontSize(13).text(printable(r.label), { width }).moveDown(0.2);
      else if (r.kind === 'fact') {
        doc.font('Helvetica-Bold').fontSize(10).text(printable(`${r.label}: `), { width, continued: true }).font('Helvetica').text(printable(r.value || '…'));
        source(r);
      } else if (r.kind === 'question') {
        doc.moveDown(0.2).font('Helvetica').fontSize(10).text(printable(r.label), { width });
        doc.font('Helvetica-Bold').text(printable(r.value ?? ''), { width, continued: !!r.note }).font('Helvetica');
        if (r.note) doc.text(printable(`  ${r.note}`), { width });
        source(r);
      } else if (r.kind === 'text') {
        doc.moveDown(0.3).font('Helvetica-Bold').fontSize(10).text(printable(r.label), { width });
        doc.font('Helvetica').text(printable(r.value || '…'), { width });
        source(r);
      } else doc.moveDown(0.8).font('Helvetica-Oblique').fontSize(8.5).fillColor(grey).text(printable(r.label), { width }).fillColor('black');
    }
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      // Writing inside the bottom margin would make pdfkit open a new page; the footer is set there.
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor(grey)
        .text(printable(`${lia.id} · ${i + 1}/${range.count}`), M, doc.page.height - M + 18, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

/** The test as an Excel workbook: one sheet, four columns (item, answer or value, note, source), a row per printed row. */
export function renderLiaXlsx(lia: ComplianceLia, ctx: LiaRenderContext): Promise<Buffer> {
  const t = LIA_LABELS[ctx.lang ?? lia.language ?? 'en'];
  const bold = (text: string): XlsxCell => ({ text, bold: true });
  const rows: XlsxCell[][] = [];
  for (const r of liaRows(lia, ctx)) {
    if (r.kind === 'title') rows.push([bold(r.label)], [bold(t.question), bold(t.answer), bold(t.note), bold(t.source)]);
    else if (r.kind === 'section') rows.push([], [bold(r.label)]);
    else if (r.kind === 'question') rows.push([r.label, r.value ?? '', r.note ?? '', r.source ?? '']);
    else if (r.kind === 'footer') rows.push([], [r.label]);
    else rows.push([r.kind === 'text' ? bold(r.label) : r.label, r.value ?? '', '', r.source ?? '']);
  }
  return renderXlsx([{ name: t.title.split(' (')[0]!, widths: [60, 60, 50, 24], rows }]);
}
