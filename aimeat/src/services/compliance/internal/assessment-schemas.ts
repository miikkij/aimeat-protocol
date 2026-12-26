/**
 * @file src/services/compliance/internal/assessment-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of three assessments beside the impact assessment (DPIA) of docs-schemas.ts:
 *   the transfer impact assessment (TIA) of a transfer outside the EU and the EEA, the anonymisation
 *   assessment of a register typed anonymised, and the fundamental rights impact assessment (FRIA) of
 *   a high-risk AI use, which is a section of a DPIA (EU AI Act art. 27(4) says it complements one).
 *   One zod definition each, which the REST route and the MCP tool both validate through.
 *
 *   TIA. GDPR chapter V and the CJEU's Schrems II judgment (C-311/18): a transfer on standard
 *   contractual clauses or binding corporate rules needs the exporter's own assessment of whether the
 *   law and practice of the destination let the clauses work, and which supplementary measures close
 *   what they do not. The fields follow the six steps of EDPB Recommendations 01/2020. A transfer on
 *   an adequacy decision or the EU-US Data Privacy Framework needs none, so `basis` names only the
 *   transfer tools that do.
 *
 *   ANONYMISATION. Data that is truly anonymous is outside the GDPR (recital 26), which is why the
 *   claim needs its evidence. The three risks are those of the Article 29 Working Party's Opinion
 *   05/2014: singling out a person, linking records about the same person, and inferring a fact about
 *   a person. A conclusion of `not-anonymous` means the register is personal or pseudonymised data.
 *
 *   FRIA. Article 27 of Regulation (EU) 2024/1689: a deployer of a high-risk system of Annex III that
 *   is a body governed by public law or a private entity providing a public service, and any deployer
 *   of point 5(b) (credit scoring) or 5(c) (life and health insurance pricing), assesses the impact on
 *   fundamental rights before first use and notifies the market surveillance authority. `applies`
 *   records the answer either way, because an unanswered question is a gap and never a "no".
 *
 *   No text here is legal advice, as the rest of the compliance documents say (NOT_LEGAL_ADVICE).
 * @structure TiaSchema · AnonymisationSchema · FriaSchema · the inferred types
 * @usage const parsed = DOC_SCHEMAS.tias.safeParse(body);   // via docs-schemas.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — `answerSentBy` beside `answerSources` (security review portion 52, F-816947c890).
 *   v1.0.0 — 2026-12-10 — Initial (wish-compliance-transfer-impact-assessment-tia-for-transfers-outs,
 *     wish-compliance-anonymisation-assessment-for-anonymised-registers,
 *     wish-compliance-fundamental-rights-impact-assessment-fria-as-part).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../../models/input-limits.js';

const id = z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'letters, digits, dot, dash and underscore');
const ref = z.string().max(120);
const text = (max = 2000) => z.string().max(max);
const list = (max = 50) => z.array(z.string().max(300)).max(max);
const iso = z.string().max(40).refine(s => !Number.isNaN(Date.parse(s)), 'an ISO date or time');
const sources = z.record(z.string(), z.enum(['human', 'ai', 'evidence', 'proposed'])).optional();
/** Who sent an answer whose source the node cannot confirm; written by the node (doc-stamps.ts markSenders). */
const sentBy = z.record(z.string(), z.string().max(300)).optional();
const stamp = { updatedAt: z.string().max(INPUT_LIMITS.id).optional(), updatedBy: z.string().max(300).optional() };
const review = {
  completedAt: iso.optional(),
  reviewedAt: iso.optional(),
  /** How often it is looked at again; 12 months when absent (scope-gaps.ts DEFAULT_REVIEW_MONTHS). */
  reviewEveryMonths: z.number().int().min(1).max(60).optional(),
};

/** One transfer impact assessment: a register's transfer to a country, or a processor of the node. */
export const TiaSchema = z.object({
  id,
  /** The register whose transfer this assesses (its `transfers` names the country). */
  registerId: ref.optional(),
  /** The processor whose transfer this assesses (node scope: the processor list's id). */
  processorId: ref.optional(),
  /** Where the data goes, as the register's transfer or the processor's country names it. */
  country: z.string().min(1).max(60),
  /** Who receives the data there. */
  recipient: text(500).optional(),
  /** The transfer tool (EDPB step 2). Adequacy and the Data Privacy Framework need no TIA. */
  basis: z.enum(['scc', 'bcr', 'derogation', 'other']),
  /** Step 1: what goes, why, and whether it goes on from the recipient. */
  dataCategories: list().optional(),
  purpose: text().optional(),
  onwardTransfers: text().optional(),
  /** Step 3: the destination's law on public authority access to the data, and its safeguards. */
  laws: text(4000).optional(),
  /** Step 3: how that law is applied in practice, from the sources the assessment relied on. */
  practice: text(4000).optional(),
  /** Step 4: the supplementary measures. */
  measures: z.object({
    technical: text(4000).optional(),
    contractual: text(4000).optional(),
    organisational: text(4000).optional(),
  }).optional(),
  /**
   * Step 5: whether the data keeps a level of protection essentially equivalent to the EU's.
   * `not-adequate`: the transfer is suspended or ended until measures close the gap.
   */
  conclusion: z.enum(['adequate', 'adequate-with-measures', 'not-adequate']).optional(),
  ...review,
  answerSources: sources, answerSentBy: sentBy,
  ...stamp,
}).superRefine((v, ctx) => {
  if (!v.registerId && !v.processorId) {
    ctx.addIssue({ code: 'custom', path: ['registerId'], message: 'name the register (registerId) or the processor (processorId) whose transfer this assesses' });
  }
});

/** How likely one re-identification risk is, and why. */
const RiskSchema = z.object({
  level: z.enum(['low', 'medium', 'high']),
  reason: text().optional(),
});

/** One anonymisation assessment of a register typed anonymised. */
export const AnonymisationSchema = z.object({
  id,
  registerId: z.string().min(1).max(120),
  /** What the data was made from. */
  source: text(500).optional(),
  /** How it was made anonymous: aggregation, generalisation, noise, suppression, k-anonymity. */
  method: text(4000).optional(),
  /** Who receives it, and what other data they or anyone else could combine it with. */
  recipients: text().optional(),
  otherData: text(2000).optional(),
  singlingOut: RiskSchema.optional(),
  linkability: RiskSchema.optional(),
  inference: RiskSchema.optional(),
  /** `not-anonymous`: it is still personal data, and the register's type says so. */
  conclusion: z.enum(['anonymous', 'not-anonymous']).optional(),
  ...review,
  answerSources: sources, answerSentBy: sentBy,
  ...stamp,
});

/** The fundamental rights section of a DPIA (EU AI Act art. 27). */
export const FriaSchema = z.object({
  /** Whether article 27 applies to this deployer and use. `no` names why in notRequiredReason. */
  applies: z.enum(['yes', 'no']),
  notRequiredReason: text().optional(),
  /** Which of article 27(1)'s deployers this is. */
  deployer: z.enum(['public-body', 'public-service', 'credit-scoring', 'life-health-insurance']).optional(),
  /** 27(1)(a): the deployer's process the system is used in, for its intended purpose. */
  process: text(4000).optional(),
  /** 27(1)(b): the period and how often it is used. */
  period: text(1000).optional(),
  /** 27(1)(c): the people and groups likely to be affected. */
  affectedGroups: list().optional(),
  /** 27(1)(d): the specific risks of harm to them. */
  harms: text(4000).optional(),
  /** 27(1)(e): the human oversight measures. */
  humanOversight: text(4000).optional(),
  /** 27(1)(f): what is done when a risk happens, the internal governance and the complaint route. */
  measures: text(4000).optional(),
  /** 27(3): when the market surveillance authority was notified of the results. */
  authorityNotifiedAt: iso.optional(),
  completedAt: iso.optional(),
});

export type ComplianceTia = z.infer<typeof TiaSchema>;
export type ComplianceAnonymisation = z.infer<typeof AnonymisationSchema>;
export type ComplianceFria = z.infer<typeof FriaSchema>;
