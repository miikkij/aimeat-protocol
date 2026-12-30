/**
 * @file src/storage/providers/postgres-kysely/methods/secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres (Kysely) methods for the owner's secrets vault
 *   (repositories/secret.repository.ts). Table "Secret" (migration 0071). `usedBy` is a JSON object
 *   in a text column rather than jsonb: nothing queries INTO it, it is read whole and written
 *   whole, and text keeps the two backends storing the same bytes.
 *
 *   `setSecret` KEEPS THE EXISTING setAt. Replacing a secret is a rotation, not a new secret, and
 *   "since when do I hold this" is a different question from "when did the value last change". The
 *   same reason `usedBy` is carried forward: rotating a key does not forget who was using it.
 * @structure secretMethods — listSecrets · getSecret · setSecret · createSecretIfAbsent ·
 *   bindSecretHost · setSecretHosts · swapSecretApprovals · deleteSecret · noteSecretUse ·
 *   deleteSecretsByOwner
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   v1.3.1 — 2026-10-21 — An approvals column that does not parse is logged before it reads as none.
 *   v1.3.0 — 2026-10-21 — approvals column (migration 0110); setSecretHosts and swapSecretApprovals
 *     (secaudit 2026-10, v58 and v59 follow-up).
 *   v1.2.0 — 2026-10-09 — hostBinding column (migration 0099); setSecret writes the hosts and
 *     hostBinding it is given; bindSecretHost records the binding; createSecretIfAbsent (ON CONFLICT DO NOTHING)
 *     (secrets audit 2026-10-09, item 10).
 *   v1.1.0 — 2026-09-16 — hosts column (migration 0078) and bindSecretHost; setSecret clears the hosts.
 *   v1.0.0 — 2026-09-06 — Initial.
 */
import { jsonText } from '../json-text.js';
import type { Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { logger } from '../../../../utils/logger.js';
import type { SecretApproval, SecretBinding, SecretRecord, SecretUseStamps } from '../../../types/secrets.js';

/**
 * Only `db` is used here, so the `this` type names that field rather than the whole storage class.
 * Importing PostgresKyselyStorage from ../index.js would be a cycle — index.ts binds this module
 * onto the prototype — and dependency-cruiser is right to call one.
 */
type Db = { db: Kysely<DB> };

/**
 * The use stamps, or none. A malformed column costs the owner the "used by" line on the list and
 * nothing else — the secret still resolves, and refusing the whole row over a decoration would be
 * the wrong trade.
 */
function parseUsedBy(raw: unknown): SecretUseStamps {
  try {
    const parsed = JSON.parse((raw as string) || '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as SecretUseStamps : {};
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- the use record is informational; see above.
    return {};
  }
}

/** The bound hosts, or none. A malformed column throws: reading it as unbound would let the next
 *  call bind the secret to whatever host it names. */
function parseHosts(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`secrets: the hosts column does not parse: ${String(err)}`, { cause: err });
  }
  return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
}

/** Who bound the secret, or null. Informational, so a malformed column reads as unknown. */
function parseBinding(raw: unknown): SecretBinding | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as SecretBinding : null;
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- the binding record is informational; the hosts column decides.
    return null;
  }
}

/** The approvals, or none. A malformed column reads as none: an approval only ever widens, so
 *  losing one refuses a call, which the owner can answer again. */
function parseApprovals(raw: unknown): SecretApproval[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((a): a is SecretApproval => !!a && typeof a === 'object') : [];
  } catch (err) {
    logger.warn('secrets: the approvals column does not parse; read as none', { error: (err as Error).message });
    return [];
  }
}

function toRecord(r: Record<string, unknown>): SecretRecord {
  return {
    ownerGaii: r.ownerGaii as string,
    name: r.name as string,
    ciphertext: r.ciphertext as string,
    setAt: r.setAt as string,
    updatedAt: r.updatedAt as string,
    usedBy: parseUsedBy(r.usedBy),
    hosts: parseHosts(r.hosts),
    hostBinding: parseBinding(r.hostBinding),
    approvals: parseApprovals(r.approvals),
  };
}

const bindingText = (b: SecretBinding | null | undefined): string | null => (b ? jsonText(b) : null);
const approvalsText = (a: SecretApproval[] | undefined): string => jsonText(a ?? []);

export const secretMethods = {
  async listSecrets(this: Db, ownerGaii: string): Promise<SecretRecord[]> {
    const rows = await this.db.selectFrom('Secret').selectAll()
      .where('ownerGaii', '=', ownerGaii).orderBy('name', 'asc').execute();
    return rows.map(r => toRecord(r as unknown as Record<string, unknown>));
  },

  async getSecret(this: Db, ownerGaii: string, name: string): Promise<SecretRecord | null> {
    const r = await this.db.selectFrom('Secret').selectAll()
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).executeTakeFirst();
    return r ? toRecord(r as unknown as Record<string, unknown>) : null;
  },

  async setSecret(this: Db, record: SecretRecord): Promise<SecretRecord> {
    const existing = await this.db.selectFrom('Secret').selectAll()
      .where('ownerGaii', '=', record.ownerGaii).where('name', '=', record.name).executeTakeFirst();
    const prior = existing ? toRecord(existing as unknown as Record<string, unknown>) : null;
    // A rotation keeps when the name was first set and who has been using it. Only the value and
    // updatedAt move.
    const stored: SecretRecord = {
      ...record,
      setAt: prior?.setAt ?? record.setAt,
      usedBy: prior?.usedBy ?? record.usedBy ?? {},
      // A new value is the owner's own act, so it resets where the old one was allowed to go: to
      // the host it names, or to none until its first use.
      hosts: record.hosts ?? [],
      hostBinding: record.hostBinding ?? null,
      // …and the extensions it was allowed to go to: they were allowed for the old value.
      approvals: record.approvals ?? [],
    };
    const hosts = jsonText(stored.hosts);
    if (prior) {
      await this.db.updateTable('Secret')
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .set({ ciphertext: stored.ciphertext, updatedAt: stored.updatedAt, hosts, hostBinding: bindingText(stored.hostBinding), approvals: approvalsText(stored.approvals) } as any)
        .where('ownerGaii', '=', stored.ownerGaii).where('name', '=', stored.name).execute();
    } else {
      await this.db.insertInto('Secret').values({
        ownerGaii: stored.ownerGaii, name: stored.name, ciphertext: stored.ciphertext,
        setAt: stored.setAt, updatedAt: stored.updatedAt, usedBy: jsonText(stored.usedBy ?? {}),
        hosts, hostBinding: bindingText(stored.hostBinding), approvals: approvalsText(stored.approvals),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)
        // The same name saved by another request since the read above: this value replaces that one, as a rotation does.
        .onConflict(oc => oc.columns(['ownerGaii', 'name'])
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          .doUpdateSet({ ciphertext: stored.ciphertext, updatedAt: stored.updatedAt, hosts, hostBinding: bindingText(stored.hostBinding), approvals: approvalsText(stored.approvals) } as any))
        .execute();
    }
    return stored;
  },

  async createSecretIfAbsent(this: Db, record: SecretRecord): Promise<boolean> {
    const r = await this.db.insertInto('Secret').values({
      ownerGaii: record.ownerGaii, name: record.name, ciphertext: record.ciphertext,
      setAt: record.setAt, updatedAt: record.updatedAt, usedBy: jsonText(record.usedBy ?? {}),
      hosts: jsonText(record.hosts ?? []), hostBinding: bindingText(record.hostBinding),
      approvals: approvalsText(record.approvals),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).onConflict(oc => oc.columns(['ownerGaii', 'name']).doNothing()).executeTakeFirst();
    return Number(r.numInsertedOrUpdatedRows ?? 0) > 0;
  },

  async setSecretHosts(this: Db, ownerGaii: string, name: string, hosts: string[], binding: SecretBinding | null): Promise<SecretRecord | null> {
    await this.db.updateTable('Secret')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ hosts: jsonText(hosts), hostBinding: bindingText(binding) } as any)
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).execute();
    const r = await this.db.selectFrom('Secret').selectAll()
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).executeTakeFirst();
    return r ? toRecord(r as unknown as Record<string, unknown>) : null;
  },

  async swapSecretApprovals(this: Db, ownerGaii: string, name: string, expected: SecretApproval[], next: SecretApproval[]): Promise<boolean> {
    // Text compare: the stored text is what approvalsText wrote, so the expected list matches byte for byte.
    const r = await this.db.updateTable('Secret')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ approvals: approvalsText(next) } as any)
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name)
      .where('approvals', '=', approvalsText(expected)).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async bindSecretHost(this: Db, ownerGaii: string, name: string, host: string, binding?: SecretBinding): Promise<string[]> {
    // Conditional on the list being empty, so a second first use cannot add a second host.
    await this.db.updateTable('Secret')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ hosts: jsonText([host]), hostBinding: bindingText(binding) } as any)
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).where('hosts', '=', '[]').execute();
    const r = await this.db.selectFrom('Secret').select(['hosts'])
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).executeTakeFirst();
    return r ? parseHosts((r as unknown as Record<string, unknown>).hosts) : [];
  },

  async deleteSecret(this: Db, ownerGaii: string, name: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Secret')
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async noteSecretUse(this: Db, ownerGaii: string, name: string, extName: string, at: string): Promise<void> {
    const existing = await this.db.selectFrom('Secret').select(['usedBy'])
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).executeTakeFirst();
    // The owner may have deleted the secret between the resolution and this stamp. Nothing to
    // record, and nothing to complain about.
    if (!existing) return;
    const usedBy = { ...parseUsedBy((existing as unknown as Record<string, unknown>).usedBy), [extName]: at };
    await this.db.updateTable('Secret')
      // `updatedAt` is untouched on purpose: it means "the value changed", and a use is not that.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ usedBy: jsonText(usedBy) } as any)
      .where('ownerGaii', '=', ownerGaii).where('name', '=', name).execute();
  },

  async deleteSecretsByOwner(this: Db, ownerGaii: string): Promise<number> {
    const r = await this.db.deleteFrom('Secret').where('ownerGaii', '=', ownerGaii).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
};
