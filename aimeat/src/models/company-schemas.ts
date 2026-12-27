/**
 * @file company-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The company registry: a company is a first-class entity on the node, the
 *   same way an app is. Creating one reserves {slug}.co.<apex> — the co family is to
 *   companies exactly what the apps family is to apps.
 *
 *   The registry is deliberately NOT the subdomain-site table the apps family uses: those
 *   labels live in one flat namespace, and a company called "tinki" must not collide with
 *   an app called "tinki" — they are different hosts. So companies resolve from their own
 *   slug column, and the two families can hold the same word without either knowing.
 *
 *   The record also carries the LEGAL IDENTITY (name, business id, VAT id, address, IBAN).
 *   That is the same shape an invoice's seller party snapshot needs, so a founder types it
 *   once at company creation and every later invoice prefills from it — which is the whole
 *   program's measure: one less side cost before the first sale.
 *
 * @structure CompanyFrontPage · CompanyRecord · CompanyPatch · CompanyQuery · NewCompanyInput
 * @usage import type { CompanyRecord } from '../models/company-schemas.js';
 * @version-history
 *   2026-12-23 — vatStatus: whether the company is in the VAT register (migration 0177).
 *   2026-12-16 — CompanyPatch: the details one update writes, so an update never puts back a value
 *     another write changed after its read (portion 17).
 *   v1.4.0 — 2026-12-05 — peppolId: the company's Peppol participant id (NextGen 2026-12 #5).
 *   v1.3.0 — 2026-10-18 — frontPageAccess: who may open the front page (plan doc-mvcn6c7e4e5q, V3.10).
 *   v1.2.0 — 2026-10-05 — descriptionProvenanceId: the description carries AI provenance (secaudit
 *     2026-10, M3 follow-up; the developer's decision).
 *   v1.1.0 — 2026-08-08 — Front page kind 'portfolio': a company's own HTML page.
 *   v1.0.0 — 2026-08-07 — Company-in-a-box: the company registry + co origin.
 */
import type { VatStatus } from './finance-schemas.js';

/**
 * What {slug}.co.<apex> serves.
 * - 'app'      → one of the owner's published apps ("owner/file.html"), served exactly like
 *                an app origin serves it (isolated, session-less, same CSP).
 * - 'portfolio' → a standalone HTML page the owner published for THIS company, stored as a
 *                public storage file and served on the co origin the same way a personal
 *                portfolio is served on the portfolio origin.
 * - 'redirect' → an absolute URL (the company's own site elsewhere).
 * - 'none'     → the address is reserved but nothing is published yet; the host answers 404,
 *                the same as any unmapped subdomain. Reserving a name and publishing a page
 *                are two separate acts, and pretending otherwise would serve a lie.
 */
export type CompanyFrontPageKind = 'app' | 'portfolio' | 'redirect' | 'none';

export interface CompanyFrontPage {
  kind: CompanyFrontPageKind;
  /**
   * "owner/file.html" for kind 'app'; an absolute https URL for 'redirect'; '' for both
   * 'portfolio' (the page is addressed by the company id, not by a target string) and 'none'.
   */
  target: string;
}

export type CompanyStatus = 'active' | 'suspended';

export interface CompanyRecord {
  id: string;
  /** The address label: {slug}.co.<apex>. Unique across the co family, lowercase. */
  slug: string;
  /** Owner GHII. Authorization compares against resolveIdentity(), never a client-supplied id. */
  ownerGhii: string;
  /** Trade name shown to people. */
  name: string;
  description: string | null;
  /**
   * The AI-provenance record of the current description (services/ai-provenance/provenance.ts), or null: none
   * yet, a description written by the owner in person, or no description. The description is the
   * sentence the front page and the company tools show, so a reader can ask how it was made.
   */
  descriptionProvenanceId: string | null;
  /** The organism this company's data lives in (workspaces, finance area, team). */
  organismId: string | null;
  frontPage: CompanyFrontPage;
  /**
   * Who may open the front page (services/page/access.ts): null for anyone, 'signed-in', or
   * 'organism:<id>'. Kept apart from `frontPage` so pointing the address elsewhere keeps it.
   */
  frontPageAccess: string | null;
  // ── Legal identity: the seller-party snapshot an invoice needs ──
  businessId: string | null;
  vatId: string | null;
  /** Whether the company is in the VAT register; null when the owner has not said. Its invoices follow it. */
  vatStatus: VatStatus | null;
  streetAddress: string | null;
  postalCode: string | null;
  city: string | null;
  /** ISO 3166-1 alpha-2. */
  country: string | null;
  email: string | null;
  phone: string | null;
  iban: string | null;
  bic: string | null;
  /** E-invoicing address (verkkolaskuosoite / OVT) and operator id. */
  einvoiceAddress: string | null;
  einvoiceOperator: string | null;
  /**
   * Peppol participant id: the four-digit scheme, a colon and the identifier, e.g.
   * "0216:003712345678" for a Finnish company (utils/peppol-id.ts validates it).
   */
  peppolId: string | null;
  status: CompanyStatus;
  createdAt: string;
  updatedAt: string;
}

/**
 * The details one write changes (storage patchCompany): only these columns are written. The id, the
 * owner, the slug (the published address) and the creation time are never changed by an update.
 */
export type CompanyPatch = Partial<Omit<CompanyRecord, 'id' | 'ownerGhii' | 'slug' | 'createdAt'>>;

export interface CompanyQuery {
  ownerGhii?: string;
  /**
   * The organism a company is bound to. Reading by organism is how a member finds the companies
   * their group shares with them, without scanning every company on the node.
   */
  organismId?: string;
  status?: CompanyStatus;
  /** The business id exactly as stored: how a customer card finds the company it names. */
  businessId?: string;
  limit?: number;
  offset?: number;
}

/** Fields a caller may set when creating a company (id/slug-normalisation happen in the service). */
export type NewCompanyInput = Pick<CompanyRecord,
  'name' | 'description' | 'organismId' | 'businessId' | 'vatId' | 'vatStatus' | 'streetAddress' |
  'postalCode' | 'city' | 'country' | 'email' | 'phone' | 'iban' | 'bic' |
  'einvoiceAddress' | 'einvoiceOperator' | 'peppolId'
> & { slug?: string };
