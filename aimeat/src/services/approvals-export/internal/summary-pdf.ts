/**
 * @file src/services/approvals-export/internal/summary-pdf.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The summary of an approvals export as a PDF, for a reader who files a document and
 *   does not open a text file. It prints the same lines as summary.md (files.ts summaryLines), with
 *   the writer the node already carries (pdfkit, as services/compliance/lia-render.ts uses it):
 *   Helvetica, A4, the export's id and the page number on every page.
 * @structure SummaryLine · renderSummaryPdf(lines, footer)
 * @usage const pdf = await renderSummaryPdf(lines, job.id);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import PDFDocument from 'pdfkit';
import { printable } from '../../compliance/lia-render.js';

/** One line of the summary: the title, a section heading, a list item or a paragraph. */
export interface SummaryLine { kind: 'title' | 'section' | 'item' | 'text'; text: string }

const M = 56;

/** The summary's lines typeset; `footer` (the export's id) is printed with the page number on every page. */
export function renderSummaryPdf(lines: readonly SummaryLine[], footer: string): Promise<Buffer> {
  return new Promise((resolvePdf, rejectPdf) => {
    const title = lines.find(l => l.kind === 'title')?.text ?? '';
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: printable(title), Keywords: footer } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolvePdf(Buffer.concat(chunks)));
    doc.on('error', rejectPdf);
    const width = doc.page.width - 2 * M;
    for (const l of lines) {
      if (l.kind === 'title') doc.font('Helvetica-Bold').fontSize(18).text(printable(l.text), { width }).moveDown(0.4);
      else if (l.kind === 'section') doc.moveDown(0.6).font('Helvetica-Bold').fontSize(13).text(printable(l.text), { width }).moveDown(0.2);
      else if (l.kind === 'item') doc.font('Helvetica').fontSize(10).text(printable(`• ${l.text}`), { width, indent: 8 }).moveDown(0.15);
      else doc.font('Helvetica').fontSize(10).text(printable(l.text), { width }).moveDown(0.3);
    }
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      // Writing inside the bottom margin would make pdfkit open a new page; the footer is set there.
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8).fillColor('#555555')
        .text(printable(`${footer} · ${i + 1}/${range.count}`), M, doc.page.height - M + 18, { width, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
