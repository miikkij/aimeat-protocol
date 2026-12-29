/**
 * @file scripts/check-runtime-read-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A database read whose TABLE is decided while the program runs, rather than written
 *   down, must be listed here with a reason.
 *
 *   WHY. On 2026-09-03 a deleted memory record was hidden on fifteen read paths and returned by the
 *   sixteenth. That one was the full-text search, written as `FROM ${ftsTable} JOIN memory m …` with
 *   the table passed in as an argument. Nothing in the file says `memory_fts`, so nothing in the
 *   file looks like it needs the filter its fifteen siblings have — and the same property that hid
 *   it from review hid it from the first version of the audit that went looking.
 *
 *   That is the whole of what this gate watches. It is not a rule about filters, because a query
 *   whose target cannot be known by reading cannot be checked by reading either. It is a rule about
 *   NUMBER: there is one of these in the storage layer, one is enough, and a second must be a
 *   decision somebody wrote down rather than a line that slipped in.
 *
 *   A new entry is not forbidden. It is listed, with a sentence saying what makes this query safe.
 * @structure ALLOWED — the ones that exist, each with its reason. main(): report, and fail on a new one.
 * @usage
 *   cd aimeat && pnpm check:runtime-read-targets            # report
 *   cd aimeat && pnpm check:runtime-read-targets --strict   # the CI gate
 * @version-history
 *   v1.9.0 — 2026-12-29 — Three more members, the restore of one account (SQLite), whose tables come from
 *     the fixed ACCOUNT_TABLES list, never input.
 *   v1.13.0 — 2026-12-28 — Two more members, the clauses that leave withheld items out of the question whether
 *     an anonymous visitor reads a record (SQLite): they read a quoted JSON list with json_each, no table.
 *   v1.12.0 — 2026-12-26 — Ten more members (SQLite and Postgres): the erased name in the usage rows, event
 *     lines and app manifests of others, and the count of rows older erasures left; every table comes from
 *     a fixed list in storage/, never input.
 *   v1.11.0 — 2026-12-26 — One more member, the restore's reading of the rights the present database holds,
 *     whose tables come from the fixed RIGHTS list, never input.
 *   v1.10.0 — 2026-12-26 — One more member, the replacement of an erased name in who archived, deleted or
 *     invited (Postgres), whose tables come from the fixed DOER_COLUMNS list (security review portion 59).
 *   v1.9.0 — 2026-12-25 — Two more members, the account erasure's search for agents and apps removed earlier
 *     (SQLite and Postgres), whose tables come from the fixed ERASED_ACCOUNT_RECORDS list, never input.
 *   v1.8.0 — 2026-12-25 — Two more members, the search for what removed ecosystem apps left in accounts
 *     erased earlier (SQLite and Postgres), whose tables come from the same fixed list, never input.
 *   v1.7.0 — 2026-12-25 — Two more members, the account erasure's search for removed ecosystem apps (SQLite
 *     and Postgres), whose tables come from the fixed REMOVED_APP_COLUMNS list, never input.
 *   v1.6.0 — 2026-12-24 — Three more members, the full backup and its restore (Postgres): a sequence's
 *     position, the row count of a table just written, and the migration ledger; no name is a request's.
 *   v1.5.0 — 2026-12-23 — One more member, the money calls of federated use (SQLite), whose table is the
 *     hot usage table or its archive, never input.
 *   v1.4.0 — 2026-12-04 — One more member, the AIMEAT group reads by a list of ids (SQLite), whose table
 *     and column come from the closed ChunkTarget type, never input.
 *   v1.3.0 — 2026-11-08 — Two more members, the account erasure's receiver-principal search (SQLite and
 *     Postgres), whose table comes from the fixed RECEIVER_PRINCIPAL_COLUMNS list, never input.
 *   v1.2.0 — 2026-11-05 — Two more members, the re-encrypt job's sealed column listing (SQLite and
 *     Postgres), whose table comes from the fixed SEALED_COLUMNS map, never input.
 *   v1.1.0 — 2026-09-26 — Two more members, both the visit-retention fold (SQLite and Postgres), whose
 *     table is one of a typed pair, never input.
 *   v1.0.0 — 2026-09-04 — Initial, after the read-path audit found this class has exactly one member.
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPaths, PARAMETERISED } from './inventory/read-paths.js';
import { srcProgram } from './inventory/program.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const AIMEAT = resolve(HERE, '..');

/**
 * The run-time-chosen read targets that exist, and why each is safe.
 *
 * Keyed by `file:function`, not by line, so ordinary edits above them do not churn this list.
 */
const ALLOWED: Record<string, string> = {
    'src/storage/providers/sqlite/repos/memory.ts:sql':
        'The full-text search picks between memory_fts (live rows) and memory_archive_fts (archived '
        + 'ones), which is why the table is an argument. It names `m.deletedAt IS NULL` itself — the '
        + 'clause it was missing when a deleted record came back from a text search on 2026-09-03.',
    'src/storage/providers/sqlite/methods/ai-provenance.ts:out':
        'No table is chosen: the FROM is json_each over the node\'s own list of withheld items '
        + '(storage/withheld-links.ts), written into the statement as quoted JSON text with its quotes '
        + 'doubled, and the column is a literal in publiclyLinked(). Nothing comes from a request. Written 2026-12-28.',
    'src/storage/providers/sqlite/methods/ai-provenance.ts:outUnder':
        'As out() beside it, for the lists that name the start of a key: json_each over the node\'s own '
        + 'withheld list, and a literal column. Written 2026-12-28.',
    'src/storage/providers/sqlite/repos/usage.ts:ids':
        'The visit-retention fold runs one statement on the hot usage table and on its archive, so the '
        + 'table is an argument typed as exactly those two names (usage_calls | usage_calls_archive), '
        + 'never input. Its filter is NAMED_OPEN, the one clause both tables share. Written 2026-09-25.',
    'src/storage/providers/sqlite/repos/usage.ts:rows':
        'The money calls of federated use are read from the hot usage table and from its archive with one '
        + 'statement, so the table is an argument taken from the fixed OWNER_USAGE_TABLES.calls pair, '
        + 'never input. Its own WHERE names the surface, the unit and the money. Written 2026-12-23.',
    'src/storage/providers/postgres-kysely/methods/usage.ts:picked':
        'The Postgres twin of the visit-retention fold: the table is typed as exactly UsageCall | '
        + 'UsageCallArchive and passed through sql.table(), never input; the filter is NAMED_OPEN, the '
        + 'same clause as the SQLite fold. Written 2026-09-25.',
    'src/storage/providers/sqlite/methods/sealed-columns.ts:rows':
        'The data key re-encrypt job lists one sealed column a page at a time. The table, its id columns '
        + 'and the column come only from the fixed SEALED_COLUMNS map in '
        + 'storage/repositories/sealed-column.repository.ts, keyed by a closed type, never from input; '
        + 'memory rows name `deletedAt IS NULL` themselves. The rows are resealed and never shown. '
        + 'Written 2026-11-05 (codebase analysis 2026-11-03, decision 4a of 2026-11-05).',
    'src/storage/providers/postgres-kysely/methods/sealed-columns.ts:r':
        'The Postgres twin of the re-encrypt job listing: the table comes from the fixed SEALED_COLUMNS '
        + 'map through sql.table(), never input, with the same deletedAt filter for memory rows. '
        + 'Written 2026-11-05 (codebase analysis 2026-11-03, decision 4a of 2026-11-05).',
    'src/storage/providers/sqlite/methods/package-distribution.ts:inChunks':
        'An AIMEAT group read by a list of ids runs one IN query per chunk of ids, so the statement is '
        + 'built per chunk. The table and its key column are one closed type (ChunkTarget: the groups by '
        + 'id, their packages by groupId, the served marks by nodeId), never input, and the ids are bound '
        + 'parameters. None of the three tables has a deletedAt column. Written 2026-12-04.',
    'src/storage/providers/sqlite/repos/account-records-erasure.ts:rows':
        'Account erasure finds the erased person\'s receiver principals (receiver:<name>/…@<node>) in the '
        + 'writer and reader columns that name one. The table and column come only from the fixed '
        + 'RECEIVER_PRINCIPAL_COLUMNS list in storage/erased-account-records.ts, never from input, and the '
        + 'pattern is escaped. No deletedAt filter on purpose: an erasure renames deleted rows too. The '
        + 'values are only renamed to the pseudonym, never shown. Written 2026-11-08 (secaudit2026nov08b round 15).',
    'src/storage/providers/postgres-kysely/methods/account-records-erasure.ts:r':
        'The Postgres twin of the erasure\'s receiver-principal search: the table comes from the fixed '
        + 'RECEIVER_PRINCIPAL_COLUMNS list through sql.table() and the column through sql.ref(), never '
        + 'input; deleted rows are included as in SQLite. Written 2026-11-08 (secaudit2026nov08b round 15).',
    'src/storage/providers/sqlite/repos/account-records-erasure.ts:lookup':
        'Account erasure finds the agents and apps the person removed earlier by where they are still named. '
        + 'The tables and columns come only from the fixed ERASED_ACCOUNT_RECORDS list in '
        + 'storage/erased-account-records.ts, never from input, and the pattern is escaped and bound. No '
        + 'deletedAt filter on purpose: an erasure takes deleted rows too. Only the identity is read, and '
        + 'it is not shown. Written 2026-12-25.',
    'src/storage/providers/postgres-kysely/methods/account-records-erasure.ts:lookups':
        'The Postgres twin of the erasure\'s search for removed agents and apps: the tables come from the '
        + 'fixed ERASED_ACCOUNT_RECORDS list through sql.table() and the columns through sql.ref(), never '
        + 'input; deleted rows are included as in SQLite. Written 2026-12-25.',
    'src/storage/providers/postgres-kysely/methods/names-left-in-others.ts:renameDoersOfDb':
        'An erased account\'s name is replaced where it says who archived, deleted or invited. The tables and '
        + 'columns come only from the fixed DOER_COLUMNS list in storage/names-left.ts through sql.table() and '
        + 'sql.ref(), never from input, and the names are bound. No deletedAt filter on purpose: the name goes '
        + 'from deleted rows too. Only the row\'s id and time are read, and neither is shown. Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/seller-names-erasure.ts:found':
        'Account erasure finds the calls of others that name the erased person\'s product or app. The table comes '
        + 'only from the fixed SELLER_USAGE_TABLES list in storage/erased-seller-names.ts, never from input, and '
        + 'the names are bound. The usage tables have no deletedAt column. The rows are only renamed, never '
        + 'shown. Written 2026-12-26.',
    'src/storage/providers/postgres-kysely/methods/seller-names-erasure.ts:renameSellerInUsageDb':
        'The Postgres twin of the same search in the usage rows: the table comes from the fixed '
        + 'SELLER_USAGE_TABLES list through sql.table(), never from input, and the names are bound. '
        + 'Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/seller-names-erasure.ts:rows':
        'Account erasure finds the event lines of others that name the erased person. The table comes only from '
        + 'the fixed EVENT_TABLES pair in storage/erased-seller-names.ts (the event log and its archive), never '
        + 'from input, and the patterns are escaped and bound. Neither table has a deletedAt column. The lines '
        + 'are only rewritten, never shown. Written 2026-12-26.',
    'src/storage/providers/postgres-kysely/methods/seller-names-erasure.ts:eraseEventNamesDb':
        'The Postgres twin of the same search in the event lines: the table comes from the fixed EVENT_TABLES '
        + 'pair through sql.table(), never from input, and the patterns are bound. Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/seller-names-erasure.ts:find':
        'Account erasure finds the apps and drafts of others whose manifest names the erased person. The table is '
        + 'typed as exactly apps | app_drafts and its time column comes from the same fixed pair, never from '
        + 'input; the name is bound. Hidden and archived versions are read on purpose, because the name goes '
        + 'from them too. Only the manifest\'s names are read, and they are not shown. Written 2026-12-26.',
    'src/storage/providers/postgres-kysely/methods/seller-names-erasure.ts:eraseForkSourcesDb':
        'The Postgres twin of the same search in the manifests: the table is one of the literal pair App and '
        + 'AppDraft through sql.table(), never from input, and the names are bound. Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/rows-left.ts:groupsOf':
        'The count of rows that older account erasures left, by account name. The table, column and time come '
        + 'only from the fixed LEFT_ROW_PARTS list in storage/rows-left.ts, and the part a caller names is '
        + 'looked up in that list. No deletedAt filter on purpose: an erasure takes deleted rows too. The answer '
        + 'holds account names, counts and times, for the operator only. Written 2026-12-26.',
    'src/storage/providers/postgres-kysely/methods/rows-left.ts:groupsOf':
        'The Postgres twin of the same count: the table and the columns come from the fixed LEFT_ROW_PARTS list '
        + 'through sql.table() and sql.ref(), never from input; deleted rows are included as in SQLite. '
        + 'Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/rows-left.ts:rows':
        'The count of rows that older account erasures left reads the event log one page of ids at a time. The '
        + 'table comes only from the fixed EVENT_TABLES pair in storage/erased-seller-names.ts, never from '
        + 'input, and the page cursor is bound. Written 2026-12-26.',
    'src/storage/providers/postgres-kysely/methods/rows-left.ts:eventPageDb':
        'The count of rows that older account erasures left reads the event log one page of ids at a time. '
        + 'The table comes only from the fixed EVENT_TABLES pair in storage/erased-seller-names.ts (the event '
        + 'log and its archive) through sql.table(), never from input, and the page cursor is bound. Neither '
        + 'table has a deletedAt column. The answer holds account names, counts and times, for the operator '
        + 'only. Written 2026-12-26.',
    'src/storage/providers/sqlite/repos/eco-app-erasure.ts:lookup':
        'Account erasure finds the ecosystem apps the person removed earlier by where they are still named. '
        + 'The tables and columns come only from the fixed REMOVED_APP_COLUMNS list in '
        + 'storage/removed-app-columns.ts, never from input, and the pattern is escaped and bound. No '
        + 'deletedAt filter on purpose: an erasure takes deleted rows too. Only the identity is read, and '
        + 'it is not shown. Written 2026-12-25 (security review portion 54).',
    'src/storage/providers/postgres-kysely/methods/identity-erasure.ts:lookups':
        'The Postgres twin of the erasure\'s search for removed ecosystem apps: the tables come from the '
        + 'fixed REMOVED_APP_COLUMNS list through sql.table() and the columns through sql.ref(), never '
        + 'input; deleted rows are included as in SQLite. Written 2026-12-25 (security review portion 54).',
    'src/storage/providers/sqlite/methods/erased-app-remains.ts:rows':
        'The search for what removed ecosystem apps left in accounts erased earlier reads the identity '
        + 'columns of the fixed REMOVED_APP_COLUMNS list in storage/removed-app-columns.ts, never a name '
        + 'from input; the node id and the owner are bound parameters. No deletedAt filter on purpose: an '
        + 'erasure takes deleted rows too. Only the identity is read. Written 2026-12-25 (security review '
        + 'portions 53 and 54).',
    'src/storage/providers/postgres-kysely/methods/erased-app-remains.ts:listRemovedAppIdentities':
        'The Postgres twin of the same search: the tables come from the fixed REMOVED_APP_COLUMNS list '
        + 'through sql.table() and the columns through sql.ref(), never input; deleted rows are included '
        + 'as in SQLite. Written 2026-12-25 (security review portions 53 and 54).',
    'src/storage/providers/sqlite/repos/usage.ts:ownerUsageRows':
        'An account\'s data export reads every usage call and AI usage event the erasure deletes, hot '
        + 'and archived, one (ts, id) page at a time. The table comes only from the fixed '
        + 'OWNER_USAGE_TABLES map (usage_calls, agent_usage_event and their archives), keyed by a closed '
        + 'type, never input; the owner and the page cursor are bound parameters. No NAMED_OPEN filter '
        + 'on purpose: the export hands the person every row held about them. Written 2026-12-14 (M4 '
        + 'security review decision 4).',
    'src/storage/backup/pg-schema.ts:readPgSchema':
        'A full backup reads the position of every sequence of the node\'s own schema. The names come from '
        + 'this database\'s catalog in the same function and pass through quoteIdent(), never input; a '
        + 'sequence holds a counter and no person\'s row. Written 2026-12-24.',
    'src/storage/backup/pg-restore.ts:written':
        'A restore counts the rows of the table it has just filled and compares them with the count in '
        + 'the backup. The table is one the restore itself created in the same transaction, quoted with '
        + 'quoteIdent(); only the operator restores. No deletedAt filter on purpose: a backup holds '
        + 'every row, deleted ones too, and only the number is read. Written 2026-12-24.',
    'src/storage/backup/pg-restore.ts:names':
        'A restore reads the migration ledger it has just written, to refuse a backup from a newer '
        + 'version. The table is the constant LEDGER of the same file (_kysely_migrations), never '
        + 'input; the ledger holds file names. Written 2026-12-24.',
    'src/storage/backup/rights-db.ts:rows':
        'A restore reads which rights the present database holds, to keep the ended ones ended. The '
        + 'tables, columns and conditions come only from the fixed RIGHTS list in '
        + 'storage/backup/ended-rights.ts, never input, and pass through quoteIdent(); only the operator '
        + 'restores. Deleted memory rows are read on purpose, because a deleted record is an ended right. '
        + 'The rows are written back or compared and never shown. Written 2026-12-25.',
    'src/storage/backup/account-stage.ts:each':
        'A restore of one account reads that account\'s rows out of the unpacked backup, never the live '
        + 'database. The tables and columns come only from the fixed ACCOUNT_TABLES list in '
        + 'storage/backup/account-tables.ts and the backup\'s own catalog, and pass through quoteIdent(); '
        + 'only the operator restores. Deleted rows are read on purpose, to count what was in the bin. '
        + 'Written 2026-12-29.',
    'src/storage/backup/account-stage.ts:stageFromSqlite':
        'The same reading counts the rows of agents the account no longer has. The table is one of the '
        + 'fixed ACCOUNT_TABLES list, never input, and only the number is kept. Written 2026-12-29.',
    'src/storage/backup/account-present.ts:one':
        'A restore of one account asks whether a row of the backup is in the database now. The table and '
        + 'columns come only from the fixed ACCOUNT_TABLES list, never input, and pass through '
        + 'quoteIdent(). Deleted rows are found on purpose: a record in the bin is one that is missing. '
        + 'Its state and digest are compared and no content is shown. Written 2026-12-29.',
};

export function main(): boolean {
    const found = readPaths(srcProgram().files, AIMEAT)
        .filter(p => p.target === PARAMETERISED)
        // One query can be matched more than once inside the same function; the function is the unit.
        .filter((p, i, all) => all.findIndex(q => q.file === p.file && q.fn === p.fn) === i);

    console.log('');
    console.log('  Reads whose table is chosen while the program runs');
    console.log('  ' + '─'.repeat(62));
    console.log(`  found   ${String(found.length).padStart(3)}`);
    console.log(`  listed  ${String(Object.keys(ALLOWED).length).padStart(3)}`);
    console.log('');

    const unlisted = found.filter(p => ALLOWED[`${p.file}:${p.fn}`] === undefined);
    const stale = Object.keys(ALLOWED).filter(k => !found.some(p => `${p.file}:${p.fn}` === k));

    if (unlisted.length > 0) {
        console.log('  NOT LISTED — a query nobody can check by reading it:');
        for (const p of unlisted) console.log(`    ${p.file}:${p.line}  in ${p.fn}()`);
        console.log('');
        console.error('✖ A read that picks its table at run time never passes through the filter its');
        console.error('  siblings share, and no reader or scanner can see which table it means. If this');
        console.error('  one is right, add it to ALLOWED in this script with a sentence saying why.');
        return false;
    }

    if (stale.length > 0) {
        console.log(`  ✓ ${stale.length} listed entr${stale.length === 1 ? 'y is' : 'ies are'} gone. Remove from ALLOWED to lock the gain in:`);
        for (const k of stale) console.log(`    ${k}`);
        return true;
    }

    console.log('  ✓ every run-time-chosen read target is listed with a reason');
    return true;
}

// Runs only when invoked as the script: check-invariants imports main() and runs the five
// program-reading gates in one process against one compiler program.
const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && !main() && process.argv.includes('--strict')) process.exit(1);
