/**
 * @file src/services/finance/seller-vat-status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the seller of a draft is in the VAT register, as the owner's company record says
 *   it now. The register is a fact about the company, so the record decides over what a seller block
 *   says, and a send reads it again: a draft can be older than the change. A seller that is none of the
 *   owner's companies, or a company that has not said, keeps what the block says.
 *   An edit that keeps the lines keeps what they were written for (sellerAtEdit): storing the new status
 *   beside the old lines would hide the change from the send.
 * @structure withCompanyVatStatus(storage, ownerGhii, seller) · sellerAtEdit(storage, ownerGhii, before, given, linesKept) ·
 *   sellerAtSend(storage, ownerGhii, seller)
 * @usage const seller = await sellerAtSend(storage, ownerGhii, draft.seller);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-laskun-pdf-ei-alv-rivej-myyj-lle-joka-ei-ole-alv-rekisteriss).
 */
import type { Storage } from '../../storage/interface.js';
import type { InvoiceParty } from '../../models/finance-schemas.js';
import { FinanceError } from './errors.js';
import { sellerCompanyOf } from './finvoice-operator.js';
import { outsideVatRegister } from './seller-vat.js';

/**
 * The seller with the VAT status its company record says now. `organismId` is the books the document is in:
 * it tells two companies of one name apart (finvoice-operator.ts sellerCompaniesOf).
 */
export async function withCompanyVatStatus(storage: Storage, ownerGhii: string, seller: InvoiceParty, organismId?: string | null): Promise<InvoiceParty> {
  const company = await sellerCompanyOf(storage, ownerGhii, { seller, organismId });
  return company?.vatStatus ? { ...seller, vatStatus: company.vatStatus } : seller;
}

const statusChanged = (): FinanceError => new FinanceError('SELLER_VAT_STATUS_CHANGED', 409,
  'This draft was made while the company was not in the VAT register, and the company is in the register now. '
  + 'Set the VAT code of each line again (action update with lines), then send it.');

/**
 * The seller of a draft that is edited now. `before` is the seller on the draft and `given` the one the
 * edit stores. When the lines stay and were written without VAT, the draft keeps saying so, and the send
 * refuses it if the company has joined the register; an edit that itself names a seller in the register is
 * refused at once.
 */
export async function sellerAtEdit(
  storage: Storage, ownerGhii: string, before: InvoiceParty, given: InvoiceParty, linesKept: boolean, organismId?: string | null,
): Promise<InvoiceParty> {
  const now = await withCompanyVatStatus(storage, ownerGhii, given, organismId);
  if (!linesKept || !outsideVatRegister(before) || outsideVatRegister(now)) return now;
  if (!outsideVatRegister(given)) throw statusChanged();
  return given;
}

/**
 * The seller of a draft that is sent now. A draft written without VAT whose company has joined the
 * register since is refused: its lines would go out without the VAT the seller now owes.
 */
export async function sellerAtSend(storage: Storage, ownerGhii: string, seller: InvoiceParty, organismId?: string | null): Promise<InvoiceParty> {
  const now = await withCompanyVatStatus(storage, ownerGhii, seller, organismId);
  if (outsideVatRegister(seller) && !outsideVatRegister(now)) throw statusChanged();
  return now;
}
