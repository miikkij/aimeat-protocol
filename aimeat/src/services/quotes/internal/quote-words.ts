/**
 * @file src/services/quotes/internal/quote-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a sales quote says in each language it is written in, and which language that is.
 *
 *   A SENT QUOTE KEEPS ITS LANGUAGE. The acceptance is recorded against the SHA-256 of the PDF, so the
 *   language is fixed on the record when the quote is sent (quote-service.ts markQuoteSent). A quote
 *   sent before the record had one is Finnish, because its PDF was. A draft follows its seller.
 * @structure QUOTE_WORDS · quoteLang(quote)
 * @usage const w = QUOTE_WORDS[quoteLang(q)];
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: the Finnish words moved from quote-pdf.ts unchanged, with English and Spanish.
 */
import type { QuoteRecord } from '../../../models/quote-schemas.js';
import { calendarDayText } from '../../../utils/calendar-day.js';
import { sellerLang, type DocumentLang } from '../../finance/seller-language.js';

interface QuoteWords {
  quote: string; draft: string; draftNumber: string;
  date: string; valid: string; terms: string; receiver: string;
  until: (day: string) => string; daysFromSend: (n: number) => string; net: (n: number) => string;
  termsText: (day: string, net: number) => string; draftText: string;
}

export const QUOTE_WORDS: Record<DocumentLang, QuoteWords> = {
  fi: {
    quote: 'Tarjous', draft: 'Tarjousluonnos', draftNumber: 'LUONNOS',
    date: 'Tarjouksen päivämäärä', valid: 'Voimassa', terms: 'Maksuehto', receiver: 'TARJOUKSEN SAAJA',
    until: (day) => `${day} asti`, daysFromSend: (n) => `${n} pv lähetyksestä`, net: (n) => `${n} pv netto`,
    termsText: (day, net) => `Tarjous on voimassa ${day} asti. Tarjous hyväksytään sähköpostiin lähetetystä linkistä. Hyväksynnän jälkeen työstä tehdään lasku, maksuehto ${net} pv netto.`,
    draftText: 'Luonnos. Tarjousta ei ole lähetetty, eikä sillä ole vielä numeroa eikä voimassaoloaikaa.',
  },
  en: {
    quote: 'Quote', draft: 'Draft quote', draftNumber: 'DRAFT',
    date: 'Quote date', valid: 'Valid until', terms: 'Payment terms', receiver: 'QUOTE FOR',
    until: (day) => day, daysFromSend: (n) => `${n} days from sending`, net: (n) => `${n} days net`,
    termsText: (day, net) => `The quote is valid until ${day}. It is accepted through the link sent by email. After the acceptance the work is invoiced, payment terms ${net} days net.`,
    draftText: 'Draft. The quote has not been sent, and it has no number or validity date yet.',
  },
  es: {
    quote: 'Cotización', draft: 'Borrador de cotización', draftNumber: 'BORRADOR',
    date: 'Fecha de la cotización', valid: 'Válida hasta', terms: 'Condiciones de pago', receiver: 'COTIZACIÓN PARA',
    until: (day) => day, daysFromSend: (n) => `${n} días desde el envío`, net: (n) => `${n} días netos`,
    termsText: (day, net) => `La cotización es válida hasta el ${day}. Se acepta en el enlace enviado por correo. Después de la aceptación se factura el trabajo, con condiciones de pago de ${net} días netos.`,
    draftText: 'Borrador. La cotización no se ha enviado y todavía no tiene número ni fecha de validez.',
  },
};

/** The language of the quote's document. */
export function quoteLang(q: Pick<QuoteRecord, 'lang' | 'quoteNumber' | 'seller'>): DocumentLang {
  return q.quoteNumber ? q.lang ?? 'fi' : sellerLang(q.seller);
}

/** A day as the quote's language writes it. */
export const quoteDay = (day: string | null, lang: DocumentLang): string => (day ? calendarDayText(day, lang) : '');
