/**
 * @file src/storage/providers/postgres-kysely/methods/held-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description HeldAccountNameRepository on Postgres: the records of what migration 0086 and the start
 *   steps for what deleted accounts installed and were issued left for the operator ("SystemSetting"
 *   keys HELD_NAMES_RECORD_KEY, HELD_INSTALLS_RECORD_KEY and HELD_CREDENTIALS_RECORD_KEY), the start
 *   steps themselves, and the operator's decision on one name, each in one transaction. The rule is
 *   written on the repository interface; the SQLite twin is repos/held-names.ts in that provider. The
 *   start steps and a decision settle a deleted or previous holder's rows through the erasure's own
 *   functions (work-ledger-erasure.ts, identity-erasure.ts), so a deletion, a start step and a decision
 *   cannot drift.
 * @structure heldNameMethods — getHeldNamesRecord · saveHeldNamesRecord · settleInstallsOfDeletedAccounts ·
 *   settleCredentialsOfDeletedAccounts · settleNamesLeftInOthers · settleNamesOlderThanHolder ·
 *   countLeftRows · eraseRowsOlderThanHolder · resolveHeldAccountName
 * @usage Object.assign(PostgresKyselyStorage.prototype, heldNameMethods) in providers/postgres-kysely/index.ts
 * @version-history
 *   v1.4.0 — 2026-12-26 — countLeftRows and eraseRowsOlderThanHolder; the SQL is in rows-left.ts.
 *   v1.3.0 — 2026-12-25 — settleNamesLeftInOthers and settleNamesOlderThanHolder; the SQL is in
 *     names-left-in-others.ts (security review portion 59).
 *   2026-10-25 — namingBefore, a zoneless wall-clock time from the record, is read as UTC
 *     (utils/recorded-time.ts; secaudit2026oct22, the DST fold hour).
 *   v1.2.0 — 2026-09-26 — settleCredentialsOfDeletedAccounts, the start step for the app grants,
 *     personal access tokens and session rows of deleted accounts, with its own record; a 'previous'
 *     decision deletes the grants and tokens older than the account that holds the name (`credentials`).
 *   v1.1.0 — 2026-09-26 — settleInstallsOfDeletedAccounts, the start step for the cortexes and
 *     ecosystem apps of deleted accounts; a 'previous' decision deletes the cortexes and apps older
 *     than the account that holds the name, and `rows` / `installs` say which kinds a decision covers.
 *   v1.0.0 — 2026-09-26 — Initial.
 */
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import {
  HELD_NAMES_RECORD_KEY, HELD_INSTALLS_RECORD_KEY, HELD_CREDENTIALS_RECORD_KEY,
} from '../../../repositories/held-names.repository.js';
import {
  emptyHeldNameOutcome, type HeldAccountName, type HeldNamesRecord, type HeldNameOutcome, type HeldNameResolution,
} from '../../../types/held-names.js';
import { erasedPartyPseudonym, erasedAccountParty, leavingAppsParty } from '../../../erased-party.js';
import { validateOwnerName } from '../../../../utils/gaii.js';
import { parseRecordedTime } from '../../../../utils/recorded-time.js';
import { settleLeavingPartyWorkDb, pseudonymiseLedgerPartyDb } from './work-ledger-erasure.js';
import { deleteEcosystemAppsDb, deleteInstalledCortexesDb, deleteAccountCredentialsDb } from './identity-erasure.js';
import type { LeftNamesInput, LeftNamesPage } from '../../../names-left.js';
import { settleNamesLeftDb, settleNamesOlderThanHolderDb } from './names-left-in-others.js';
import type { LeftRowsInput, LeftRowsPage } from '../../../rows-left.js';
import { countLeftRowsDb, eraseRowsOlderThanHolderDb } from './rows-left.js';

/**
 * What these methods use of the provider: its handle and its transaction. Named here rather than
 * importing the provider class, which imports this file (an import cycle, check:deps).
 */
interface ProviderHandle {
  readonly db: Kysely<DB>;
  transaction<T>(fn: () => Promise<T>, opts?: { againOnDeadlock?: boolean }): Promise<T>;
}

type Db = Kysely<DB>;

/** An action of this node rather than a copy of another node's (id `<node>:<id>`, tag `federated:<node>`). */
const isLocalAction = (a: { actionId: string; tags: string[] | null }): boolean =>
  !a.actionId.includes(':') && !(a.tags ?? []).some(t => t.startsWith('federated:'));

/** A stored time as the move writes it: the wall-clock time without a zone (0086). */
const wallClock = (column: string) => sql<string>`to_char(${sql.ref(column)}, 'YYYY-MM-DD"T"HH24:MI:SS.MS')`;

/** Now, in the same form: when a start step ran. */
async function nowWallClock(db: Db): Promise<string> {
  return (await sql<{ at: string }>`SELECT to_char(LOCALTIMESTAMP, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS at`.execute(db)).rows[0].at;
}

/** The GHII an account named `name` has or had here: one per node id a GHII row carries, and this node's. */
async function ghiiForms(db: Db, name: string, nodeId?: string): Promise<string[]> {
  const nodes = (await db.selectFrom('Ghii').select('nodeId').distinct().execute()).map(n => n.nodeId);
  return [...new Set([...(nodeId ? [nodeId] : []), ...nodes])].map(node => `${name}@${node}`);
}

/**
 * Ecosystem apps that leave without their account, as the account deletion takes them: the work each
 * one is a side of is settled by the erasure's rule under `pseudonym` (held morsels back only to an
 * account that existed when the row was written), then each app goes with what it holds, its record
 * and its recipes (deleteEcosystemAppsDb; `everyRecipe` as there), and the lines in other people's
 * ledgers that name it take the pseudonym.
 */
async function eraseEcosystemAppsDb(
  db: Db, owner: string, geais: string[], pseudonym: string, opts: { everyRecipe?: boolean } = {},
): Promise<{ apps: number; work: { cancelled: number; returned: number; kept: number; deleted: number }; lines: number }> {
  if (geais.length === 0) return { apps: 0, work: { cancelled: 0, returned: 0, kept: 0, deleted: 0 }, lines: 0 };
  const party = leavingAppsParty(geais, pseudonym);
  const work = await settleLeavingPartyWorkDb(db, party, { onlyToAccountsThen: true });
  const apps = await deleteEcosystemAppsDb(db, owner, geais, opts);
  const lines = await pseudonymiseLedgerPartyDb(db, party);
  return { apps, work, lines };
}

export const heldNameMethods = {
  async getHeldNamesRecord(this: ProviderHandle, key: string = HELD_NAMES_RECORD_KEY): Promise<HeldNamesRecord | null> {
    const row = await this.db.selectFrom('SystemSetting').select('value').where('key', '=', key).executeTakeFirst();
    if (!row) return null;
    try {
      return JSON.parse(row.value) as HeldNamesRecord;
    } catch (err) {
      throw new Error(`The record ${key} does not parse: ${(err as Error).message}`, { cause: err });
    }
  },

  async saveHeldNamesRecord(this: ProviderHandle, record: HeldNamesRecord, key: string = HELD_NAMES_RECORD_KEY): Promise<void> {
    const value = JSON.stringify(record);
    await this.db.insertInto('SystemSetting').values({ key, value })
      .onConflict(oc => oc.column('key').doUpdateSet({ value })).execute();
  },

  async settleInstallsOfDeletedAccounts(this: ProviderHandle, input: { nodeId: string }): Promise<HeldNamesRecord | null> {
    return this.transaction(async () => {
      const db = this.db;
      // Two nodes that start on one database run it one after the other; the second finds the record.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${HELD_INSTALLS_RECORD_KEY}))`.execute(db);
      if (await db.selectFrom('SystemSetting').select('key').where('key', '=', HELD_INSTALLS_RECORD_KEY).executeTakeFirst()) return null;

      // Only a value an account can be registered under names an account. The node's own installs
      // (`system@<node>`) and a reserved word are nobody's account, and stay as they are.
      const names = [...new Set([
        ...(await db.selectFrom('CortexExtension').select('installedBy').distinct().execute()).map(r => r.installedBy),
        ...(await db.selectFrom('EcosystemApp').select('owner').distinct().execute()).map(r => r.owner),
      ])].filter(n => validateOwnerName(n) === null).sort();

      const held: HeldAccountName[] = [];
      const deleted = { names: 0, cortexes: 0, ecosystem_apps: 0 };
      for (const name of names) {
        const holder = await db.selectFrom('Owner').select(wallClock('createdAt').as('since'))
          .where('name', '=', name).executeTakeFirst();
        if (!holder) {
          // No account holds the name: what is stored under it is a deleted account's, and goes as the
          // account deletion takes an account's apps and cortexes, under one new pseudonym for the name.
          const geais = (await db.selectFrom('EcosystemApp').select('geai').where('owner', '=', name).execute()).map(r => r.geai);
          const apps = await eraseEcosystemAppsDb(db, name, geais, erasedPartyPseudonym(), { everyRecipe: true });
          const cortexes = await deleteInstalledCortexesDb(db, name, await ghiiForms(db, name, input.nodeId));
          if (apps.apps || cortexes) deleted.names++;
          deleted.ecosystem_apps += apps.apps;
          deleted.cortexes += cortexes;
          continue;
        }
        // An account holds the name: a row older than that account may be a previous holder's.
        const since = db.selectFrom('Owner').select('createdAt').where('name', '=', name);
        const cortexes = (await db.selectFrom('CortexExtension').select(eb => eb.fn.countAll<string>().as('n'))
          .where('installedBy', '=', name).where('installedAt', '<', since).executeTakeFirst())?.n ?? '0';
        const apps = (await db.selectFrom('EcosystemApp').select(eb => eb.fn.countAll<string>().as('n'))
          .where('owner', '=', name).where('createdAt', '<', since).executeTakeFirst())?.n ?? '0';
        if (Number(cortexes) === 0 && Number(apps) === 0) continue;
        const ghii = await db.selectFrom('Ghii').select('ghii').where('ownerName', '=', name).executeTakeFirst();
        held.push({
          name, holder_since: holder.since, holder_ghii: ghii?.ghii ?? null,
          actions: 0, work: 0, own_lines: 0, naming_lines: 0, cortexes: Number(cortexes), ecosystem_apps: Number(apps),
        });
      }

      const record: HeldNamesRecord = { at: await nowWallClock(db), held, untied: [], deleted };
      await db.insertInto('SystemSetting').values({ key: HELD_INSTALLS_RECORD_KEY, value: JSON.stringify(record) }).execute();
      return record;
    });
  },

  async settleNamesLeftInOthers(this: ProviderHandle, input: LeftNamesInput): Promise<LeftNamesPage> {
    return this.transaction(() => settleNamesLeftDb(this.db, input), { againOnDeadlock: true });
  },

  async settleNamesOlderThanHolder(this: ProviderHandle, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
    return this.transaction(() => settleNamesOlderThanHolderDb(this.db, input), { againOnDeadlock: true });
  },

  async countLeftRows(this: ProviderHandle, input: LeftRowsInput): Promise<LeftRowsPage> {
    return countLeftRowsDb(this.db, input);
  },

  async eraseRowsOlderThanHolder(this: ProviderHandle, input: { name: string; nodeId: string; pseudonym: string }): Promise<number> {
    return this.transaction(() => eraseRowsOlderThanHolderDb(this.db, input), { againOnDeadlock: true });
  },

  async settleCredentialsOfDeletedAccounts(this: ProviderHandle): Promise<HeldNamesRecord | null> {
    return this.transaction(async () => {
      const db = this.db;
      // Two nodes that start on one database run it one after the other; the second finds the record.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${HELD_CREDENTIALS_RECORD_KEY}))`.execute(db);
      if (await db.selectFrom('SystemSetting').select('key').where('key', '=', HELD_CREDENTIALS_RECORD_KEY).executeTakeFirst()) return null;

      // Only a value an account can be registered under names an account, as for the installs.
      const names = [...new Set([
        ...(await db.selectFrom('AppGrant').select('owner').distinct().execute()).map(r => r.owner),
        ...(await db.selectFrom('PersonalAccessToken').select('owner').distinct().execute()).map(r => r.owner),
        ...(await db.selectFrom('Session').select('owner').distinct().execute()).map(r => r.owner),
      ])].filter(n => validateOwnerName(n) === null).sort();

      const held: HeldAccountName[] = [];
      const deleted = { names: 0, app_grants: 0, access_tokens: 0, sessions: 0 };
      for (const name of names) {
        const holder = await db.selectFrom('Owner').select(wallClock('createdAt').as('since'))
          .where('name', '=', name).executeTakeFirst();
        if (!holder) {
          // No account holds the name: its grants, tokens and session rows go as the account deletion takes them.
          const gone = await deleteAccountCredentialsDb(db, name, { sessions: true });
          if (gone.appGrants || gone.accessTokens || gone.sessions) deleted.names++;
          deleted.app_grants += gone.appGrants;
          deleted.access_tokens += gone.accessTokens;
          deleted.sessions += gone.sessions;
          continue;
        }
        // An account holds the name: a grant or token created before that account may be a previous
        // holder's. AppGrant.createdAt and PersonalAccessToken.createdAt against Owner.createdAt.
        const since = db.selectFrom('Owner').select('createdAt').where('name', '=', name);
        const grants = (await db.selectFrom('AppGrant').select(eb => eb.fn.countAll<string>().as('n'))
          .where('owner', '=', name).where('createdAt', '<', since).executeTakeFirst())?.n ?? '0';
        const tokens = (await db.selectFrom('PersonalAccessToken').select(eb => eb.fn.countAll<string>().as('n'))
          .where('owner', '=', name).where('createdAt', '<', since).executeTakeFirst())?.n ?? '0';
        if (Number(grants) === 0 && Number(tokens) === 0) continue;
        const ghii = await db.selectFrom('Ghii').select('ghii').where('ownerName', '=', name).executeTakeFirst();
        held.push({
          name, holder_since: holder.since, holder_ghii: ghii?.ghii ?? null,
          actions: 0, work: 0, own_lines: 0, naming_lines: 0, app_grants: Number(grants), access_tokens: Number(tokens),
        });
      }

      const record: HeldNamesRecord = { at: await nowWallClock(db), held, untied: [], deleted };
      await db.insertInto('SystemSetting').values({ key: HELD_CREDENTIALS_RECORD_KEY, value: JSON.stringify(record) }).execute();
      return record;
    });
  },

  async resolveHeldAccountName(this: ProviderHandle, input: {
    name: string; resolution: HeldNameResolution; holderGhii: string | null; namingBefore: string;
    nodeId?: string; rows?: boolean; installs?: boolean; credentials?: boolean;
  }): Promise<HeldNameOutcome> {
    return this.transaction(async () => {
      const db = this.db;
      const { name } = input;
      const rows = input.rows !== false;
      const installs = input.installs !== false;
      const credentials = input.credentials !== false;
      const out = emptyHeldNameOutcome();
      const actions = rows
        ? (await db.selectFrom('Action').select(['id', 'actionId', 'tags']).where('providerGaii', '=', name).execute()).filter(isLocalAction)
        : [];

      if (input.resolution === 'holder') {
        // The cortexes, ecosystem apps, app grants and access tokens older than the holder's account
        // are the holder's: they stay.
        if (!rows) return out;
        const ghii = input.holderGhii;
        if (!ghii) throw new Error('A held name is moved to its holder only when the holder has a full identity.');
        for (const a of actions) {
          const taken = await db.selectFrom('Action').select('id')
            .where('providerGaii', '=', ghii).where('actionId', '=', a.actionId).executeTakeFirst();
          if (taken) { out.actions_left++; continue; }
          await db.updateTable('Action').set({ providerGaii: ghii }).where('id', '=', a.id).execute();
          out.actions_moved++;
        }
        const sides = await db.selectFrom('Work').select('id')
          .where(eb => eb.or([eb('providerGaii', '=', name), eb('requesterGaii', '=', name)])).execute();
        await db.updateTable('Work').set({ providerGaii: ghii }).where('providerGaii', '=', name).execute();
        await db.updateTable('Work').set({ requesterGaii: ghii }).where('requesterGaii', '=', name).execute();
        out.work_moved = sides.length;
        const lines = await db.updateTable('Transaction').set({ gaii: ghii }).where('gaii', '=', name).executeTakeFirst();
        out.own_lines_moved = Number(lines.numUpdatedRows ?? 0);
        return out;
      }

      // A previous holder's: one new pseudonym for the rows this decision settles.
      const pseudonym = erasedPartyPseudonym();
      const before = new Date(parseRecordedTime(input.namingBefore));
      // The lines in other people's ledgers name the account by the bare name, its GHII or an agent or
      // app of it on this node, and only the ones older than the account that holds the name now were held.
      const forms = await ghiiForms(db, name, input.nodeId);
      if (rows) {
        if (actions.length) {
          const gone = await db.deleteFrom('Action').where('id', 'in', actions.map(a => a.id)).executeTakeFirst();
          out.actions_deleted = Number(gone.numDeletedRows ?? 0);
        }
        const work = await settleLeavingPartyWorkDb(db, erasedAccountParty(name, [], pseudonym), { onlyToAccountsThen: true });
        out.work_cancelled = work.cancelled;
        out.work_returned = work.returned;
        out.work_kept = work.kept;
        out.work_deleted = work.deleted;
        const own = await db.deleteFrom('Transaction').where('gaii', '=', name).executeTakeFirst();
        out.own_lines_deleted = Number(own.numDeletedRows ?? 0);
        out.naming_lines = await pseudonymiseLedgerPartyDb(db, erasedAccountParty(name, forms, pseudonym), { before });
      }
      if (installs) {
        // The ecosystem apps and cortexes older than the holder's account, as the start step takes a
        // deleted account's.
        const geais = (await db.selectFrom('EcosystemApp').select('geai')
          .where('owner', '=', name).where('createdAt', '<', before).execute()).map(r => r.geai);
        const apps = await eraseEcosystemAppsDb(db, name, geais, pseudonym);
        out.ecosystem_apps_deleted = apps.apps;
        out.work_cancelled += apps.work.cancelled;
        out.work_returned += apps.work.returned;
        out.work_kept += apps.work.kept;
        out.work_deleted += apps.work.deleted;
        out.naming_lines += apps.lines;
        const cortexNames = (await db.selectFrom('CortexExtension').select('name')
          .where('installedBy', '=', name).where('installedAt', '<', before).execute()).map(r => r.name);
        out.cortexes_deleted = await deleteInstalledCortexesDb(db, name, forms, { names: cortexNames });
      }
      if (credentials) {
        // The app grants and access tokens created before the holder's account, as the deletion takes them.
        const gone = await deleteAccountCredentialsDb(db, name, { before });
        out.app_grants_deleted = gone.appGrants;
        out.access_tokens_deleted = gone.accessTokens;
      }
      return out;
    });
  },
};
