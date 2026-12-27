/**
 * @file src/services/finance/buyer-lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finds the buyer a person names ("invoice Virtanen") among what the owner already has:
 *   the buyers of the owner's earlier invoices, and the people in the owner's contacts. GET
 *   /v1/finance/buyers, the `buyers` action of aimeat_finance_invoice and a draft's `buyer_name` all
 *   read through it.
 *
 *   WHERE A BUYER COMES FROM.
 *   - An earlier invoice: the buyer party as it was written on the newest invoice to that buyer, with
 *     its business id, address and e-invoice details. Two invoices are the same buyer when their
 *     business ids match, or, without one, their names.
 *   - A contact: a person the owner saved with a name and an email address. A contact has no
 *     e-invoice address, so an invoice to one goes by email until the address is added.
 *   A contact whose name or email an invoice buyer already has is left out: the invoice knows more.
 *
 *   THE CONTACTS ARE READ ONLY WITH THEIR OWN PERMISSION. The address book answers to contacts:read
 *   (GET /v1/contacts). A caller holding finance:read alone gets the invoice buyers and
 *   `searched.contacts: false`, so the finance permission never opens the address book.
 *
 *   HOW MUCH IS READ. The newest INVOICE_SCAN invoices and CONTACT_SCAN contact records of the owner,
 *   one read each. A small business has a few hundred invoices a year, so the scan covers several
 *   years; `searched.invoices_truncated` says when it did not cover everything.
 * @structure BuyerCandidate · findBuyers(storage, ownerGhii, q, opts)
 * @usage const { buyers } = await findBuyers(storage, ownerGhii, 'Virtanen', { contacts: caller.has('contacts:read') });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5, wish-peppol-verkkolasku-chatista).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvoiceParty } from '../../models/finance-schemas.js';
import { mailContactId } from '../contact/contacts.js';

/** How many of the owner's newest invoices one lookup reads. */
export const INVOICE_SCAN = 1000;
/** How many of the owner's contact records one lookup reads. */
export const CONTACT_SCAN = 500;

export interface BuyerCandidate {
  name: string;
  source: 'invoice' | 'contact';
  /** The party block a draft takes as `buyer`. */
  party: InvoiceParty;
  /** Whether an e-invoice can be addressed to this buyer: an e-invoice address or a Peppol id is known. */
  has_einvoice_address: boolean;
  /** Invoice buyers only: how many of the scanned invoices went to this buyer, and when the newest was written. */
  invoices?: number;
  last_invoiced_at?: string;
}

export interface BuyerSearch {
  buyers: BuyerCandidate[];
  searched: { invoices: number; invoices_truncated: boolean; contacts: boolean };
}

const norm = (s: string | undefined | null): string => (s ?? '').trim().toLowerCase();
const canEinvoice = (p: InvoiceParty): boolean => !!(p.einvoiceAddress || p.peppolId);

/**
 * The buyers whose name contains `q` (any letter case), invoice buyers first and the most recently
 * invoiced first, at most `limit`. An empty `q` lists the buyers the owner has invoiced.
 */
export async function findBuyers(
  storage: Storage, ownerGhii: string, q: string, opts: { contacts: boolean; limit?: number },
): Promise<BuyerSearch> {
  const wanted = norm(q);
  const limit = Math.min(50, Math.max(1, opts.limit ?? 20));
  const invoices = await storage.listInvoices({ ownerGhii, limit: INVOICE_SCAN + 1 });
  const truncated = invoices.length > INVOICE_SCAN;
  const scanned = truncated ? invoices.slice(0, INVOICE_SCAN) : invoices;

  // listInvoices answers newest first, so the first party seen for a buyer is the newest one.
  const byBuyer = new Map<string, BuyerCandidate>();
  for (const inv of scanned) {
    if (inv.type !== 'invoice') continue;
    const key = norm(inv.buyer.businessId) || `name:${norm(inv.buyer.name)}`;
    const seen = byBuyer.get(key);
    if (seen) { seen.invoices = (seen.invoices ?? 0) + 1; continue; }
    byBuyer.set(key, {
      name: inv.buyer.name, source: 'invoice', party: inv.buyer,
      has_einvoice_address: canEinvoice(inv.buyer), invoices: 1, last_invoiced_at: inv.createdAt,
    });
  }
  const buyers = [...byBuyer.values()].filter((c) => !wanted || norm(c.name).includes(wanted));

  if (opts.contacts) {
    const knownNames = new Set([...byBuyer.values()].map((c) => norm(c.name)));
    const knownEmails = new Set([...byBuyer.values()].map((c) => norm(c.party.email)).filter(Boolean));
    const people = await storage.listOutboundContacts({ ownerGhii, limit: CONTACT_SCAN });
    for (const person of people) {
      if (wanted && !norm(person.name).includes(wanted)) continue;
      if (knownNames.has(norm(person.name)) || knownEmails.has(norm(person.email))) continue;
      buyers.push({
        name: person.name, source: 'contact',
        party: { name: person.name, email: person.email, contactId: person.ghii ?? mailContactId(person.id) },
        has_einvoice_address: false,
      });
    }
  }
  return {
    buyers: buyers.slice(0, limit),
    searched: { invoices: scanned.length, invoices_truncated: truncated, contacts: opts.contacts },
  };
}
