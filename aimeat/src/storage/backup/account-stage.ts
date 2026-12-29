/**
 * @file src/storage/backup/account-stage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads ONE account's rows out of a backup of the whole server into a small SQLite file of
 *   their own, so that the comparison and the restore read them as often as they need without the backup.
 *   Nothing of another account is written into it, except the count of what an earlier agent of the same
 *   account held.
 *
 *   A backup of PostgreSQL is read as it streams, table by table in the order of their names, which puts
 *   the account's apps (AppIdentity) before what the apps' spaces hold (AppRow, Memory, StorageFile). A
 *   backup of SQLite is the database file itself: it is unpacked beside the stage, asked, and removed.
 *
 *   Values stay in the form the backup has them: text on PostgreSQL (pg-backup.ts fixTextForm), SQLite's
 *   own on SQLite. Bytes are a column of their own.
 * @structure Cell · Cells · StagedRow · StageAccount · AccountStage: open · put · rows · unit · bytes · count · close ·
 *   stageFromPg(source, stage, who) · stageFromSqlite(file, stage, who)
 * @usage
 *   const stage = AccountStage.open(join(dir, 'rows.db'));
 *   const found = await stageFromPg(source, stage, who);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import Database from 'better-sqlite3';
import { ACCOUNT_TABLES, type AccountTable, type AccountTableId, type HeldBy } from './account-tables.js';
import { readBytes, type RestoreSource } from './pg-restore.js';
import { quoteIdent } from './pg-schema.js';

export type Cell = string | number | null;
export type Cells = Record<string, Cell>;

/** One row of the account as the backup has it. `at` finds its bytes. */
export interface StagedRow { at: number; key: string; unit: string; cells: Cells; size: number }

/** Whose rows are read. `apps` grows while the backup's own list of the account's apps is read. */
export interface StageAccount {
  owner: string;
  ghii: string;
  identities: ReadonlySet<string>;
  apps: Set<string>;
  organisms: ReadonlySet<string>;
}

/** What the backup says of the account itself. */
export interface StageFound {
  /** When the account of this name was made, as the backup has it. Null when it has none. */
  made: Cell;
  /** Rows of an agent or an outside app of the account that is not here any more. */
  removed_agents: number;
  /** When each of the account's agents was made, as the backup has it. */
  agents: Map<string, Cell>;
  /** The active members, at the time of the backup, of each organism whose only member is the account now. */
  members: Map<string, Set<string>>;
}

/** Rows between two pauses for the server's other work. */
const PAUSE_ROWS = 500;
const pause = (): Promise<void> => new Promise(r => { setImmediate(r); });

/** Two parts of a key never run together: a key is written as a JSON list. */
export const keyOf = (cells: Cells, columns: readonly string[]): string => JSON.stringify(columns.map(c => (cells[c] === undefined || cells[c] === null ? null : String(cells[c]))));

export class AccountStage {
  private constructor(private readonly db: Database.Database, /** 0: the rows are of a PostgreSQL backup, 1: of SQLite. */ readonly side: 0 | 1) {}

  static open(path: string, side: 0 | 1): AccountStage {
    const db = new Database(path);
    // Made again from the backup when it is lost, so nothing here waits for the disk.
    db.pragma('journal_mode = OFF');
    db.pragma('synchronous = OFF');
    db.exec('CREATE TABLE staged (n INTEGER PRIMARY KEY, id TEXT NOT NULL, k TEXT NOT NULL, unit TEXT NOT NULL, cells TEXT NOT NULL, bytes BLOB); CREATE INDEX staged_unit ON staged (id, unit)');
    return new AccountStage(db, side);
  }

  put(t: AccountTable, cells: Cells, bytes: Buffer | null): void {
    this.db.prepare('INSERT INTO staged (id, k, unit, cells, bytes) VALUES (?, ?, ?, ?, ?)')
      .run(t.id, keyOf(cells, t.key[this.side]), keyOf(cells, t.unit), JSON.stringify(cells), bytes);
  }

  private read(r: { n: number; k: string; unit: string; cells: string; size: number | null }): StagedRow {
    return { at: r.n, key: r.k, unit: r.unit, cells: JSON.parse(r.cells) as Cells, size: r.size ?? 0 };
  }

  /** The rows of one table in parts, so a large account is never in memory at once. */
  *rows(id: AccountTableId, part = 200): Generator<StagedRow[]> {
    const next = this.db.prepare('SELECT n, k, unit, cells, length(bytes) AS size FROM staged WHERE id = ? AND n > ? ORDER BY n LIMIT ?');
    for (let after = 0; ;) {
      const found = (next.all(id, after, part) as Parameters<typeof this.read>[0][]).map(r => this.read(r));
      if (found.length === 0) return;
      after = found[found.length - 1].at;
      yield found;
    }
  }

  /** The rows of one table that belong to one thing. */
  unit(id: AccountTableId, unit: string): StagedRow[] {
    return (this.db.prepare('SELECT n, k, unit, cells, length(bytes) AS size FROM staged WHERE id = ? AND unit = ? ORDER BY n').all(id, unit) as Parameters<typeof this.read>[0][]).map(r => this.read(r));
  }

  bytes(at: number): Buffer | null {
    return (this.db.prepare('SELECT bytes FROM staged WHERE n = ?').get(at) as { bytes: Buffer | null } | undefined)?.bytes ?? null;
  }

  /** Take out every row these identities hold. Answers how many. */
  dropHeldBy(identities: readonly string[]): number {
    return this.db.prepare(`DELETE FROM staged WHERE json_extract(cells, '$.ownerGaii') IN (SELECT value FROM json_each(?))`).run(JSON.stringify(identities)).changes;
  }

  /** Take out the workspace rows of an organism that none of these identities made. */
  dropRowsOfOthers(organismId: string, identities: readonly string[]): void {
    this.db.prepare(`DELETE FROM staged WHERE id = 'workspace_row' AND json_extract(cells, '$.organismId') = ?
      AND coalesce(json_extract(cells, '$.createdBy'), '') NOT IN (SELECT value FROM json_each(?))`).run(organismId, JSON.stringify(identities));
  }

  rewrite(at: number, cells: Cells): void { this.db.prepare('UPDATE staged SET cells = ? WHERE n = ?').run(JSON.stringify(cells), at); }

  begin(): void { this.db.exec('BEGIN'); }
  commit(): void { this.db.exec('COMMIT'); }
  close(): void { this.db.close(); }
}

const setOf = (who: StageAccount, by: HeldBy): ReadonlySet<string> => who[by];

/** A row of an app the account made says which space holds the app's content. */
function noteApp(t: AccountTable, cells: Cells, who: StageAccount): void {
  if (t.id !== 'identity') return;
  who.apps.add(`app:${String(cells.appId)}`);
  who.apps.add(`app:${String(cells.appId)}~draft`);
}

function noteMember(found: StageFound, organismId: string, member: string): void {
  found.members.set(organismId, (found.members.get(organismId) ?? new Set<string>()).add(member));
}

const HELD_BY_AGENTS: ReadonlySet<AccountTableId> = new Set(['memory', 'file', 'app']);

/** `source` stands after the `postgres` entry. Stops before the first entry that is no table. */
export async function stageFromPg(source: RestoreSource, stage: AccountStage, who: StageAccount): Promise<StageFound> {
  const found: StageFound = { made: null, removed_agents: 0, agents: new Map(), members: new Map() };
  const byName = new Map(ACCOUNT_TABLES.map(t => [t.names[0], t]));
  for (;;) {
    const f = await source.peek();
    if (f?.kind !== 'entry' || f.value.t !== 'table') return found;
    await source.next();
    const name = String(f.value.name);
    const columns = f.value.columns as string[];
    const t = byName.get(name);
    const take = (row: Array<string | null>, late: Map<string, Buffer>): void => {
      if (name === 'Owner' && row[columns.indexOf('name')] === who.owner) found.made = row[columns.indexOf('createdAt')];
      const at = (column: string) => row[columns.indexOf(column)] ?? '';
      if (name === 'Agent' && who.identities.has(at('gaii'))) found.agents.set(at('gaii'), at('createdAt'));
      if (name === 'OrganismMembership' && at('status') === 'active' && who.organisms.has(at('organismId'))) noteMember(found, at('organismId'), at('ghii'));
      if (!t) return;
      if (!t.mine.some(([column, by]) => setOf(who, by).has(at(column)))) {
        if (HELD_BY_AGENTS.has(t.id) && at('ownerGaii').endsWith(`#${who.ghii}`)) found.removed_agents++;
        return;
      }
      const cells: Cells = {};
      columns.forEach((c, i) => { if (c !== t.bytes) cells[c] = row[i]; });
      const inline = t.bytes ? row[columns.indexOf(t.bytes)] : null;
      const bytes = t.bytes ? late.get(t.bytes) ?? (inline === null ? null : Buffer.from(inline.slice(2), 'hex')) : null;
      stage.put(t, cells, bytes);
      noteApp(t, cells, who);
    };
    stage.begin();
    for (;;) {
      const r = await source.next();
      if (r?.kind !== 'entry') throw new Error(`the rows of ${name} in the backup are not whole`);
      if (r.value.t === 'table-end') break;
      if (r.value.t === 'rows') { for (const row of r.value.rows as Array<Array<string | null>>) take(row, new Map()); continue; }
      if (r.value.t !== 'row') throw new Error(`unexpected entry in the rows of ${name}: ${r.value.t}`);
      const late = new Map<string, Buffer>();
      for (const [i, length] of r.value.bytes as Array<[number, number]>) late.set(columns[i], await readBytes(source, length));
      take(r.value.row as Array<string | null>, late);
    }
    stage.commit();
  }
}

/** `file` is the database of the backup, unpacked. */
export async function stageFromSqlite(file: string, stage: AccountStage, who: StageAccount): Promise<StageFound> {
  const db = new Database(file, { readonly: true });
  try {
    const columnsOf = (table: string) => (db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>).map(c => c.name);
    const made = (db.prepare('SELECT createdAt FROM owners WHERE name = ?').get(who.owner) as { createdAt: Cell } | undefined)?.createdAt ?? null;
    let removed = 0;
    for (const t of ACCOUNT_TABLES) {
      const columns = columnsOf(t.names[1]);
      // A backup from before the table was made.
      if (columns.length === 0) continue;
      const where = t.mine.map(([column]) => `${quoteIdent(column)} IN (SELECT value FROM json_each(?))`).join(' OR ');
      const sets = t.mine.map(([, by]) => JSON.stringify([...setOf(who, by)]));
      const each = db.prepare(`SELECT ${columns.map(quoteIdent).join(', ')} FROM ${quoteIdent(t.names[1])} WHERE ${where}`).iterate(...sets) as IterableIterator<Record<string, Cell | Buffer>>;
      stage.begin();
      let n = 0;
      for (const row of each) {
        const bytes = t.bytes ? row[t.bytes] : null;
        if (t.bytes) delete row[t.bytes];
        stage.put(t, row as Cells, Buffer.isBuffer(bytes) ? bytes : bytes === null || bytes === undefined ? null : Buffer.from(String(bytes)));
        noteApp(t, row as Cells, who);
        if (++n % PAUSE_ROWS === 0) await pause();
      }
      stage.commit();
      if (HELD_BY_AGENTS.has(t.id)) {
        const tail = `#${who.ghii}`;
        removed += (db.prepare(`SELECT count(*) AS n FROM ${quoteIdent(t.names[1])} WHERE substr(ownerGaii, ?) = ? AND ownerGaii NOT IN (SELECT value FROM json_each(?))`)
          .get(-tail.length, tail, JSON.stringify([...who.identities])) as { n: number }).n;
      }
    }
    const found: StageFound = { made, removed_agents: removed, agents: new Map(), members: new Map() };
    for (const a of db.prepare('SELECT gaii, createdAt FROM agents WHERE gaii IN (SELECT value FROM json_each(?))').all(JSON.stringify([...who.identities])) as Array<{ gaii: string; createdAt: Cell }>) found.agents.set(a.gaii, a.createdAt);
    for (const m of db.prepare(`SELECT organismId, ghii FROM organism_memberships WHERE status = 'active' AND organismId IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify([...who.organisms])) as Array<{ organismId: string; ghii: string }>) noteMember(found, m.organismId, m.ghii);
    return found;
  } finally { db.close(); }
}

