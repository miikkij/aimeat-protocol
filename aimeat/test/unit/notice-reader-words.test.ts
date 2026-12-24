/**
 * @file test/unit/notice-reader-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a notice's variables become on the page (public/js/services/notifications.js bodyOf): a
 *   sum the sender wrote as "500.00 EUR" is written as the reader writes money, a sanctions list has its
 *   name in the reader's language, and the requester's own sentence is quoted without a second full stop.
 * @usage cd aimeat && pnpm exec vitest run test/unit/notice-reader-words.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, the look at the changed pages).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const words = (l: string): Record<string, string> => JSON.parse(readFileSync(new URL(`../../locales/${l}.json`, import.meta.url), 'utf8'));
const locales: Record<string, Record<string, string>> = { en: words('en'), fi: words('fi') };
let lang = 'fi';
vi.mock('/js/api.js', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn() }));
vi.mock('/js/i18n.js', () => ({
  getLocale: () => lang,
  t: (key: string, vars?: Record<string, unknown>) => {
    let s = locales[lang][key] ?? locales.en[key] ?? key;
    for (const [k, v] of Object.entries(vars ?? {})) s = s.replaceAll(`{${k}}`, String(v));
    return s;
  },
}));

const body = async (key: string, vars: Record<string, unknown>): Promise<string> => {
  // @ts-expect-error a browser module under public/ with no declaration file
  const { bodyOf } = await import('../../public/js/services/notifications.js');
  return bodyOf({ title: 'x', body: 'x', i18n: { key, vars } });
};

describe('the words of a notice are the reader\'s', () => {
  beforeEach(() => { lang = 'fi'; });

  it('a sum', async () => {
    const said = await body('invoice_paid_other_amount', { invoice: '2026-3', paid: '500.00 EUR', total: '1255.00 EUR' });
    expect(said).not.toContain('500.00 EUR');
    expect(said).toMatch(/500[.,]00/);
    expect(said).toContain('€');
  });

  it('a number that is not a sum stays as it is', async () => {
    expect(await body('invoice_paid_other_amount', { invoice: '2026.03', paid: 'v1.20 EURO', total: '3' })).toMatch(/2026\.03.*3/);
  });

  it('a sanctions list, and a notice stored before it named the list by its id', async () => {
    expect(await body('kyc_lists_problem', { lists: 'UN Security Council consolidated list', list_ids: 'un,eu-fsf' }))
      .toContain(`${locales.fi['admin.aml.source.un']}, ${locales.fi['admin.aml.source.eu-fsf']}`);
    expect(await body('kyc_lists_problem', { lists: 'UN Security Council consolidated list' })).toContain('UN Security Council consolidated list');
  });

  it('the requester\'s sentence', async () => {
    for (const l of ['fi', 'en']) {
      lang = l;
      expect(await body('dispute_opened', { code: 'w-1', reason: 'The report is empty.' })).toContain('"The report is empty."');
      expect(await body('dispute_opened', { code: 'w-1', reason: 'The report is empty.' })).not.toContain('."."');
      expect(await body('dispute_opened', { code: 'w-1', reason: 'The report is empty.' })).not.toContain('.".');
    }
  });
});
