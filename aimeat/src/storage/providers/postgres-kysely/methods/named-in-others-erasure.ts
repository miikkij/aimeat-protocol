/**
 * @file src/storage/providers/postgres-kysely/methods/named-in-others-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL that takes an erased account's name out of the values of other people's
 *   records: the marks on board posts and messages, the links of contact cards, the names in a
 *   classification label, and the approvals of an organism. What a value becomes is decided in
 *   ../../../erased-names.ts; the columns that are deleted or renamed by one list are in
 *   account-records-erasure.ts. Runs inside the caller's transaction.
 *   Each statement locks the rows it reads in one order (the board and the post, the id), and the boards
 *   of the marked posts are locked before (board-threads.ts lockBoardsOfDb), so an erasure and a delete
 *   on the same board wait for each other. The SQLite twin is sqlite/repos/named-in-others-erasure.ts.
 * @structure eraseNamesInOthersRecordsDb(db, name, ghiis, pseudonym, holderSince?)
 * @usage await eraseNamesInOthersRecordsDb(db, name, ghiis, pseudonym);
 * @version-history
 *   v1.2.0 — 2026-12-26 — The lines of other people's event lists and the source of a fork lose the name too
 *     (seller-names-erasure.ts; Jouni, security review U3-3, U3-4).
 *   v1.1.0 — 2026-12-26 — An approval whose text holds the identity in capitals is chosen, as in SQLite, whose
 *     LIKE ignores case (security review portion 59, change-prover).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-e8f33f27eb, F-29bd08f5de, F-1b581e15b8, C3).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { partyIdentities } from '../../../erased-party.js';
import {
  approvalWithoutParty, erasedNames, labelWithoutParty, namePatterns, withoutPartyMarks,
  type ApprovalNames, type ErasedNames, type LabelNames,
} from '../../../erased-names.js';
import type { Reactions } from '../../../board-changes.js';
import { eraseEventNamesDb, eraseForkSourcesDb } from './seller-names-erasure.js';

/** When the account that has the name now was made; null when nobody has it. */
type HolderSince = () => Promise<string | null>;
type WhoNow = (rows: number) => Promise<{ who: ErasedNames; since: string | null }>;

/** The party's marks leave every post of somebody else; the other marks stay. */
async function eraseMarksDb(db: Kysely<DB>, patterns: string[], whoNow: WhoNow): Promise<number> {
  const { rows } = await sql<{ boardId: string; postId: string; reactions: Reactions | null }>`
    SELECT "boardId", "postId", "reactions" FROM "BoardPost" WHERE "reactions"::text LIKE ANY(${patterns}::text[])
    ORDER BY "boardId", "postId" FOR UPDATE`.execute(db);
  const { who, since } = await whoNow(rows.length);
  // A mark holds no time, so with a new holder of the name nothing says whose it is.
  if (since) return 0;
  let touched = 0;
  for (const r of rows) {
    const left = withoutPartyMarks(r.reactions ?? {}, who);
    if (!left) continue;
    await sql`UPDATE "BoardPost" SET "reactions" = ${JSON.stringify(left)}::jsonb WHERE "boardId" = ${r.boardId} AND "postId" = ${r.postId}`.execute(db);
    touched++;
  }
  return touched;
}

/** The names in the labels of content that stays. The label, its times and its texts stay. */
async function eraseLabelNamesDb(db: Kysely<DB>, exact: string[], suffix: string[], patterns: string[], whoNow: WhoNow): Promise<number> {
  const { rows } = await sql<LabelNames & { id: string }>`
    SELECT "id", "setBy", "suggestion", "history", "updatedAt" FROM "ContentLabel"
    WHERE "setBy" = ANY(${exact}::text[]) OR "setBy" LIKE ANY(${suffix}::text[])
       OR "suggestion"::text LIKE ANY(${patterns}::text[]) OR "history"::text LIKE ANY(${patterns}::text[])
    ORDER BY "id" FOR UPDATE`.execute(db);
  const { who } = await whoNow(rows.length);
  let touched = 0;
  for (const r of rows) {
    const left = labelWithoutParty({ ...r, history: r.history ?? [] }, who);
    if (!left) continue;
    await sql`UPDATE "ContentLabel" SET "setBy" = ${left.setBy}, "history" = ${JSON.stringify(left.history)}::jsonb,
      "suggestion" = ${left.suggestion === null ? null : JSON.stringify(left.suggestion)}::jsonb WHERE "id" = ${r.id}`.execute(db);
    touched++;
  }
  return touched;
}

/**
 * The party's undecided questions go; a decision, and a question of somebody else, stay without the name. The
 * name in a text is found in any case, so ILIKE chooses the rows. A mark and a label name a person by the
 * exact identity, so LIKE is enough above.
 */
async function eraseApprovalNamesDb(db: Kysely<DB>, exact: string[], suffix: string[], patterns: string[], whoNow: WhoNow): Promise<number> {
  const { rows } = await sql<ApprovalNames & { id: string; createdAt: Date; updatedAt: Date; decidedAt: Date | null }>`
    SELECT "id", "actor", "status", "decidedBy", "prompt", "resolutionNote", "arguments", "createdAt", "updatedAt", "decidedAt" FROM "PendingApproval"
    WHERE "actor" = ANY(${exact}::text[]) OR "actor" LIKE ANY(${suffix}::text[])
       OR "decidedBy" = ANY(${exact}::text[]) OR "decidedBy" LIKE ANY(${suffix}::text[])
       OR "prompt" ILIKE ANY(${patterns}::text[]) OR "resolutionNote" ILIKE ANY(${patterns}::text[]) OR "arguments"::text ILIKE ANY(${patterns}::text[])
    ORDER BY "id" FOR UPDATE`.execute(db);
  const { who } = await whoNow(rows.length);
  let touched = 0;
  for (const r of rows) {
    const left = approvalWithoutParty(r, who);
    if (!left) continue;
    if (left === 'delete') await sql`DELETE FROM "PendingApproval" WHERE "id" = ${r.id}`.execute(db);
    else await sql`UPDATE "PendingApproval" SET "actor" = ${left.actor}, "decidedBy" = ${left.decidedBy}, "prompt" = ${left.prompt},
      "resolutionNote" = ${left.resolutionNote}, "arguments" = ${left.arguments === null ? null : JSON.stringify(left.arguments)}::jsonb
      WHERE "id" = ${r.id}`.execute(db);
    touched++;
  }
  return touched;
}

/**
 * The cards of other people's contact books lose the link to the account, so the next mail goes to the
 * address the card holds. The card, the address, its hash and the opt-out stay: when the person proves
 * the address again, the card is linked again (services/contact/contacts.ts promoteContactsForVerifiedEmail).
 */
async function eraseContactLinksDb(db: Kysely<DB>, exact: string[], whoNow: WhoNow): Promise<number> {
  const { rows } = await sql<{ id: string; updatedAt: string }>`
    SELECT "id", "updatedAt" FROM "OutboundContact" WHERE "ghii" = ANY(${exact}::text[]) ORDER BY "id" FOR UPDATE`.execute(db);
  const { who } = await whoNow(rows.length);
  const ids = rows.filter(r => who.within(r.updatedAt)).map(r => r.id);
  if (ids.length) await sql`UPDATE "OutboundContact" SET "ghii" = NULL WHERE "id" = ANY(${ids}::text[])`.execute(db);
  return ids.length;
}

/** The party's marks on messages. `byAgent` names an agent of the one who marked, so it goes with the row. */
async function eraseMessageMarksDb(db: Kysely<DB>, exact: string[], whoNow: WhoNow): Promise<number> {
  const { rows } = await sql<{ messageId: string; reaction: string; reactorGhii: string; createdAt: string | Date }>`
    SELECT "messageId", "reaction", "reactorGhii", "createdAt" FROM "DirectMessageReaction" WHERE "reactorGhii" = ANY(${exact}::text[])
    ORDER BY "messageId", "reaction", "reactorGhii" FOR UPDATE`.execute(db);
  const { who } = await whoNow(rows.length);
  let touched = 0;
  for (const r of rows.filter(x => who.within(x.createdAt))) {
    await sql`DELETE FROM "DirectMessageReaction" WHERE "messageId" = ${r.messageId} AND "reaction" = ${r.reaction} AND "reactorGhii" = ${r.reactorGhii}`.execute(db);
    touched++;
  }
  return touched;
}

/**
 * Take the account's name out of the values of other people's records. Returns the rows touched.
 * `holderSince` is for the pass after the erasure's commit, like eraseNamedPlacesDb: each part locks its
 * rows and only then asks since when a new holder has the name.
 */
export async function eraseNamesInOthersRecordsDb(
  db: Kysely<DB>, name: string, ghiis: string[], pseudonym: string, holderSince?: HolderSince,
): Promise<number> {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  const patterns = namePatterns(name, ghiis);
  const whoNow: WhoNow = async rows => {
    const since = rows && holderSince ? await holderSince() : null;
    return { who: erasedNames(name, ghiis, pseudonym, since), since };
  };
  return await eraseMarksDb(db, patterns, whoNow)
    + await eraseLabelNamesDb(db, exact, suffixPatterns, patterns, whoNow)
    + await eraseApprovalNamesDb(db, exact, suffixPatterns, patterns, whoNow)
    + await eraseMessageMarksDb(db, exact, whoNow)
    + await eraseContactLinksDb(db, exact, whoNow)
    + await eraseEventNamesDb(db, name, ghiis, whoNow)
    + await eraseForkSourcesDb(db, name, ghiis, whoNow);
}
