/**
 * @file src/services/compliance/assessment-gaps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the three assessments of assessment-schemas.ts leave open: a transfer on standard
 *   contractual clauses or binding corporate rules with no transfer impact assessment (TIA), a
 *   register typed anonymised with no anonymisation assessment, and a high-risk AI use whose
 *   fundamental rights impact assessment (FRIA) nobody has answered. Pure functions over documents
 *   already read: scope-gaps.ts adds the TIA and anonymisation gaps to a scope's gaps, and report.ts
 *   adds the FRIA gaps to the AI-use gaps, where the use cases are.
 *
 *   A GAP IS WHAT THE DATA SAYS. A transfer needs a TIA only when its recorded basis is `scc` or
 *   `bcr`: an adequacy decision and the EU-US Data Privacy Framework need none, a derogation of
 *   GDPR art. 49 is a one-off that the EDPB does not ask one for, and a transfer with no basis is
 *   already its own gap (transfer-without-basis). A high-risk use is the class `high` of the shipped
 *   question set (data/compliance-questionnaire.ts); whether article 27 applies to its deployer is the
 *   person's answer, which the gap asks for and never assumes.
 * @structure AssessmentGapKind · FriaGapKind · AssessmentGap · TIA_BASES · transferAssessmentGaps() ·
 *   processorTransferGaps() · anonymisationGaps() · friaGaps()
 * @usage
 *   out.push(...transferAssessmentGaps(at, regs, tias, now), ...anonymisationGaps(at, regs, anons, now));
 * @version-history
 *   v1.1.0 — 2026-12-24 — Security review portion 52 (F-1a1b939882): friaGaps counts an assessment only
 *     from a place that answers for the use, and names the others as said_elsewhere.
 *   v1.0.1 — 2026-12-11 — A processor's TIA gap is named by the processor's name, not its id
 *     (wish-compliance-a-processor-s-tia-gap-names-the-processor-not-its).
 *   v1.0.0 — 2026-12-10 — Initial (wish-compliance-transfer-impact-assessment-tia-for-transfers-outs,
 *     wish-compliance-anonymisation-assessment-for-anonymised-registers,
 *     wish-compliance-fundamental-rights-impact-assessment-fria-as-part).
 */
import type { ComplianceDpia, ComplianceProcessor, ComplianceRegister } from '../compliance-record/docs-schemas.js';
import type { ComplianceAnonymisation, ComplianceTia } from '../compliance-record/assessment-schemas.js';

export type AssessmentGapKind =
  | 'tia-missing' | 'tia-incomplete' | 'tia-review-overdue' | 'tia-not-adequate'
  | 'anonymisation-missing' | 'anonymisation-incomplete' | 'anonymisation-review-overdue' | 'anonymisation-not-anonymous';

export type FriaGapKind = 'fria-unanswered' | 'fria-incomplete' | 'fria-authority-not-notified';

export interface AssessmentGap<K extends string = AssessmentGapKind> {
  kind: K;
  detail: string;
  evidence: Record<string, unknown>;
}

/** The transfer tools whose use needs the exporter's own assessment (Schrems II, EDPB 01/2020). */
export const TIA_BASES: ReadonlySet<string> = new Set(['scc', 'bcr']);

const REVIEW_MONTHS = 12;
const MONTH = 30 * 24 * 3_600_000;
const sameCountry = (a: string | undefined, b: string | undefined): boolean =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Months since the later of the review and the completion, or null when neither is recorded. */
function monthsSince(item: { reviewedAt?: string; completedAt?: string }, now: number): number | null {
  const at = item.reviewedAt ?? item.completedAt;
  return at ? (now - Date.parse(at)) / MONTH : null;
}

/** The gaps of each stored TIA itself: not complete, due for review, or concluded not adequate. */
function tiaOwnGaps(
  at: Record<string, string>, regs: ComplianceRegister[], tias: ComplianceTia[], now: number,
  processorNames: ReadonlyMap<string, string>,
): AssessmentGap[] {
  const out: AssessmentGap[] = [];
  for (const t of tias) {
    // `title` is what a page names the gap by: the register's title or the processor's name, and the country.
    const of = (t.registerId && regs.find(r => r.id === t.registerId)?.title)
      || (t.processorId && processorNames.get(t.processorId)) || t.registerId || t.processorId;
    const ev = {
      ...at, tia: t.id, title: `${of} (${t.country})`, country: t.country,
      ...(t.registerId ? { register: t.registerId } : {}), ...(t.processorId ? { processor: t.processorId } : {}),
    };
    if (!t.completedAt) {
      out.push({ kind: 'tia-incomplete', detail: `The transfer impact assessment "${t.id}" (${t.country}) is not marked complete.`, evidence: ev });
    } else {
      const every = t.reviewEveryMonths ?? REVIEW_MONTHS;
      const age = monthsSince(t, now);
      if (age !== null && age > every) {
        out.push({ kind: 'tia-review-overdue', detail: `The transfer impact assessment "${t.id}" (${t.country}) was last looked at ${Math.floor(age)} months ago; it is looked at every ${every}, and whenever the destination's law changes.`, evidence: ev });
      }
    }
    if (t.conclusion === 'not-adequate') {
      out.push({ kind: 'tia-not-adequate', detail: `The transfer impact assessment "${t.id}" concluded that data sent to ${t.country} is not protected well enough. Suspend or end the transfer, or add measures and assess it again.`, evidence: ev });
    }
  }
  return out;
}

/**
 * A scope's registers: each transfer on SCC or BCR needs a TIA naming the register and the country.
 * `processorNames` (node scope: processor id to name) names a processor's TIA in its gaps.
 */
export function transferAssessmentGaps(
  at: Record<string, string>, regs: ComplianceRegister[], tias: ComplianceTia[], now: number,
  processorNames: ReadonlyMap<string, string> = new Map(),
): AssessmentGap[] {
  const out: AssessmentGap[] = [];
  for (const r of regs) {
    if (r.type !== 'personal' && r.type !== 'pseudonymised') continue;
    for (const tr of r.transfers ?? []) {
      if (!TIA_BASES.has(tr.basis)) continue;
      if (tias.some(t => t.registerId === r.id && sameCountry(t.country, tr.country))) continue;
      out.push({
        kind: 'tia-missing',
        detail: `The register "${r.title}" sends data to ${tr.country} on ${tr.basis === 'scc' ? 'standard contractual clauses' : 'binding corporate rules'}, and no transfer impact assessment is written for it (GDPR chapter V).`,
        evidence: { ...at, register: r.id, title: `${r.title} (${tr.country})`, country: tr.country, basis: tr.basis },
      });
    }
  }
  return [...out, ...tiaOwnGaps(at, regs, tias, now, processorNames)];
}

/**
 * The node's processors: one outside the EU and the EEA whose transfer rests on SCC or BCR needs a
 * TIA naming the processor. `outsideEea` is derived.ts inEea negated, passed in so this file stays pure.
 */
export function processorTransferGaps(
  processors: Array<Pick<ComplianceProcessor, 'id' | 'name' | 'country' | 'transferBasis'>>,
  tias: ComplianceTia[], outsideEea: (country: string | undefined) => boolean,
): AssessmentGap[] {
  const out: AssessmentGap[] = [];
  for (const p of processors) {
    if (!outsideEea(p.country) || !p.transferBasis || !TIA_BASES.has(p.transferBasis)) continue;
    if (tias.some(t => t.processorId === p.id)) continue;
    out.push({
      kind: 'tia-missing',
      detail: `${p.name} processes data in ${p.country} on ${p.transferBasis === 'scc' ? 'standard contractual clauses' : 'binding corporate rules'}, and no transfer impact assessment is written for it (GDPR chapter V).`,
      evidence: { scope: 'node', processor: p.id, name: p.name, title: `${p.name} (${p.country})`, country: p.country, basis: p.transferBasis },
    });
  }
  return out;
}

/** A scope's registers typed anonymised: each needs an assessment that shows the data is anonymous. */
export function anonymisationGaps(
  at: Record<string, string>, regs: ComplianceRegister[], items: ComplianceAnonymisation[], now: number,
): AssessmentGap[] {
  const out: AssessmentGap[] = [];
  for (const r of regs) {
    if (r.type !== 'anonymised') continue;
    if (items.some(a => a.registerId === r.id)) continue;
    out.push({
      kind: 'anonymisation-missing',
      detail: `The register "${r.title}" says its data is anonymised, and no assessment shows that nobody can be identified from it. Without one, treat it as personal data.`,
      evidence: { ...at, register: r.id, title: r.title },
    });
  }
  for (const a of items) {
    const reg = regs.find(r => r.id === a.registerId);
    const name = reg?.title ?? a.registerId;
    const ev = { ...at, anonymisation: a.id, register: a.registerId, title: name };
    const unrated = (['singlingOut', 'linkability', 'inference'] as const).filter(k => !a[k]);
    if (!a.completedAt || unrated.length) {
      out.push({
        kind: 'anonymisation-incomplete',
        detail: unrated.length
          ? `The anonymisation assessment of "${name}" does not yet rate ${unrated.length === 1 ? 'one of the three risks' : `${unrated.length} of the three risks`} (singling out a person, linking records, inferring facts).`
          : `The anonymisation assessment of "${name}" is not marked complete.`,
        evidence: { ...ev, unrated },
      });
    } else {
      const every = a.reviewEveryMonths ?? REVIEW_MONTHS;
      const age = monthsSince(a, now);
      if (age !== null && age > every) {
        out.push({ kind: 'anonymisation-review-overdue', detail: `The anonymisation assessment of "${name}" was last looked at ${Math.floor(age)} months ago. New data elsewhere can make old data identifiable again.`, evidence: ev });
      }
    }
    const high = (['singlingOut', 'linkability', 'inference'] as const).filter(k => a[k]?.level === 'high');
    if (reg?.type === 'anonymised' && (a.conclusion === 'not-anonymous' || high.length)) {
      out.push({
        kind: 'anonymisation-not-anonymous',
        detail: `The assessment shows that people can still be identified from "${name}", so its data is personal data. Change the register's type to pseudonymised or personal, and name a legal basis.`,
        evidence: { ...ev, high },
      });
    }
  }
  return out;
}

/**
 * The AI use cases of class `high`: each needs a DPIA section that answers whether article 27
 * applies, and when it does, a completed assessment and a notice to the market surveillance authority.
 * `dpias` are every scope's DPIAs, each with its scope's name for the evidence.
 *
 * `counts` says whether a DPIA's place answers for the use: the id of a use can be written into the
 * DPIA of any app or organism, so one of an unrelated place is told as `said_elsewhere` and the gap
 * stays open (security review portion 52, F-1a1b939882). `shows` says whether the reader may see
 * where a DPIA is; without it the place and the id are left out, and the count stays.
 */
export interface FriaReader<D> {
  counts?: (usecaseId: string, d: D) => boolean;
  shows?: (d: D) => boolean;
}
export function friaGaps<D extends { at: Record<string, string>; item: ComplianceDpia }>(
  usecases: Array<{ id: string; title: string; risk: { class: string } }>,
  dpias: D[], { counts = () => true, shows = () => true }: FriaReader<D> = {},
): Array<AssessmentGap<FriaGapKind>> {
  const out: Array<AssessmentGap<FriaGapKind>> = [];
  for (const uc of usecases) {
    if (uc.risk.class !== 'high') continue;
    const said = dpias.filter(d => d.item.usecaseId === uc.id && d.item.fria);
    const held = said.find(d => counts(uc.id, d));
    const elsewhere = held ? [] : said;
    const place = (d: D): Record<string, string> => (shows(d) ? { ...d.at, dpia: d.item.id } : {});
    const ev = {
      usecase_id: uc.id, title: uc.title, ...(held ? place(held) : {}),
      ...(elsewhere.length ? {
        said_elsewhere: { count: elsewhere.length, places: elsewhere.filter(shows).slice(0, 20).map(d => ({ ...place(d), applies: d.item.fria!.applies })) },
      } : {}),
    };
    if (!held) {
      out.push({
        kind: 'fria-unanswered',
        detail: `"${uc.title}" is a high-risk AI use, and nobody has said whether a fundamental rights impact assessment applies to it (EU AI Act art. 27, from 2 December 2027). It applies when the deployer is a public body or provides a public service, or when the use scores credit or prices life or health insurance.`
          + (elsewhere.length ? ` ${elsewhere.length === 1 ? 'An assessment' : `${elsewhere.length} assessments`} in a place that does not answer for this use say${elsewhere.length === 1 ? 's' : ''} something about it, which does not close this.` : ''),
        evidence: ev,
      });
      continue;
    }
    const f = held.item.fria!;
    if (f.applies !== 'yes') continue;
    if (!f.completedAt) {
      out.push({ kind: 'fria-incomplete', detail: `The fundamental rights impact assessment of "${uc.title}" is not marked complete. It is done before the system is first used (EU AI Act art. 27(1)).`, evidence: ev });
    } else if (!f.authorityNotifiedAt) {
      out.push({ kind: 'fria-authority-not-notified', detail: `The fundamental rights impact assessment of "${uc.title}" is complete, and the market surveillance authority has not been notified of its results (EU AI Act art. 27(3)).`, evidence: ev });
    }
  }
  return out;
}
