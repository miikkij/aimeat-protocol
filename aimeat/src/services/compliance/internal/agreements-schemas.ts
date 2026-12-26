/**
 * @file src/services/compliance/internal/agreements-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of a data processing agreement (GDPR art. 28) as the node keeps it (plan
 *   doc-mvmr4i2wdk0p, D1.1): the two parties, the choices the standard contractual clauses of
 *   Decision (EU) 2021/915 leave open, and a list of versions, each with its four annexes, its
 *   signatures and its state. One zod definition, read by the REST routes and the MCP tool alike.
 *
 *   A VERSION NEVER CHANGES ONCE IT IS SENT. Editing is allowed on the newest version while it is a
 *   draft; anything later makes a new version. `textHash` is the SHA-256 of the canonical text
 *   (compliance-agreements-render.ts), which is what a signature, a returned PDF and a scanned copy
 *   are all checked against.
 *
 *   EVERY ANNEX FIELD SAYS WHERE IT CAME FROM. `sources` maps a field path to evidence (read from the
 *   node), ai (drafted by a model) or human, as the registers do.
 * @structure AGREEMENT_STATUSES · PartySchema · OptionsSchema · OptionsInputSchema · AnnexesSchema · SignatureSchema ·
 *   ReviewSchema · NoticeSchema · VersionTermsSchema · VersionSchema · HISTORY_MAX · AgreementSchema · CreateInputSchema · PatchInputSchema ·
 *   the inferred types · MEASURE_AREAS
 * @usage const parsed = CreateInputSchema.safeParse(body);
 * @version-history
 *   2026-12-24 — A version keeps the terms it was signed with, the hash of its PDF, the send that holds it
 *     and the count of copies that wait; a notice says whether it was delivered; a history line names its
 *     breach; the agreement names the operator's account (security review portion 52: F-e387024963,
 *     F-ea2b5edcaa, F-38c65dc645, F-bf7213b48c, F-375cfdc746, F-d54dd6f725). A sent version may keep a
 *     corrected contact e-mail beside its unchanged text (noticeEmail).
 *   2026-11-20 — The Annex II and IV overrides are patchOf() schemas (utils/zod-patch.ts); check:partial-defaults refuses .partial().
 *   2026-11-05 — Moved unchanged from src/services/compliance-agreements-schemas.ts to src/services/compliance/internal/agreements-schemas.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-10-31 — A review's level may be `test`: a PDF signed elsewhere whose valid signatures all chain to the EU reference wallet's test roots (secaudit2026oct26 outside-02b).
 *   2026-10-29 — A version and an agreement may be `test-signed`: signed in test, not in force, on a node
 *     running production settings (secaudit2026oct26 round 8c, syncDocsign:test-anchor-wallet-signature-as-advanced).
 *   2026-10-27 — A signature's level may be `test`: a wallet signature on the EU reference wallet's test roots (secaudit2026oct26).
 *   2026-10-27 — Agreement.counterpartyNamedAt; a review keeps the sha256 of the checked bytes and the
 *     node's copy of them (sha256, copyKey) (secaudit2026oct26).
 *   v1.1.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D1.1).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../../models/input-limits.js';
import { isValidEmail } from '../../../utils/email-validator.js';
import { patchOf } from '../../../utils/zod-patch.js';

/** The state of one version, in order. `review` means a signed copy arrived and waits for a person. */
/**
 * `test-signed`: both parties signed, and a signature is a test wallet signature with no legal effect,
 * on a node running production settings. The version is not in force (compliance-agreements-sign.ts
 * completeIfSigned).
 */
export const VERSION_STATUSES = ['draft', 'sent', 'review', 'signed', 'superseded', 'test-signed'] as const;
/** The state of an agreement as a whole, the field the processor list and fleet read. */
export const AGREEMENT_STATUSES = ['draft', 'sent', 'review', 'signed', 'expired', 'ended', 'test-signed'] as const;
export type AgreementStatus = typeof AGREEMENT_STATUSES[number];

/**
 * The areas of Annex III, in the order of the template's explanatory note. The generator fills what
 * the node can read about each; the operator writes the rest.
 */
export const MEASURE_AREAS = [
  'encryption', 'confidentiality', 'restore', 'testing', 'identification', 'transmission', 'storage',
  'physical', 'logging', 'configuration', 'governance', 'certification', 'minimisation', 'quality',
  'retention', 'accountability', 'portability',
] as const;
export type MeasureArea = typeof MEASURE_AREAS[number];

const text = (max = 2000) => z.string().max(max);
const iso = z.string().max(40).refine(s => !Number.isNaN(Date.parse(s)), 'an ISO date or time');
const source = z.enum(['evidence', 'ai', 'human']);
const lines = (max = 40) => z.array(z.string().max(500)).max(max);

/** A party as Annex I lists it, plus the account on this node that receives notices and signs. */
export const PartySchema = z.object({
  name: z.string().min(1).max(300),
  type: z.enum(['company', 'natural_person', 'public_body', 'other']).optional(),
  businessId: z.string().max(60).optional(),
  address: text(500).optional(),
  country: z.string().max(60).optional(),
  contactName: z.string().max(200).optional(),
  contactRole: z.string().max(200).optional(),
  contactEmail: z.string().max(254).refine(isValidEmail, 'an e-mail address').optional(),
  signerName: z.string().max(200).optional(),
  signerRole: z.string().max(200).optional(),
  dpo: text(500).optional(),
  /** The party's account on this node (name@node). Notices land in its bell, and it may sign here. */
  account: z.string().max(300).regex(/^[a-z0-9._-]+@[A-Za-z0-9._-]+$/, 'an account on this node, name@node').optional(),
});

/** The choices Decision 2021/915 leaves open, and the commitments this node adds beside it. */
export const OptionsSchema = z.object({
  /** Clause 7.7(a): option 2 (general written authorisation) or option 1 (prior specific). */
  subprocessorAuthorisation: z.enum(['general', 'specific']).default('general'),
  /** Clause 7.7(a): the period, in days. */
  noticeDays: z.number().int().min(1).max(180).default(30),
  /** Beside Clause 9.2: the processor tells the controller within this many hours. */
  breachNoticeHours: z.number().int().min(1).max(72).default(24),
  /** Beside Clause 10(d): deletion or return within this many days of the end. */
  deletionDays: z.number().int().min(1).max(180).default(30),
  /** Clause 5, the docking clause: whether a third party may accede. */
  dockingClause: z.boolean().default(false),
});

/**
 * The same choices as a caller writes them: every field optional and NO defaults, so a change of one
 * field never puts the others back to their defaults (a partial of OptionsSchema would).
 */
export const OptionsInputSchema = z.object({
  subprocessorAuthorisation: z.enum(['general', 'specific']).optional(),
  noticeDays: z.number().int().min(1).max(180).optional(),
  breachNoticeHours: z.number().int().min(1).max(72).optional(),
  deletionDays: z.number().int().min(1).max(180).optional(),
  dockingClause: z.boolean().optional(),
}).strict();

export const MeasureSchema = z.object({
  area: z.enum(MEASURE_AREAS),
  text: text(2000),
  source,
});

export const SubprocessorSchema = z.object({
  name: z.string().min(1).max(200),
  address: text(500).optional(),
  country: z.string().max(60).optional(),
  contact: text(300).optional(),
  description: text(1000),
  /** The processor list entry it came from, when it came from there. */
  processorId: z.string().max(120).optional(),
});

/** The four annexes of Decision 2021/915. */
export const AnnexesSchema = z.object({
  I: z.object({ controller: PartySchema, processor: PartySchema }),
  II: z.object({
    subjects: lines(),
    categories: lines(),
    sensitive: text(2000),
    nature: text(2000),
    purposes: text(2000),
    duration: text(1000),
    subprocessing: text(2000).optional(),
  }),
  III: z.object({ measures: z.array(MeasureSchema).max(60), assistance: text(2000) }),
  IV: z.object({ subprocessors: z.array(SubprocessorSchema).max(50) }),
});

/**
 * One signature on a version. `level` is what it proves, strongest first. `test` is a wallet
 * signature that chains to the EU reference wallet's test roots: it proves nothing in law
 * (docsign/validate.ts TEST_TRUST_ANCHOR), and the history says so.
 */
export const SignatureSchema = z.object({
  party: z.enum(['controller', 'processor']),
  method: z.enum(['aimeat', 'eudi-wallet', 'external-pdf', 'scan']),
  level: z.enum(['qualified', 'advanced', 'aimeat', 'scanned', 'test']),
  signer: z.string().max(300),
  at: iso,
  /** The docsign request, the validation summary, or the scan check, by reference. */
  evidence: z.record(z.string(), z.unknown()).optional(),
});

/** A signed copy that came back and waits for a person (a scan, or a PDF signed elsewhere). */
export const ReviewSchema = z.object({
  kind: z.enum(['scan', 'pdf']),
  storageKey: z.string().max(500),
  storageOwner: z.string().max(300),
  /** sha256 of the bytes the node checked, and the copy of them the node keeps (`owner:key`, beside the version's PDF). */
  sha256: z.string().max(64).optional(),
  copyKey: z.string().max(500).optional(),
  uploadedBy: z.string().max(300),
  uploadedAt: iso,
  party: z.enum(['controller', 'processor']),
  checks: z.array(z.object({ id: z.string().max(60), ok: z.boolean().nullable(), note: text(600) })).max(30),
  /** What the check found, in one word: everything passed, something needs a look, or it failed. */
  verdict: z.enum(['pass', 'attention', 'fail']),
  level: z.enum(['qualified', 'advanced', 'scanned', 'test']).optional(),
  checkedBy: z.string().max(200).optional(),
  decidedBy: z.string().max(300).optional(),
  decidedAt: iso.optional(),
  decision: z.enum(['accepted', 'rejected']).optional(),
  reason: text(1000).optional(),
});

/** A change to the sub-processor list announced under option 2 of Clause 7.7(a). */
export const NoticeSchema = z.object({
  sentAt: iso,
  objectionUntil: iso,
  objectedAt: iso.optional(),
  objection: text(2000).optional(),
  /**
   * Whether the notice reached the counterparty. False holds the change back: the period runs only from
   * a notice that was delivered. Absent on a notice from before this was recorded, which runs as it did.
   */
  delivered: z.boolean().optional(),
});

/**
 * The parts of an agreement a version is signed with and that its annexes do not hold. A version
 * without them (an older record, or the newest version) reads the agreement's own fields
 * (compliance/agreements.ts termsOf).
 */
export const VersionTermsSchema = z.object({
  language: z.enum(['fi', 'en']),
  product: z.enum(['place', 'box', 'managed', 'custom']),
  subject: text(300),
  counterparty: PartySchema,
  counterpartyNamedAt: iso.optional(),
});

export const VersionSchema = z.object({
  n: z.number().int().min(1),
  status: z.enum(VERSION_STATUSES),
  annexes: AnnexesSchema,
  sources: z.record(z.string(), source).default({}),
  options: OptionsSchema,
  /** Written when a later version may change them (compliance/agreements.ts fixTerms). */
  terms: VersionTermsSchema.optional(),
  /**
   * Where the party's notices go when the operator corrected the contact e-mail after this version was
   * sent. The terms and Annex I keep the address the version was sent with (agreements-ops.ts patchOp).
   */
  noticeEmail: z.string().max(254).optional(),
  /** A send or an announcement holds this draft while it stores the PDF and makes the signing request. */
  sending: z.object({ id: z.string().max(80), at: iso }).optional(),
  textHash: z.string().max(64).optional(),
  sccSha256: z.string().max(64).optional(),
  pdfKey: z.string().max(500).optional(),
  /** sha256 of the PDF as it was sent; a stored file with other bytes is not this version's PDF. */
  pdfSha256: z.string().max(64).optional(),
  /** Signed copies the counterparty sent since the operator last decided on one (agreements-sign.ts). */
  copiesWaiting: z.number().int().min(0).max(1000).optional(),
  docsignId: z.string().max(80).optional(),
  createdAt: iso,
  createdBy: z.string().max(300),
  sentAt: iso.optional(),
  signedAt: iso.optional(),
  effectiveFrom: iso.optional(),
  signatures: z.array(SignatureSchema).max(10).default([]),
  review: ReviewSchema.optional(),
  notice: NoticeSchema.optional(),
  remindersSent: z.array(iso).max(10).default([]),
});

/** `ref` names the breach a breach notice was about (its id in the breaches document). */
export const HistorySchema = z.object({
  at: iso, by: z.string().max(300), event: z.string().max(60), detail: text(600).optional(), ref: z.string().max(200).optional(),
});

/** Lines the history holds at most; compliance/agreements.ts withHistory says which ones may leave. */
export const HISTORY_MAX = 2000;

export const AgreementSchema = z.object({
  id: z.string().regex(/^dpa-[a-z0-9]{6,20}$/).max(INPUT_LIMITS.id),
  type: z.literal('dpa-art28'),
  template: z.literal('eu-scc-2021-915'),
  language: z.enum(['fi', 'en']),
  ourRole: z.enum(['processor', 'controller']),
  product: z.enum(['place', 'box', 'managed', 'custom']),
  /** What the agreement covers, in a few words ("AIMEAT-ympäristö ja sovitut palvelimet"). */
  subject: text(300),
  counterparty: PartySchema,
  /**
   * When the operator named `counterparty.account` (create, or a patch that changed it). An account
   * registered after this is a later holder of a released name, not the counterparty
   * (compliance-agreements-access.ts counterpartyHolds).
   */
  counterpartyNamedAt: iso.optional(),
  /** The account that made the agreement; an older record says it in its `created` history line. */
  operatorAccount: z.string().max(300).optional(),
  registerId: z.string().max(120).optional(),
  /** An outside reference the operator's own systems use: a shop order, a fleet host. */
  externalRef: z.string().max(200).optional(),
  versions: z.array(VersionSchema).min(1).max(50),
  endedAt: iso.optional(),
  endReason: text(1000).optional(),
  deletion: z.object({
    choice: z.enum(['delete', 'return']),
    dueAt: iso,
    doneAt: iso.optional(),
    note: text(1000).optional(),
  }).optional(),
  history: z.array(HistorySchema).max(HISTORY_MAX).default([]),
  createdAt: iso,
  updatedAt: iso,
});

/** What a caller sends to make a new agreement; the annexes are generated, then overridden. */
export const CreateInputSchema = z.object({
  counterparty: PartySchema,
  product: z.enum(['place', 'box', 'managed', 'custom']).default('custom'),
  language: z.enum(['fi', 'en']).default('fi'),
  ourRole: z.enum(['processor', 'controller']).default('processor'),
  subject: text(300).optional(),
  registerId: z.string().max(120).optional(),
  externalRef: z.string().max(200).optional(),
  options: OptionsInputSchema.optional(),
  /** Annex parts the caller writes over the generated ones; whatever is given is marked human (or ai). */
  annexes: z.object({
    II: patchOf(AnnexesSchema.shape.II).optional(),
    III: z.object({ measures: z.array(MeasureSchema).max(60).optional(), assistance: text(2000).optional() }).optional(),
    IV: patchOf(AnnexesSchema.shape.IV).optional(),
  }).optional(),
  /** Who wrote the overrides: a person (human, the default) or a model (ai). */
  written_by: z.enum(['human', 'ai']).optional(),
}).strict();

/**
 * What may change on the newest version while it is a draft. Written out, NOT a partial of
 * CreateInputSchema: a partial keeps its defaults, so a change of one annex silently set the product
 * back to `custom` and the language to `fi` and generated the annexes again.
 */
export const PatchInputSchema = z.object({
  counterparty: PartySchema.optional(),
  product: z.enum(['place', 'box', 'managed', 'custom']).optional(),
  language: z.enum(['fi', 'en']).optional(),
  subject: text(300).optional(),
  registerId: z.string().max(120).optional(),
  externalRef: z.string().max(200).optional(),
  options: OptionsInputSchema.optional(),
  annexes: CreateInputSchema.shape.annexes,
  written_by: z.enum(['human', 'ai']).optional(),
}).strict();

export type AgreementParty = z.infer<typeof PartySchema>;
export type AgreementOptions = z.infer<typeof OptionsSchema>;
export type AgreementAnnexes = z.infer<typeof AnnexesSchema>;
export type AgreementSignature = z.infer<typeof SignatureSchema>;
export type AgreementReview = z.infer<typeof ReviewSchema>;
export type AgreementVersion = z.infer<typeof VersionSchema>;
export type AgreementTerms = z.infer<typeof VersionTermsSchema>;
export type Agreement = z.infer<typeof AgreementSchema>;
export type AgreementCreateInput = z.infer<typeof CreateInputSchema>;
export type AgreementPatchInput = z.infer<typeof PatchInputSchema>;
