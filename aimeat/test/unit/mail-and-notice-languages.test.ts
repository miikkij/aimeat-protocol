/**
 * @file test/unit/mail-and-notice-languages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mails and notifications the server writes in the reader's language: a day is
 *   written the way that language writes it, never as ISO text; every notification has the same
 *   places in en, fi and es; and the refusals of an account connection exist in the three languages.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mail-and-notice-languages.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The account connection says what to do about a personal account or a page.
 *   v1.0.0 — 2026-12-23 — Initial. The invoice and the share link mail wrote ISO days, and the
 *     signing link mail, the stop mail and these notifications were in one language, before the change.
 */
import { describe, it, expect } from 'vitest';
import { calendarDayText } from '../../src/utils/calendar-day.js';
import { invoiceMailWords } from '../../src/services/finance/invoice-mail-words.js';
import { renderInvoicePdf } from '../../src/services/finance/invoice-pdf.js';
import { shareLinkMail } from '../../src/services/party-service/invite.js';
import { signingLinkMail } from '../../src/services/docsign/email-link-mail.js';
import { stopWords } from '../../src/services/living/pulse.js';
import { SHARE_MAIL } from '../../src/services/datapackage/share-notices.js';
import { noticeInLanguage, type NoticeText } from '../../src/services/notifications/localized-notice.js';
import { TRANSFER_NOTICES } from '../../src/services/app/transfer/internal/notices.js';
import { BINDING_NOTICES } from '../../src/services/app/organism-binding/internal/notices.js';
import { SEND_NOTICES } from '../../src/services/finance/send-approval.js';
import { REMINDER_NOTICES } from '../../src/services/payment-reminders/reminders.js';
import { ACCEPTED_NOTICES } from '../../src/services/quotes/quote-requests.js';
import { HELD_NOTICE } from '../../src/services/ai-functions/internal/guard.js';
import { UNUSED_NOTICE } from '../../src/services/app-space/unused-sweep.js';
import { CALLBACK_WORDS } from '../../src/routes/connections-callback.js';

const LANGS = ['en', 'fi', 'es'] as const;
const ISO_DAY = /\d{4}-\d{2}-\d{2}/;

describe('calendarDayText', () => {
  it('writes a day the way each language does, from a date or a time', () => {
    expect(calendarDayText('2026-12-22', 'fi')).toBe('22.12.2026');
    expect(calendarDayText('2026-12-22', 'es')).toBe('22/12/2026');
    expect(calendarDayText('2026-12-22T21:15:00.000Z', 'en')).toBe('22 December 2026');
  });
  it('gives back text that is not a day', () => {
    expect(calendarDayText('soon', 'fi')).toBe('soon');
  });
});

describe('the invoice mail', () => {
  const inv = (over: Record<string, unknown> = {}) => ({
    type: 'invoice', invoiceNumber: '2026-3', dueDate: '2026-12-22', totalGrossMinor: 12550, referenceNumber: '20263',
    seller: { name: 'Alice Oy' }, buyer: { name: 'Bob Oy' }, ...over,
  }) as never;
  it('writes the due date in Finnish for a seller in Finland', () => {
    const { body } = invoiceMailWords(inv());
    expect(body).toContain('Eräpäivä: 22.12.2026');
    expect(body).not.toMatch(ISO_DAY);
  });
  it('writes it in English for a seller elsewhere', () => {
    const { body } = invoiceMailWords(inv({ seller: { name: 'Alice Ltd', country: 'IE' } }));
    expect(body).toContain('Due date: 22 December 2026');
    expect(body).not.toMatch(ISO_DAY);
  });
  it('a credit note is not called an invoice', () => {
    const { subject, body } = invoiceMailWords(inv({ type: 'credit_note' }));
    expect(subject).toBe('Hyvityslasku 2026-3: Alice Oy');
    expect(body).toContain('Hyvityslasku on liitteenä');
  });
});

describe('the invoice PDF', () => {
  it('has the English title for a seller outside Finland and the Finnish one in Finland', async () => {
    const inv = (seller: Record<string, unknown>) => ({
      type: 'invoice', invoiceNumber: '2026-3', invoiceDate: '2026-12-08', dueDate: '2026-12-22', paymentTermsDays: 14,
      referenceNumber: '20263', totalNetMinor: 10000, totalGrossMinor: 12550, vatBreakdown: [{ vatRateBp: 2550, vatMinor: 2550 }],
      lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatRateBp: 2550, netMinor: 10000 }],
      seller, buyer: { name: 'Bob Oy' }, notes: null,
    }) as never;
    expect((await renderInvoicePdf(inv({ name: 'Alice Ltd', country: 'IE' }))).toString('latin1')).toContain('(Invoice 2026-3)');
    expect((await renderInvoicePdf(inv({ name: 'Alice Oy', country: 'FI' }))).toString('latin1')).toContain('(Lasku 2026-3)');
  });
});

describe('the mails that carry a link', () => {
  const DAY = { en: '22 December 2026', fi: '22.12.2026', es: '22/12/2026' };
  it('the share link mail writes both its days in its language', () => {
    for (const lang of LANGS) {
      const { subject, body } = shareLinkMail(lang, {
        who: 'Carol', owner: 'Alice', title: 'Sales', until: '2026-12-22T10:00:00.000Z', purpose: 'Report',
        link: 'https://aimeat.example/v1/shared-data?invite=x', linkUntil: '2026-12-31T10:00:00.000Z',
      });
      expect(body).toContain(DAY[lang]);
      expect(body).toContain(calendarDayText('2026-12-31', lang));
      expect(subject + body).not.toMatch(ISO_DAY);
    }
  });
  it('the signing link mail is in the asked language, and carries the link and the document', () => {
    const seen = new Set<string>();
    for (const lang of LANGS) {
      const { subject, body } = signingLinkMail(lang, {
        from: 'Alice', title: 'Contract', document: { name: 'contract.pdf', sha256: 'abc123' }, url: 'https://aimeat.example/v1/sign-link', expiresAt: '2026-12-22T10:00:00.000Z',
      });
      seen.add(subject);
      for (const part of [DAY[lang], 'contract.pdf', 'abc123', 'https://aimeat.example/v1/sign-link']) expect(body).toContain(part);
      expect(body).not.toMatch(ISO_DAY);
    }
    expect(seen.size).toBe(3);
  });
});

describe('the mail of a document that stopped updating', () => {
  it('says each of the three reasons in the owner\'s language', () => {
    expect(stopWords('fi', 'Sää', 'reached max pulses (5)').reason).toContain('5 kertaa');
    expect(stopWords('es', 'Clima', 'reached end date (2026-12-22)').reason).toContain('22/12/2026');
    expect(stopWords('fi', 'Sää', 'condition met: kesä alkoi').reason).toContain('kesä alkoi');
  });
  it('keeps a reason it does not know', () => {
    expect(stopWords('fi', 'Sää', 'something else').reason).toBe('something else');
  });
});

describe('the mails about a shared data package', () => {
  it('name the package and the owner in each language', () => {
    for (const lang of LANGS) {
      const next = SHARE_MAIL[lang].superseded('sales', 'alice', 'oldhash', 'newhash');
      const gone = SHARE_MAIL[lang].withdrawn('sales', 'alice');
      expect(next.subject).toContain('"sales"');
      for (const part of ['Bob', 'alice', 'oldhash', 'newhash']) expect(next.body('Bob')).toContain(part);
      expect(gone.subject).toContain('"sales"');
      expect(gone.body('Bob')).toContain('alice');
    }
    expect(SHARE_MAIL.fi.superseded('sales', 'alice', 'a', 'b').subject).toBe('Datasta "sales" on uusi versio');
  });
});

describe('the notifications in three languages', () => {
  const tables: Record<string, NoticeText> = {
    ...TRANSFER_NOTICES, ...BINDING_NOTICES, ...SEND_NOTICES, ...REMINDER_NOTICES, ...ACCEPTED_NOTICES, held: HELD_NOTICE, unused: UNUSED_NOTICE,
  };
  const places = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
  for (const [kind, text] of Object.entries(tables)) {
    it(`${kind}: the same places in each language, all filled, and three different texts`, () => {
      const all = LANGS.map(lang => places(`${text[lang].title} ${text[lang].body}`));
      expect(all[1]).toEqual(all[0]);
      expect(all[2]).toEqual(all[0]);
      const vars = Object.fromEntries(all[0].map(p => [p.slice(1, -1), 'X']));
      const said = LANGS.map(lang => noticeInLanguage(text, lang, vars));
      for (const s of said) expect(`${s.title} ${s.body}`).not.toMatch(/[{}]/);
      expect(new Set(said.map(s => s.title)).size).toBe(3);
    });
  }
  it('a value given per language is said in the reader\'s', () => {
    const text: NoticeText = { en: { title: '{x}', body: '' }, fi: { title: '{x}', body: '' }, es: { title: '{x}', body: '' } };
    expect(noticeInLanguage(text, 'fi', { x: { en: 'quote', fi: 'tarjous', es: 'presupuesto' } }).title).toBe('tarjous');
  });
});

describe('the refusals of an account connection', () => {
  it('have the same causes in each language, and none names a node', () => {
    for (const lang of LANGS) {
      const w = CALLBACK_WORDS[lang];
      expect(Object.keys(w.why).sort()).toEqual(Object.keys(CALLBACK_WORDS.en.why).sort());
      expect(JSON.stringify(w)).not.toMatch(/\b(node|solmu|nodo)\b/i);
    }
  });
  it('say what to do when the person can put it right at the provider', () => {
    const advice = { en: /professional account/, fi: /ammattilaistiliksi/, es: /cuenta profesional/ };
    for (const lang of LANGS) {
      const { why } = CALLBACK_WORDS[lang];
      expect(why.PERSONAL_ACCOUNT).toMatch(advice[lang]);
      expect(new Set([why.NO_PAGE, why.PAGE_NOT_FOUND, why.PERSONAL_ACCOUNT, why.other]).size).toBe(4);
    }
  });
});
