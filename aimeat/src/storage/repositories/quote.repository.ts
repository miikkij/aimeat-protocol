/**
 * @file quote.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository contract for sales quotes (models/quote-schemas.ts). No method applies
 *   authorization: the service compares ownerGhii (services/quotes/quote-service.ts). The whole
 *   record is stored as JSON beside the columns the lookups read, and a row is replaced by one
 *   UPDATE conditional on its version, so two acceptances of one quote cannot both win.
 * @usage Storage interface composes this; providers implement in methods/quotes.ts.
 * @version-history
 *   v1.1.0 — 2026-12-23 — deleteQuote on a version; highestQuoteNumber (security review portion 44).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import type { BooksMatch } from '../../models/finance-schemas.js';
import type { QuoteRecord, QuoteQuery } from '../../models/quote-schemas.js';

export interface QuoteRepository {
  createQuote(row: QuoteRecord): Promise<void>;
  getQuote(id: string): Promise<QuoteRecord | undefined>;
  /** Newest first. */
  listQuotes(query: QuoteQuery): Promise<QuoteRecord[]>;
  countQuotes(query: QuoteQuery): Promise<number>;
  /** Replace the row when its stored version is `expectedVersion`; the stored version becomes one more. False when it moved. */
  updateQuote(row: QuoteRecord, expectedVersion: number): Promise<boolean>;
  /** With `expectedVersion`, only while the row still has that version: false when it moved. */
  deleteQuote(id: string, expectedVersion?: number): Promise<boolean>;
  /** The highest running number a quote of these books shows (the part after the year), 0 when none does. */
  highestQuoteNumber(ownerGhii: string, books: BooksMatch): Promise<number>;
}
