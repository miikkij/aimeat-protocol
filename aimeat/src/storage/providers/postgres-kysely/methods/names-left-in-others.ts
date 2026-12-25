/**
 * @file src/storage/providers/postgres-kysely/methods/names-left-in-others.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the names that account erasures before 2026-12-25 left in other people's
 *   records: one page of one part, and the operator's decision on one name. What a row becomes is decided
 *   in ../../../names-left.ts. A page locks its rows and only then reads who holds the names, so a name
 *   registered meanwhile counts as held. Runs inside the caller's transaction. The SQLite twin is
 *   sqlite/repos/names-left-in-others.ts.
 * @structure settleNamesLeftDb(db, input) · settleNamesOlderThanHolderDb(db, input)
 * @usage return this.transaction(() => settleNamesLeftDb(this.db, input), { againOnDeadlock: true });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, rows of older erasures).
 */
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { DB } from '../db-types.js';
import type { Reactions } from '../../../board-changes.js';
import type { ApprovalNames, LabelNames } from '../../../erased-names.js';
import {
  LeftNames, holdersFrom, labellers, markers, namesIn, type HolderRow, type LeftNamesInput, type LeftNamesPage,
} from '../../../names-left.js';
import { eraseNamesInOthersRecordsDb } from './named-in-others-erasure.js';

type Db = Kysely<DB>;
type Page = LeftNamesInput & { atNode: string; inJson: string };

/** The accounts and the profiles that hold these names now. */
async function holdersDb(db: Db, names: string[], nodeId: string): Promise<Map<string, number>> {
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

const boardMarks = (db: Db, p: Page) => {
  const [board, post] = p.after ?? ['', ''];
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

const PARTS = {
  contacts, help_answers: helpAnswers, help_referrals: helpReferrals, message_marks: messageMarks, board_marks: boardMarks, labels, approvals,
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
  const iso = async (): Promise<string | null> => { const at = await since(); return at === null ? null : new Date(Math.max(at, 0)).toISOString(); };
  const before = first === null ? null : new Date(first).toISOString();
  const answers = await sql`UPDATE "HelpQuestion" SET "answeredBy" = NULL, "version" = "version" + 1
    WHERE "answeredBy" = ${ghii} AND (${before}::text IS NULL OR COALESCE("closedAt", "updatedAt") < ${before}::text)`.execute(db);
  const referrals = await sql`UPDATE "HelpRoute" SET "referredTo" = NULL
    WHERE "referredTo" = ${ghii} AND (${before}::text IS NULL OR "outcomeAt" < ${before}::text)`.execute(db);
  return Number(answers.numAffectedRows ?? 0) + Number(referrals.numAffectedRows ?? 0)
    + await eraseNamesInOthersRecordsDb(db, name, [ghii], pseudonym, iso);
}
