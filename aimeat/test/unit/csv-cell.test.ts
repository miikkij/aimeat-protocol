/**
 * @file test/unit/csv-cell.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one CSV cell rule of a file a person opens in a spreadsheet program (src/utils/csv-cell.ts):
 *   a text is never a formula, a number stays a number, and every line break is quoted. The usage bill, the
 *   approvals export and the browser's toCsvBlob (public/js/utils.js) follow it (security review portion
 *   44: F-2e6f36025c, F-14497441a1, F-c4cd985830). The bookkeeping exports are in finance-books.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/csv-cell.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { csvCell } from '../../src/utils/csv-cell.js';
import { billingToCsv, type MonthlyBilling } from '../../src/services/ledger/billing.js';
import { csvCell as approvalsCell } from '../../src/services/approvals-export/internal/files.js';

let toCsvBlob: (headers: string[], rows: unknown[][]) => Blob;
beforeAll(async () => {
  const noop = (): void => {};
  Object.assign(globalThis, {
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    document: { documentElement: { lang: '', getAttribute: () => null }, querySelector: () => null },
  });
  (globalThis as unknown as { window: unknown }).window = globalThis;
  // @ts-expect-error a browser module under public/ with no declaration file
  ({ toCsvBlob } = await import('../../public/js/utils.js') as { toCsvBlob: typeof toCsvBlob });
});

/** What a spreadsheet program has in the cell after it read the CSV text of one cell. */
const read = (cell: string): string => (cell.startsWith('"') ? cell.slice(1, -1).replace(/""/g, '"') : cell);

const FORMULAS = ['=HYPERLINK("https://x.test","y")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '-', '+358 40 123'];
const AS_THEY_ARE = ['Bob Oy', '-12,50', '-12.5', '+3', '0', '1 = 1', 'a;b', 'a,b', 'say "hi"', 'two\nlines', 'old\rmac', 'Työ', ''];

describe('one CSV cell', () => {
  it('ATTACK: a text that starts as a formula is a text', () => {
    for (const f of FORMULAS) expect(read(csvCell(f))).toBe(`'${f}`);
  });

  it('USE KEPT: every other text and every number arrives as it is', () => {
    for (const v of AS_THEY_ARE) expect(read(csvCell(v))).toBe(v);
    expect(csvCell(-1250)).toBe('-1250');
    expect([csvCell(null), csvCell(undefined)]).toEqual(['', '']);
  });

  it('ATTACK: a line break of any kind is quoted, and so is the separator in use', () => {
    expect(csvCell('old\rmac')).toBe('"old\rmac"');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect([csvCell('a;b'), csvCell('a;b', { separator: ';' }), csvCell('a,b', { separator: ';' })]).toEqual(['a;b', '"a;b"', 'a,b']);
  });

  it('ATTACK: a file the page builds has the same rule', async () => {
    const text = await toCsvBlob(['h'], [...FORMULAS, ...AS_THEY_ARE].map((v) => [v])).text();
    const cells = [...text.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"')).slice(1);
    expect(cells).toEqual([...FORMULAS, ...AS_THEY_ARE].map((v) => read(csvCell(v))));
  });

  it('ATTACK: a model name in the usage bill is not a formula, and the figures stay figures', () => {
    const line = { model: '=cmd|\'/c calc\'!A1', provider: 'open\rrouter', api_key_scope: 'node', cost_usd: 0.25, prompt_tokens: 1, completion_tokens: 2, total_tokens: 3, calls: 1, unpriced_calls: 0 };
    const csv = billingToCsv({ month: '2026-12', owner_ghii: 'alice@unit', by_model: [line] } as unknown as MonthlyBilling);
    expect(csv.split('\n')[1]).toBe('2026-12,alice@unit,node,"open\rrouter",\'=cmd|\'/c calc\'!A1,0.25,1,2,3,1,0');
  });

  it('USE KEPT: the approvals export keeps every signed value as text', () => {
    expect([approvalsCell('-5'), approvalsCell('=1'), approvalsCell('a,b'), approvalsCell('ok')]).toEqual(["'-5", "'=1", '"a,b"', 'ok']);
  });
});
