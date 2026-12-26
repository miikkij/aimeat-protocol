/**
 * @file src/storage/providers/postgres-kysely/methods/names-left-in-others.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the names that account erasures before 2026-12-25 left in other people's
 *   records: one page of one part, and the operator's decision on one name. What a row becomes is decided
 *   in ../../../names-left.ts. A page locks its rows and only then reads who holds the names, so a name
 *   registered meanwhile counts as held. Runs inside the caller's transaction. The SQLite twin is
 *   sqlite/repos/names-left-in-others.ts.
 * @structure settleNamesLeftDb(db, input) · settleNamesOlderThanHolderDb(db, input) · renameDoersOfDb(db, …)
 * @usage return this.transaction(() => settleNamesLeftDb(this.db, input), { againOnDeadlock: true });
 * @version-history
 *   v1.1.1 — 2026-12-26 — holdersDb is exported for rows-left.ts.
 *   v1.1.0 — 2026-12-26 — Who archived, deleted or invited; renameDoersOfDb also runs in the pass after an
 *     erasure's commit. The boards of marked posts are locked before the posts (security review portion 59).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, rows of older erasures).
 */
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { DB } from '../db-types.js';
import type { Reactions } from '../../../board-changes.js';
import type { ApprovalNames, LabelNames } from '../../../erased-names.js';
import { partyIdentities } from '../../../erased-party.js';
import {
  DOER_COLUMNS, LeftNames, accountNamed, holdersFrom, inviterIdentity, labellers, markers, namesIn, type HolderRow, type LeftNamesInput, type LeftNamesPage,
} from '../../../names-left.js';
import { lockBoardsOfDb } from './board-threads.js';
import { eraseNamesInOthersRecordsDb } from './named-in-others-erasure.js';

type Db = Kysely<DB>;
type Page = LeftNamesInput & { atNode: string; inJson: string };

/** The accounts and the profiles that hold these names now. */
export async function holdersDb(db: Db, names: string[], nodeId: string): Promise<Map<string, number>> {
  if (!names.length) return new Map();
  const ghiis = names.map(n => `${n}@${nodeId}`);
  const { rows } = await sql<HolderRow>`
    SELECT "name", 'owner' AS "kind", "createdAt" FROM "Owner" WHERE "name" = ANY(${names}::text[])
    UNION ALL SELECT "ownerName", 'profile', "createdAt" FROM "Ghii" WHERE "ownerName" = ANY(${names}::text[])
    UNION ALL SELECT left("ghii", -length(${`@${nodeId}`}::text)), 'profile', "createdAt" FROM "Ghii"
      WHERE "ghii" = ANY(${ghiis}::text[]) AND "ownerName" <> left("ghii", -length(${`@${nodeId}`}::text))`.execute(db);
  return holdersFrom(rows);
}

/** Read a page, look up its holders, let `settle` change it, and say where the next one begins. */
async function page<Row>(
  db: Db, input: Page, select: RawBuilder<Row>, key: (r: Row) => string[], identities: (r: Row) => Array<string | null | undefined>,
  settle: (rows: Row[], names: LeftNames) => Promise<number>,
): Promise<LeftNamesPage> {
  const { rows } = await select.execute(db);
  const holders = await holdersDb(db, namesIn(rows.flatMap(identities), input.nodeId), input.nodeId);
  const names = new LeftNames(input.nodeId, holders, input.pseudonymOf);
  const changed = await settle(rows, names);
  return { next: rows.length < input.limit ? null : key(rows[rows.length - 1]), changed, older: names.older };
}

const contacts = (db: Db, p: Page) => page(
  db, p, sql<{ id: string; ghii: string; updatedAt: string }>`
    SELECT "id", "ghii", "updatedAt" FROM "OutboundContact" WHERE "ghii" LIKE ${p.atNode} AND "id" > ${p.after?.[0] ?? ''}
    ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], r => [r.ghii],
  async (rows, names) => {
    const ids = rows.filter(r => names.contact(r)).map(r => r.id);
    if (ids.length) await sql`UPDATE "OutboundContact" SET "ghii" = NULL WHERE "id" = ANY(${ids}::text[])`.execute(db);
    return ids.length;
  },
);

const helpAnswers = (db: Db, p: Page) => page(
  db, p, sql<{ id: string; who: string; at: string }>`
    SELECT "id", "answeredBy" AS "who", COALESCE("closedAt", "updatedAt") AS "at" FROM "HelpQuestion"
    WHERE "answeredBy" LIKE ${p.atNode} AND "id" > ${p.after?.[0] ?? ''} ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], r => [r.who],
  async (rows, names) => {
    const ids = rows.filter(r => names.single(r.who, r.at)).map(r => r.id);
    if (ids.length) await sql`UPDATE "HelpQuestion" SET "answeredBy" = NULL, "version" = "version" + 1 WHERE "id" = ANY(${ids}::text[])`.execute(db);
    return ids.length;
  },
);

const helpReferrals = (db: Db, p: Page) => page(
  db, p, sql<{ id: string; who: string; at: string | null }>`
    SELECT "id", "referredTo" AS "who", "outcomeAt" AS "at" FROM "HelpRoute"
    WHERE "referredTo" LIKE ${p.atNode} AND "id" > ${p.after?.[0] ?? ''} ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], r => [r.who],
  async (rows, names) => {
    const ids = rows.filter(r => names.single(r.who, r.at)).map(r => r.id);
    if (ids.length) await sql`UPDATE "HelpRoute" SET "referredTo" = NULL WHERE "id" = ANY(${ids}::text[])`.execute(db);
    return ids.length;
  },
);

const messageMarks = (db: Db, p: Page) => {
  const [message, reaction, who] = p.after ?? ['', '', ''];
  return page(
    db, p, sql<{ messageId: string; reaction: string; reactorGhii: string; createdAt: Date }>`
      SELECT "messageId", "reaction", "reactorGhii", "createdAt" FROM "DirectMessageReaction"
      WHERE "reactorGhii" LIKE ${p.atNode} AND ("messageId", "reaction", "reactorGhii") > (${message}, ${reaction}, ${who})
      ORDER BY "messageId", "reaction", "reactorGhii" LIMIT ${p.limit} FOR UPDATE`,
    r => [r.messageId, r.reaction, r.reactorGhii], r => [r.reactorGhii],
    async (rows, names) => {
      const gone = rows.filter(r => names.single(r.reactorGhii, r.createdAt));
      for (const r of gone) {
        await sql`DELETE FROM "DirectMessageReaction" WHERE "messageId" = ${r.messageId} AND "reaction" = ${r.reaction} AND "reactorGhii" = ${r.reactorGhii}`.execute(db);
      }
      return gone.length;
    },
  );
};

/** The boards of the page are locked before its posts, as every other writer in a board does (board-threads.ts). */
const boardMarks = async (db: Db, p: Page): Promise<LeftNamesPage> => {
  const [board, post] = p.after ?? ['', ''];
  await sql`SELECT "boardId" FROM "Board" WHERE "boardId" IN (
      SELECT "boardId" FROM "BoardPost" WHERE "reactions"::text LIKE ${p.inJson} AND ("boardId", "postId") > (${board}, ${post})
      ORDER BY "boardId", "postId" LIMIT ${p.limit})
    ORDER BY "boardId" FOR UPDATE`.execute(db);
  return page(
    db, p, sql<{ boardId: string; postId: string; reactions: Reactions }>`
      SELECT "boardId", "postId", "reactions" FROM "BoardPost"
      WHERE "reactions"::text LIKE ${p.inJson} AND ("boardId", "postId") > (${board}, ${post})
      ORDER BY "boardId", "postId" LIMIT ${p.limit} FOR UPDATE`,
    r => [r.boardId, r.postId], r => markers(r.reactions),
    async (rows, names) => {
      let changed = 0;
      for (const r of rows) {
        const left = names.marks(r.reactions);
        if (!left) continue;
        await sql`UPDATE "BoardPost" SET "reactions" = ${JSON.stringify(left)}::jsonb WHERE "boardId" = ${r.boardId} AND "postId" = ${r.postId}`.execute(db);
        changed++;
      }
      return changed;
    },
  );
};

const labels = (db: Db, p: Page) => page(
  db, p, sql<LabelNames & { id: string }>`
    SELECT "id", "setBy", "suggestion", "history", "updatedAt" FROM "ContentLabel" WHERE ("setBy" LIKE ${p.atNode} OR "suggestion"::text LIKE ${p.inJson} OR "history"::text LIKE ${p.inJson})
      AND "id" > ${p.after?.[0] ?? ''} ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], labellers,
  async (rows, names) => {
    let changed = 0;
    for (const r of rows) {
      const left = names.label(r);
      if (!left) continue;
      await sql`UPDATE "ContentLabel" SET "setBy" = ${left.setBy}, "history" = ${JSON.stringify(left.history)}::jsonb,
        "suggestion" = ${left.suggestion ? JSON.stringify(left.suggestion) : null}::jsonb WHERE "id" = ${r.id}`.execute(db);
      changed++;
    }
    return changed;
  },
);

const approvals = (db: Db, p: Page) => page(
  db, p, sql<ApprovalNames & { id: string; createdAt: Date; updatedAt: Date; decidedAt: Date | null }>`
    SELECT "id", "actor", "status", "decidedBy", "prompt", "resolutionNote", "arguments", "createdAt", "updatedAt", "decidedAt" FROM "PendingApproval"
    WHERE ("actor" LIKE ${p.atNode} OR "decidedBy" LIKE ${p.atNode}) AND "id" > ${p.after?.[0] ?? ''} ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], r => [r.actor, r.decidedBy],
  async (rows, names) => {
    let changed = 0;
    for (const r of rows) {
      const left = names.approval(r);
      if (!left) continue;
      if (left === 'delete') await sql`DELETE FROM "PendingApproval" WHERE "id" = ${r.id}`.execute(db);
      else await sql`UPDATE "PendingApproval" SET "actor" = ${left.actor}, "decidedBy" = ${left.decidedBy}, "prompt" = ${left.prompt},
        "resolutionNote" = ${left.resolutionNote}, "arguments" = ${left.arguments === null ? null : JSON.stringify(left.arguments)}::jsonb
        WHERE "id" = ${r.id}`.execute(db);
      changed++;
    }
    return changed;
  },
);

type Doer = { id: string; who: string; at: Date | null };

/** Write the pseudonym on each row whose doer nobody holds any more. */
const renameDoers = (db: Db, table: 'Organism' | 'OrganismMembership', column: 'archivedBy' | 'invitedBy', identity: (who: string) => string) =>
  async (rows: Doer[], names: LeftNames): Promise<number> => {
    let changed = 0;
    for (const r of rows) {
      const pseudonym = names.renamed(identity(r.who), r.at);
      if (!pseudonym) continue;
      await sql`UPDATE ${sql.table(table)} SET ${sql.ref(column)} = ${pseudonym} WHERE "id" = ${r.id}`.execute(db);
      changed++;
    }
    return changed;
  };

const organismArchivers = (db: Db, p: Page) => page(
  db, p, sql<Doer>`SELECT "id", "archivedBy" AS "who", "archivedAt" AS "at" FROM "Organism"
    WHERE "archivedBy" LIKE ${p.atNode} AND "id" > ${p.after?.[0] ?? ''} ORDER BY "id" LIMIT ${p.limit} FOR UPDATE`,
  r => [r.id], r => [r.who], renameDoers(db, 'Organism', 'archivedBy', who => who),
);

/** Only for a member who has an account of this node: the bare name of the inviter says no node. */
const memberInviters = (db: Db, p: Page) => page(
  db, p, sql<Doer>`SELECT m."id", m."invitedBy" AS "who", m."joinedAt" AS "at" FROM "OrganismMembership" AS m
    WHERE m."invitedBy" IS NOT NULL AND m."id" > ${p.after?.[0] ?? ''}
      AND EXISTS (SELECT 1 FROM "Ghii" AS g WHERE g."nodeId" = ${p.nodeId} AND (g."ownerName" = m."ghii" OR g."ghii" = m."ghii"))
    ORDER BY m."id" LIMIT ${p.limit} FOR UPDATE OF m`,
  r => [r.id], r => [inviterIdentity(r.who, p.nodeId)], renameDoers(db, 'OrganismMembership', 'invitedBy', who => inviterIdentity(who, p.nodeId)),
);

/**
 * The records one identity archived or deleted. There can be very many of one person, so a page is the next
 * identity in the column's order, which the partial indexes of 0194 answer, and at most `limit` of its rows.
 */
async function memoryDoers(db: Db, p: Page, column: 'archivedBy' | 'deletedBy', at: 'archivedAt' | 'deletedAt'): Promise<LeftNamesPage> {
  const doer = sql.ref(column), after = p.after?.[0] ?? '';
  const who = (await sql<{ who: string | null }>`SELECT min(${doer}) AS "who" FROM "Memory" WHERE ${doer} > ${after}`.execute(db)).rows[0]?.who;
  if (!who) return { next: null, changed: 0, older: {} };
  const name = accountNamed(who, p.nodeId);
  if (!name) return { next: [who], changed: 0, older: {} };
  const { rows } = await sql<{ id: string }>`SELECT "id" FROM "Memory" WHERE ${doer} = ${who} LIMIT ${p.limit} FOR UPDATE`.execute(db);
  const verdict = new LeftNames(p.nodeId, await holdersDb(db, [name], p.nodeId), p.pseudonymOf).many(who);
  if (verdict && 'before' in verdict) {
    const { rows: [older] } = await sql<{ n: string }>`SELECT count(*) AS "n" FROM "Memory" WHERE ${doer} = ${who} AND ${sql.ref(at)} < ${verdict.before}`.execute(db);
    return { next: [who], changed: 0, older: Number(older.n) ? { [name]: Number(older.n) } : {} };
  }
  if (!verdict) return { next: [who], changed: 0, older: {} };
  if (rows.length) await sql`UPDATE "Memory" SET ${doer} = ${verdict.pseudonym} WHERE "id" = ANY(${rows.map(r => r.id)}::text[])`.execute(db);
  return { next: rows.length < p.limit ? [who] : [after], changed: rows.length, older: {} };
}

/**
 * Write the pseudonym on every row of DOER_COLUMNS that names the account or an agent of it, up to when the
 * account that holds the name now was made. The rows are locked before `holderSince` is asked.
 */
export async function renameDoersOfDb(
  db: Db, name: string, ghiis: string[], pseudonym: string, holderSince: () => Promise<string | null>,
): Promise<number> {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  let changed = 0;
  for (const c of DOER_COLUMNS) {
    const table = sql.table(c.pg), doer = sql.ref(c.column);
    const { rows } = await sql<{ id: string; at: Date | null }>`SELECT "id", ${sql.ref(c.at)} AS "at" FROM ${table}
      WHERE ${doer} = ANY(${exact}::text[]) OR ${doer} LIKE ANY(${suffixPatterns}::text[]) FOR UPDATE`.execute(db);
    if (!rows.length) continue;
    const since = await holderSince();
    const ids = rows.filter(r => since === null || (r.at !== null && new Date(r.at) < new Date(since))).map(r => r.id);
    if (ids.length) await sql`UPDATE ${table} SET ${doer} = ${pseudonym} WHERE "id" = ANY(${ids}::text[])`.execute(db);
    changed += ids.length;
  }
  return changed;
}

const PARTS = {
  contacts, help_answers: helpAnswers, help_referrals: helpReferrals, message_marks: messageMarks, board_marks: boardMarks, labels, approvals,
  organism_archivers: organismArchivers, member_inviters: memberInviters,
  memory_archivers: (db: Db, p: Page) => memoryDoers(db, p, 'archivedBy', 'archivedAt'),
  memory_deleters: (db: Db, p: Page) => memoryDoers(db, p, 'deletedBy', 'deletedAt'),
} as const;

/** One page of one part (HeldAccountNameRepository.settleNamesLeftInOthers). */
export function settleNamesLeftDb(db: Db, input: LeftNamesInput): Promise<LeftNamesPage> {
  const node = input.nodeId.replace(/[\\%_]/g, m => `\\${m}`);
  return PARTS[input.part](db, { ...input, atNode: `%@${node}`, inJson: `%@${node}"%` });
}

/** The operator's decision on one name (HeldAccountNameRepository.settleNamesOlderThanHolder). */
export async function settleNamesOlderThanHolderDb(db: Db, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
  const { name, nodeId, pseudonym } = input;
  const ghii = `${name}@${nodeId}`;
  // Null when nobody holds the name now: then every row is an earlier holder's.
  const since = async (): Promise<number | null> => (await holdersDb(db, [name], nodeId)).get(name) ?? null;
  const first = await since();
  if (first === -Infinity) return 0;
  await lockBoardsOfDb(db, [ghii]);
  const iso = async (): Promise<string | null> => { const at = await since(); return at === null ? null : new Date(Math.max(at, 0)).toISOString(); };
  const before = first === null ? null : new Date(first).toISOString();
  const answers = await sql`UPDATE "HelpQuestion" SET "answeredBy" = NULL, "version" = "version" + 1
    WHERE "answeredBy" = ${ghii} AND (${before}::text IS NULL OR COALESCE("closedAt", "updatedAt") < ${before}::text)`.execute(db);
  const referrals = await sql`UPDATE "HelpRoute" SET "referredTo" = NULL
    WHERE "referredTo" = ${ghii} AND (${before}::text IS NULL OR "outcomeAt" < ${before}::text)`.execute(db);
  return Number(answers.numAffectedRows ?? 0) + Number(referrals.numAffectedRows ?? 0)
    + await renameDoersOfDb(db, name, [ghii], pseudonym, iso) + await eraseNamesInOthersRecordsDb(db, name, [ghii], pseudonym, iso);
}
