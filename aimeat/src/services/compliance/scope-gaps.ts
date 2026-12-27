/**
 * @file src/services/compliance/scope-gaps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The gaps in the compliance documents of plan doc-mvlftkh9zmc9: what a register, an
 *   impact assessment, a request, a breach, a framework answer, a processor or a label pack leaves
 *   open. The operator's report adds them to the AI Act gaps (compliance-report.ts); an organism's
 *   creator or admin and an app's owner read the gaps of their own scope.
 *
 *   A GAP IS WHAT THE DATA SAYS, NEVER A GUESS. Each one names its scope and the entry it is about,
 *   and says in one sentence what a person can do. An unanswered question is a gap and never a "no".
 *
 *   WHAT IS READ, AND HOW MUCH. One scope reads its own documents, the label of each container a
 *   register with a data domain names, and for an app its data map and record. The node-wide list
 *   reads every stored document (one listing per kind) and the data map of every app, parked and
 *   hidden ones included (app-scan.ts).
 * @structure ScopeGapKind · ScopeGap · DEFAULT_REVIEW_MONTHS · scopeGaps() · nodeOnlyGaps() · nodeWideScopeGaps()
 * @usage
 *   const gaps = await scopeGaps({ storage, config }, { kind: 'organism', organismId });
 *   const all = await nodeWideScopeGaps({ storage, config });
 * @version-history
 *   v1.9.0 — 2026-12-25 — processor-without-dpa comes back when the agreement with the processor ended or
 *     expired and no newer one is in force (processor-agreement.ts; security review, item 52.4).
 *   v1.8.0 — 2026-12-24 — Security review portion 52: a request with no stored due date is overdue one
 *     month after it came in (coherence C1); the processor gaps read what decides them themselves, so
 *     the node scope and the node-wide list agree (C5); lia-register-changed (F-df6df630bc); two apps
 *     whose names give one slug are two places (F-2a071410e1); a container is judged by the register's
 *     stored keeper (C3) and register-container-unconfirmed names one to confirm (F-212261fd73). Every app
 *     is read, and one whose records cannot be read is the gap app-data-map-not-read and does not stop
 *     the others (F-69c6e23fb5, F-1b810a1210).
 *   v1.7.0 — 2026-12-23 — A container whose classification is off is no gap: the setting is the
 *     operator's or the owner's choice, and the report says it once in its limits (classificationOff).
 *   v1.6.0 — 2026-12-17 — The node scope names a register of the node on legitimate interests whose
 *     balancing test is missing, a draft, open again, negative or overdue (nodeBalancingTestGaps), when
 *     the setting compliance.balancing_test is required.
 *   v1.5.1 — 2026-12-11 — The node scope reads its processors, so a processor's TIA gap is named by
 *     the processor's name, not its id.
 *   v1.5.0 — 2026-12-10 — A transfer on SCC or BCR with no transfer impact assessment, a register typed
 *     anonymised with no anonymisation assessment, and what each stored assessment leaves open
 *     (assessment-gaps.ts); a processor's transfer at the node. A DPIA with no register holds only the
 *     fundamental rights section of an AI use and gets no DPIA gap.
 *   v1.4.2 — 2026-12-03 — The not-accredited gap names EU accreditation (the EU pack).
 *   v1.4.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.4.0 — 2026-11-13 — An app's register that rests on legitimate interests: a missing, unapproved,
 *     reopened, overdue or negative balancing test, legitimate interests named for special category
 *     data, and a trial that ended with no decision (lia-need.ts). An app whose data only its user
 *     sees gets none of them, and neither does any app unless the setting compliance.balancing_test
 *     is required (2026-11-14).
 *   v1.3.1 — 2026-11-05 — Moved unchanged from src/services/compliance-scope-gaps.ts to src/services/compliance/scope-gaps.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.3.0 — 2026-10-29 — An app's gaps follow who can see its data (compliance-app-reach.ts): an app
 *     whose data only its user sees gets no register, notice or domain gap, an unsaid row matters only
 *     when others can read it, and a map whose location or readers words the node cannot read is its
 *     own gap (app-data-map-unreadable). On aimeat.io every app that kept anything read as unlawful.
 *   v1.2.0 — 2026-10-28 — app-personal-data-domain-unstated: an app's personal key families whose
 *     data map names no regulated domain, with the domains the map's words point to.
 *   2026-10-27 — A register container outside the register's reach is a gap that says so (not-in-scope,
 *     secaudit2026oct26).
 *   v1.1.0 — 2026-10-25 — The node-wide list reads every app, not only the listed ones, and an app
 *     with no data map is a gap (app-personal-data-unstated): on orgnode.example the page named 3
 *     apps with personal data where the maps named 15, and said nothing of 18 apps with no map.
 *   v1.0.1 — 2026-10-24 — "An access request", and one question or N questions, in the sentences; an
 *     overdue request's evidence names its subject, which the pages show instead of its id.
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1.5, C1.6, C2, C3.6, C4, C5, C6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appSlug } from '../../utils/gaii.js';
import { complianceDomainById } from '../../data/compliance-domains.js';
import { readNodePolicy } from '../classification/policy.js';
import { packStatus } from '../classification/packs.js';
import { listDocs, readDoc, requestDueAt, type ComplianceScope } from '../compliance-record/docs.js';
import { applyDomainFloors, containersInForce, FLOOR_CONTAINERS_MAX, managerLookup } from './domain-floor.js';
import {
  appRegisterDraft, derivedProcessors, frameworkVerdicts, inEea, processorsView,
} from './derived.js';
import { UNCLASSIFIED } from '../compliance-record/register.js';
import { listAgreements } from './agreements.js';
import { processorAgreement } from './internal/processor-agreement.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { heldRows, personalMarkOf } from '../data-map-record/map-read.js';
import { scanApps } from './app-scan.js';
import { logger } from '../../utils/logger.js';
import type { ComplianceBreach, ComplianceDpia, ComplianceRegister, ComplianceRequest } from '../compliance-record/docs-schemas.js';
import { appLiaReading, nodeLiaReading, restsOnLegitimateInterests, trialState } from './lia-need.js';
import type { ComplianceTrial } from '../compliance-record/lia-schemas.js';
import { liasForRead } from './lia-write.js';
import { appDataMapId } from '../app-record/app-ref.js';
import {
  anonymisationGaps, processorTransferGaps, transferAssessmentGaps, type AssessmentGapKind,
} from './assessment-gaps.js';

export type ScopeGapKind =
  | 'register-without-legal-basis' | 'register-without-special-basis' | 'register-without-retention'
  | 'register-review-overdue' | 'register-unknown-domain' | 'register-domain-without-container'
  | 'domain-label-below-floor' | 'register-container-unconfirmed' | 'dpia-missing' | 'dpia-incomplete' | 'dpia-overdue' | 'dpia-needs-prior-consultation'
  | 'request-overdue' | 'breach-risk-unassessed' | 'breach-notification-overdue' | 'breach-subjects-not-notified'
  | 'breach-hipaa-overdue' | 'framework-unanswered'
  | 'app-personal-data-without-register' | 'app-personal-data-unstated' | 'app-register-without-privacy-notice'
  | 'app-personal-data-domain-unstated' | 'app-data-map-unreadable' | 'app-data-map-not-read' | 'retention-conflict'
  | 'processor-without-dpa' | 'processor-country-unknown' | 'transfer-without-basis' | 'processor-without-baa'
  | 'processor-not-itar-eligible' | 'classification-pack-not-accredited'
  // The balancing test of a register that rests on legitimate interests, and an app's trial (lia-need.ts).
  | 'lia-missing' | 'lia-incomplete' | 'lia-reopened' | 'lia-review-overdue' | 'lia-not-suitable' | 'lia-register-changed'
  | 'legitimate-interests-special-category' | 'app-trial-expired'
  // A transfer's impact assessment and an anonymised register's assessment (assessment-gaps.ts).
  | AssessmentGapKind;

export interface ScopeGap {
  kind: ScopeGapKind;
  detail: string;
  evidence?: Record<string, unknown>;
}

export const DEFAULT_REVIEW_MONTHS = 12;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SPECIAL = new Set(['health', 'special-category', 'biometric-genetic']);

type Deps = { storage: Storage; config: AimeatConfig };

/** How a scope names itself in a gap's evidence. */
function scopeName(scope: ComplianceScope): Record<string, string> {
  if (scope.kind === 'node') return { scope: 'node' };
  if (scope.kind === 'organism') return { scope: 'organism', organism_id: scope.organismId };
  return { scope: 'app', owner: scope.ownerName, app: scope.app };
}

const monthsAgo = (iso: string | undefined, now: number): number | null =>
  iso ? (now - Date.parse(iso)) / (30 * DAY) : null;

function registerGaps(scope: ComplianceScope, regs: ComplianceRegister[], dpias: ComplianceDpia[], now: number): ScopeGap[] {
  const out: ScopeGap[] = [];
  const at = scopeName(scope);
  for (const r of regs) {
    const ev = { ...at, register: r.id, title: r.title };
    const personal = r.type === 'personal' || r.type === 'pseudonymised';
    if (personal && !r.legalBasis?.length && !r.legalBasisText) {
      out.push({ kind: 'register-without-legal-basis', detail: `The register "${r.title}" holds personal data and names no legal basis (GDPR art. 6).`, evidence: ev });
    }
    if (personal && r.domains?.some(d => SPECIAL.has(d)) && !r.specialBasis) {
      out.push({ kind: 'register-without-special-basis', detail: `The register "${r.title}" holds special category data and names no ground under GDPR art. 9(2).`, evidence: ev });
    }
    if (personal && (r.retentionMonths === null || r.retentionMonths === undefined) && !r.retentionText) {
      out.push({ kind: 'register-without-retention', detail: `The register "${r.title}" does not say how long its data is kept, so nothing tells when it should go.`, evidence: ev });
    }
    const every = r.reviewEveryMonths ?? DEFAULT_REVIEW_MONTHS;
    const age = monthsAgo(r.reviewedAt, now);
    if (age === null || age > every) {
      out.push({ kind: 'register-review-overdue', detail: age === null ? `Nobody has marked the register "${r.title}" reviewed.` : `The register "${r.title}" was last reviewed ${Math.floor(age)} months ago; it is reviewed every ${every}.`, evidence: { ...ev, reviewedAt: r.reviewedAt ?? null } });
    }
    for (const d of r.domains ?? []) {
      if (!complianceDomainById(d)) out.push({ kind: 'register-unknown-domain', detail: `The register "${r.title}" names a data domain "${d}" this node does not know.`, evidence: { ...ev, domain: d } });
    }
    if (r.domains?.length && !r.containers?.length && scope.kind !== 'app') {
      out.push({ kind: 'register-domain-without-container', detail: `The register "${r.title}" has a regulated data domain and names no workspace, organism or app, so no classification follows it.`, evidence: ev });
    }
    const needsDpia = (r.domains ?? []).some(d => complianceDomainById(d)?.dpiaRequired);
    if (needsDpia && !dpias.some(x => x.registerId === r.id)) {
      out.push({ kind: 'dpia-missing', detail: `The register "${r.title}" holds data that needs an impact assessment (GDPR art. 35), and none is written.`, evidence: { ...ev, domains: r.domains } });
    }
  }
  for (const d of dpias) {
    // An entry with no register holds only the fundamental rights section of an AI use (report.ts friaGaps).
    if (!d.registerId) continue;
    const ev = { ...at, dpia: d.id, register: d.registerId };
    if (!d.completedAt) out.push({ kind: 'dpia-incomplete', detail: `The impact assessment "${d.id}" is not marked complete.`, evidence: ev });
    const age = monthsAgo(d.reviewedAt ?? d.completedAt, now);
    if (age !== null && age > DEFAULT_REVIEW_MONTHS) out.push({ kind: 'dpia-overdue', detail: `The impact assessment "${d.id}" was last reviewed ${Math.floor(age)} months ago.`, evidence: ev });
    if (d.residualRisk === 'high' && !d.priorConsultation) {
      out.push({ kind: 'dpia-needs-prior-consultation', detail: `The impact assessment "${d.id}" leaves a high risk, which goes to the supervisory authority before the processing starts (GDPR art. 36).`, evidence: ev });
    }
  }
  return out;
}

function requestGaps(scope: ComplianceScope, items: ComplianceRequest[], now: number): ScopeGap[] {
  return items
    .filter(r => r.status === 'open' && Date.parse(requestDueAt(r)) < now)
    .map(r => ({
      kind: 'request-overdue' as const,
      detail: `${/^[aeiou]/.test(r.kind) ? 'An' : 'A'} ${r.kind} request from ${r.subject}, received ${r.receivedAt.slice(0, 10)}, is past its deadline (GDPR art. 12(3)).`,
      evidence: { ...scopeName(scope), request: r.id, subject: r.subject, dueAt: requestDueAt(r) },
    }));
}

function breachGaps(scope: ComplianceScope, items: ComplianceBreach[], now: number): ScopeGap[] {
  const out: ScopeGap[] = [];
  for (const b of items) {
    const ev = { ...scopeName(scope), breach: b.id, title: b.title, discoveredAt: b.discoveredAt };
    const since = now - Date.parse(b.discoveredAt);
    const regimes = b.regimes?.length ? b.regimes : ['gdpr'];
    if (!b.riskToPeople) {
      out.push({ kind: 'breach-risk-unassessed', detail: `Nobody has said whether the breach "${b.title}" puts people at risk, which decides whether it is reported.`, evidence: ev });
      continue;
    }
    if (regimes.includes('gdpr') && b.riskToPeople !== 'none' && !b.authorityNotifiedAt && !b.notNotifiedReason && since > 72 * HOUR) {
      out.push({ kind: 'breach-notification-overdue', detail: `The breach "${b.title}" was found ${Math.floor(since / HOUR)} hours ago and is not reported to the supervisory authority, which is due within 72 hours (GDPR art. 33).`, evidence: ev });
    }
    if (regimes.includes('gdpr') && b.riskToPeople === 'high-risk' && !b.subjectsNotifiedAt && !b.notNotifiedReason) {
      out.push({ kind: 'breach-subjects-not-notified', detail: `The breach "${b.title}" puts people at high risk and they are not told (GDPR art. 34).`, evidence: ev });
    }
    if (regimes.includes('hipaa') && b.riskToPeople !== 'none' && !b.subjectsNotifiedAt && since > 60 * DAY) {
      out.push({ kind: 'breach-hipaa-overdue', detail: `The breach "${b.title}" is older than 60 days and the people it affects are not told (HIPAA 45 CFR 164.404).`, evidence: ev });
    }
  }
  return out;
}

/**
 * Each container in another organism whose confirmation no longer fits (domain-floor.ts containersInForce):
 * what was confirmed holds, and a person who manages that organism says whether it still should.
 */
async function unconfirmedContainerGaps({ storage, config }: Deps, scope: ComplianceScope, regs: ComplianceRegister[]): Promise<ScopeGap[]> {
  const out: ScopeGap[] = [];
  const manages = managerLookup(storage);
  for (const reg of regs) {
    for (const { named, unconfirmed: u } of await containersInForce(scope, reg, config.nodeId, manages)) {
      if (!u) continue;
      const place = `the ${named.kind} ${named.ws ? `${named.ws} of the organism ` : ''}${named.organism_id}`;
      out.push({
        kind: 'register-container-unconfirmed',
        detail: `The register "${reg.title}" covers ${place}. ${u.confirmedBy} confirmed it on ${u.confirmedAt.slice(0, 10)} for the data ${u.confirmedDomains.join(', ')}. `
          + `Since then the register changed, or that person no longer manages the organism, so what was confirmed then still holds there. A person who manages the organism ${named.organism_id} and may write this register saves it to confirm what it says now, or you take the ${named.kind} out of the register.`,
        evidence: { ...scopeName(scope), register: reg.id, title: reg.title, container: named, ...u },
      });
    }
  }
  return out;
}

/** The gaps of one scope's own documents, its domains' labels, and for an app its data map. */
export async function scopeGaps(
  deps: Deps, scope: ComplianceScope,
  opts: {
    now?: number;
    /** Filled with each register whose container has classification off, for the report's own limit. */
    classificationOff?: Set<string>;
  } = {},
): Promise<ScopeGap[]> {
  const { storage, config } = deps;
  const now = opts.now ?? Date.now();
  const [regs, dpias, reqs, breaches, tias, anonymisations, processors] = await Promise.all([
    readDoc(storage, config.nodeId, 'registers', scope), readDoc(storage, config.nodeId, 'dpias', scope),
    readDoc(storage, config.nodeId, 'requests', scope), readDoc(storage, config.nodeId, 'breaches', scope),
    readDoc(storage, config.nodeId, 'tias', scope), readDoc(storage, config.nodeId, 'anonymisations', scope),
    // Processors are the node's only: their names name a processor's TIA in its gaps.
    scope.kind === 'node' ? readDoc(storage, config.nodeId, 'processors', scope) : null,
  ]);
  const processorNames = new Map(processors
    ? processorsView(derivedProcessors(config), processors.items).map(p => [p.id, p.name] as const) : []);
  const out: ScopeGap[] = [
    ...registerGaps(scope, regs.items, dpias.items, now),
    ...transferAssessmentGaps(scopeName(scope), regs.items, tias.items, now, processorNames),
    ...anonymisationGaps(scopeName(scope), regs.items, anonymisations.items, now),
    ...requestGaps(scope, reqs.items, now),
    ...breachGaps(scope, breaches.items, now),
  ];
  for (const f of await applyDomainFloors(deps, scope, regs.items, { dryRun: true })) {
    if (f.outcome === 'held') continue;
    // Off is a setting somebody chose, with nothing to do about each container: said once, not counted.
    if (f.outcome === 'off') { opts.classificationOff?.add(`${JSON.stringify(scopeName(scope))} ${f.register}`); continue; }
    const why = f.outcome === 'no-label' ? 'the policy has none of the labels its domains ask for'
        : f.outcome === 'suggested' ? `a person set it lower and a raise to ${f.floor} waits for them`
          : f.outcome === 'failed' ? 'its label could not be read'
            : f.outcome === 'not-in-scope' ? 'it is an organism or workspace this register\'s keeper does not manage, so the domain does not raise its label'
              : `it is below ${f.floor}`;
    out.push({
      kind: 'domain-label-below-floor',
      detail: f.outcome === 'not-checked'
        ? `These registers name more than ${FLOOR_CONTAINERS_MAX} different containers. The labels of ${f.count} containers were not checked. Name an organism in a register instead of each of its workspaces.`
        : `A container of the register "${f.register}": ${why}.`,
      evidence: { ...scopeName(scope), ...f },
    });
  }
  out.push(...await unconfirmedContainerGaps(deps, scope, regs.items));
  if (scope.kind !== 'app') {
    const fw = await readDoc(storage, config.nodeId, 'frameworks', scope);
    for (const v of frameworkVerdicts(fw, scope.kind)) {
      if (v.verdict.class !== UNCLASSIFIED) continue;
      const n = v.verdict.unanswered.length;
      out.push({ kind: 'framework-unanswered', detail: `${v.name.en}: ${n === 1 ? 'one question is' : `${n} questions are`} unanswered, so nothing says whether it applies.`, evidence: { ...scopeName(scope), framework: v.id, unanswered: v.verdict.unanswered } });
    }
  }
  if (scope.kind === 'app') out.push(...await appGaps(deps, scope, regs.items, now));
  if (scope.kind === 'node') out.push(...await nodeBalancingTestGaps(deps, regs.items, now));
  return out;
}

/**
 * The balancing tests of the node's own registers (lia-need.ts nodeLiaNeedOf): each personal register
 * of the node that names legitimate interests needs one, and the operator approves it. Only where the
 * operator requires the test, as for apps.
 */
async function nodeBalancingTestGaps(deps: Deps, regs: ComplianceRegister[], now: number): Promise<ScopeGap[]> {
  if (deps.config.balancingTest !== 'required' || !regs.some(restsOnLegitimateInterests)) return [];
  const out: ScopeGap[] = [];
  const reading = await nodeLiaReading(deps, { regs });
  const lias = liasForRead(reading, now);
  for (const n of reading.needs) {
    const ev = { scope: 'node', register: n.register.id, title: n.register.title, domains: n.domains };
    if (n.need === 'not-allowed') {
      out.push({ kind: 'legitimate-interests-special-category', detail: `The node's register "${n.register.title}" names legitimate interests for special category data. That basis alone does not cover such data (GDPR art. 9): choose the ground in the register and write the impact assessment.`, evidence: ev });
      continue;
    }
    const lia = lias.find(l => l.registerId === n.register.id);
    if (!lia) {
      out.push({ kind: 'lia-missing', detail: `The node's register "${n.register.title}" rests on legitimate interests, and no balancing test is written for it (GDPR art. 6(1)(f)). A draft filled from the register is ready (part "lia_draft", scope "node").`, evidence: ev });
    } else if (lia.standing.state === 'draft') {
      out.push({ kind: 'lia-incomplete', detail: `The balancing test of the node's register "${n.register.title}" is a draft: the operator has not approved it.`, evidence: { ...ev, lia: lia.id } });
    } else if (lia.standing.state === 'reopened') {
      const c = lia.standing.changed ?? {};
      out.push({ kind: 'lia-reopened', detail: `The balancing test of the node's register "${n.register.title}" is open again: the register holds new regulated data (${(c.newDomains ?? []).join(', ')}). The operator reads it and approves it again.`, evidence: { ...ev, lia: lia.id, changed: c } });
    } else if (lia.outcome?.result === 'not-suitable') {
      out.push({ kind: 'lia-not-suitable', detail: `The balancing test of the node's register "${n.register.title}" concluded that legitimate interests do not fit, and the register still names them. Choose another legal basis or stop the processing.`, evidence: { ...ev, lia: lia.id } });
    } else if (lia.standing.state === 'review-due') {
      out.push({ kind: 'lia-review-overdue', detail: `The balancing test of the node's register "${n.register.title}" was due for review on ${lia.reviewAt!.slice(0, 10)}.`, evidence: { ...ev, lia: lia.id, reviewAt: lia.reviewAt } });
    }
    out.push(...registerChangedGap(lia, `the node's register "${n.register.title}"`, 'The operator', ev));
  }
  return out;
}

/** C1.6, C1.7, C4.4: an app's data map against its registers, and its privacy notice. */
async function appGaps(deps: Deps, scope: Extract<ComplianceScope, { kind: 'app' }>, regs: ComplianceRegister[], now: number): Promise<ScopeGap[]> {
  const out: ScopeGap[] = [];
  const at = scopeName(scope);
  const ownerGhii = `${scope.ownerName}@${deps.config.nodeId}`;
  const draft = await appRegisterDraft(deps.storage, ownerGhii, scope.app);
  const personalRegs = regs.filter(r => r.type === 'personal' || r.type === 'pseudonymised');
  if (draft.register && !personalRegs.length) {
    out.push({ kind: 'app-personal-data-without-register', detail: `The app ${scope.app} says in its data map that it keeps personal data (${draft.register.dataCategories?.length ?? 0} key families), and it has no register.`, evidence: { ...at, holds: draft.register.dataCategories ?? [] } });
  }
  if (!draft.hasMap) {
    out.push({ kind: 'app-personal-data-unstated', detail: `The app ${scope.app} has no data map, so nothing says whether it keeps personal data or where it goes.`, evidence: { ...at, families: [] } });
  } else if (draft.unstated.length) {
    out.push({ kind: 'app-personal-data-unstated', detail: `The app ${scope.app} does not say whether ${draft.unstated.length} of its key families that others can read hold personal data.`, evidence: { ...at, families: draft.unstated.slice(0, 20) } });
  }
  // Words the node cannot read in the location or readers column: nobody can say who sees the data.
  if (draft.reach.unreadable.length) {
    const rows = draft.reach.unreadable;
    out.push({
      kind: 'app-data-map-unreadable',
      detail: `The data map of ${scope.app} says where ${rows.length === 1 ? 'one key family is' : `${rows.length} key families are`} kept or who reads ${rows.length === 1 ? 'it' : 'them'} in words this node does not know, so nobody can tell who sees that data.`,
      evidence: { ...at, families: rows.map(r => r.what).slice(0, 20), words: rows.slice(0, 20) },
    });
  }
  // Data only its user sees asks for no register and no notice of the app (compliance-app-reach.ts),
  // unless it is regulated data, which appRegisterDraft drafts a register for whoever reads it.
  const ownOnly = (draft.reach.reach === 'none' || draft.reach.reach === 'self') && !draft.register;
  // A personal row with no stated domain: the label floor, the DPIA duty and the AI Act area cannot
  // follow data nobody placed. What the map's words point to rides along, so the fix is one look.
  if (draft.hasMap && draft.register) {
    const map = await readAppDataMap(deps.storage, ownerGhii, appDataMapId(scope.app));
    // The rows the register holds: the ones others can read, and regulated ones only the user sees.
    const held = draft.register.dataCategories ?? [];
    const unstated = heldRows(map).filter(r => personalMarkOf(r) === 'yes' && r.domains === undefined
      && held.some(c => c.startsWith(`${r.what}: `)));
    if (unstated.length) {
      const proposed = appAiSignals(map).domains.filter(d => d.source === 'proposed').map(d => d.domain);
      out.push({
        kind: 'app-personal-data-domain-unstated',
        detail: `The app ${scope.app} keeps personal data in ${unstated.length === 1 ? 'one key family' : `${unstated.length} key families`} whose data map does not say which regulated domain it falls in`
          + (proposed.length ? `; its words point to ${proposed.join(', ')}.` : '.'),
        evidence: { ...at, families: unstated.map(r => r.what).slice(0, 20), proposed },
      });
    }
  }
  if ((personalRegs.length || draft.register) && !ownOnly) {
    const app = await deps.storage.getAppByOwnerName(scope.ownerName, scope.app);
    if (app && !app.manifest?.legal?.privacy) {
      out.push({ kind: 'app-register-without-privacy-notice', detail: `The app ${scope.app} keeps personal data and has no privacy notice of its own for the people who use it.`, evidence: at });
    }
  }
  if (draft.register?.retentionText && personalRegs.some(r => typeof r.retentionMonths === 'number')) {
    out.push({ kind: 'retention-conflict', detail: `The register of ${scope.app} keeps data for a limited time, and the app's data map keeps it until it is deleted. One of the two is wrong.`, evidence: at });
  }
  out.push(...await balancingTestGaps(deps, scope, regs, now));
  return out;
}

/**
 * The balancing test of each register that rests on legitimate interests, and the app's trial
 * (lia-need.ts). An app whose data only its user sees, or that is a running trial, gets none.
 */
async function balancingTestGaps(deps: Deps, scope: Extract<ComplianceScope, { kind: 'app' }>, regs: ComplianceRegister[], now: number): Promise<ScopeGap[]> {
  // A gap only where the operator requires the test (AIMEAT_COMPLIANCE_BALANCING_TEST); optional and off ask nothing.
  if (deps.config.balancingTest !== 'required') return [];
  const out: ScopeGap[] = [];
  const at = scopeName(scope);
  const expired = (trial: ComplianceTrial): void => {
    if (trialState(trial, now) !== 'expired') return;
    out.push({
      kind: 'app-trial-expired',
      detail: `The trial of the app ${scope.app} ended on ${trial.expiresAt!.slice(0, 10)}, and its owner has not said whether it goes into use or is closed.`,
      evidence: { ...at, expiresAt: trial.expiresAt, startedAt: trial.startedAt },
    });
  };
  // The node-wide report runs this for every app: one that names legitimate interests nowhere costs one read.
  if (!regs.some(restsOnLegitimateInterests)) {
    expired(await readDoc(deps.storage, deps.config.nodeId, 'trial', scope));
    return out;
  }
  const reading = await appLiaReading(deps, scope, { regs, now });
  expired(reading.trial);
  const lias = liasForRead(reading, now);
  for (const n of reading.needs) {
    const ev = { ...at, register: n.register.id, title: n.register.title, reach: n.reach, domains: n.domains };
    if (n.need === 'not-allowed') {
      out.push({ kind: 'legitimate-interests-special-category', detail: `The register "${n.register.title}" names legitimate interests for special category data. That basis alone does not cover such data (GDPR art. 9): choose the ground in the register and write the impact assessment.`, evidence: ev });
      continue;
    }
    if (n.need !== 'required') continue;
    const lia = lias.find(l => l.registerId === n.register.id);
    const employees = n.domains.includes('employment') ? ' The data is about employees, so check employment privacy law too (in Finland the necessity rule of Act 759/2004, section 3).' : '';
    if (!lia) {
      out.push({ kind: 'lia-missing', detail: `The register "${n.register.title}" rests on legitimate interests, and no balancing test is written for it (GDPR art. 6(1)(f)). A draft filled from the app is ready.${employees}`, evidence: ev });
    } else if (lia.standing.state === 'draft') {
      out.push({ kind: 'lia-incomplete', detail: `The balancing test of the register "${n.register.title}" is a draft: its owner has not approved it.${employees}`, evidence: { ...ev, lia: lia.id } });
    } else if (lia.standing.state === 'reopened') {
      const c = lia.standing.changed ?? {};
      const why = [
        c.reachTo ? `more people can see the data (${c.reachFrom} before, ${c.reachTo} now)` : '',
        c.newDomains?.length ? `the app holds new regulated data (${c.newDomains.join(', ')})` : '',
      ].filter(Boolean).join(' and ');
      out.push({ kind: 'lia-reopened', detail: `The balancing test of the register "${n.register.title}" is open again: ${why}. Its owner reads it and approves it again.`, evidence: { ...ev, lia: lia.id, changed: c } });
    } else if (lia.outcome?.result === 'not-suitable') {
      out.push({ kind: 'lia-not-suitable', detail: `The balancing test of the register "${n.register.title}" concluded that legitimate interests do not fit, and the register still names them. Choose another legal basis or stop the processing.`, evidence: { ...ev, lia: lia.id } });
    } else if (lia.standing.state === 'review-due') {
      out.push({ kind: 'lia-review-overdue', detail: `The balancing test of the register "${n.register.title}" was due for review on ${lia.reviewAt!.slice(0, 10)}.`, evidence: { ...ev, lia: lia.id, reviewAt: lia.reviewAt } });
    }
    out.push(...registerChangedGap(lia, `the register "${n.register.title}"`, 'Its owner', ev));
  }
  return out;
}

/** An approved test whose register says something else than it did at the approval (lia-need.ts registerDigest). */
function registerChangedGap(lia: ReturnType<typeof liasForRead>[number] | undefined, what: string, who: string, ev: Record<string, unknown>): ScopeGap[] {
  if (!lia?.standing.registerChanged) return [];
  return [{
    kind: 'lia-register-changed',
    detail: `The purpose, the data, the people, the recipients or the retention of ${what} changed after its balancing test was approved. The approval stands. ${who} reads the test and approves it again, or writes it again.`,
    evidence: { ...ev, lia: lia.id, approvedAt: lia.approvedAt },
  }];
}

/** The regulated data the registers of every scope name, together. */
const domainsOf = (docs: Array<{ doc: { items: ComplianceRegister[] } }>): Set<string> =>
  new Set(docs.flatMap(d => d.doc.items.flatMap(r => r.domains ?? [])));

/** Does the node's own HIPAA answer say the law applies here? Unanswered is not a yes. */
async function hipaaAppliesTo({ storage, config }: Deps): Promise<boolean> {
  const fw = frameworkVerdicts(await readDoc(storage, config.nodeId, 'frameworks', { kind: 'node' }), 'node');
  const hipaa = fw.find(f => f.id === 'hipaa')?.verdict.class;
  return !!hipaa && hipaa !== 'not-in-scope' && hipaa !== UNCLASSIFIED;
}

/**
 * C4.1, C4.2, C3.6: the processors, the transfers and the label packs. Node only. What decides the
 * processor gaps is read here, so every caller gets the same list; `domainsInUse` saves the read when
 * the caller holds it.
 */
export async function nodeOnlyGaps(deps: Deps, opts: { domainsInUse?: Set<string> } = {}): Promise<ScopeGap[]> {
  const { storage, config } = deps;
  const out: ScopeGap[] = [];
  const [stored, agreements, tias, hipaaApplies, domainsInUse] = await Promise.all([
    readDoc(storage, config.nodeId, 'processors', { kind: 'node' }),
    listAgreements(storage, config.nodeId),
    readDoc(storage, config.nodeId, 'tias', { kind: 'node' }),
    hipaaAppliesTo(deps),
    opts.domainsInUse ?? listDocs(storage, config.nodeId, 'registers').then(domainsOf),
  ]);
  const processors = processorsView(derivedProcessors(config), stored.items);
  out.push(...processorTransferGaps(processors, tias.items, country => inEea(country) === false));
  for (const p of processors) {
    const ev = { scope: 'node', processor: p.id, name: p.name };
    const dpa = processorAgreement(p, agreements);
    if (!dpa.covered) {
      const l = dpa.lapsed;
      out.push({
        kind: 'processor-without-dpa',
        detail: l
          ? `The data processing agreement with ${p.name} has ${l.how}${l.at ? ` (${l.at.slice(0, 10)})` : ''}, and no newer one is in force (GDPR art. 28).`
          : `No data processing agreement is recorded with ${p.name} (GDPR art. 28).`,
        evidence: { ...ev, ...(l ? { agreement: l.id, agreementState: l.how, ...(l.at ? { endedAt: l.at } : {}) } : {}) },
      });
    }
    const eea = inEea(p.country);
    if (eea === null) out.push({ kind: 'processor-country-unknown', detail: `Nobody has written where ${p.name} processes the data, so nothing says whether it leaves the EU.`, evidence: ev });
    else if (!eea && (!p.transferBasis || p.transferBasis === 'none')) {
      out.push({ kind: 'transfer-without-basis', detail: `${p.name} processes data in ${p.country}, outside the EU and the EEA, with no transfer basis recorded (GDPR chapter V).`, evidence: ev });
    }
    if (hipaaApplies && domainsInUse.has('health') && p.hipaaBaa !== true) {
      out.push({ kind: 'processor-without-baa', detail: `HIPAA applies and health data is kept here; no business associate agreement is recorded with ${p.name}.`, evidence: ev });
    }
    if (domainsInUse.has('export-controlled') && p.itarEligible !== true) {
      out.push({ kind: 'processor-not-itar-eligible', detail: `Export-controlled data is kept here, and ${p.name} is not recorded as allowed to handle it.`, evidence: ev });
    }
  }
  for (const pack of packStatus(await readNodePolicy(storage, config.nodeId))) {
    if (!pack.top) continue;
    out.push({ kind: 'classification-pack-not-accredited', detail: `${pack.name.en} is on up to ${pack.upTo}. This node is not an accredited system (Katakri, Traficom approval, EU or NATO accreditation) for its two highest classes.`, evidence: { scope: 'node', pack: pack.id, upTo: pack.upTo } });
  }
  return out;
}

/** Every scope's gaps for the operator's node-wide report: stored documents, every app, the node. */
export async function nodeWideScopeGaps(deps: Deps, opts: { now?: number; classificationOff?: Set<string> } = {}): Promise<ScopeGap[]> {
  const { storage, config } = deps;
  const scopes = new Map<string, ComplianceScope>([['node', { kind: 'node' }]]);
  let domainsInUse = new Set<string>();
  for (const kind of ['registers', 'requests', 'breaches', 'dpias', 'tias', 'anonymisations', 'frameworks'] as const) {
    const docs = await listDocs(storage, config.nodeId, kind);
    for (const { scope } of docs) {
      scopes.set(scope.kind === 'node' ? 'node' : scope.kind === 'organism' ? `org:${scope.organismId}` : `app:${scope.ownerName}/${scope.app}`, scope);
    }
    if (kind === 'registers') domainsInUse = domainsOf(docs as Array<{ doc: { items: ComplianceRegister[] } }>);
  }
  // Every app, parked, community and operator-hidden ones included: an app keeps personal data
  // whether or not the catalogue lists it, and the report is the operator's view of the whole node.
  for (const { app: a, owner } of await scanApps(storage, config)) {
    // A document stored before the filename was kept with it is listed by its slug (docs.ts listDocs):
    // the app's own scope reads it, so the slug is no place of its own. One no app has keeps the slug.
    if (appSlug(a.filename) !== a.filename) scopes.delete(`app:${owner}/${appSlug(a.filename)}`);
    scopes.set(`app:${owner}/${a.filename}`, { kind: 'app', ownerName: owner, app: a.filename });
  }
  const out: ScopeGap[] = [];
  for (const scope of scopes.values()) {
    try {
      out.push(...await scopeGaps(deps, scope, opts));
    } catch (err) {
      // One app's records stay that app's matter, and the report says that they were not read.
      if (scope.kind !== 'app') throw err;
      logger.warn('compliance: the gaps of one app could not be read', { app: `${scope.ownerName}/${scope.app}`, error: String(err) });
      out.push({ kind: 'app-data-map-not-read', detail: `The records of the app ${scope.ownerName}/${scope.app} could not be read, so nothing here says what it keeps or what is open.`, evidence: { ...scopeName(scope), families: [], unread: true } });
    }
  }
  out.push(...await nodeOnlyGaps(deps, { domainsInUse }));
  return out;
}
