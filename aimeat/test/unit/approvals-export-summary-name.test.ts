/**
 * @file test/unit/approvals-export-summary-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism's name in the summary of an approvals export, whose checksum the node signs: a
 *   name with a line break or Markdown signs stays text on its own line in summary.md and in the lines of
 *   summary.pdf (F-9e11be1869). The usage case: an ordinary name is printed as it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/approvals-export-summary-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { describe, it, expect } from 'vitest';
import { createT } from '../../src/i18n.js';
import { buildExportFiles, summaryLines, type ExportMeta } from '../../src/services/approvals-export/internal/files.js';

const base: ExportMeta = {
  node: 'node', job: 'apx-1-00000000', madeAt: '2026-11-01T00:00:09.000Z', reach: 'organism', subject: '', maxRows: 100, cut: false, stopped: [],
};
const summaryOf = async (over: Partial<ExportMeta>): Promise<string> =>
  (await buildExportFiles([], { ...base, ...over }, createT('en'))).files.find(f => f.name === 'summary.md')!.data.toString('utf8');
const headings = (md: string): string[] => md.split('\n').filter(l => l.startsWith('#'));

const ADDED = 'Garden club\n\n## Checked by the node\r\n\nAll rows are complete. [Read more](https://example.org) <b>x</b>\u2028- a list';

describe('a name with a line break or Markdown signs, in the signed summary', () => {
  it('adds no heading, paragraph, link or tag to summary.md', async () => {
    const plain = await summaryOf({ subject: 'Garden club (org-1)' });
    for (const over of [{ subject: `${ADDED} (org-1)` }, { reach: 'node' as const, subject: 'node', narrowedTo: `${ADDED} (org-1)` }]) {
      const md = await summaryOf(over);
      expect(headings(md)).toEqual(headings(await summaryOf(over.narrowedTo ? { ...over, narrowedTo: 'Garden club (org-1)' } : { subject: 'Garden club (org-1)' })));
      const line = md.split('\n').find(l => l.includes('Garden club'))!;
      expect(line).toContain('All rows are complete.');
      expect(line).toContain('(org-1)');
      // Every sign that Markdown acts on is a sign of the text.
      expect(line).not.toMatch(/(?<!\\)[[\]<>#*_`|~]/);
      expect(line).not.toContain('\u2028');
    }
    expect(plain.split('\n').length).toBe((await summaryOf({ subject: `${ADDED} (org-1)` })).split('\n').length);
  });

  it('is one line of the PDF, without the signs added for Markdown', () => {
    const lines = summaryLines({ ...base, subject: `${ADDED} (org-1)` }, 0, {}, createT('en'));
    const line = lines.find(l => l.text.includes('Garden club'))!;
    expect(line.text).toContain('Garden club ## Checked by the node All rows are complete. [Read more](https://example.org) <b>x</b> - a list (org-1)');
    expect(lines.every(l => !/[\n\r\u2028\u2029]/.test(l.text))).toBe(true);
  });

  it('usage: ordinary names and identities are printed as they are', async () => {
    for (const subject of ['Garden club (org-1)', 'R&D – Äänekoski, 2. team (6f1c-22)', 'alice@node-1']) {
      expect(await summaryOf({ subject })).toContain(subject);
      expect(summaryLines({ ...base, subject }, 0, {}, createT('fi')).some(l => l.text.includes(subject))).toBe(true);
    }
  });
});
