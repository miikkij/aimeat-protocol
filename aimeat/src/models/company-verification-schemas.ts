/**
 * @file src/models/company-verification-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a company's record keeps about its checked details and its signatories
 *   (NextGen 2026-12 #17). Two JSON columns on the company row, read and written apart from the
 *   company's own fields (storage: getCompanyVerification, setCompanyVerification), so an edit of the
 *   company's details and a register check never overwrite each other.
 *
 *   A CHECK is one identifier compared with one public register: the Finnish business id with the
 *   PRH open data interface (YTJ), the VAT number with the EU's VIES. It keeps the value that was
 *   checked, the source, the day and the state. A check whose value is no longer the company's
 *   identifier counts for nothing (services/company-verification/view.ts).
 *
 *   A SIGNATORY is a person who may sign for the company, alone or together with another one. The
 *   list comes from a trade register extract the owner added: a model reads a proposal from it, and a
 *   person confirms it. Nothing a model wrote is on the list before that.
 * @structure CompanyCheck · CompanyVerification · CompanySignatory · SignatoryProposal ·
 *   CompanySignatories · CompanyVerificationFields
 * @usage import type { CompanyVerification } from '../models/company-verification-schemas.js';
 * @version-history
 *   v1.3.0 — 2026-12-26 — CompanySignatory.linkedAt: when the account was linked.
 *   v1.2.0 — 2026-12-24 — CompanyCheck.checkedName: the name the register's names were compared with.
 *   v1.1.0 — 2026-12-06 — CompanyVerification.disclosures and DisclosedSignatory: the names a statement
 *     discloses are kept on the company, the signed statement holds their digests.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */

/** Which register answered. */
export type CompanyCheckSource = 'ytj' | 'vies';

/**
 * - `verified`: the register knows the identifier and it is valid there.
 * - `not_found`: the register answered and does not know it, or says it is not valid.
 * - `not_checked`: no answer to show. `reason` says why.
 */
export type CompanyCheckState = 'verified' | 'not_found' | 'not_checked';

export type CompanyCheckReason =
  /** The register did not answer, or answered with something this node could not read. */
  | 'register_unavailable'
  /** The operator switched register lookups off (companies.registry_lookup). */
  | 'lookup_off'
  /** The value is not shaped like the identifier this register knows. */
  | 'malformed'
  /** The business id is not a Finnish one, and YTJ knows only those. */
  | 'not_finnish';

export interface CompanyCheck {
  source: CompanyCheckSource;
  /** The identifier as it was sent to the register. */
  value: string;
  state: CompanyCheckState;
  reason?: CompanyCheckReason;
  /** When the register last answered about this value; null when it never has. */
  checkedAt: string | null;
  /** When this node last tried. Later than `checkedAt` when the last try got no answer. */
  attemptedAt: string;
  /** The name the register has for the identifier. */
  registeredName?: string | null;
  /** Whether the register's name is the company's name here, compared without case and spacing. */
  nameMatches?: boolean | null;
  /** The company's name here that `nameMatches` was asked about; absent on a check from before 2026-12-24. */
  checkedName?: string;
  /** YTJ only: 'active', 'pending', 'invalidated' (the business id's status there). */
  registerStatus?: string | null;
  /** YTJ only: 'registered', 'unregistered', 'removed', 'ceased', 'not-started' (trade register). */
  tradeRegister?: string | null;
  /** YTJ only: the company form in English, as the register words it. */
  companyForm?: string | null;
  /** YTJ only: open situations: 'restructuring', 'liquidation', 'bankruptcy'. */
  situations?: string[];
  /** VIES only: the address the register has. */
  registeredAddress?: string | null;
}

/** A statement the node signed about this company's checked details (services/attestation/attestation.ts). */
export interface CompanyStatementRef {
  id: string;
  issuedAt: string;
  payloadHash: string;
}

export interface CompanyVerification {
  businessId?: CompanyCheck;
  vatId?: CompanyCheck;
  /** The newest statements, newest first, at most ten. */
  statements?: CompanyStatementRef[];
  /**
   * The signatories' names a statement made with `include_signatories` discloses, by statement id. The
   * signed statement carries only a salted digest of each entry; the entries and their salts live here,
   * on the company, so they go when the company is deleted and the statement keeps verifying.
   */
  disclosures?: Record<string, DisclosedSignatory[]>;
}

/** One signatory as a statement discloses it, with the salt its digest in the signed statement was made with. */
export interface DisclosedSignatory {
  name: string;
  role: string | null;
  rule: SignatoryRule;
  extract_date: string | null;
  confirmed_at: string;
  salt: string;
}

/** `alone`: this person's signature is the company's. `together`: two such people sign together. */
export type SignatoryRule = 'alone' | 'together';

/** Where a signatory came from: the extract, by its place in the owner's files and its hash. */
export interface SignatorySource {
  kind: 'trade-register-extract';
  storageKey: string;
  sha256: string;
  /** The day the extract was printed, as read from it; null when it could not be read. */
  extractDate: string | null;
}

export interface CompanySignatory {
  id: string;
  name: string;
  /** The role as the extract words it: managing director, board member, holder of procuration. */
  role: string | null;
  rule: SignatoryRule;
  /** This person's account on this node (a GHII), set by the person who confirmed; null when none. */
  account: string | null;
  /** When the account was linked: a later holder of the name is not this person. Absent on a link from before 2026-12-26. */
  linkedAt?: string;
  source: SignatorySource;
  /** The model that read the proposal; null when a person typed the row. */
  proposedBy: string | null;
  /** The person who confirmed (a GHII), and when. */
  confirmedBy: string;
  confirmedAt: string;
}

/** What a model read from an extract. It is on no list until a person confirms it. */
export interface SignatoryProposal {
  id: string;
  storageKey: string;
  /** The account whose files hold the extract (the owner's GHII, or their agent's identity). */
  storageOwner: string;
  sha256: string;
  uploadedAt: string;
  extractDate: string | null;
  /** The business id printed on the extract, and whether it is the company's. */
  businessIdOnExtract: string | null;
  businessIdMatches: boolean | null;
  /** The signing rule in the extract's own words. */
  ruleText: string | null;
  /** The model that read it; null when no model could. */
  readBy: string | null;
  /** Why there are no entries, or what the reader should look at. */
  note: string | null;
  entries: { name: string; role: string | null; rule: SignatoryRule }[];
}

export interface CompanySignatories {
  list: CompanySignatory[];
  proposal: SignatoryProposal | null;
}

/** The two columns as the storage layer reads and writes them. */
export interface CompanyVerificationFields {
  verification: CompanyVerification | null;
  signatories: CompanySignatories | null;
}
