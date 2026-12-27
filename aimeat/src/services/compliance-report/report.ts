/**
 * @file src/services/compliance-report/report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node operator's compliance picture: the trail the node kept, the register the
 *   operator wrote, and — the part that is actually worth reading — the difference between them.
 *
 *   THE DIFFERENCE IS THE PRODUCT. Provenance, consent and AI usage were all already in the
 *   database, and each already had a surface. What nobody could get was the answer to "is there
 *   anything running here that we have not written down", because that question needs both halves at
 *   once. `gaps` is that answer, and everything else in this file exists to compute it.
 *
 *   IT REUSES THE TRANSPARENCY ROLL-UP RATHER THAN RE-DERIVING IT. `buildAiTransparencyReport` is
 *   called as-is, so the operator report, the per-owner view, the scheduled sweep and this all
 *   count the same population. Two compliance surfaces on one node disagreeing about a number is a
 *   contradiction discovered in front of a regulator, which is the worst place to find one.
 *
 *   `not_covered` IS NOT A DISCLAIMER, IT IS PART OF THE MEASUREMENT. A report that states a total
 *   without stating its population reads as coverage, and reading as coverage is precisely how a
 *   compliance artefact becomes a liability. Every limit below is derived — from the roll-up's own
 *   scope note, from config retention values, from the archive window — so none of them can drift
 *   away from what the node actually does. Acceptance criterion 5 is this list being non-empty and
 *   true, not its wording.
 *
 *   TWO RINGS. This is ring 1: node-wide, for the operator, on a node the reader operates. Ring 2 is
 *   the per-owner slice on a shared node, where the reader operates nothing and their report must
 *   say so — a different `not_covered` list, not the same one filtered. Every read below already
 *   takes an optional owner, so ring 2 is a scoping argument and a different limits list rather than
 *   a second implementation.
 * @structure
 *   - ComplianceReport — the shape all three surfaces serve
 *   - buildComplianceReport(storage, config, opts) — the roll-up
 *   - MONTH_RE / monthWindow(month) — the scheduled report's period
 * @usage
 *   const report = await buildComplianceReport(storage, config, { sinceDays: 30 });
 *   res.json(success(config.nodeId, report));
 * @version-history
 *   v1.12.0 — 2026-12-24 — Security review portion 52: a fundamental rights assessment counts only from a
 *     place that answers for the use (F-1a1b939882); an owner's report shows of an entry that names
 *     nobody its title, class, purpose and the reader's own apps and models (F-0c3dcad395); a past
 *     period is counted from its own first day, and `period-ended` says what runs on after its last
 *     (F-8bf679b1cf); an app whose data map cannot be read is a gap (F-69c6e23fb5); which app an entry
 *     names comes from app-scan.ts (coherence C6).
 *   v1.11.0 — 2026-12-23 — `open_items`: the one count of what waits for the operator, with the apps of
 *     other accounts counted apart (open-items.ts). A limit may carry `count`.
 *   v1.10.0 — 2026-12-05 — `ai_act`, section 14 of the page: the AI Act status of the whole node as
 *     obligation, evidence and gap (ai-act-status.ts), in the node-wide ring only.
 *   v1.10.0 — 2026-12-10 — Gap kinds fria-unanswered, fria-incomplete and fria-authority-not-notified: a
 *     use case of class high whose fundamental rights impact assessment (a DPIA's `fria` section) is
 *     unanswered, open, or not notified (EU AI Act art. 27, assessment-gaps.ts).
 *   v1.9.0 — 2026-11-26 — The node-wide report reads every app's data map, compliance documents and
 *     registration record ahead in batches (report-reads.ts): the single reads followed the number
 *     of apps, about ten an app.
 *   v1.8.0 — 2026-11-26 — The options and complianceUnlabelledDetail take the request's provenance
 *     population reader, so the report and its detail list read the facets and the share scan once.
 *   v1.7.0 — 2026-11-21 — `regulated_ai`, section 14: the mode per regulated data domain for an outside
 *     AI model, what the law row suggests, and the period's marks (feature audit item 1.3).
 *   v1.6.0 — 2026-11-19 — `aml`, section 13 (Regulation (EU) 2024/1624): the setting, the declarations,
 *     the findings and the obligations, in both rings (services/aml/report.ts).
 *   v1.5.1 — 2026-11-05 — Moved unchanged from src/services/compliance-report.ts to src/services/compliance-report/report.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.5.0 — 2026-11-01 — `data_intermediation`, section 12 (Data Governance Act 2022/868): the setting,
 *     the notification record, the findings and the Article 12 checklist, in both rings
 *     (services/data-intermediation/report.ts; plan doc-mvwxcas3dom3, D7).
 *   v1.4.0 — 2026-10-28 — Gap kind app-uses-ai-not-in-register: an app whose own statements say it
 *     uses AI and that no use case names, with the Annex III area its data map points to. The model
 *     gap had named only model ids on a node whose apps all call through their owners' accounts.
 *   v1.3.0 — 2026-10-23 — The node-wide report carries `processing` (records of processing, data
 *     domains, framework verdicts, processors, transfers, label packs) with its own `gaps`, and their
 *     limits in `not_covered` (compliance-processing.ts, plan doc-mvlftkh9zmc9).
 *   v1.2.0 — 2026-10-16 — The roll-up and the unlabelled detail take the node's configuration, so
 *     content an open workspace share serves to anyone counts as public; both rings state the rule
 *     (`shares-open-only`).
 *   v1.1.1 — 2026-10-08 — The transparency roll-up and the unlabelled detail take the node's label posture.
 *   v1.1.0 — 2026-10-03 — Gap kind font-licence-unknown: a face the operator added without a licence
 *     or a copyright holder (the font manager, services/themes/fonts.ts), in the node-wide report.
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { FontService } from '../themes/fonts.js';
import {
  buildAiTransparencyReport, listUnlabelledPublic, DEFAULT_TREND_DAYS,
  type AiTransparencyReport, type ProvenancePopulations,
} from '../transparency/transparency-report.js';
import {
  classifyUseCase, effectiveQuestionnaire, readUseCases, UNCLASSIFIED,
  type ComplianceQuestionnaire, type ComplianceRiskVerdict, type ComplianceUseCase,
} from '../compliance-record/register.js';
import { buildProcessingSummary, type ProcessingSummary } from './internal/processing.js';
import { appAiGaps, type AppUnreadGap } from './internal/app-ai-gaps.js';
import { appsNamed } from '../compliance/app-scan.js';
import { managerLookup } from '../compliance/domain-floor.js';
import { reportReads } from '../compliance/report-reads.js';
import type { ScopeGap } from '../compliance/scope-gaps.js';
import { buildDataIntermediationSection, type DataIntermediationSection } from '../data-intermediation/report.js';
import { buildAmlSection, type AmlSection } from '../aml/report.js';
import { buildRegulatedAiSection, type RegulatedAiSection } from './internal/regulated-ai-report.js';
import { buildNodeAiActStatus, type AiActStatus } from '../compliance/ai-act-status.js';
import { isAppScope, listDocs, type ComplianceScope } from '../compliance-record/docs.js';
import { friaGaps, type FriaGapKind, type FriaReader } from '../compliance/assessment-gaps.js';
import type { ComplianceDpia } from '../compliance-record/docs-schemas.js';
import { countOpenItems, type OpenItems } from './internal/open-items.js';
import { appOwnerName, htmlFilenameOf, splitAppRef } from '../app-record/app-ref.js';
import { localAccountName } from '../../utils/gaii.js';
import { listOperatorGhiis } from '../operators.js';

/** How far back the rollup's hot window reaches before rows move to the archive. */
const USAGE_HOT_WINDOW_DAYS = 90;

/** `YYYY-MM`, the scheduled report's period. */
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * One thing the report does not cover.
 *
 * BOTH A CODE AND A SENTENCE, because two different readers need different things. A person opens
 * this in their own language, so the surface renders `code` through the locale files. A machine —
 * the API, the CSV an auditor is handed, another node — gets `text`, which is the English statement
 * and is also the fallback when a surface has no string for a code it has not seen.
 *
 * The first version was English prose only, built here. It was derived and honest and it could not
 * be translated, which on a page whose whole argument is "read the limits before the numbers" made
 * the limits the one part a Finnish reader skipped.
 */
export interface ComplianceLimit {
  /** Stable identifier the surfaces translate. New codes are additive; never renamed in place. */
  code: string;
  /** The English statement. Served as-is to machines, and used when a surface lacks the code. */
  text: string;
  /** The number the sentence turns on, when it has one — a retention or archive window in days. */
  days?: number;
  /** How many things the sentence is about, when it says so. */
  count?: number;
}

export interface ComplianceGap {
  kind:
    | 'undocumented-ai-activity'
    | 'unclassified-usecase'
    | 'unlabelled-public-content'
    | 'app-declares-generation-with-gap'
    | 'app-uses-ai-not-in-register'
    // An owner's report only: the operator's has it among the records' gaps (`processing.gaps`).
    | 'app-data-map-not-read'
    | 'font-licence-unknown'
    // A high-risk use's fundamental rights impact assessment (EU AI Act art. 27, assessment-gaps.ts).
    | FriaGapKind;
  /** One sentence a person can act on, without needing the vocabulary of this file. */
  detail: string;
  /** What in the data says so — a model id, a filename, a count. Never a guess. */
  evidence?: Record<string, unknown>;
}

export interface ComplianceReport {
  scope: {
    node_id: string;
    /**
     * Who this report is about. `node-wide` is the operator's, `owner` is one account's own slice.
     *
     * They are not the same document narrowed. An owner reading their slice operates nothing and
     * can see nothing about anybody else, so `not_covered` says different things — and saying the
     * operator's sentences to them would be the report claiming a reach it does not have.
     */
    ring: 'node-wide' | 'owner';
    /** The account this is about, when it is about one. */
    owner_ghii?: string;
    period: { from: string; to: string };
    generated_at: string;
    questionnaire_version: string;
  };
  /** What this report does NOT cover. Read before the numbers. See the file header. */
  not_covered: ComplianceLimit[];
  derived: {
    ai_transparency: AiTransparencyReport;
    ai_usage: {
      calls: number;
      prompt_tokens: number;
      completion_tokens: number;
      cost_usd: number;
      /** Calls the ledger could not price. Kept visible so a low cost is not read as low use. */
      unpriced_calls: number;
      models: string[];
      owners: number;
    };
    consent: {
      active: number;
      revoked: number;
      expired: number;
      by_scope: Record<string, number>;
      /** Days the audit log is kept on this node. Older activity is gone by configuration. */
      audit_retention_days: number;
    };
  };
  register: {
    usecases: Array<ComplianceUseCase & { risk: ComplianceRiskVerdict }>;
    questionnaire: ComplianceQuestionnaire;
  };
  /**
   * The records of processing, domains, frameworks, processors and packs, with their own gaps.
   * Node-wide ring only. Their gaps stay here and not in `gaps`, which holds the AI-use gaps the
   * page's first section counts and shows row by row.
   */
  processing?: ProcessingSummary & { gaps: Array<ScopeGap | AppUnreadGap> };
  gaps: ComplianceGap[];
  /**
   * How many things wait for the operator, and which apps wait for their own makers (open-items.ts).
   * Node-wide ring only.
   */
  open_items?: OpenItems;
  /**
   * Section 12, data intermediation (Data Governance Act 2022/868): the setting, the provider's
   * notification record, the findings and the Article 12 checklist. Both rings; an owner's slice holds
   * only the owner's own (services/data-intermediation/report.ts).
   */
  data_intermediation: DataIntermediationSection;
  /**
   * Section 13, anti-money-laundering (Regulation (EU) 2024/1624): the setting, the obliged entities'
   * declarations, the findings and the obligations. Both rings (services/aml/report.ts).
   */
  aml: AmlSection;
  /**
   * Section 14, regulated data domains and AI models outside this server: the mode per domain, what
   * the law row suggests, and the marks of the period. Both rings (regulated-ai-report.ts).
   */
  regulated_ai: RegulatedAiSection;
  /**
   * The AI Act status of the whole node: obligation, evidence and gap per row, counts only
   * (ai-act-status.ts). Node-wide ring only; a company's own status is GET /v1/companies/:id/ai-act.
   */
  ai_act?: AiActStatus;
}

export interface ComplianceReportOptions {
  /** Window in days. Ignored when `month` is given. */
  sinceDays?: number;
  /** `YYYY-MM` — the whole calendar month, which is what the scheduled report asks for. */
  month?: string;
  /**
   * Narrow every half to one account — the owner's own slice.
   *
   * The caller passes the identity it RESOLVED, never one a request supplied. The route reads it
   * from resolveIdentity() for exactly the reason every other identity-keyed read on this node does.
   */
  ownerGhii?: string;
  /**
   * The request's provenance population reader (services/transparency/transparency-report.ts). The route
   * passes the one it also gives complianceUnlabelledDetail, so the report and the detail list read
   * the facets and the share scan once when their windows are the same.
   */
  populations?: ProvenancePopulations;
}

/** Inclusive `from` / exclusive-feeling `to` for a calendar month, both ISO. */
export function monthWindow(month: string): { from: string; to: string; days: number } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) - 1);
  const days = Math.ceil((to.getTime() - from.getTime()) / 86_400_000);
  return { from: from.toISOString(), to: to.toISOString(), days };
}

/**
 * The limits, derived rather than typed out.
 *
 * `transparencyNote` is lifted from the roll-up's own scope note instead of restated, so the two can
 * never come to say different things about the same absence.
 */
/**
 * The limits an OWNER reads about their own slice.
 *
 * A different list, not the operator's filtered. The three sentences that change are the ones that
 * would be false if said to an account: they operate nothing, so they cannot switch provenance on or
 * change a retention window, and the register they are compared against is the operator's rather
 * than their own. Handing them the operator's wording would be the report claiming a reach the
 * reader does not have, which is the same defect as a total that reads as coverage — one level up.
 */
/**
 * Which workspace shares count as public, in both rings: the rule every surface decides a shared
 * page's AI label with (services/workspace/share.ts shareIsOpen), stated where the counts are read.
 */
const SHARES_OPEN_ONLY: ComplianceLimit = {
  code: 'shares-open-only',
  text: 'A workspace page shared on an open link counts as public here. One shared behind a password '
    + 'or only with signed-in accounts does not: its readers are not the general public, so no AI '
    + 'label is owed and it is not counted as public.',
};

/**
 * Said in both rings of a period that ended before the report was made. The counts of content and of
 * permissions have a start and no end, and the registers are the present ones, so a report filed under
 * a past month must say that they are not of that month alone.
 */
const PERIOD_ENDED: ComplianceLimit = {
  code: 'period-ended',
  text: 'The period ended before this report was made. The AI usage is of the period. The counts of '
    + 'content and of permissions run from its first day to the day the report was made, and the '
    + 'registers and the gaps are as they were on that day.',
};

function notCoveredForOwner(config: AimeatConfig, transparencyNote: string): ComplianceLimit[] {
  return [
    { code: 'no-record', text: transparencyNote },
    SHARES_OPEN_ONLY,
    {
      code: 'owner-this-node-only',
      text: 'Only what you did here. Anything you published elsewhere — on another installation, on '
        + 'your own personal one, or off this system entirely — is outside every number here.',
    },
    {
      code: 'owner-your-slice',
      text: 'Only yours. Nothing on this page describes anybody else\'s activity, and nobody else '
        + 'sees yours here.',
    },
    {
      code: 'owner-register-is-the-operators',
      text: 'The list of what AI is used for is kept by whoever runs this installation, not by you. '
        + 'What you see below are the entries that name your account, and the entries that name no '
        + 'account, of which you see the title, the class and the purpose. If something of yours is '
        + 'missing from it, that is a conversation with them rather than something you can fix here.',
    },
    {
      code: 'not-a-legal-determination',
      text: 'A risk class is somebody\'s answers run through a question set. It is an aid for finding '
        + 'what needs a closer look, not a legal determination.',
    },
    {
      code: 'no-watermark',
      text: 'Text is not watermarked here. The tokens are not sampled, and that layer belongs to '
        + 'whoever runs the model.',
    },
    {
      code: 'consent-retention',
      days: config.consentAuditRetentionDays,
      text: `Records of who read what are deleted after ${config.consentAuditRetentionDays} days `
        + 'here, so anything older cannot appear. The permissions themselves are not deleted.',
    },
    {
      code: 'usage-window',
      days: USAGE_HOT_WINDOW_DAYS,
      text: `Your AI use is counted from a window of about ${USAGE_HOT_WINDOW_DAYS} days. Anything `
        + 'older has been archived, and a zero would mean archived rather than idle.',
    },
    ...(config.aiProvenance ? [] : [{
      code: 'owner-provenance-off',
      text: 'Recording is switched off on this installation, which is not something you set. Nothing '
        + 'was recorded, so every count above is zero for that reason and not because you did '
        + 'nothing.',
    }]),
  ];
}

function notCovered(config: AimeatConfig, transparencyNote: string): ComplianceLimit[] {
  return [
    // The absent-record rule is lifted from the roll-up's own scope note rather than restated, so
    // the two can never come to say different things about the same absence.
    { code: 'no-record', text: transparencyNote },
    SHARES_OPEN_ONLY,
    {
      code: 'this-node-only',
      text: 'Only this node. Content published on a federation peer, on someone\'s personal node, or '
        + 'anywhere off this node is outside every number here.',
    },
    {
      code: 'register-unverified',
      text: 'The use-case register is what the operator wrote down. Nothing in this report checks it '
        + 'against what is actually running — that comparison is the gap list, and it can only see '
        + 'what the node itself records.',
    },
    {
      code: 'not-a-legal-determination',
      text: 'A risk class is the operator\'s own answers run through the operator\'s own question '
        + 'set. It is an engineering aid for finding what needs a closer look, not a legal '
        + 'determination.',
    },
    {
      code: 'no-watermark',
      text: 'This node does not watermark text. It does not sample the tokens, and that layer '
        + 'belongs to whoever runs the model.',
    },
    {
      code: 'consent-retention',
      days: config.consentAuditRetentionDays,
      text: `Consent audit entries are deleted after ${config.consentAuditRetentionDays} days on `
        + 'this node, so access older than that cannot appear here. The grant counts themselves are '
        + 'not pruned.',
    },
    {
      code: 'usage-window',
      days: USAGE_HOT_WINDOW_DAYS,
      text: `AI usage is counted from the rolled-up window of about ${USAGE_HOT_WINDOW_DAYS} days. A `
        + 'period older than that has been archived, and a zero here would mean archived rather than '
        + 'idle.',
    },
    config.aiProvenance
      ? {
        code: 'provenance-on',
        text: 'Provenance recording is on, so content produced through this node during the period '
          + 'has a record. Content produced before it was switched on does not.',
      }
      : {
        code: 'provenance-off',
        text: 'Provenance recording is OFF on this node (AIMEAT_AI_PROVENANCE). Nothing was '
          + 'recorded, so every count above is zero for that reason and not because nothing happened.',
      },
  ];
}

/**
 * AI usage, folded out of the daily aggregate rows.
 *
 * TWO DIFFERENT STORAGE METHODS, not one with a filter. `queryUsageDaily` is owner-scoped in its own
 * signature — the owner is required, not optional — while `queryUsageDailyAllOwners` documents
 * itself as applying no caller restriction. Choosing between them here rather than passing an
 * optional owner into one call means an owner slice cannot become node-wide by an argument going
 * missing, which is the shape of the mistake this whole feature is built to notice in other people.
 */
async function aiUsage(
  storage: Storage, from: string, to: string, ownerGhii?: string,
): Promise<ComplianceReport['derived']['ai_usage']> {
  const window = { from: from.slice(0, 10), to: to.slice(0, 10) };
  const rows = ownerGhii
    ? await storage.queryUsageDaily({ ownerGhii, ...window })
    : await storage.queryUsageDailyAllOwners(window);
  const models = new Set<string>();
  const owners = new Set<string>();
  const out = {
    calls: 0, prompt_tokens: 0, completion_tokens: 0, cost_usd: 0, unpriced_calls: 0,
    models: [] as string[], owners: 0,
  };
  for (const r of rows) {
    out.calls += r.calls;
    out.prompt_tokens += r.promptTokens;
    out.completion_tokens += r.completionTokens;
    out.cost_usd += r.costUsd;
    out.unpriced_calls += r.unpricedCalls;
    if (r.model) models.add(r.model);
    if (r.ownerGhii) owners.add(r.ownerGhii);
  }
  out.models = [...models].sort();
  out.owners = owners.size;
  // Float addition over many rows drifts in the last places; two decimals is what a report shows and
  // what the ledger is the authority for anyway.
  out.cost_usd = Math.round(out.cost_usd * 100) / 100;
  return out;
}

/** Consent, folded out of the facets. Node-wide unless an owner is given. */
async function consentTotals(
  storage: Storage, config: AimeatConfig, since: string, ownerGhii?: string,
): Promise<ComplianceReport['derived']['consent']> {
  const facets = await storage.consentFacets({ since, ownerGhii });
  const out = { active: 0, revoked: 0, expired: 0 };
  const byScope = new Map<string, number>();
  for (const f of facets) {
    if (f.status === 'active') out.active += f.count;
    else if (f.status === 'revoked') out.revoked += f.count;
    else if (f.status === 'expired') out.expired += f.count;
    byScope.set(f.scope, (byScope.get(f.scope) ?? 0) + f.count);
  }
  return { ...out, by_scope: Object.fromEntries(byScope), audit_retention_days: config.consentAuditRetentionDays };
}

/**
 * The two-way difference.
 *
 * Forward: something in the trail that no register entry mentions. Backward: a register entry whose
 * answers are incomplete. Both matter, and only the pair answers "have we written down what we run".
 *
 * Matching is by exact model id and by the app an entry names (app-scan.ts appsNamed), deliberately. A fuzzy match would let a
 * near-miss silently satisfy a register entry, and a gap list that under-reports is worse than one
 * that asks about something already covered — the first hides work, the second costs a glance.
 */
function findGaps(
  usecases: Array<ComplianceUseCase & { risk: ComplianceRiskVerdict }>,
  usage: ComplianceReport['derived']['ai_usage'],
  transparency: AiTransparencyReport,
): ComplianceGap[] {
  const gaps: ComplianceGap[] = [];

  const registeredModels = new Set(usecases.flatMap(u => u.models ?? []));
  for (const model of usage.models) {
    if (registeredModels.has(model)) continue;
    gaps.push({
      kind: 'undocumented-ai-activity',
      detail: `The model "${model}" was used on this node during the period, and no use case in the register mentions it.`,
      evidence: { model },
    });
  }

  const declaring = transparency.apps_declaring_generation_with_gap;
  const registeredApps = new Set(appsNamed(usecases.flatMap(u => u.apps ?? []), declaring.map(a => `${a.owner}/${a.filename}`)).values());
  for (const app of declaring) {
    const ref = `${app.owner}/${app.filename}`;
    gaps.push({
      kind: 'app-declares-generation-with-gap',
      detail: `The app "${ref}" says it generates content, and the publish check recorded a disclosure gap (${app.gap}).`
        + (registeredApps.has(ref) ? '' : ' It is also not in the register.'),
      evidence: { app: ref, gap: app.gap, in_register: registeredApps.has(ref) },
    });
  }

  for (const uc of usecases) {
    if (uc.risk.class !== UNCLASSIFIED) continue;
    gaps.push({
      kind: 'unclassified-usecase',
      detail: `"${uc.title}" has ${uc.risk.unanswered.length} unanswered question(s), so it has no risk class.`,
      evidence: { usecase_id: uc.id, unanswered: uc.risk.unanswered, ...(uc.apps?.length ? { apps: uc.apps } : {}) },
    });
  }

  if (transparency.unlabelled > 0) {
    gaps.push({
      kind: 'unlabelled-public-content',
      detail: `${transparency.unlabelled} publicly readable item(s) were produced by a model, nobody recorded reviewing them, `
        + 'and no label was computed as required.',
      evidence: { count: transparency.unlabelled },
    });
  }

  return gaps;
}

/**
 * An entry that names no account, as another account reads it: the title, the class and the purpose,
 * with the reader's own apps and the models the reader used. The answers, the notes, who wrote them and
 * other people's apps are the operator's (security review portion 52, F-0c3dcad395).
 */
function forAnyAccount(
  uc: ComplianceUseCase & { risk: ComplianceRiskVerdict }, reader: string, used: string[],
): ComplianceUseCase & { risk: ComplianceRiskVerdict } {
  const apps = (uc.apps ?? []).filter(ref => appOwnerName(splitAppRef(ref).owner ?? '') === reader);
  const models = (uc.models ?? []).filter(m => used.includes(m));
  return {
    id: uc.id, title: uc.title, ...(uc.purpose ? { purpose: uc.purpose } : {}),
    ...(apps.length ? { apps } : {}), ...(models.length ? { models } : {}),
    risk: { ...uc.risk, reasons: [] },
  };
}

type PlacedDpia = { scope: ComplianceScope; at: Record<string, string>; item: ComplianceDpia };

/**
 * Whose fundamental rights assessment counts for a use, and which places the reader may see
 * (assessment-gaps.ts FriaReader). The id of a use can be written into any app's or organism's DPIA, so
 * the place decides: the node's own, an app the use names, or an app or organism of the use's account
 * or of a person who runs the node.
 */
async function friaPlaces(
  storage: Storage, stored: ComplianceUseCase[], dpias: PlacedDpia[], operators: ReadonlySet<string>, reader: string | undefined,
): Promise<FriaReader<PlacedDpia>> {
  const manages = managerLookup(storage);
  const holds = async (scope: ComplianceScope, account: string): Promise<boolean> => (scope.kind === 'app' ? scope.ownerName === account
    : scope.kind === 'organism' && await manages(scope.organismId, account));
  const uses = new Map(stored.map(uc => [uc.id, uc]));
  const answering = new Set<PlacedDpia>();
  const shown = new Set<PlacedDpia>();
  for (const d of dpias) {
    const uc = d.item.usecaseId ? uses.get(d.item.usecaseId) : undefined;
    if (!reader || await holds(d.scope, localAccountName(reader))) shown.add(d);
    if (!uc) continue;
    const { scope } = d;
    const named = scope.kind === 'app' && (uc.apps ?? []).some((ref) => {
      const { owner, name } = splitAppRef(ref);
      return !!owner && isAppScope(scope, appOwnerName(owner), htmlFilenameOf(name));
    });
    const accounts = [...(uc.ownerGhii ? [localAccountName(uc.ownerGhii)] : []), ...operators];
    let counted = scope.kind === 'node' || named;
    for (const account of accounts) counted ||= await holds(scope, account);
    if (counted) answering.add(d);
  }
  return { counts: (_id, d) => answering.has(d), shows: d => shown.has(d) };
}

/**
 * Build the whole picture.
 *
 * `month` wins over `sinceDays` because the scheduled report asks for a calendar month and a
 * "last 30 days" answer filed as "August" is a quiet lie in an archive somebody will read later.
 */
export async function buildComplianceReport(
  storage: Storage, config: AimeatConfig, opts: ComplianceReportOptions = {},
): Promise<ComplianceReport> {
  const month = opts.month && MONTH_RE.test(opts.month) ? opts.month : null;
  const window = month
    ? monthWindow(month)
    : (() => {
      const days = Math.min(Math.max(opts.sinceDays ?? DEFAULT_TREND_DAYS, 1), 3650);
      const to = new Date();
      return { from: new Date(to.getTime() - days * 86_400_000).toISOString(), to: to.toISOString(), days };
    })();

  // The roll-up counts back from now, so a past period is asked for by the days since its first one.
  const now = Date.now();
  const ended = month !== null && Date.parse(window.to) < now;
  const countedDays = ended ? (now - Date.parse(window.from)) / 86_400_000 : window.days;

  const owner = opts.ownerGhii;
  const questionnaire = await effectiveQuestionnaire(storage, config.nodeId);
  const [transparency, usage, consent, rawUseCases, reads] = await Promise.all([
    buildAiTransparencyReport(storage, {
      sinceDays: countedDays, ownerGhii: owner, labelPolicy: config.aiLabelPublic, config, populations: opts.populations,
    }),
    aiUsage(storage, window.from, window.to, owner),
    consentTotals(storage, config, window.from, owner),
    readUseCases(storage, config.nodeId),
    // The node-wide report reads every app's records; they are read ahead in batches
    // (report-reads.ts). An owner's slice reads its own apps' data maps only, one at a time.
    owner ? storage : reportReads(storage, config, { docs: true, parties: true }),
  ]);

  // The register is one document the operator keeps, so an owner slice SELECTS from it rather than
  // reading a different one: the entries that name this account, plus the ones that name nobody,
  // because a use that belongs to the installation itself is still one this account runs under.
  const visible = owner ? rawUseCases.filter(uc => !uc.ownerGhii || uc.ownerGhii === owner) : rawUseCases;
  const usecases = visible.map(uc => ({ ...uc, risk: classifyUseCase(uc, questionnaire) }))
    .map(uc => (owner && !uc.ownerGhii ? forAnyAccount(uc, localAccountName(owner), usage.models) : uc));

  // A face the operator added without a licence or a copyright holder (the font manager). The node
  // serves it, so it is the installation's, and only the operator's report carries it.
  const fontGaps: ComplianceGap[] = owner ? [] : (await new FontService(config, storage, async () => []).records())
    .filter(f => f.licenceStatus === 'unknown')
    .map(f => ({
      kind: 'font-licence-unknown' as const,
      detail: `The face "${f.family}" was added to this node without ${!f.licence && !f.copyright ? 'a licence or a copyright holder' : !f.licence ? 'a licence' : 'a copyright holder'}, so nobody can say it was lawfully obtained.`,
      evidence: { family: f.family, added_by: f.addedBy, added_at: f.addedAt, licence: f.licence, copyright: f.copyright, source: f.source },
    }));

  // The records of processing and everything beside them (plan doc-mvlftkh9zmc9): the operator's only.
  const processing = owner ? null : await buildProcessingSummary({ storage: reads, config });

  // Apps that use AI and that no use case names, by their own statements (compliance-app-ai-gaps.ts).
  // Against the whole stored register, not the owner's slice of it: an entry the operator wrote
  // without an owner still covers the app.
  const found = await appAiGaps(reads, config, rawUseCases, owner);
  // An app that cannot be read is told once: with the records' gaps in the operator's report, where the
  // page draws that kind, and with the owner's own gaps in theirs.
  const unread = found.filter(g => g.kind === 'app-data-map-not-read');
  const appGaps: ComplianceGap[] = owner ? found : found.filter(g => g.kind !== 'app-data-map-not-read');

  // The records' own list (scope-gaps.ts) may already name the same app: one line per app.
  const appOf = (g: { evidence?: Record<string, unknown> }): string => `${String(g.evidence?.owner)}/${String(g.evidence?.app)}`;
  const named = new Set((processing?.gaps ?? []).filter(g => String(g.kind) === 'app-data-map-not-read').map(appOf));
  const recordGaps = [...(processing?.gaps ?? []), ...(owner ? [] : unread.filter(g => !named.has(appOf(g))))];

  // Section 12, data intermediation (plan doc-mvwxcas3dom3, D7): both rings, the owner's own in a slice.
  const dataIntermediation = await buildDataIntermediationSection({ storage, config }, owner ? { ownerGhii: owner } : {});
  // Section 13, anti-money-laundering (services/aml/): both rings, the owner's own in a slice.
  const aml = await buildAmlSection({ storage, config }, owner ? { ownerGhii: owner } : {});
  // Section 14, regulated data domains and outside AI models: both rings, the owner's own marks in a slice.
  const regulatedAi = await buildRegulatedAiSection({ storage, config }, { from: window.from, to: window.to, ...(owner ? { ownerGhii: owner } : {}) });

  // A high-risk use asks whether its fundamental rights impact assessment applies (EU AI Act art. 27).
  // The section sits in a DPIA of any scope, so every scope's DPIAs are read.
  const where = (s: ComplianceScope): Record<string, string> => (s.kind === 'node' ? { scope: 'node' }
    : s.kind === 'organism' ? { scope: 'organism', organism_id: s.organismId } : { scope: 'app', owner: s.ownerName, app: s.app });
  const dpias = usecases.some(uc => uc.risk.class === 'high')
    ? (await listDocs(reads, config.nodeId, 'dpias')).flatMap(d => d.doc.items.filter(item => item.fria).map(item => ({ scope: d.scope, at: where(d.scope), item })))
    : [];
  const operatorNames = new Set((await listOperatorGhiis(storage, config)).map(localAccountName));
  const places = dpias.length ? await friaPlaces(storage, rawUseCases, dpias, operatorNames, owner) : {};
  const gaps = [...findGaps(usecases, usage, transparency), ...friaGaps(usecases, dpias, places), ...appGaps, ...fontGaps];
  // What waits for the operator and what waits for the makers of other accounts' apps (open-items.ts).
  const operators = owner ? null : operatorNames;
  const openItems = operators && countOpenItems({
    aiGaps: gaps, recordGaps, drafts: processing?.summary.registers.drafts, aml: aml.totals.proposed,
  }, operators);
  // The AI Act status of the whole node, from the parts above and the onboarding records (ai-act-status.ts).
  const aiAct = owner ? null : await buildNodeAiActStatus({ storage, config }, { usecases, gaps, transparency, reads });

  return {
    scope: {
      node_id: config.nodeId,
      ring: owner ? 'owner' : 'node-wide',
      ...(owner ? { owner_ghii: owner } : {}),
      period: { from: window.from, to: window.to },
      generated_at: new Date().toISOString(),
      questionnaire_version: questionnaire.version,
    },
    not_covered: [
      ...(ended ? [PERIOD_ENDED] : []),
      ...(owner
        ? notCoveredForOwner(config, transparency.scope.note)
        : [...notCovered(config, transparency.scope.note), ...(processing?.limits ?? [])]),
    ],
    derived: { ai_transparency: transparency, ai_usage: usage, consent },
    register: { usecases, questionnaire },
    ...(processing ? { processing: { ...processing.summary, gaps: recordGaps } } : {}),
    gaps,
    ...(openItems ? { open_items: openItems } : {}),
    data_intermediation: dataIntermediation,
    aml,
    regulated_ai: regulatedAi,
    ...(aiAct ? { ai_act: aiAct } : {}),
  };
}

/** The unlabelled rows behind the count, for the surface that shows a list rather than a number. */
export async function complianceUnlabelledDetail(
  storage: Storage, sinceDays: number, limit = 50, labelPolicy?: AimeatConfig['aiLabelPublic'], config?: AimeatConfig,
  populations?: ProvenancePopulations,
): Promise<{ total: number; shown: number; items: unknown[] }> {
  const found = await listUnlabelledPublic(storage, { sinceDays, limit, labelPolicy, config, populations });
  // `total` beside a capped list, always: a truncated list without one reads as the whole story,
  // which is exactly how a compliance report comes to overstate its own coverage.
  return { total: found.total, shown: found.items.length, items: found.items };
}
