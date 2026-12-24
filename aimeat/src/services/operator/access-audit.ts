/**
 * @file src/services/operator/access-audit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record an operator leaves when they reach into another person's account: one
 *   usage row in the operator's own stream that names the account inspected, and one line on that
 *   person's account feed.
 *
 *   WHY IT IS ONE FUNCTION. The usage and compliance admin doors each wrote their audit row inline,
 *   and the memory doors, the most invasive reads on the node (another owner's private entry, whole),
 *   wrote none: an operator could search, open, delete and restore somebody's diagnosis and the only
 *   trace was the deleter stamp on a binned row (security audit A8-2). A door that has to remember to
 *   write its own trail is a door that can forget, so the trail is written here and a door calls it.
 *
 *   TWO RECORDS FOR TWO READERS. The usage row is the operator's own accountability record, in the
 *   same stream and shape admin-usage.ts already writes (`actorKind: 'operator'`, the inspected owner
 *   as counterparty), so the operator's access history folds into the rollups like everything else.
 *   The account event is for the person: it is the one place they read about their own account, and
 *   the operator's second-factor reset already tells its target there.
 *
 *   BEFORE THE ANSWER. Both are written before the door responds, so an inspection cannot be served
 *   and then have its record fail to exist because the connection dropped. Neither can fail the
 *   door: the usage buffer and the account-event writer each swallow their own failure and log it.
 *
 *   NOT FOR THE OPERATOR'S OWN DATA. An operator opening an entry of their own account has nobody to
 *   tell, and a principal that is not a person (no `owner@node` behind it) has no feed to tell.
 * @structure operatorActor(principal) · OperatorAccess · recordOperatorAccess(storage, config, access) · OperatorAction ·
 *   recordOperatorAction(storage, config, act) · OperatorNodeAct · recordOperatorNodeAct(act) ·
 *   recordFederationJoin(principal, joined) · recordPeeringDecision(principal, answered)
 * @usage
 *   await recordOperatorAccess(storage, config, {
 *     operatorGhii, actorGaii: operatorGhii, ownerOf: rec.ownerGaii, action: 'read', key: rec.key,
 *   });
 * @version-history
 *   2026-12-23 — recordPeeringDecision(): who allowed or refused a server's request (security review portion 47).
 *   2026-12-23 — operatorActor(): the operator and the exact principal of an act, from one identity.
 *     OperatorAction.ownEvent: an act with an account event of its own kind gets the usage row, the log
 *     line and the monitoring event only (security review portion 45).
 *   2026-12-17 — OperatorNodeAct.meta may carry a settings change's old and new values (services/config/admin-view.ts).
 *   2026-11-15 — Each of the three acts also goes to the organisation's monitoring as an `operator`
 *     event (services/node-admin/siem-export.ts, team setup T10).
 *   2026-10-25 — secaudit2026oct22: action 'export', written by GET /v1/admin/backup once per person
 *     whose entries the backup holds, with their count.
 *   2026-10-16 — recordOperatorAction also writes an info log line; recordOperatorNodeAct(): the usage row
 *     and log line for an operator act on the node itself, which has no person to tell (a setting
 *     changed; QA audit E2-04, S1-02).
 *   v1.1.0 — 2026-10-05 — recordOperatorAction(): the same trail for an operator's other acts in a
 *     person's account (an install set applied to it first; secaudit 2026-10, S4), account event
 *     `operator_acted`.
 *   v1.0.0 — 2026-09-24 — Initial (security audit A8-2), for the four admin memory doors.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf, isValidGHII } from '../../utils/gaii.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { recordAccountEvent } from '../account/events.js';
import { logger } from '../../utils/logger.js';
import { siemEmit } from '../node-admin/siem-export.js';

/** The two names every act below carries, from the exact principal that acted (resolveIdentity). */
export function operatorActor(principal: string): { operatorGhii: string; actorGaii: string } {
  return { operatorGhii: ownerGhiiOf(principal), actorGaii: principal };
}

/** What the operator did, as the person's feed names it. */
export type OperatorAccessAction = 'read' | 'search' | 'delete' | 'restore' | 'export';

export interface OperatorAccess {
  /** The operator's GHII: whose usage stream the row lands in. */
  operatorGhii: string;
  /** The exact principal that acted. For the operator's browser session it is their GHII. */
  actorGaii: string;
  /** Any principal of the account whose data it was: an entry's owner, an agent's GAII. */
  ownerOf: string;
  action: OperatorAccessAction;
  /** The one entry, when there is one. */
  key?: string;
  /** How many of this person's entries a search showed. */
  count?: number;
}

/**
 * Record one operator access to another person's data, on both records. Never throws.
 *
 * The usage coordinate is `memory.<action>`: the memory doors are the only callers today, and the
 * coordinate is what the operator's own usage view groups by.
 */
export async function recordOperatorAccess(
  storage: Storage,
  config: Pick<AimeatConfig, 'accountEventWindow'>,
  access: OperatorAccess,
): Promise<void> {
  const ownerGhii = ownerGhiiOf(access.ownerOf);
  if (!isValidGHII(ownerGhii) || ownerGhii === ownerGhiiOf(access.operatorGhii)) return;

  siemEmit('operator', {
    operator: access.operatorGhii, actor: access.actorGaii, account: ownerGhii, act: `memory.${access.action}`,
    ...(access.key !== undefined ? { key: access.key } : {}), ...(access.count !== undefined ? { count: access.count } : {}),
  });
  recordUsageCall({
    ownerGhii: access.operatorGhii,
    actorGaii: access.actorGaii,
    actorKind: 'operator',
    surface: 'operator',
    coordinate: `memory.${access.action}`,
    counterpartyGhii: ownerGhii,
    outcome: 'ok',
    meta: {
      inspected: ownerGhii,
      ...(access.key !== undefined ? { key: access.key } : {}),
      ...(access.count !== undefined ? { returned: access.count } : {}),
    },
  });

  await recordAccountEvent(storage, {
    ownerGhii,
    kind: 'memory_accessed_by_operator',
    actorGaii: access.actorGaii,
    data: {
      operator: access.operatorGhii,
      action: access.action,
      ...(access.key !== undefined ? { key: access.key } : {}),
      ...(access.count !== undefined ? { count: String(access.count) } : {}),
    },
    subject: access.key ?? `memory.${access.action}`,
  }, config);
}

/** Any other act of an operator in another person's account than reading their entries. */
export interface OperatorAction {
  /** The operator's GHII: whose usage stream the row lands in. */
  operatorGhii: string;
  /** The exact principal that acted: the operator in person, or their agent holding operator:admin. */
  actorGaii: string;
  /** Any principal of the account the act was in. */
  ownerOf: string;
  /** What kind of thing it was in: 'install-set', 'board', 'capability', 'account'. */
  area: string;
  /** What was done to it: 'apply', 'rules', 'delete'. */
  action: string;
  /** The thing's name, for the person's feed. */
  subject?: string;
  /** Short facts the feed sentence may name. */
  data?: Record<string, string>;
  /** The caller writes an account event of its own kind for this act, so no `operator_acted` line is added. */
  ownEvent?: boolean;
}

/**
 * Record an operator's act in another person's account: the same two records as
 * recordOperatorAccess, with the usage coordinate `<area>.<action>` and the account event
 * `operator_acted`. An operator may do in any account what they judge necessary, and the person
 * reads afterwards what was done (Jouni, 2026-10-05; secaudit 2026-10, S4 and C2). Never throws.
 */
export async function recordOperatorAction(
  storage: Storage,
  config: Pick<AimeatConfig, 'accountEventWindow'>,
  act: OperatorAction,
): Promise<void> {
  const ownerGhii = ownerGhiiOf(act.ownerOf);
  if (!isValidGHII(ownerGhii) || ownerGhii === ownerGhiiOf(act.operatorGhii)) return;

  logger.info(`operator: ${act.area}.${act.action} in ${ownerGhii}`, {
    operator: act.operatorGhii, actor: act.actorGaii, account: ownerGhii, ...(act.subject !== undefined ? { subject: act.subject } : {}),
  });
  siemEmit('operator', {
    operator: act.operatorGhii, actor: act.actorGaii, account: ownerGhii, act: `${act.area}.${act.action}`,
    ...(act.subject !== undefined ? { subject: act.subject } : {}),
  });
  recordUsageCall({
    ownerGhii: act.operatorGhii,
    actorGaii: act.actorGaii,
    actorKind: 'operator',
    surface: 'operator',
    coordinate: `${act.area}.${act.action}`,
    counterpartyGhii: ownerGhii,
    outcome: 'ok',
    meta: { inspected: ownerGhii, ...(act.subject !== undefined ? { subject: act.subject } : {}) },
  });

  if (act.ownEvent) return;
  await recordAccountEvent(storage, {
    ownerGhii,
    kind: 'operator_acted',
    actorGaii: act.actorGaii,
    data: { operator: act.operatorGhii, area: act.area, action: act.action, ...(act.data ?? {}) },
    subject: act.subject ?? `${act.area}.${act.action}`,
  }, config);
}

/** An operator act on the node itself: a setting changed, nobody's account touched. */
export interface OperatorNodeAct {
  /** The operator's GHII: whose usage stream the row lands in. */
  operatorGhii: string;
  /** The exact principal that acted: the operator in person, or their agent holding operator:admin. */
  actorGaii: string;
  /** What kind of thing: 'config'. */
  area: string;
  /** What was done: 'set', 'reset'. */
  action: string;
  /** Short facts for the row and the line: the setting paths changed, and for a setting its old and new
   *  value as the config write answered them (a secret only as whether it is configured, never its value). */
  meta?: Record<string, string | number>;
}

/**
 * Record an operator's act on the node itself: one usage row in the operator's own stream
 * (coordinate `<area>.<action>`, listed by GET /v1/admin/usage/calls) and one info log line, so who
 * changed which setting and when can be answered afterwards (QA audit E2-04). Never throws.
 */
export function recordOperatorNodeAct(act: OperatorNodeAct): void {
  logger.info(`operator: ${act.area}.${act.action}`, { operator: act.operatorGhii, actor: act.actorGaii, ...(act.meta ?? {}) });
  siemEmit('operator', { operator: act.operatorGhii, actor: act.actorGaii, act: `${act.area}.${act.action}`, ...(act.meta ?? {}) });
  recordUsageCall({
    ownerGhii: act.operatorGhii,
    actorGaii: act.actorGaii,
    actorKind: 'operator',
    surface: 'operator',
    coordinate: `${act.area}.${act.action}`,
    counterpartyGhii: '',
    outcome: 'ok',
    meta: { ...(act.meta ?? {}) },
  });
}

/** The line for a join of another node, for POST /v1/admin/federation/join and aimeat_admin_federation_join. */
export function recordFederationJoin(
  principal: string, joined: { target_node_id: string; target_url: string; tier: string; status: string },
): void {
  recordOperatorNodeAct({
    ...operatorActor(principal), area: 'federation', action: 'join',
    meta: { node: joined.target_node_id, url: joined.target_url, tier: joined.tier, status: joined.status },
  });
}

/** The line for an answered peering request, for PUT /v1/admin/peering/requests/:id, its decision form and
 *  aimeat_admin_federation_request_decide. A refused decision changed nothing and writes no line. */
export function recordPeeringDecision(
  principal: string, answered: { node: string; body: Record<string, unknown> },
): void {
  recordOperatorNodeAct({
    ...operatorActor(principal), area: 'federation', action: 'request-decide',
    meta: { node: answered.node, request: String(answered.body.id), decision: String(answered.body.decision), status: String(answered.body.status) },
  });
}
