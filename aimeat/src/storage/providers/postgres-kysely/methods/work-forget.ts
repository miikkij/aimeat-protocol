/**
 * @file src/storage/providers/postgres-kysely/methods/work-forget.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the name of an erased person in finished work between two servers
 *   (Jouni, 2026-12-24): the rows whose person was erased here and whose other server is still asked, and
 *   the replacement on the server that was asked. The SQLite twin, with the reasons, is
 *   sqlite/repos/work-forget.ts; the rules are in services/federation/work/forget-party.ts.
 * @structure listWorkToForgetDb(db, opts) · setWorkForgetAskDb(db, codes, ask) · forgetWorkPartyDb(db, codes, peerNode, pseudonym)
 * @usage forgetWorkPartyDb(this.db, codes, peerNode, pseudonym)   // methods/work.ts, inside a transaction
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import type { WorkFederation, WorkForgetAsk, WorkForgetResult, WorkToForget } from '../../../interface.js';
import { ERASED_COUNTERPARTY_TABLES } from '../../../erased-account-records.js';
import { ERASED_PARTY_PREFIX, OPEN_WORK_STATUSES, erasedPartyTraceIn, ownRollupPseudonym } from '../../../erased-party.js';
import { stopUsageRunsDb } from './account-records-erasure.js';
import { renameRequesterInWorkTextsDb } from './work-texts.js';

type Db = Kysely<DB>;

const OWN = sql<string>`(CASE "federation"->>'side' WHEN 'provider' THEN "providerGaii" ELSE "requesterGaii" END)`;

/** Finished work with another server whose party here was erased, and whose other server has not answered; `dueAt`: only what is to be asked by then. */
export async function listWorkToForgetDb(db: Db, opts: { dueAt?: string; limit: number }): Promise<WorkToForget[]> {
  let q = db.selectFrom('Work')
    .select(['trackingCode', OWN.as('pseudonym'), sql<string>`"federation"->>'peerNode'`.as('peerNode'), sql<WorkForgetAsk | null>`"federation"->'forget'`.as('forget')])
    .where('federation', 'is not', null)
    .where(sql<boolean>`left(${OWN}, ${ERASED_PARTY_PREFIX.length}::int) = ${ERASED_PARTY_PREFIX}`);
  q = opts.dueAt
    ? q.where(sql<boolean>`"federation"#>>'{forget,end}' IS NULL AND COALESCE("federation"#>>'{forget,next_at}', '') <= ${opts.dueAt}`)
    : q.where(sql<boolean>`COALESCE("federation"#>>'{forget,end}', '') <> 'answered'`);
  const rows = await q.orderBy('createdAt', 'asc').limit(opts.limit).execute();
  return rows.map(r => ({ trackingCode: r.trackingCode, pseudonym: r.pseudonym, peerNode: r.peerNode, ...(r.forget ? { forget: r.forget } : {}) }));
}

/** Record on each row how the asking stands, in one UPDATE that leaves the rest of `federation` as it is. */
export async function setWorkForgetAskDb(db: Db, codes: readonly string[], ask: WorkForgetAsk): Promise<number> {
  if (!codes.length) return 0;
  const r = await db.updateTable('Work')
    .set({ federation: sql`jsonb_set("federation", '{forget}', ${JSON.stringify(ask)}::jsonb)` } as never)
    .where('federation', 'is not', null).where('trackingCode', 'in', [...codes]).executeTakeFirst();
  return Number(r.numUpdatedRows ?? 0);
}

/** See WorkRepository.forgetWorkParty. The caller holds the transaction; each row is locked before it is read. */
export async function forgetWorkPartyDb(db: Db, codes: readonly string[], peerNode: string, pseudonym: string): Promise<WorkForgetResult> {
  const out: WorkForgetResult = { renamed: 0, open: [] };
  if (!codes.length) return out;
  const renamed = new Map<string, string[]>();
  const rows = await db.selectFrom('Work').select(['trackingCode', 'status', 'providerGaii', 'requesterGaii', 'federation'])
    .where('trackingCode', 'in', [...codes]).where('federation', 'is not', null).orderBy('trackingCode').forUpdate().execute();
  for (const w of rows) {
    const tc = w.trackingCode;
    const f = w.federation as unknown as WorkFederation;
    const identity = f.side === 'provider' ? w.requesterGaii : w.providerGaii;
    // Only the asking server's own person: the row names that server, and so does the identity.
    if (f.peerNode !== peerNode || !identity.endsWith(`@${peerNode}`)) continue;
    if (OPEN_WORK_STATUSES.includes(w.status)) { out.open.push(tc); continue; }
    const steps = (f.steps ?? []).filter(s => erasedPartyTraceIn(s.text) !== 'names');
    await db.updateTable('Work').set({
      ...(f.side === 'provider' ? { requesterGaii: pseudonym } : { providerGaii: pseudonym }),
      federation: sql`jsonb_set("federation", '{steps}', ${JSON.stringify(steps)}::jsonb)`,
    } as never).where('trackingCode', '=', tc).execute();
    await db.updateTable('Dispute').set({ openedBy: pseudonym }).where('trackingCode', '=', tc).where('openedBy', '=', identity).execute();
    // DisputeAudit keys on Dispute.disputeId, the business key, not on the surrogate id.
    await db.updateTable('DisputeAudit').set({ actor: pseudonym }).where('actor', '=', identity)
      .where('disputeId', 'in', db.selectFrom('Dispute').select('disputeId').where('trackingCode', '=', tc)).execute();
    await db.updateTable('Transaction').set({ counterpartyGaii: pseudonym }).where('trackingCode', '=', tc).where('counterpartyGaii', '=', identity).execute();
    await db.updateTable('Transaction').set({ initiatorGaii: pseudonym }).where('trackingCode', '=', tc).where('initiatorGaii', '=', identity).execute();
    if (f.side === 'provider') await renameRequesterInWorkTextsDb(db, tc, identity, pseudonym);
    renamed.set(identity, [...(renamed.get(identity) ?? []), tc]);
    out.renamed++;
  }
  if (renamed.size) await forgetInUsageDb(db, renamed, peerNode, pseudonym);
  return out;
}

/**
 * The usage rows of this work: each call by its tracking code, and the summaries of work with that server
 * by the identity. A summary has no tracking code and a unique key, so it takes a value of its own.
 */
async function forgetInUsageDb(db: Db, renamed: ReadonlyMap<string, string[]>, peerNode: string, pseudonym: string): Promise<void> {
  await stopUsageRunsDb(db);
  const suffix = `@${peerNode}`;
  for (const [identity, codes] of renamed) {
    for (const t of ERASED_COUNTERPARTY_TABLES) {
      await (t.meta
        ? sql`UPDATE ${sql.table(t.pg)} SET "counterpartyGhii" = ${pseudonym}
            WHERE "counterpartyGhii" = ${identity} AND "surface" = 'federation' AND "meta"->>'tracking_code' = ANY(${codes}::text[])`
        : sql`UPDATE ${sql.table(t.pg)} SET "counterpartyGhii" = ${ownRollupPseudonym(pseudonym)}
            WHERE "counterpartyGhii" = ${identity} AND left("coordinate", 5) = 'work:' AND right("coordinate", ${suffix.length}::int) = ${suffix}`
      ).execute(db);
    }
  }
}
