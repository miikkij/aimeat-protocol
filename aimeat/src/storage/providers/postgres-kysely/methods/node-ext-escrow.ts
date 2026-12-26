/**
 * @file src/storage/providers/postgres-kysely/methods/node-ext-escrow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Node-level extension / cortex domain for the Postgres+Kysely backend:
 *   WASM extensions (Extension), per-owner extension instances (ExtensionInstance), and
 *   manifest-based cortex extensions + their lib files (CortexExtension / CortexLibFile).
 *   Translated 1:1 from the Prisma implementation against the same tables — jsonb columns go
 *   through the shared `jsonb()` param helper; status/visibility unions are DB strings.
 * @version-history
 *   2026-12-26 — deleteCortexExtension takes the cortex's library files with the record, in one
 *     transaction, as the SQLite provider does, and runs again when an erasure of the installer's
 *     account deletes the same rows at that moment (security review portion 65).
 *   2026-12-25 — CortexExtensionRecord.partsFollowVisibility (migration 0190).
 *   2026-12-25 — nameSince of an extension and a cortex is written at creation and read (migration 0189).
 *   2026-12-25 — The instances of an account are also those its agents made, in the list for its data
 *     export and in the delete at its erasure (security review portion 60, C5).
 *   2026-12-25 — createCortexExtension answers "already exists" for a taken name only; another failure
 *     keeps its cause (security review portion 60, C7).
 *   2026-12-21 — listExtensions and listCortexExtensions take `nameEndsWith`, a literal suffix
 *     matched with an escaped LIKE (security review portion 29, F-d5728f246f).
 *   2026-12-17 — updateExtensionInstanceIf: an instance written only while its config, status and
 *     translations are the ones read (security review portion 27, F-bde5fb14b1).
 *   2026-12-16 — listExtensions takes `installedBy` (security review portion 20, F-c3e102841a).
 *   2026-12-14 — updateExtensionIf: an extension written only while its version, actions and config
 *     are the ones a check was made on, for the operator-approved appliers (F-a25c412b6e).
 *   2026-12-13 — listExtensionInstancesByOwner: the instances an account made, for its data export.
 *   v1.5.0 — 2026-10-20 — Extension.unattendedReadAuthority is written, selected and mapped, and only
 *     'installer' is carried up (migration 0109; Jouni, 2026-10-20).
 *   v1.4.0 — 2026-10-20 — Extension.installedByPrincipal is written, selected and mapped (migration
 *     0108; secaudit 2026-10, extension-system-run:files-read-as-owner-ghii).
 *   v1.3.0 — 2026-09-09 — Generic escrow holds (EscrowHold) deleted: no caller. The file keeps its
 *     name so its history stays findable.
 *   v1.2.0 — 2026-08-17 — `lean` listings strip scriptContent / manifest / seed-data entries IN SQL
 *     (jsonb projection), so the capability aggregator stops pulling every extension's source and
 *     every cortex manifest through the process on each cron run.
 *   v1.0.0 — 2026-07-15 — Phase 5: node extension/instance/escrow/cortex on Postgres+Kysely.
 *   v1.1.0 — 2026-07-26 — updateExtension no longer swallows write errors into `null` (see the note
 *     on the method): a failed UPDATE was indistinguishable from a missing row, and callers reported
 *     the resulting null as a successful no-op.
 */
import { sql, type Selectable } from 'kysely';
import type {
  CortexExtensionRecord, ExtensionInstanceRecord, ExtensionRecord,
} from '../../../interface.js';
import type { CortexExtension, Extension, ExtensionInstance } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb, dbError } from '../helpers.js';
import { ofAccount } from './capabilities.js';
import { likeShape } from '../../../key-prefix.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOpt = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));

function toExtension(r: Selectable<Extension>): ExtensionRecord {
  return {
    name: r.name, version: r.version, description: r.description, author: r.author,
    status: r.status as ExtensionRecord['status'], requiredApis: r.requiredApis ?? [],
    actions: r.actions as unknown as ExtensionRecord['actions'], config: r.config as Record<string, unknown>,
    limits: r.limits as unknown as ExtensionRecord['limits'], federation: r.federation as unknown as ExtensionRecord['federation'],
    installedBy: r.installedBy, installedAt: iso(r.installedAt), activatedAt: isoOpt(r.activatedAt),
    ...(r.installedByPrincipal ? { installedByPrincipal: r.installedByPrincipal } : {}),
    // Only 'installer' is carried up. NULL and every other value read as the owner's own reach,
    // which is the default and the behaviour every node already has, so an unknown string can never
    // widen or narrow a run by accident.
    ...(r.unattendedReadAuthority === 'installer' ? { unattendedReadAuthority: 'installer' as const } : {}),
    ...(r.instances ? { instances: r.instances as unknown as ExtensionRecord['instances'] } : {}),
    ...(r.nameSince ? { nameSince: r.nameSince } : {}),
  };
}
function toCortex(r: Selectable<CortexExtension>): CortexExtensionRecord {
  return {
    name: r.name, namespace: r.namespace, shortName: r.shortName, apiVersion: r.apiVersion, version: r.version,
    description: r.description, author: r.author, license: r.license ?? undefined, tags: r.tags ?? [],
    labels: r.labels as unknown as Record<string, string>, aimeatCompat: r.aimeatCompat ?? undefined,
    status: r.status as CortexExtensionRecord['status'], visibility: r.visibility as CortexExtensionRecord['visibility'],
    installedAt: iso(r.installedAt), activatedAt: isoOpt(r.activatedAt), installedBy: r.installedBy, manifest: r.manifest,
    components: r.components as unknown as CortexExtensionRecord['components'],
    activationArtifacts: r.activationArtifacts as unknown as CortexExtensionRecord['activationArtifacts'],
    ...(r.partsFollowVisibility ? { partsFollowVisibility: true } : {}),
    ...(r.nameSince ? { nameSince: r.nameSince } : {}),
  };
}
function toInstance(r: Selectable<ExtensionInstance>): ExtensionInstanceRecord {
  return {
    id: r.instanceId, extensionName: r.extensionName, config: (r.config as Record<string, unknown>) || {},
    status: r.status as ExtensionInstanceRecord['status'],
    translations: (r.translations ?? undefined) as ExtensionInstanceRecord['translations'],
    createdBy: r.createdBy, createdByAgent: r.createdByAgent ?? undefined,
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
  };
}

export const nodeExtEscrowMethods = {
  // ── Node Extensions (WASM) ───────────────────────────────────
  async createExtension(this: PostgresKyselyStorage, record: ExtensionRecord): Promise<ExtensionRecord> {
    await this.db.insertInto('Extension').values({
      name: record.name, version: record.version, description: record.description, author: record.author,
      status: record.status, requiredApis: record.requiredApis, actions: jsonb(record.actions), config: jsonb(record.config),
      limits: jsonb(record.limits), federation: jsonb(record.federation), instances: jsonb(record.instances ?? null),
      installedBy: record.installedBy, installedByPrincipal: record.installedByPrincipal ?? null,
      unattendedReadAuthority: record.unattendedReadAuthority ?? null,
      installedAt: new Date(record.installedAt), nameSince: record.nameSince ?? null,
      activatedAt: record.activatedAt ? new Date(record.activatedAt) : null, updatedAt: new Date(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },
  async getExtension(this: PostgresKyselyStorage, name: string): Promise<ExtensionRecord | null> {
    const r = await this.db.selectFrom('Extension').selectAll().where('name', '=', name).executeTakeFirst();
    return r ? toExtension(r) : null;
  },
  async listExtensions(this: PostgresKyselyStorage, opts?: { status?: string; lean?: boolean; installedBy?: string; nameEndsWith?: string }): Promise<ExtensionRecord[]> {
    if (opts?.lean) {
      // scriptContent is stripped IN SQL, per action, so the source bytes never leave the database
      // (see node.repository.ts — the capability aggregator reads schemas, never code).
      let q = this.db.selectFrom('Extension')
        .select(['id', 'name', 'version', 'description', 'author', 'status', 'requiredApis', 'config', 'limits', 'federation', 'instances', 'installedBy', 'installedByPrincipal', 'unattendedReadAuthority', 'installedAt', 'activatedAt', 'nameSince', 'createdAt', 'updatedAt'])
        .select(sql`(SELECT coalesce(jsonb_agg(t.elem - 'scriptContent' ORDER BY t.ord), '[]'::jsonb) FROM jsonb_array_elements(("Extension"."actions")::jsonb) WITH ORDINALITY AS t(elem, ord))`.as('actions'));
      if (opts.status) q = q.where('status', '=', opts.status);
      if (opts.installedBy) q = q.where('installedBy', '=', opts.installedBy);
      if (opts.nameEndsWith) q = q.where('name', 'like', likeShape('', opts.nameEndsWith));
      return (await q.execute()).map(r => toExtension(r as unknown as Selectable<Extension>));
    }
    let q = this.db.selectFrom('Extension').selectAll();
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.installedBy) q = q.where('installedBy', '=', opts.installedBy);
    if (opts?.nameEndsWith) q = q.where('name', 'like', likeShape('', opts.nameEndsWith));
    return (await q.execute()).map(toExtension);
  },
  /**
   * NOTE: this method does NOT swallow write errors, and must not start doing so again.
   *
   * It used to end in `catch { return null; }`. Every caller reads `null` as "no such extension",
   * so a failed UPDATE was indistinguishable from a missing row — and the presigned-upload handler
   * turned that null into `200 {success:true}` over the OLD record. The extension kept running the
   * previous code while every layer reported a successful upsert. `null` here means exactly one
   * thing: no row named `name`. A failure throws and reaches the route's error handler.
   */
  async updateExtension(this: PostgresKyselyStorage, name: string, updates: Partial<ExtensionRecord>): Promise<ExtensionRecord | null> {
    const data: Record<string, unknown> = { ...updates };
    delete data.name;
    if ('actions' in data) data.actions = jsonb(data.actions);
    if ('config' in data) data.config = jsonb(data.config);
    if ('limits' in data) data.limits = jsonb(data.limits);
    if ('federation' in data) data.federation = jsonb(data.federation);
    if ('instances' in data) data.instances = jsonb(data.instances ?? null);
    if (typeof data.activatedAt === 'string') data.activatedAt = new Date(data.activatedAt);
    if (typeof data.installedAt === 'string') data.installedAt = new Date(data.installedAt);
    data.updatedAt = new Date();
    const rows = await this.db.updateTable('Extension').set(data as never).where('name', '=', name).returningAll().execute();
    return rows[0] ? toExtension(rows[0]) : null;
  },
  /**
   * updateExtension, written only while the row's version, actions and config are still `expected`
   * (the record a check was made on): one UPDATE whose WHERE compares them (jsonb equality ignores key
   * order). Null when the row is gone or moved.
   */
  async updateExtensionIf(
    this: PostgresKyselyStorage, name: string, expected: Pick<ExtensionRecord, 'version' | 'actions' | 'config'>, updates: Partial<ExtensionRecord>,
  ): Promise<ExtensionRecord | null> {
    const data: Record<string, unknown> = { ...updates };
    delete data.name;
    if ('actions' in data) data.actions = jsonb(data.actions);
    if ('config' in data) data.config = jsonb(data.config);
    if ('limits' in data) data.limits = jsonb(data.limits);
    if ('federation' in data) data.federation = jsonb(data.federation);
    if ('instances' in data) data.instances = jsonb(data.instances ?? null);
    if (typeof data.activatedAt === 'string') data.activatedAt = new Date(data.activatedAt);
    if (typeof data.installedAt === 'string') data.installedAt = new Date(data.installedAt);
    data.updatedAt = new Date();
    const rows = await this.db.updateTable('Extension').set(data as never)
      .where('name', '=', name)
      .where('version', '=', expected.version)
      .where(sql<boolean>`"actions" = ${jsonb(expected.actions)}`)
      .where(sql<boolean>`"config" = ${jsonb(expected.config)}`)
      .returningAll().execute();
    return rows[0] ? toExtension(rows[0]) : null;
  },
  async deleteExtension(this: PostgresKyselyStorage, name: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Extension').where('name', '=', name).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Cortex Extensions (manifest-based) + lib files ───────────
  async createCortexExtension(this: PostgresKyselyStorage, record: CortexExtensionRecord): Promise<CortexExtensionRecord> {
    try {
      await this.db.insertInto('CortexExtension').values({
        name: record.name, namespace: record.namespace, shortName: record.shortName, apiVersion: record.apiVersion,
        version: record.version, description: record.description, author: record.author, license: record.license ?? null,
        tags: record.tags, labels: jsonb(record.labels), aimeatCompat: record.aimeatCompat ?? null, status: record.status,
        visibility: record.visibility, installedAt: new Date(record.installedAt),
        activatedAt: record.activatedAt ? new Date(record.activatedAt) : null, installedBy: record.installedBy,
        manifest: record.manifest, components: jsonb(record.components), activationArtifacts: jsonb(record.activationArtifacts),
        partsFollowVisibility: record.partsFollowVisibility ? true : null,
        nameSince: record.nameSince ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).execute();
      return record;
    } catch (err: unknown) {
      // Only a taken name is "already exists" (23505 unique_violation), as on SQLite. Every other
      // failure reaches the caller as it is: an install answered "already installed" for a write the
      // database had refused, and the log had no cause.
      if ((err as { code?: string })?.code === '23505') throw new Error(`Cortex extension "${record.name}" already exists`, { cause: err });
      throw err;
    }
  },
  async getCortexExtension(this: PostgresKyselyStorage, name: string): Promise<CortexExtensionRecord | null> {
    const r = await this.db.selectFrom('CortexExtension').selectAll().where('name', '=', name).executeTakeFirst();
    return r ? toCortex(r) : null;
  },
  async listCortexExtensions(this: PostgresKyselyStorage, opts?: { status?: string; namespace?: string; visibility?: string; installedBy?: string; lean?: boolean; nameEndsWith?: string }): Promise<CortexExtensionRecord[]> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any;
    if (opts?.lean) {
      // Raw manifest YAML + seed-data entries stripped IN SQL — the two payloads a metadata reader
      // never touches (lib exports/api_surface/prompt content are kept; see node.repository.ts).
      q = this.db.selectFrom('CortexExtension')
        .select(['id', 'name', 'namespace', 'shortName', 'apiVersion', 'version', 'description', 'author', 'license', 'tags', 'labels', 'aimeatCompat', 'status', 'visibility', 'installedAt', 'activatedAt', 'installedBy', 'nameSince', 'activationArtifacts', 'partsFollowVisibility'])
        .select(sql`''`.as('manifest'))
        .select(sql`(SELECT coalesce(jsonb_agg(CASE WHEN t.elem->>'type' = 'seed-data' THEN jsonb_set(t.elem, '{entries}', '[]'::jsonb) ELSE t.elem END ORDER BY t.ord), '[]'::jsonb) FROM jsonb_array_elements(("CortexExtension"."components")::jsonb) WITH ORDINALITY AS t(elem, ord))`.as('components'));
    } else {
      q = this.db.selectFrom('CortexExtension').selectAll();
    }
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.namespace) q = q.where('namespace', '=', opts.namespace);
    if (opts?.visibility) q = q.where('visibility', '=', opts.visibility);
    if (opts?.installedBy) q = q.where('installedBy', '=', opts.installedBy);
    if (opts?.nameEndsWith) q = q.where('name', 'like', likeShape('', opts.nameEndsWith));
    return ((await q.execute()) as Selectable<CortexExtension>[]).map(toCortex);
  },
  async updateCortexExtension(this: PostgresKyselyStorage, name: string, updates: Partial<CortexExtensionRecord>): Promise<CortexExtensionRecord | null> {
    try {
      const data: Record<string, unknown> = { ...updates };
      delete data.name;
      if ('labels' in data) data.labels = jsonb(data.labels);
      if ('components' in data) data.components = jsonb(data.components);
      if ('activationArtifacts' in data) data.activationArtifacts = jsonb(data.activationArtifacts);
      if (typeof data.activatedAt === 'string') data.activatedAt = new Date(data.activatedAt);
      if (typeof data.installedAt === 'string') data.installedAt = new Date(data.installedAt);
      const rows = await this.db.updateTable('CortexExtension').set(data as never).where('name', '=', name).returningAll().execute();
      return rows[0] ? toCortex(rows[0]) : null;
    } catch (err) { throw dbError('updateCortexExtension', err); }
  },
  async deleteCortexExtension(this: PostgresKyselyStorage, name: string): Promise<boolean> {
    // The record first: an install of the same name waits on its unique name until this commits, so the
    // files it writes after its insert are never the ones deleted here. this.transaction joins one that
    // is open. Without a record no file goes, as on SQLite. An erasure of the installer's account deletes
    // the files first, so the two can wait for each other: the one that loses runs again.
    return this.transaction(async () => {
      const r = await this.db.deleteFrom('CortexExtension').where('name', '=', name).executeTakeFirst();
      if (Number(r.numDeletedRows ?? 0) === 0) return false;
      await this.db.deleteFrom('CortexLibFile').where('extName', '=', name).execute();
      return true;
    }, { againOnDeadlock: true });
  },
  async setCortexLibFile(this: PostgresKyselyStorage, extName: string, libName: string, content: string): Promise<void> {
    await this.db.insertInto('CortexLibFile').values({ extName, libName, content })
      .onConflict(oc => oc.columns(['extName', 'libName']).doUpdateSet({ content })).execute();
  },
  async getCortexLibFile(this: PostgresKyselyStorage, extName: string, libName: string): Promise<string | null> {
    const r = await this.db.selectFrom('CortexLibFile').select('content').where('extName', '=', extName).where('libName', '=', libName).executeTakeFirst();
    return r?.content ?? null;
  },
  async deleteCortexLibFile(this: PostgresKyselyStorage, extName: string, libName: string): Promise<boolean> {
    const r = await this.db.deleteFrom('CortexLibFile').where('extName', '=', extName).where('libName', '=', libName).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Extension Instances (per-owner) ──────────────────────────
  async createExtensionInstance(this: PostgresKyselyStorage, record: ExtensionInstanceRecord): Promise<ExtensionInstanceRecord> {
    await this.db.insertInto('ExtensionInstance').values({
      instanceId: record.id, extensionName: record.extensionName, config: jsonb(record.config), status: record.status,
      translations: jsonb(record.translations ?? null), createdBy: record.createdBy,
      createdByAgent: record.createdByAgent ?? null, createdAt: new Date(record.createdAt), updatedAt: new Date(),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    // Read back rather than echoing the input, the rule the SQLite twin now follows for the same
    // reason: an echoed record cannot tell a caller that a field never reached a column.
    return (await this.getExtensionInstance(record.extensionName, record.id)) ?? record;
  },
  async getExtensionInstance(this: PostgresKyselyStorage, extensionName: string, instanceId: string): Promise<ExtensionInstanceRecord | null> {
    const r = await this.db.selectFrom('ExtensionInstance').selectAll().where('extensionName', '=', extensionName).where('instanceId', '=', instanceId).executeTakeFirst();
    return r ? toInstance(r) : null;
  },
  async listExtensionInstances(this: PostgresKyselyStorage, extensionName: string): Promise<ExtensionInstanceRecord[]> {
    const rows = await this.db.selectFrom('ExtensionInstance').selectAll().where('extensionName', '=', extensionName).orderBy('createdAt', 'desc').execute();
    return rows.map(toInstance);
  },
  async updateExtensionInstance(this: PostgresKyselyStorage, extensionName: string, instanceId: string, updates: Partial<ExtensionInstanceRecord>): Promise<ExtensionInstanceRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.config !== undefined) data.config = jsonb(updates.config);
    if (updates.status !== undefined) data.status = updates.status;
    if (updates.translations !== undefined) data.translations = jsonb(updates.translations ?? null);
    data.updatedAt = new Date();
    const rows = await this.db.updateTable('ExtensionInstance').set(data as never)
      .where('extensionName', '=', extensionName).where('instanceId', '=', instanceId).returningAll().execute();
    return rows[0] ? toInstance(rows[0]) : null;
  },
  async updateExtensionInstanceIf(
    this: PostgresKyselyStorage, extensionName: string, instanceId: string,
    expected: Pick<ExtensionInstanceRecord, 'config' | 'status' | 'translations'>, updates: Partial<ExtensionInstanceRecord>,
  ): Promise<ExtensionInstanceRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.config !== undefined) data.config = jsonb(updates.config);
    if (updates.status !== undefined) data.status = updates.status;
    if (updates.translations !== undefined) data.translations = jsonb(updates.translations ?? null);
    data.updatedAt = new Date();
    // jsonb compares by value. Each column is compared in the form toInstance reads it: a null config
    // reads as {}, and a NULL or JSON-null translations column as none.
    const rows = await this.db.updateTable('ExtensionInstance').set(data as never)
      .where('extensionName', '=', extensionName).where('instanceId', '=', instanceId)
      .where('status', '=', expected.status)
      .where(sql<boolean>`coalesce(nullif("config", 'null'::jsonb), '{}'::jsonb) = ${jsonb(expected.config ?? {})}`)
      .where(sql<boolean>`coalesce("translations", 'null'::jsonb) = ${jsonb(expected.translations ?? null)}`)
      .returningAll().execute();
    return rows[0] ? toInstance(rows[0]) : null;
  },
  async deleteExtensionInstance(this: PostgresKyselyStorage, extensionName: string, instanceId: string): Promise<boolean> {
    const r = await this.db.deleteFrom('ExtensionInstance').where('extensionName', '=', extensionName).where('instanceId', '=', instanceId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async deleteExtensionInstancesByOwner(this: PostgresKyselyStorage, ownerIdentity: string): Promise<number> {
    const r = await this.db.deleteFrom('ExtensionInstance').where(ofAccount('createdBy', ownerIdentity)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async listExtensionInstancesByOwner(this: PostgresKyselyStorage, ownerIdentity: string, page: { limit: number; offset?: number }): Promise<ExtensionInstanceRecord[]> {
    const rows = await this.db.selectFrom('ExtensionInstance').selectAll().where(ofAccount('createdBy', ownerIdentity))
      .orderBy('createdAt', 'asc').orderBy('extensionName', 'asc').orderBy('instanceId', 'asc')
      .limit(Math.min(Math.max(page.limit, 1), 1000)).offset(Math.max(page.offset ?? 0, 0)).execute();
    return rows.map(toInstance);
  },
};
