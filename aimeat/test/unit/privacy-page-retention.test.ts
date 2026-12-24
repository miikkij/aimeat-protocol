/**
 * @file test/unit/privacy-page-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The retention table of the privacy page (section 7) in English, Finnish and Spanish: each
 *   language has the same number of rows, and one of them says that a refused import archive is kept for the
 *   operator (services/incident/files.ts), without an end date, and goes with the account
 *   (services/incident/erasure.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/privacy-page-retention.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.4).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const PAGES = { en: 'privacy.html', fi: 'privacy.fi.html', es: 'privacy.es.html' };
/** The rows of the table under heading 7, tags removed. */
const rowsOf = (file: string): string[] => {
  const html = readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf8');
  const table = html.slice(html.indexOf('<h2>7. ')).split('</table>')[0]!.split('<tbody>')[1]!;
  return [...table.matchAll(/<tr>(.*?)<\/tr>/gs)].map(m => m[1]!.replace(/<[^>]+>/g, ' '));
};

describe('the retention table of the privacy page', () => {
  it('has the same rows in every language', () => {
    const counts = Object.values(PAGES).map(f => rowsOf(f).length);
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(10);
  });

  it.each([
    ['en', /no end date/, /Only the operator/, /delete your account/],
    ['fi', /ei ole päättymispäivää/, /Vain ylläpitäjä/, /poistat tilisi/],
    ['es', /No hay fecha de fin/, /Solo el operador/, /eliminas tu cuenta/],
  ] as const)('says how long a refused archive is kept, who opens it and when it goes (%s)', (lang, ends, who, goes) => {
    const row = rowsOf(PAGES[lang]).filter(r => r.includes('ZIP'));
    expect(row).toHaveLength(1);
    for (const says of [ends, who, goes]) expect(row[0]).toMatch(says);
  });
});
