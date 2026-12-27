/**
 * @file src/services/incident/cases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One decision on one case of an incident runs its action once (security review portion 45,
 *   F-e19c5d2fbd). A case is an entry (services/incident/incident-entries.ts), a held name
 *   (services/account-name/held-account-names.ts) or an offered cap (services/classification/default-caps.ts).
 *
 *   THE ORDER. claimCase marks the case as being decided, on the version of the incident that was
 *   read; the caller runs the action; finishCase writes the result on the incident as it is then, or
 *   releaseCase takes the mark away when the action threw. Two decisions on one case at the same
 *   moment: one gets the mark, the other is refused before its action. Two decisions on different
 *   cases of one incident both hold. An incident deleted meanwhile stays deleted.
 *
 *   A MARK ENDS. A process that stops between the mark and the result leaves the case open with the
 *   mark on it; after DECIDING_MS the next decision takes the case. Every action checks that its
 *   record is still there, so running one again changes nothing twice.
 * @structure claimCase · finishCase · releaseCase · DECIDING_MS
 * @usage
 *   const claim = await claimCase(storage, rec, 'entries', id, principal);
 *   if (claim.state !== 'claimed') …;
 *   try { done = await action(); } catch (e) { await releaseCase(storage, rec, 'entries', claim.token); throw e; }
 *   const status = await finishCase(storage, rec, 'entries', claim.token, { status: 'done', done });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-e19c5d2fbd).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { UNCHANGED } from '../record-cas.js';
import {
  changeSecurityIncident, type IncidentCapOffer, type IncidentDeciding, type IncidentEntry, type IncidentHeldName, type IncidentRecord,
  type SecurityIncidentValue,
} from '../security-incident.js';

/** How long a mark holds. The longest action is the erasure of a reserved name, which takes seconds. */
export const DECIDING_MS = 15 * 60_000;

interface CaseOf { entries: IncidentEntry; names: IncidentHeldName; caps: IncidentCapOffer }
type CaseList = keyof CaseOf;
type AnyCase = { status: string; deciding?: IncidentDeciding };
type Rec = Pick<IncidentRecord, 'ownerGaii' | 'key'>;

const idOf: { [L in CaseList]: (c: CaseOf[L]) => string } = { entries: e => e.id, names: n => n.name, caps: c => c.label };

export type CaseClaim =
  | { state: 'claimed'; token: string }
  /** Another decision on this case is being carried out now. */
  | { state: 'busy'; message: string }
  /** The case is decided, or it or its incident is gone: read the incident again. */
  | { state: 'changed' };

/** Mark case `id` as being decided by `by`. */
export async function claimCase<L extends CaseList>(storage: Storage, rec: Rec, list: L, id: string, by: string): Promise<CaseClaim> {
  const token = randomUUID();
  let busy = false;
  const written = await changeSecurityIncident(storage, rec, cur => {
    busy = false;
    const cases = (cur[list] ?? []) as CaseOf[L][];
    const at = cases.findIndex(c => idOf[list](c) === id);
    const hit = cases[at] as AnyCase | undefined;
    if (!hit || hit.status !== 'open') return UNCHANGED;
    const now = Date.now();
    if (hit.deciding && now - Date.parse(hit.deciding.at) < DECIDING_MS) { busy = true; return UNCHANGED; }
    return { ...cur, [list]: cases.map((c, i) => (i === at ? { ...c, deciding: { token, by, at: new Date(now).toISOString() } } : c)) };
  });
  if (written) return { state: 'claimed', token };
  return busy
    ? { state: 'busy', message: `"${id}" is being decided by somebody else now. Read the incident again in a moment.` }
    : { state: 'changed' };
}

/** Change the case that carries `token`, without its mark. */
function patchCase(cur: SecurityIncidentValue, list: CaseList, token: string, patch: Record<string, unknown>): SecurityIncidentValue | typeof UNCHANGED {
  const cases = (cur[list] ?? []) as AnyCase[];
  if (!cases.some(c => c.deciding?.token === token)) return UNCHANGED;
  return {
    ...cur,
    [list]: cases.map(c => {
      if (c.deciding?.token !== token) return c;
      const next: AnyCase = { ...c, ...patch };
      delete next.deciding;
      return next;
    }),
  } as SecurityIncidentValue;
}

/**
 * Write what the decision did, and resolve the incident with its last case. Answers the incident's
 * status after it, or 'deleted' when the incident was deleted while the action ran.
 */
export async function finishCase<L extends CaseList>(
  storage: Storage, rec: Rec, list: L, token: string, patch: Partial<CaseOf[L]>,
): Promise<'open' | 'resolved' | 'deleted'> {
  let seen = null as SecurityIncidentValue | null;
  const written = await changeSecurityIncident(storage, rec, cur => {
    seen = cur;
    const next = patchCase(cur, list, token, patch as Record<string, unknown>);
    if (next === UNCHANGED) return UNCHANGED;
    const last = ((next[list] ?? []) as AnyCase[]).every(c => c.status !== 'open');
    return last && next.status === 'open' ? { ...next, status: 'resolved', resolvedAt: new Date().toISOString() } : next;
  });
  const value = written ?? (seen as SecurityIncidentValue | null);
  if (!value) return 'deleted';
  return value.status === 'open' ? 'open' : 'resolved';
}

/** The action threw: the case can be decided again at once. Never throws; the mark ends by itself. */
export async function releaseCase(storage: Storage, rec: Rec, list: CaseList, token: string): Promise<void> {
  await changeSecurityIncident(storage, rec, cur => patchCase(cur, list, token, {}))
    .catch((err: unknown) => logger.warn('incident: the mark of a decision that failed stays until it ends', { error: String(err) }));
}
