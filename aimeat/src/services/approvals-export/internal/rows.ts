/**
 * @file src/services/approvals-export/internal/rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row of the approvals export and the rules that need no storage: what a row
 *   holds, how a decision-log sentence becomes a verdict and a kind, which trail entries are approval
 *   acts, and how a set of rows is cut to the row limit.
 *
 *   A ROW IS THE EVENT AND ITS GROUND, NEVER THE CONTENT. It says who decided, when, what the verdict
 *   was, what kind of thing it was, who asked, where, under which rule or role (`ground`) and, when
 *   the decider wrote one, their own note (`reason`). It never holds the arguments of the approved
 *   act, the text of a question, the value a reviewer put in place, or the body of a record. A
 *   decision-log sentence that quotes a suggestion's text is cut at the colon for that reason.
 *
 *   THE CUT. Rows are ordered newest first and the newest `max` are kept. When more exist, rows that
 *   share the time of the first row left out are dropped too, so the boundary falls between two
 *   times: the next export asked with `to` = `next_to` holds exactly the rows this one left out.
 * @structure ApprovalRow · ApprovalSource · SOURCES · COLUMNS · Span · inSpan · kindOfIdentity ·
 *   ofAccount · readDecisionSummary · isApprovalAct · cutRows
 * @usage const { rows, cut, next_to } = cutRows(all, config.approvalsExportMaxRows);
 * @version-history
 *   v1.0.1 — 2026-12-23 — ofAccount moved here from sources.ts: the workflow answers ask it too (workflow-answers.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export).
 */
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { principalKindOf } from '../../caller-facts.js';

/** Where a row comes from; each is one CSV file of the export. */
export type ApprovalSource =
  | 'ai-decision-reviews' | 'organism-approvals' | 'team-approvals' | 'organism-decision-log'
  | 'workflow-answers' | 'action-trail';

export const SOURCES: readonly ApprovalSource[] = [
  'ai-decision-reviews', 'organism-approvals', 'team-approvals', 'organism-decision-log', 'workflow-answers', 'action-trail',
];

export interface ApprovalRow {
  /** When it was decided (ISO). */
  at: string;
  source: ApprovalSource;
  /** approved, rejected, edited, confirmed, overridden, answered:<option>, published, auto-approved, declined, recorded. */
  verdict: string;
  /** What kind of thing was decided: an action name, a rule, `workflow-question`, a tool or route. */
  kind: string;
  /** The identity that decided. */
  decided_by: string;
  decided_by_kind: 'person' | 'agent' | 'app' | 'node';
  /** The identity whose act or question it was, when the source names one. */
  asked_by: string;
  /** When it was asked (ISO), when the source says. */
  asked_at: string;
  /** The organism's id, or the account the decision belongs to. */
  place: string;
  /** The record's id in its source. */
  ref: string;
  /** What the decision was about, as an id or a key, never a value. Empty in a whole-node export. */
  subject: string;
  /** The rule or role that asked for the decision. */
  ground: string;
  /** The decider's own note. Empty in a whole-node export. */
  reason: string;
  /** `yes` on a decision-log row read from the archive. */
  from_archive: '' | 'yes';
}

/** The CSV columns, in order. */
export const COLUMNS: ReadonlyArray<keyof ApprovalRow> = [
  'at', 'source', 'verdict', 'kind', 'decided_by', 'decided_by_kind', 'asked_by', 'asked_at', 'place', 'ref', 'subject', 'ground', 'reason', 'from_archive',
];

/** A span of time: `from` inclusive, `to` exclusive, each optional. */
export interface Span { from?: string; to?: string }

export const inSpan = (at: string, span: Span): boolean => !!at && (!span.from || at >= span.from) && (!span.to || at < span.to);

/**
 * What an identity is, as services/caller-facts.ts reads a stored identity (a person, an agent, an
 * ecosystem app); the node itself when a source names no identity or the workflow watchdog's default.
 */
export function kindOfIdentity(identity: string): ApprovalRow['decided_by_kind'] {
  if (!identity || identity === 'timeout-default' || identity === 'system') return 'node';
  const kind = principalKindOf(identity);
  return kind === 'eco' ? 'app' : kind;
}

/** Does `identity` (a GHII, a GAII, or a bare account name) act in the account `ownerGhii`? */
export function ofAccount(identity: string | undefined, ownerGhii: string): boolean {
  if (!identity) return false;
  return ownerGhiiOf(identity) === ownerGhii || identity === localAccountName(ownerGhii);
}

/**
 * A decision-log sentence as a verdict and a kind. The sentences are written by
 * services/workspace/operations/gate.ts writeDecision's callers; one this does not know is `recorded`, and its
 * text is not copied.
 */
export function readDecisionSummary(summary: string): { verdict: string; kind: string } {
  const s = summary.trim();
  let m = /^(approved|rejected|edited & approved) gate: (\S.*)$/.exec(s);
  if (m) return { verdict: m[1] === 'edited & approved' ? 'edited' : m[1], kind: `gate:${m[2].slice(0, 120)}` };
  m = /^auto-approved action: (\S.*)$/.exec(s);
  if (m) return { verdict: 'auto-approved', kind: `gate:${m[1].slice(0, 120)}` };
  if (/^published \d+ record\(s\) in /.test(s) || /^published \S+ v\d+$/.test(s)) return { verdict: 'published', kind: 'publish' };
  if (s.startsWith('approved a suggestion')) return { verdict: 'approved', kind: 'suggestion' };
  if (s.startsWith('declined a suggestion')) return { verdict: 'declined', kind: 'suggestion' };
  return { verdict: 'recorded', kind: 'decision' };
}

/** A tool whose name says it approves, declines, reviews, decides or answers. */
const APPROVAL_TOOL = /^aimeat_[a-z0-9_]*_(approve|decline|reject|review|decide|answer)$/;
/** A route whose last segment says the same, and the organism approval route. */
const APPROVAL_ROUTE = /^(POST|PUT|PATCH) \S*\/(approve|decline|reject|deny|review|decide|answer|approvals\/:aid)$/;
/** Asking the decision model is no approval, though its name ends the same way. */
const NOT_AN_APPROVAL = new Set(['aimeat_decide', 'POST /v1/ai/decide']);

/**
 * Is this trail entry an approval act? Decided from the name of the tool or route (and the trail's
 * own agent.approved event), so a new approval route is included without a list to keep.
 */
export function isApprovalAct(code: string, event?: string): boolean {
  if (event === 'agent.approved') return true;
  if (NOT_AN_APPROVAL.has(code)) return false;
  return APPROVAL_TOOL.test(code) || APPROVAL_ROUTE.test(code);
}

export interface CutRows {
  rows: ApprovalRow[];
  /** True when rows were left out. */
  cut: boolean;
  /** With cut: the `to` of the next export, which then holds the rows left out. */
  next_to?: string;
}

/** The newest `max` rows, newest first, with a boundary that falls between two times. */
export function cutRows(all: readonly ApprovalRow[], max: number): CutRows {
  const sorted = [...all].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  if (sorted.length <= max) return { rows: sorted, cut: false };
  const boundary = sorted[max].at;
  let kept = sorted.slice(0, max).filter(r => r.at > boundary);
  // Every row shares one time: keep the limit's worth, and the rest cannot be asked for by time.
  if (!kept.length) kept = sorted.slice(0, max);
  return { rows: kept, cut: true, next_to: kept[kept.length - 1].at };
}
