/**
 * @file src/storage/providers/sqlite/repos/work-forget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the name of an erased person in finished work between two servers
 *   (Jouni, 2026-12-24). An erasure replaces the name on this server's own rows (work-erasure.ts); the
 *   other server holds the other row of the same work and is asked to do the same. This file holds the
 *   two halves of that: the rows whose person was erased here and whose other server is still asked, and
 *   the replacement on the server that was asked. The rules are in services/federation/work/forget-party.ts.
 *   The Postgres twin is postgres-kysely/methods/work-forget.ts.
 * @structure listWorkToForget(db, opts) · setWorkForgetAsk(db, codes, ask) · forgetWorkParty(db, codes, peerNode, pseudonym)
 * @usage forgetWorkParty(this.db, codes, peerNode, pseudonym)   // methods/work.ts, inside a transaction
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import type Database from 'better-sqlite3';
import type { SignedWorkStep, WorkForgetAsk, WorkForgetResult, WorkFederation, WorkToForget } from '../../../interface.js';
import { ERASED_COUNTERPARTY_TABLES } from '../../../erased-account-records.js';
import { ERASED_PARTY_PREFIX, OPEN_WORK_STATUSES, erasedPartyTraceIn, ownRollupPseudonym } from '../../../erased-party.js';
import { stopUsageRuns } from './account-records-erasure.js';
import { renameRequesterInWorkTexts } from './work-texts.js';

const OWN = `(CASE json_extract(federation, '$.side') WHEN 'provider' THEN providerGaii ELSE requesterGaii END)`;

/** Finished work with another server whose party here was erased, and whose other server has not answered; `dueAt`: only what is to be asked by then. */
export function listWorkToForget(db: Database.Database, opts: { dueAt?: string; limit: number }): WorkToForget[] {
  const due = opts.dueAt
    ? ` AND json_extract(federation, '$.forget.end') IS NULL AND COALESCE(json_extract(federation, '$.forget.next_at'), '') <= ?`
    : ` AND COALESCE(json_extract(federation, '$.forget.end'), '') <> 'answered'`;
  const rows = db.prepare(
    `SELECT trackingCode, ${OWN} AS pseudonym, json_extract(federation, '$.peerNode') AS peerNode, json_extract(federation, '$.forget') AS forget
     FROM work WHERE federation IS NOT NULL AND substr(${OWN}, 1, ${ERASED_PARTY_PREFIX.length}) = ?${due}
     ORDER BY createdAt ASC LIMIT ?`,
  ).all(ERASED_PARTY_PREFIX, ...(opts.dueAt ? [opts.dueAt] : []), opts.limit) as Array<{ trackingCode: string; pseudonym: string; peerNode: string; forget: string | null }>;
  return rows.map(r => ({ trackingCode: r.trackingCode, pseudonym: r.pseudonym, peerNode: r.peerNode, ...(r.forget ? { forget: JSON.parse(r.forget) as WorkForgetAsk } : {}) }));
}

/** Record on each row how the asking stands, in one UPDATE that leaves the rest of `federation` as it is. */
export function setWorkForgetAsk(db: Database.Database, codes: readonly string[], ask: WorkForgetAsk): number {
  if (!codes.length) return 0;
  return db.prepare(
    `UPDATE work SET federation = json_set(federation, '$.forget', json(?))
     WHERE federation IS NOT NULL AND trackingCode IN (${codes.map(() => '?').join(', ')})`,
  ).run(JSON.stringify(ask), ...codes).changes;
}

/** See WorkRepository.forgetWorkParty. The caller holds the transaction. */
export function forgetWorkParty(db: Database.Database, codes: readonly string[], peerNode: string, pseudonym: string): WorkForgetResult {
  const out: WorkForgetResult = { renamed: 0, open: [] };
  const renamed = new Map<string, string[]>();
  for (const tc of codes) {
    const w = db.prepare('SELECT status, providerGaii, requesterGaii, federation FROM work WHERE trackingCode = ? AND federation IS NOT NULL')
      .get(tc) as { status: string; providerGaii: string; requesterGaii: string; federation: string } | undefined;
    if (!w) continue;
    const f = JSON.parse(w.federation) as WorkFederation;
    const identity = f.side === 'provider' ? w.requesterGaii : w.providerGaii;
    // Only the asking server's own person: the row names that server, and so does the identity.
    if (f.peerNode !== peerNode || !identity.endsWith(`@${peerNode}`)) continue;
    if (OPEN_WORK_STATUSES.includes(w.status)) { out.open.push(tc); continue; }
    const steps = (f.steps ?? []).filter((s: SignedWorkStep) => erasedPartyTraceIn(s.text) !== 'names');
    db.prepare(
      `UPDATE work SET ${f.side === 'provider' ? 'requesterGaii' : 'providerGaii'} = ?, federation = json_set(federation, '$.steps', json(?)) WHERE trackingCode = ?`,
    ).run(pseudonym, JSON.stringify(steps), tc);
    db.prepare('UPDATE disputes SET openedBy = ? WHERE trackingCode = ? AND openedBy = ?').run(pseudonym, tc, identity);
    db.prepare('UPDATE dispute_audit SET actor = ? WHERE actor = ? AND disputeId IN (SELECT id FROM disputes WHERE trackingCode = ?)').run(pseudonym, identity, tc);
    db.prepare('UPDATE wallet_transactions SET counterpartyGaii = ? WHERE trackingCode = ? AND counterpartyGaii = ?').run(pseudonym, tc, identity);
    db.prepare('UPDATE wallet_transactions SET initiatorGaii = ? WHERE trackingCode = ? AND initiatorGaii = ?').run(pseudonym, tc, identity);
    if (f.side === 'provider') renameRequesterInWorkTexts(db, tc, identity, pseudonym);
    renamed.set(identity, [...(renamed.get(identity) ?? []), tc]);
    out.renamed++;
  }
  if (renamed.size) forgetInUsage(db, renamed, peerNode, pseudonym);
  return out;
}

/**
 * The usage rows of this work: each call by its tracking code, and the summaries of work with that server
 * by the identity. A summary has no tracking code and a unique key, so it takes a value of its own.
 */
function forgetInUsage(db: Database.Database, renamed: ReadonlyMap<string, string[]>, peerNode: string, pseudonym: string): void {
  stopUsageRuns(db);
  const suffix = `@${peerNode}`;
  for (const [identity, codes] of renamed) {
    for (const t of ERASED_COUNTERPARTY_TABLES) {
      if (t.meta) {
        db.prepare(
          `UPDATE ${t.sqlite} SET counterpartyGhii = ? WHERE counterpartyGhii = ? AND surface = 'federation'
             AND CASE WHEN json_valid(meta) THEN json_extract(meta, '$.tracking_code') END IN (${codes.map(() => '?').join(', ')})`,
        ).run(pseudonym, identity, ...codes);
      } else {
        db.prepare(`UPDATE ${t.sqlite} SET counterpartyGhii = ? WHERE counterpartyGhii = ? AND substr(coordinate, 1, 5) = 'work:' AND substr(coordinate, -${suffix.length}) = ?`)
          .run(ownRollupPseudonym(pseudonym), identity, suffix);
      }
    }
  }
}
