/**
 * @file src/services/decide/internal/register.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register of decisions: the owner's list, the quality numbers, one decision by its id,
 *   and the review of one. service.ts asks the model and writes the rows.
 *
 *   WHO SEES WHICH ROWS (viewer.ts). The list and the numbers follow the rule of the decision runs: the
 *   owner in person, an app grant and an agent holding memory:read-as-owner see all, any other caller what
 *   it asked for itself, with how many were left out. An agent sees its rows from its own creation on: a
 *   removed agent of the same name had the same identity. One decision by its id stays readable to every
 *   caller with ai:use, because a reviewing agent reads the decision another one asked for.
 *
 *   WHOSE REVIEW IS IN FORCE. The owner's own, whoever reviews after it; otherwise the latest. No review
 *   is lost: the others stand in `history`. A review was written over the one before it, so an agent that
 *   confirmed what its owner had overridden left no trace of the owner's verdict (security review portion
 *   42, F-fab52585d1).
 * @structure DecisionQuery · listDecisions · decisionStats · decisionStatsFor · getDecision · DecisionReviewer ·
 *   reviewDecision
 * @usage
 *   const { items, total, omitted } = await listDecisions(storage, ownerGhii, { limit: 50 }, runViewerOf(caller));
 * @version-history
 *   2026-12-25 — listDecisions takes `beforeId`, the cursor's tie-break (security review portion 61a,
 *     F-3ab503a057).
 *   v1.0.1 — 2026-12-23 — An app that filters by the name it calls itself finds its decisions under the
 *     name its credential gives too (coherence review of portion 42, C1).
 *   v1.0.0 — 2026-12-23 — Moved from service.ts, with the viewer rule, the history of reviews and the size
 *     of an override (security review portion 42).
 */
import type {
  AiDecisionListQuery, AiDecisionReview, AiDecisionRow, AiDecisionStatsGroup, AiDecisionStatsGroupBy, AiDecisionVerdict, Storage,
} from '../../../storage/interface.js';
import { ECO_PREFIX } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { canonicalAiAppId } from '../../ai/app-id.js';
import { emitChange } from '../../event-bus.js';
import { withKeyLock } from '../../signals/signal-service.js';
import { DecideError } from '../../decide-record/errors.js';
import type { RunViewer } from '../viewer.js';

/** How many bytes of JSON the value a reviewer puts in place of the answer may have. */
const MAX_OVERRIDE_BYTES = 4 * 1024;
/** How many earlier verdicts a decision keeps, the newest. */
const HISTORY_KEPT = 10;

export interface DecisionQuery {
  subject?: string; appId?: string; rule?: string; principal?: string; provider?: string; limit?: number; before?: string;
  /** With `before`, the id of the last decision the caller has, so decisions of the same millisecond are not skipped. */
  beforeId?: string;
  /** The app that asks for the list, as its credential names it (asking-app.ts verifiedAppOf). */
  askedBy?: string;
}

/**
 * The names whose rows an `appId` filter finds. An app that asks for its own decisions by the name it
 * calls itself (`notes` for `bob/notes.html`) finds the rows under the name its credential gives, and the
 * ones made until 2026-12-23, which are kept under its bare name.
 */
function filedUnder(q: DecisionQuery, gaii: string): Array<string | undefined> {
  const asked = canonicalAiAppId(q.appId, gaii);
  const signed = q.askedBy;
  if (!asked || !signed) return [asked];
  const file = signed.startsWith(ECO_PREFIX) ? signed.slice(ECO_PREFIX.length) : signed.slice(signed.indexOf('/') + 1);
  if (asked !== canonicalAiAppId(signed, gaii) && asked !== canonicalAiAppId(file)) return [asked];
  return [...new Set([canonicalAiAppId(signed, gaii), canonicalAiAppId(file)])];
}

type Narrowed = { principal: string; since?: string };

/** What a viewer that does not see everything is narrowed to, or null for one that does. */
async function narrowedTo(storage: Storage, viewer: RunViewer | undefined): Promise<Narrowed | null> {
  if (!viewer || viewer.all) return null;
  const since = (await storage.getAgent(viewer.principal))?.createdAt;
  return { principal: viewer.principal, ...(since ? { since } : {}) };
}

/** The owner's decisions this viewer may see, newest first, and how many of the asked ones it may not. */
export async function listDecisions(
  storage: Storage, gaii: string, q: DecisionQuery, viewer?: RunViewer,
): Promise<{ items: AiDecisionRow[]; total: number; omitted: number }> {
  const limit = Math.min(200, Math.max(1, Math.floor(q.limit ?? 50)));
  const asked = {
    ownerGhii: gaii, subject: q.subject, limit, before: q.before,
    ...(q.before !== undefined && q.beforeId ? { beforeId: q.beforeId } : {}),
    ...(q.rule ? { rule: q.rule } : {}), ...(q.principal ? { principal: q.principal } : {}),
    ...(q.provider ? { provider: q.provider } : {}),
  };
  const names = filedUnder(q, gaii);
  /** One page over all the names, newest first, as the store orders it. */
  const page = async (query: Omit<AiDecisionListQuery, 'appId'>): Promise<{ items: AiDecisionRow[]; total: number }> => {
    const found = await Promise.all(names.map(appId => storage.listAiDecisions({ ...query, appId })));
    if (found.length === 1) return found[0];
    return {
      items: found.flatMap(f => f.items).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, limit),
      total: found.reduce((n, f) => n + f.total, 0),
    };
  };
  const own = await narrowedTo(storage, viewer);
  if (!own) return { ...await page(asked), omitted: 0 };
  const all = (await page({ ...asked, limit: 1 })).total;
  const mine = q.principal && q.principal !== own.principal ? { items: [], total: 0 } : await page({ ...asked, ...own });
  return { ...mine, omitted: all - mine.total };
}

/**
 * The quality numbers, counted in the store: per rule (all of them, or one agent's share of each),
 * for one principal as a whole, or per provider. The owner's own rows only.
 */
export async function decisionStats(
  storage: Storage, gaii: string,
  q: { rule?: string; principal?: string; provider?: string; since?: string; groupBy: AiDecisionStatsGroupBy },
): Promise<AiDecisionStatsGroup[]> {
  return storage.aiDecisionStats({
    ownerGhii: gaii, ...(q.rule ? { rule: q.rule } : {}), ...(q.principal ? { principal: q.principal } : {}),
    ...(q.provider ? { provider: q.provider } : {}), ...(q.since ? { since: q.since } : {}),
  }, q.groupBy);
}

const decisionsIn = (groups: AiDecisionStatsGroup[]): number => groups.reduce((n, g) => n + g.decisions, 0);

/** The same numbers over the decisions this viewer may see, and how many of the asked ones they leave out. */
export async function decisionStatsFor(
  storage: Storage, gaii: string, viewer: RunViewer,
  q: { rule?: string; principal?: string; provider?: string; groupBy: AiDecisionStatsGroupBy },
): Promise<{ groups: AiDecisionStatsGroup[]; omitted: number }> {
  const all = await decisionStats(storage, gaii, q);
  const own = await narrowedTo(storage, viewer);
  if (!own) return { groups: all, omitted: 0 };
  const groups = q.principal && q.principal !== own.principal ? [] : await decisionStats(storage, gaii, { ...q, ...own });
  return { groups, omitted: decisionsIn(all) - decisionsIn(groups) };
}

/** One decision, or null for "absent" and "not yours" alike. */
export async function getDecision(storage: Storage, gaii: string, id: string): Promise<AiDecisionRow | null> {
  const row = await storage.getAiDecision(id);
  return row && row.ownerGhii === gaii ? row : null;
}

/** Who records a review, as the route or MCP tool that took it knows them. */
export interface DecisionReviewer {
  /** The exact principal: the owner's GHII in person, an agent's GAII, an app's GEAI. Recorded as `by`. */
  principal: string;
  /** The account holder in person, and nothing acting in their name (auth/effective-scopes.ts isOwnerInPerson). */
  inPerson: boolean;
}

/** The review to store when `next` comes after `earlier`. */
function reviewAfter(earlier: AiDecisionReview | undefined, next: AiDecisionVerdict, gaii: string, inPerson: boolean): AiDecisionReview {
  if (!earlier) return next;
  const { history = [], ...inForce } = earlier;
  // The owner's own verdict is recorded under the GHII, and stands until the owner gives another.
  const ownerStands = inForce.by === gaii && !inPerson;
  return ownerStands
    ? { ...inForce, history: [...history, next].slice(-HISTORY_KEPT) }
    : { ...next, history: [...history, inForce].slice(-HISTORY_KEPT) };
}

/** A person confirmed or overrode what the model decided. The one change a decision record accepts. */
export async function reviewDecision(
  storage: Storage, gaii: string, reviewer: DecisionReviewer, id: string,
  input: { outcome?: unknown; note?: unknown; override?: unknown },
): Promise<AiDecisionRow | null> {
  if (input.outcome !== 'confirmed' && input.outcome !== 'overridden') {
    throw new DecideError('INVALID_BODY', 400, "outcome must be 'confirmed' or 'overridden'.");
  }
  if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 2000)) {
    throw new DecideError('INVALID_BODY', 400, 'note must be text of at most 2000 characters.');
  }
  if (input.override !== undefined && Buffer.byteLength(JSON.stringify(input.override) ?? '', 'utf8') > MAX_OVERRIDE_BYTES) {
    throw new DecideError('INVALID_BODY', 400,
      `override is the value in place of the answer, at most ${MAX_OVERRIDE_BYTES / 1024} kB. Keep a longer text in a memory record and name its key in the note.`);
  }
  const next: AiDecisionVerdict = {
    outcome: input.outcome, by: reviewer.principal, at: new Date().toISOString(),
    ...(typeof input.note === 'string' ? { note: input.note } : {}),
    ...(input.override !== undefined ? { override: input.override } : {}),
  };
  // One review of a decision at a time, so each sees the one before it.
  const ok = await withKeyLock(`ai-decision-review:${id}`, async () => {
    // THE ONE WHO ASKED DOES NOT ANSWER. A gate stops an agent so that a person decides, and the agent
    // it stopped could record that review itself, over REST or MCP, and close the owner's item. Asked
    // here, once, so REST and MCP answer alike, and by the full identity, never a name. The owner in
    // person may review what they asked themselves; any other of their agents may review this one.
    const row = await getDecision(storage, gaii, id);
    if (!row) return false;
    if (!reviewer.inPerson && row.principal === reviewer.principal) {
      throw new DecideError('OWN_DECISION', 403,
        'An agent or an app does not review a decision it asked for itself. The owner reviews it, in person or through another of their agents.');
    }
    return storage.setAiDecisionReview(id, gaii, reviewAfter(row.record.review, next, gaii, reviewer.inPerson));
  });
  if (!ok) return null;
  emitChange('ai-decisions', gaii);
  // A gate stop put this decision on the owner's open items. They have now answered it, so the row
  // goes: here, so that the web, MCP and REST reviews all behave the same. Best-effort — the review
  // is recorded either way, and a list that would not update must not undo it. The list says who
  // closed it: the person, or the AI acting for them.
  try {
    const { closeItemsForDecision } = await import('../../open-items/open-items.js');
    if (await closeItemsForDecision(storage, gaii, id, reviewer.inPerson ? 'person' : 'ai')) emitChange('open-items', gaii);
  } catch (err) {
    logger.warn('[decide] the review was recorded and its open item could not be closed', {
      owner: gaii, decision: id, error: String(err),
    });
  }
  return getDecision(storage, gaii, id);
}
