/**
 * @file src/services/compliance-report/internal/processing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part of the operator's compliance report that plan doc-mvlftkh9zmc9 adds: the
 *   records of processing, the regulated data domains in use, the framework verdicts, the processors
 *   and transfers, the label packs, and what these leave open (compliance-scope-gaps.ts). The AI Act
 *   half stays in compliance-report.ts, which spreads this into the node-wide report.
 *
 *   THE LIMITS ARE PART OF THE MEASUREMENT, as the report's own not_covered list says. What this
 *   half cannot see is said in PROCESSING_LIMITS, one code and one sentence each, which the surfaces
 *   translate by code.
 * @structure ProcessingSummary · PROCESSING_LIMITS · buildProcessingSummary()
 * @usage const p = await buildProcessingSummary({ storage, config });   // { summary, gaps, limits }
 * @version-history
 *   v1.8.0 — 2026-12-24 — `domains` counts the domains the node knows and one `unknown` line for every
 *     other name (security review portion 52, F-3520ff1cad).
 *   v1.7.0 — 2026-12-23 — The limit classification-off, with how many registers it is about, in place
 *     of one gap for each of their containers.
 *   v1.6.0 — 2026-12-16 — registers.drafts.app_refs names each app with a draft (`owner/filename`), so
 *     the compliance page counts one app once (wish-compliance-register-edit-one-ai-use-case-at-a-time-drop-dele).
 *   v1.5.0 — 2026-12-12 — `functions`: the AI functions, their transfers outside the EEA and their
 *     findings (ai-functions/register-feed.ts; AI functions phase 4).
 *   v1.4.0 — 2026-12-10 — `tias`, `anonymisations` and `frias` (the DPIAs with a fundamental rights
 *     section); `dpias` counts only the entries that name a register.
 *   v1.3.1 — 2026-11-19 — The draft count has an `organism` column: an anti-money-laundering obliged
 *     organism's customer due diligence register is a draft (register-drafts.ts).
 *   v1.3.0 — 2026-11-13 — `lias` (the balancing tests written and approved) and `trials` (the apps
 *     marked as a trial, running or ended with no decision).
 *   v1.2.1 — 2026-11-05 — Moved unchanged from src/services/compliance-processing.ts to src/services/compliance-report/internal/processing.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.2.0 — 2026-10-29 — `apps` and `apps_by_reach`: every app in one line, with who can see its
 *     personal data and its AI use (compliance-apps-overview.ts), for the report's app table.
 *   v1.1.0 — 2026-10-26 — registers.drafts counts the registers the node can draft where none is
 *     stored, so a node that stored none shows what it holds rather than 0.
 *   v1.0.2 — 2026-12-03 — The not-accredited limit names the EU pack.
 *   v1.0.1 — 2026-10-25 — The limit app-scan-listed-only is gone: the scan reads every app now.
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1.5, C3.6, C4, C5, C6, C7).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { complianceDomainById } from '../../../data/compliance-domains.js';
import { readNodePolicy } from '../../classification/policy.js';
import { packStatus, type PackStatus } from '../../classification/packs.js';
import { listDocs, readDoc } from '../../compliance-record/docs.js';
import { derivedProcessors, frameworkVerdicts, processorsView, transfersOf } from '../../compliance/derived.js';
import { nodeWideScopeGaps, type ScopeGap } from '../../compliance/scope-gaps.js';
import { registerDrafts } from '../../compliance/register-drafts.js';
import type { ComplianceRegister } from '../../compliance-record/docs-schemas.js';
import { appsOverview, type ComplianceAppRow } from './apps-overview.js';
import type { AppReach } from '../../compliance/app-reach.js';
import { trialState } from '../../compliance/lia-need.js';
import { functionRegisterRows } from '../../ai-functions/register-feed.js';

export interface ProcessingSummary {
  registers: {
    total: number; personal: number; by_scope: { node: number; organism: number; app: number };
    /** Registers the node can draft where none is stored (compliance-register-drafts.ts): not stored, unreviewed. */
    drafts: { total: number; node: number; app: number; apps: number; app_refs: string[] };
  };
  /** How many registers name each regulated domain the node knows. `unknown` counts every other name together. */
  domains: Record<string, number>;
  requests: { open: number; total: number };
  breaches: { open: number; total: number };
  dpias: number;
  /** The DPIAs that carry a fundamental rights section (EU AI Act art. 27), and how many of them say it applies. */
  frias: { total: number; applies: number };
  /** The transfer impact assessments, and how many concluded the protection is not adequate. */
  tias: { total: number; notAdequate: number };
  /** The anonymisation assessments, and how many concluded the data is not anonymous. */
  anonymisations: { total: number; notAnonymous: number };
  /** The balancing tests (legitimate interests) of every app: how many are written, and how many of them a person approved. */
  lias: { total: number; approved: number };
  /** The apps marked as a trial that is running or has ended with no decision. */
  trials: { active: number; expired: number };
  frameworks: ReturnType<typeof frameworkVerdicts>;
  processors: ReturnType<typeof processorsView>;
  transfers: ReturnType<typeof transfersOf>;
  packs: PackStatus[];
  /** Every app in one line: who can see its personal data, and its AI use (compliance-apps-overview.ts). */
  apps: ComplianceAppRow[];
  /** How many apps in each reach. */
  apps_by_reach: Record<AppReach, number>;
  /**
   * The AI functions (ai-functions/register-feed.ts): how many, the ones whose runs sent data outside
   * the EEA (the transfers a TIA reads), and the ones with findings, each with its codes.
   */
  functions: {
    total: number;
    transfers: Array<{ id: string; ownerGhii: string; places: string[] }>;
    findings: Array<{ id: string; ownerGhii: string; codes: string[] }>;
  };
}

/** The one line for the registers that name a domain the node does not know. No domain has this id. */
export const UNKNOWN_DOMAIN = 'unknown';

/** The AI functions' line of the summary. */
async function functionsLine(storage: Storage): Promise<ProcessingSummary['functions']> {
  const rows = await functionRegisterRows(storage);
  return {
    total: rows.length,
    transfers: rows.filter(r => r.transfers.length).map(r => ({ id: r.id, ownerGhii: r.ownerGhii, places: r.transfers })),
    findings: rows.filter(r => r.findings.length).map(r => ({ id: r.id, ownerGhii: r.ownerGhii, codes: r.findings.map(f => f.code) })),
  };
}

export const PROCESSING_LIMITS = [
  {
    code: 'registers-are-statements',
    text: 'The records of processing, the impact, transfer and anonymisation assessments and the framework answers are what the operator, an organism\'s admins and app owners wrote. The node checks them against its own records (data maps, labels, deadlines) and cannot check them against the world.',
  },
  {
    code: 'external-ai-claim-unverified',
    text: 'An agent that reports a local model reads content whose label refuses an outside model. The node records that claim and cannot check it. A model reference named local: is trusted to be on this machine.',
  },
  {
    code: 'not-accredited',
    text: 'The TL, EU and NATO label packs mark, recognise and restrict classified content. They do not make this node an accredited system (Katakri, Traficom approval, EU or NATO accreditation).',
  },
  {
    code: 'federation-peers-not-processors',
    text: 'Federation peers are not in the processor list. A copy that leaves for another node is stopped by its label (may not leave the organism), not recorded as a transfer.',
  },
] as const;

/** Said once when classification is off where a register names a regulated data domain. */
const classificationOffLimit = (n: number): ProcessingLimit => ({
  code: 'classification-off',
  count: n,
  text: `Classification is off for the places of ${n} register${n === 1 ? '' : 's'} with a regulated data domain, so nothing raises the label of those places. That is a setting, and it is not counted as an open item.`,
});

/** One thing this half does not cover: a code the surfaces translate, the English sentence, and its number. */
export interface ProcessingLimit { code: string; text: string; count?: number }

/** The summary, the gaps and the limits of the processing half of the node-wide report. */
export async function buildProcessingSummary(deps: { storage: Storage; config: AimeatConfig }): Promise<{
  summary: ProcessingSummary; gaps: ScopeGap[]; limits: ProcessingLimit[];
}> {
  const { storage, config } = deps;
  const [regDocs, reqDocs, breachDocs, dpiaDocs, liaDocs, trialDocs, tiaDocs, anonDocs, storedProcessors, nodeFw, policy] = await Promise.all([
    listDocs(storage, config.nodeId, 'registers'), listDocs(storage, config.nodeId, 'requests'),
    listDocs(storage, config.nodeId, 'breaches'), listDocs(storage, config.nodeId, 'dpias'),
    listDocs(storage, config.nodeId, 'lias'), listDocs(storage, config.nodeId, 'trial'),
    listDocs(storage, config.nodeId, 'tias'), listDocs(storage, config.nodeId, 'anonymisations'),
    readDoc(storage, config.nodeId, 'processors', { kind: 'node' }),
    readDoc(storage, config.nodeId, 'frameworks', { kind: 'node' }),
    readNodePolicy(storage, config.nodeId),
  ]);
  const byScope = { node: 0, organism: 0, app: 0 };
  // The names are what the registers say, and a register is its owner's text: only the domains the node
  // knows get a line of their own (security review portion 52, F-3520ff1cad).
  const domains = new Map<string, number>();
  let total = 0;
  let personal = 0;
  for (const { scope, doc } of regDocs) {
    for (const r of doc.items as ComplianceRegister[]) {
      total++; byScope[scope.kind]++;
      if (r.type === 'personal' || r.type === 'pseudonymised') personal++;
      for (const d of new Set((r.domains ?? []).map(name => (complianceDomainById(name) ? name : UNKNOWN_DOMAIN)))) {
        domains.set(d, (domains.get(d) ?? 0) + 1);
      }
    }
  }
  const draftPlaces = await registerDrafts(deps, regDocs);
  // app_refs names each app with a draft (`owner/filename`), so a page that counts open items counts
  // an app once, whether its draft, its record gaps and its AI gaps name it or only one of them does.
  const drafts = { total: 0, node: 0, organism: 0, app: 0, apps: 0, app_refs: [] as string[] };
  for (const d of draftPlaces) {
    drafts.total += d.items.length;
    drafts[d.scope.kind] += d.items.length;
    if (d.scope.kind === 'app') { drafts.apps++; drafts.app_refs.push(`${d.scope.ownerName}/${d.scope.app}`); }
  }
  const requests = reqDocs.flatMap(d => d.doc.items);
  const breaches = breachDocs.flatMap(d => d.doc.items);
  const lias = liaDocs.flatMap(d => d.doc.items);
  const frias = dpiaDocs.flatMap(d => d.doc.items).filter(x => x.fria);
  const tias = tiaDocs.flatMap(d => d.doc.items);
  const anons = anonDocs.flatMap(d => d.doc.items);
  const at = Date.now();
  const trialStates = trialDocs.map(d => trialState(d.doc, at));
  const processors = processorsView(derivedProcessors(config), storedProcessors.items);
  const overview = await appsOverview(deps);
  const classificationOff = new Set<string>();
  const gaps = await nodeWideScopeGaps(deps, { classificationOff });
  return {
    summary: {
      registers: { total, personal, by_scope: byScope, drafts }, domains: Object.fromEntries(domains),
      requests: { open: requests.filter(r => r.status === 'open').length, total: requests.length },
      breaches: { open: breaches.filter(b => b.status === 'open').length, total: breaches.length },
      // A DPIA entry with no register holds only an AI use's fundamental rights section: not a DPIA.
      dpias: dpiaDocs.reduce((n, d) => n + d.doc.items.filter(x => x.registerId).length, 0),
      frias: { total: frias.length, applies: frias.filter(x => x.fria!.applies === 'yes').length },
      tias: { total: tias.length, notAdequate: tias.filter(x => x.conclusion === 'not-adequate').length },
      anonymisations: { total: anons.length, notAnonymous: anons.filter(x => x.conclusion === 'not-anonymous').length },
      lias: { total: lias.length, approved: lias.filter(l => l.status === 'approved').length },
      trials: { active: trialStates.filter(s => s === 'active').length, expired: trialStates.filter(s => s === 'expired').length },
      frameworks: frameworkVerdicts(nodeFw, 'node'),
      processors, transfers: transfersOf(processors), packs: packStatus(policy),
      apps: overview.apps, apps_by_reach: overview.by_reach,
      functions: await functionsLine(storage),
    },
    gaps,
    limits: [...PROCESSING_LIMITS, ...(classificationOff.size ? [classificationOffLimit(classificationOff.size)] : [])],
  };
}
