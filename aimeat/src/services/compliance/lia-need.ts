/**
 * @file src/services/compliance/lia-need.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When an app's register needs a balancing test (the legitimate interests assessment of
 *   GDPR art. 6(1)(f)), and where a written test stands. Read from what the app already states: its
 *   register's legal basis, its data map (who can see the data, which regulated data it holds) and
 *   its trial mark. Nothing is asked of an app that does not need one.
 *
 *   THE RULE (developer's specification, 2026-11-13). A personal register that names legitimate
 *   interests as its basis needs a test when someone other than the app's user can see the data
 *   (reach shared or exposed, app-reach.ts) or the app holds regulated data: the same line that
 *   decides whether the app gets a register of its own. Three exceptions, each a named reason:
 *     only-its-user   reach none or self and no regulated data: a demo or the person's own tool.
 *     trial           the owner marked the app a trial, it is shared (not exposed) and it holds no
 *                     regulated data. An expired trial stays a trial until the owner decides
 *                     (trial-expired): the app does not come into use without a person saying so.
 *     reach-unknown   the node cannot read who sees the data and no regulated data is stated; the
 *                     unreadable data map is its own gap (scope-gaps.ts).
 *   Special category data (health, biometric and genetic, other special categories) is not carried
 *   by legitimate interests alone: art. 9 asks for one of its own grounds. For such a register the
 *   answer is `not-allowed`, no test is drafted, and the person is pointed to another basis and to
 *   the impact assessment.
 *
 *   OPEN AGAIN IS READ, NEVER WRITTEN. An approved test keeps who could see the data and the
 *   regulated data at approval (`approvedOn`). When the data map later shows a wider reach or a new
 *   regulated domain, the test reads as `reopened` until a person approves it again. No code path
 *   that changes a data map has to remember the test. A change of the register's purpose, data, people,
 *   recipients or retention opens nothing: it is said beside the state (`registerChanged`) and in the gaps.
 *
 *   THE NODE'S OWN REGISTERS (nodeLiaNeedOf, nodeLiaReading). A register of the node is about the
 *   node's own people, so it needs a test whenever it is personal and names legitimate interests: no
 *   reach is read and no trial exempts it. Special category data gets the same `not-allowed`.
 *
 *   PURE except appLiaReading() and nodeLiaReading(), which read the scope's documents (and the app's map).
 * @structure TrialState · trialState() · LiaNeed · liaNeedOf() · LiaStanding · registerDigest() · liaStanding() · AppLiaReading · appLiaReading() ·
 *   nodeLiaNeedOf() · NodeLiaReading · nodeLiaReading() · LiaReading · isNodeReading() · SPECIAL_CATEGORY_DOMAINS
 * @usage const r = await appLiaReading(deps, scope); for (const n of r.needs) if (n.need === 'required') ...
 * @version-history
 *   v1.2.0 — 2026-12-24 — registerDigest(): an approved test whose register changed since says so
 *     (`registerChanged`) and stays approved (security review portion 52, F-df6df630bc).
 *   v1.1.0 — 2026-12-17 — The node's own registers: nodeLiaNeedOf(), nodeLiaReading(); a need and an
 *     approval of a node test carry no reach, and liaStanding() compares reach only when both have one.
 *   v1.0.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.0.0 — 2026-11-13 — Initial.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { appAiSignals, type AppAiSignals } from '../data-map-record/app-signals.js';
import { appReach, REACH_ORDER, type AppReach, type AppReachReading } from './app-reach.js';
import { readDoc, type ComplianceScope } from '../compliance-record/docs.js';
import type { ComplianceRegister } from '../compliance-record/docs-schemas.js';
import type { ComplianceLia, ComplianceTrial } from '../compliance-record/lia-schemas.js';
import { appDataMapId } from '../app-record/app-ref.js';

/** The domains GDPR art. 9 covers, by the ids of data/compliance-domains.ts. */
export const SPECIAL_CATEGORY_DOMAINS: ReadonlySet<string> = new Set(['health', 'special-category', 'biometric-genetic']);

export type TrialState = 'none' | 'active' | 'expired' | 'ended';

/** Where a trial mark stands at `now`. */
export function trialState(trial: ComplianceTrial | null | undefined, now: number): TrialState {
  if (!trial?.startedAt || !trial.expiresAt) return 'none';
  if (trial.endedAt) return 'ended';
  return Date.parse(trial.expiresAt) > now ? 'active' : 'expired';
}

export interface LiaNeed {
  register: { id: string; title: string };
  need: 'required' | 'not-allowed' | 'none';
  reason: 'legitimate-interests' | 'special-category' | 'only-its-user' | 'trial' | 'trial-expired' | 'reach-unknown';
  /** Who can see an app's data. A register of the node has none: it is about the node's own people. */
  reach?: AppReach;
  /** The regulated data of the register and of the app's data map together. */
  domains: string[];
}

const isPersonal = (r: ComplianceRegister): boolean => r.type === 'personal' || r.type === 'pseudonymised';

/** Does this register rest on legitimate interests? */
export function restsOnLegitimateInterests(r: ComplianceRegister): boolean {
  return isPersonal(r) && !!r.legalBasis?.includes('legitimate-interests');
}

/**
 * Whether one register needs a balancing test. Null for a register that does not rest on legitimate
 * interests: the question does not arise for it.
 */
export function liaNeedOf(
  reg: ComplianceRegister, ctx: { reach: AppReach; mapDomains: string[]; trial: TrialState },
): LiaNeed | null {
  if (!restsOnLegitimateInterests(reg)) return null;
  const domains = [...new Set([...(reg.domains ?? []), ...ctx.mapDomains])];
  const base = { register: { id: reg.id, title: reg.title }, reach: ctx.reach, domains };
  if (domains.some(d => SPECIAL_CATEGORY_DOMAINS.has(d))) return { ...base, need: 'not-allowed', reason: 'special-category' };
  if (domains.length === 0) {
    if (ctx.reach === 'none' || ctx.reach === 'self') return { ...base, need: 'none', reason: 'only-its-user' };
    if (ctx.reach === 'unknown') return { ...base, need: 'none', reason: 'reach-unknown' };
    if (ctx.reach === 'shared' && ctx.trial === 'active') return { ...base, need: 'none', reason: 'trial' };
    if (ctx.reach === 'shared' && ctx.trial === 'expired') return { ...base, need: 'none', reason: 'trial-expired' };
  }
  return { ...base, need: 'required', reason: 'legitimate-interests' };
}

export interface LiaStanding {
  /** `reopened`: approved, and the app changed since. `review-due`: approved, and its review date passed. */
  state: 'draft' | 'approved' | 'reopened' | 'review-due';
  /** For `reopened`: what changed, as data a page can say in its reader's language. */
  changed?: { reachFrom?: AppReach; reachTo?: AppReach; newDomains?: string[] };
  /** The register's purpose, data, people, recipients or retention changed after the approval. The approval stands. */
  registerChanged?: true;
}

/** What a balancing test weighs in its register, as a digest: a later change of any of it shows. The regulated data is compared by itself (liaStanding). */
export function registerDigest(r: ComplianceRegister): string {
  return createHash('sha256').update(stableStringify({
    purpose: r.purpose ?? null, purposeText: r.purposeText ?? null, dataCategories: r.dataCategories ?? [], subjects: r.subjects ?? [],
    recipients: r.recipients ?? [], retentionMonths: r.retentionMonths ?? null, retentionText: r.retentionText ?? null,
  })).digest('hex');
}

/**
 * Where a written test stands against the app, or the node's register, as it is now. A node test has
 * no reach: only new regulated data in its register opens it again. `register` is the digest of the
 * register now; one that differs from the approved one is said beside the state and opens nothing.
 */
export function liaStanding(lia: ComplianceLia, now: number, current: { reach?: AppReach; domains: string[]; register?: string }): LiaStanding {
  if (lia.status !== 'approved') return { state: 'draft' };
  const on = lia.approvedOn;
  if (on) {
    const from = on.reach, to = current.reach;
    const wider = from !== undefined && to !== undefined && REACH_ORDER.indexOf(to) > REACH_ORDER.indexOf(from);
    const newDomains = current.domains.filter(d => !on.domains.includes(d));
    if (wider || newDomains.length) {
      return { state: 'reopened', changed: { ...(wider ? { reachFrom: from, reachTo: to } : {}), ...(newDomains.length ? { newDomains } : {}) } };
    }
  }
  const mark = lia.approvedRegister && current.register && lia.approvedRegister !== current.register ? { registerChanged: true as const } : {};
  if (lia.reviewAt && Date.parse(lia.reviewAt) < now) return { state: 'review-due', ...mark };
  return { state: 'approved', ...mark };
}

export interface AppLiaReading {
  registers: ComplianceRegister[];
  lias: ComplianceLia[];
  trial: ComplianceTrial;
  trialState: TrialState;
  map: DataMap | null;
  reach: AppReachReading;
  signals: AppAiSignals;
  app: AppRecord | null;
  /** One entry per register that rests on legitimate interests. */
  needs: LiaNeed[];
  /** The regulated data the app's map states or its words point to. */
  mapDomains: string[];
}

type Deps = { storage: Storage; config: AimeatConfig };

/** Everything the balancing test of one app is decided from. `regs` saves a read when the caller holds them. */
export async function appLiaReading(
  deps: Deps, scope: Extract<ComplianceScope, { kind: 'app' }>, opts: { regs?: ComplianceRegister[]; now?: number } = {},
): Promise<AppLiaReading> {
  const { storage, config } = deps;
  const now = opts.now ?? Date.now();
  const ownerGhii = `${scope.ownerName}@${config.nodeId}`;
  const [regDoc, liaDoc, trial, map, app] = await Promise.all([
    opts.regs ? Promise.resolve({ items: opts.regs }) : readDoc(storage, config.nodeId, 'registers', scope),
    readDoc(storage, config.nodeId, 'lias', scope),
    readDoc(storage, config.nodeId, 'trial', scope),
    readAppDataMap(storage, ownerGhii, appDataMapId(scope.app)),
    storage.getAppByOwnerName(scope.ownerName, scope.app),
  ]);
  const reach = appReach(map);
  const signals = appAiSignals(map, app?.manifest?.aiPosture);
  const mapDomains = [...new Set(signals.domains.map(d => d.domain))];
  const state = trialState(trial, now);
  const needs = regDoc.items
    .map(r => liaNeedOf(r, { reach: reach.reach, mapDomains, trial: state }))
    .filter((n): n is LiaNeed => n !== null);
  return { registers: regDoc.items, lias: liaDoc.items, trial, trialState: state, map, reach, signals, app, needs, mapDomains };
}

/**
 * Whether one of the node's own registers needs a balancing test. The node's registers are about the
 * node's own people (its account holders, its visitors, the callers it watches), so no reach is read
 * and no trial exempts one: a personal register on legitimate interests needs a test, and special
 * category data gets none (art. 9). Null for a register that does not rest on legitimate interests.
 */
export function nodeLiaNeedOf(reg: ComplianceRegister): LiaNeed | null {
  if (!restsOnLegitimateInterests(reg)) return null;
  const domains = [...new Set(reg.domains ?? [])];
  const base = { register: { id: reg.id, title: reg.title }, domains };
  if (domains.some(d => SPECIAL_CATEGORY_DOMAINS.has(d))) return { ...base, need: 'not-allowed', reason: 'special-category' };
  return { ...base, need: 'required', reason: 'legitimate-interests' };
}

/** Everything the balancing test of one of the node's own registers is decided from. */
export interface NodeLiaReading {
  scope: 'node';
  registers: ComplianceRegister[];
  lias: ComplianceLia[];
  /** One entry per node register that rests on legitimate interests. */
  needs: LiaNeed[];
}

/** The node's registers and balancing tests. `regs` saves a read when the caller holds them. */
export async function nodeLiaReading(deps: Deps, opts: { regs?: ComplianceRegister[] } = {}): Promise<NodeLiaReading> {
  const { storage, config } = deps;
  const scope = { kind: 'node' } as const;
  const [regDoc, liaDoc] = await Promise.all([
    opts.regs ? Promise.resolve({ items: opts.regs }) : readDoc(storage, config.nodeId, 'registers', scope),
    readDoc(storage, config.nodeId, 'lias', scope),
  ]);
  const needs = regDoc.items.map(nodeLiaNeedOf).filter((n): n is LiaNeed => n !== null);
  return { scope: 'node', registers: regDoc.items, lias: liaDoc.items, needs };
}

/** The reading of either scope: an app's, or the node's own. */
export type LiaReading = AppLiaReading | NodeLiaReading;

export const isNodeReading = (r: LiaReading): r is NodeLiaReading => (r as NodeLiaReading).scope === 'node';
