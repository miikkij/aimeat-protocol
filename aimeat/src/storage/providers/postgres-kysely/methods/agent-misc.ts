/**
 * @file src/storage/providers/postgres-kysely/methods/agent-misc.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Four small agent-support domains for the Postgres+Kysely backend, grouped into one
 *   module: agent directives + owner defaults (AgentDirective / OwnerAgentDefault), agent activity
 *   counters (AgentActivity — an upsert-accumulate on the [agentGaii,date,hour,metric] unique key),
 *   webhook delivery logs (WebhookDeliveryLog), and sharing groups (SharingGroup). Translated 1:1
 *   from the Prisma (Mongo) implementations; the accumulate mirrors Prisma `{ increment }` and
 *   countEntriesReferencingGroup sums Memory + StorageFile rows carrying the group id — identical
 *   to the Prisma count.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-26 — recordActivity holds a full counter at the column's largest value and the daily read sums
 *     past it (F-f83fcfa1df); appendDeliveryLog can ask for the agent the delivery was for
 *     (F-138024cf3e). Security review portion 73.
 *   2026-12-25 — changeSharingGroupMembers changes the member list under the row's lock, and
 *     updateSharingGroup writes only the fields it is given (security review portion 58, coherence C3).
 *   2026-12-16 — patchAgentDirectives: one statement that writes only the sections given (security
 *     review portion 20, F-19ece15f24).
 *   v1.1.0 — 2026-09-09 — appendTelemetry and listTelemetry deleted: no caller since the in-process
 *     ring in services/activity/telemetry-buffer.ts replaced them.
 *   v1.0.0 — 2026-07-15 — Phase 5: agent directives/activity/webhook/sharing-group on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type {
  AgentActivityRecord,
  AgentDirectivesRecord,
  GroupShareRecord,
  OwnerAgentDefaults,
  SharingGroupMember,
  SharingGroupRecord,
  WebhookDeliveryLog,
} from '../../../interface.js';
import type {
  AgentActivity,
  AgentDirective,
  GroupShare,
  OwnerAgentDefault,
  SharingGroup,
  WebhookDeliveryLog as WebhookDeliveryLogRow,
} from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import type { AgentDirectivesSections } from '../../../repositories/agent-directives.repository.js';
import { localAccountOf } from '../../../../utils/gaii.js';
import { INT4_MAX, addedWithinInt4, jsonb } from '../helpers.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

// ── Mappers ──

function toDirectivesRecord(r: Selectable<AgentDirective>): AgentDirectivesRecord {
  const record: AgentDirectivesRecord = {
    agentGaii: r.agentGaii,
    purpose: r.purpose,
    rules: r.rules as unknown as AgentDirectivesRecord['rules'],
    memoryAreas: r.memoryAreas as unknown as AgentDirectivesRecord['memoryAreas'],
    resources: r.resources as unknown as AgentDirectivesRecord['resources'],
    updatedAt: iso(r.updatedAt),
  };
  if (r.budgetLimits) record.budgetLimits = r.budgetLimits as unknown as AgentDirectivesRecord['budgetLimits'];
  return record;
}

function toOwnerDefaultsRecord(r: Selectable<OwnerAgentDefault>): OwnerAgentDefaults {
  const record: OwnerAgentDefaults = {
    ownerGaii: r.ownerGaii,
    rules: r.rules as unknown as OwnerAgentDefaults['rules'],
    updatedAt: iso(r.updatedAt),
  };
  if (r.defaultTokenBudget != null) record.defaultTokenBudget = r.defaultTokenBudget;
  if (r.defaultMemoryAreas) record.defaultMemoryAreas = r.defaultMemoryAreas as unknown as OwnerAgentDefaults['defaultMemoryAreas'];
  return record;
}

function toActivityRecord(r: Selectable<AgentActivity>): AgentActivityRecord {
  return { agentGaii: r.agentGaii, date: r.date, hour: r.hour, metric: r.metric, value: r.value };
}

function toSharingGroupRecord(r: Selectable<SharingGroup>): SharingGroupRecord {
  const record: SharingGroupRecord = {
    id: r.id,
    name: r.name,
    ownerGaii: r.ownerGaii,
    members: r.members as unknown as SharingGroupRecord['members'],
    defaultPermissions: r.defaultPermissions as unknown as SharingGroupRecord['defaultPermissions'],
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
  if (r.description) record.description = r.description;
  return record;
}

function toGroupShareRecord(r: Selectable<GroupShare>): GroupShareRecord {
  const record: GroupShareRecord = {
    id: r.id,
    groupId: r.groupId,
    ownerGaii: r.ownerGaii,
    keyPattern: r.keyPattern,
    createdAt: iso(r.createdAt),
    createdBy: r.createdBy,
  };
  if (r.note) record.note = r.note;
  if (r.expiresAt) record.expiresAt = iso(r.expiresAt);
  return record;
}

function toDeliveryLog(r: Selectable<WebhookDeliveryLogRow>): WebhookDeliveryLog {
  const log: WebhookDeliveryLog = {
    id: r.id,
    agentGaii: r.agentGaii,
    event: r.event,
    payload: r.payload as Record<string, unknown>,
    status: r.status as WebhookDeliveryLog['status'],
    attemptCount: r.attemptCount,
    latencyMs: r.latencyMs,
    createdAt: iso(r.createdAt),
  };
  if (r.httpStatus != null) log.httpStatus = r.httpStatus;
  if (r.errorMessage != null) log.errorMessage = r.errorMessage;
  return log;
}

// ── 1. Agent Directives + Owner Defaults (AgentDirective / OwnerAgentDefault) ──

export const agentDirectiveMethods = {
  async getAgentDirectives(this: PostgresKyselyStorage, agentGaii: string): Promise<AgentDirectivesRecord | null> {
    const r = await this.db.selectFrom('AgentDirective').selectAll().where('agentGaii', '=', agentGaii).executeTakeFirst();
    return r ? toDirectivesRecord(r) : null;
  },

  async upsertAgentDirectives(this: PostgresKyselyStorage, record: AgentDirectivesRecord): Promise<AgentDirectivesRecord> {
    await this.db.insertInto('AgentDirective').values({
      agentGaii: record.agentGaii,
      purpose: record.purpose,
      rules: jsonb(record.rules),
      memoryAreas: jsonb(record.memoryAreas),
      resources: jsonb(record.resources),
      budgetLimits: jsonb(record.budgetLimits ?? null),
      updatedAt: new Date(record.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).onConflict(oc => oc.column('agentGaii').doUpdateSet({
      purpose: record.purpose,
      rules: jsonb(record.rules),
      memoryAreas: jsonb(record.memoryAreas),
      resources: jsonb(record.resources),
      budgetLimits: jsonb(record.budgetLimits ?? null),
      updatedAt: new Date(record.updatedAt),
    } as never)).execute();
    return record;
  },

  /** Write only the given sections, in one statement (the repository's patchAgentDirectives). */
  async patchAgentDirectives(this: PostgresKyselyStorage, agentGaii: string, sections: AgentDirectivesSections, updatedAt: string): Promise<AgentDirectivesRecord> {
    const set: Record<string, unknown> = { updatedAt: new Date(updatedAt) };
    if (sections.purpose !== undefined) set.purpose = sections.purpose;
    if (sections.rules !== undefined) set.rules = jsonb(sections.rules);
    if (sections.memoryAreas !== undefined) set.memoryAreas = jsonb(sections.memoryAreas);
    if (sections.resources !== undefined) set.resources = jsonb(sections.resources);
    if (sections.budgetLimits !== undefined) set.budgetLimits = jsonb(sections.budgetLimits ?? null);
    const row = await this.db.insertInto('AgentDirective').values({
      agentGaii,
      purpose: sections.purpose ?? '',
      rules: jsonb(sections.rules ?? []),
      memoryAreas: jsonb(sections.memoryAreas ?? []),
      resources: jsonb(sections.resources ?? []),
      budgetLimits: jsonb(sections.budgetLimits ?? null),
      updatedAt: new Date(updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).onConflict(oc => oc.column('agentGaii').doUpdateSet(set as never))
      .returningAll().executeTakeFirstOrThrow();
    return toDirectivesRecord(row as Selectable<AgentDirective>);
  },

  async deleteAgentDirectives(this: PostgresKyselyStorage, agentGaii: string): Promise<boolean> {
    const r = await this.db.deleteFrom('AgentDirective').where('agentGaii', '=', agentGaii).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async getOwnerAgentDefaults(this: PostgresKyselyStorage, ownerGaii: string): Promise<OwnerAgentDefaults | null> {
    const r = await this.db.selectFrom('OwnerAgentDefault').selectAll().where('ownerGaii', '=', ownerGaii).executeTakeFirst();
    return r ? toOwnerDefaultsRecord(r) : null;
  },

  async upsertOwnerAgentDefaults(this: PostgresKyselyStorage, record: OwnerAgentDefaults): Promise<OwnerAgentDefaults> {
    await this.db.insertInto('OwnerAgentDefault').values({
      ownerGaii: record.ownerGaii,
      rules: jsonb(record.rules),
      defaultTokenBudget: record.defaultTokenBudget ?? null,
      defaultMemoryAreas: jsonb(record.defaultMemoryAreas ?? []),
      updatedAt: new Date(record.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).onConflict(oc => oc.column('ownerGaii').doUpdateSet({
      rules: jsonb(record.rules),
      defaultTokenBudget: record.defaultTokenBudget ?? null,
      defaultMemoryAreas: jsonb(record.defaultMemoryAreas ?? []),
      updatedAt: new Date(record.updatedAt),
    } as never)).execute();
    return record;
  },
};

// ── 2. Agent Activity (AgentActivity — upsert-accumulate on [agentGaii,date,hour,metric]) ──

export const agentActivityMethods = {
  async recordActivity(this: PostgresKyselyStorage, record: AgentActivityRecord): Promise<void> {
    // Upsert-ADD: fresh row, or on the composite-unique conflict accumulate the delta onto the
    // existing counter (mirrors Prisma `{ increment }`), never overwriting the running value.
    await this.db.insertInto('AgentActivity').values({
      agentGaii: record.agentGaii,
      date: record.date,
      hour: record.hour,
      metric: record.metric,
      value: Math.min(record.value, INT4_MAX),
    }).onConflict(oc => oc
      .columns(['agentGaii', 'date', 'hour', 'metric'])
      .doUpdateSet({ value: addedWithinInt4('AgentActivity.value', record.value) })).execute();
  },

  async getActivityHistory(this: PostgresKyselyStorage, agentGaii: string, opts?: { days?: number; granularity?: 'daily' | 'hourly' }): Promise<AgentActivityRecord[]> {
    const days = opts?.days ?? 30;
    const granularity = opts?.granularity ?? 'daily';
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - days);
    const cutoffStr = cutoff.toISOString().split('T')[0];

    if (granularity === 'daily') {
      const rows = await this.db.selectFrom('AgentActivity')
        .select(['agentGaii', 'date', 'metric'])
        // A day's sum can pass what one integer column holds, so it is not cast back to one.
        .select(sql<string>`SUM("value")`.as('value'))
        .where('agentGaii', '=', agentGaii)
        .where('date', '>=', cutoffStr)
        .groupBy(['agentGaii', 'date', 'metric'])
        .orderBy('date', 'asc')
        .execute();
      return rows.map(r => ({ agentGaii: r.agentGaii, date: r.date, hour: 0, metric: r.metric, value: Number(r.value) }));
    }

    // hourly granularity
    const rows = await this.db.selectFrom('AgentActivity').selectAll()
      .where('agentGaii', '=', agentGaii)
      .where('date', '>=', cutoffStr)
      .orderBy('date', 'asc')
      .orderBy('hour', 'asc')
      .execute();
    return rows.map(toActivityRecord);
  },
};

// ── 3. Webhook Delivery Log (WebhookDeliveryLog) ──

export const agentWebhookMethods = {
  async appendDeliveryLog(this: PostgresKyselyStorage, log: WebhookDeliveryLog, agentMadeAt?: string): Promise<void> {
    if (agentMadeAt !== undefined) {
      // The account's hold first, as an erasure takes it, then the agent's row, which deleteAgent locks:
      // a removal either finds this row or is found here.
      const account = localAccountOf(log.agentGaii);
      return this.withAccounts(account ? [account] : [], async () => {
        const same = await this.db.selectFrom('Agent').select('gaii').where('gaii', '=', log.agentGaii)
          .where('createdAt', '=', new Date(agentMadeAt) as never).forKeyShare().executeTakeFirst();
        if (same) await this.appendDeliveryLog(log);
      });
    }
    await this.db.insertInto('WebhookDeliveryLog').values({
      id: log.id,
      agentGaii: log.agentGaii,
      event: log.event,
      payload: jsonb(log.payload),
      status: log.status,
      httpStatus: log.httpStatus ?? null,
      errorMessage: log.errorMessage ?? null,
      attemptCount: log.attemptCount,
      latencyMs: log.latencyMs,
      createdAt: new Date(log.createdAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
  },

  async listDeliveryLog(this: PostgresKyselyStorage, agentGaii: string, limit?: number): Promise<WebhookDeliveryLog[]> {
    const rows = await this.db.selectFrom('WebhookDeliveryLog').selectAll()
      .where('agentGaii', '=', agentGaii).orderBy('createdAt', 'desc').limit(limit ?? 50).execute();
    return rows.map(toDeliveryLog);
  },

  async pruneDeliveryLog(this: PostgresKyselyStorage, agentGaii: string, keepCount: number): Promise<number> {
    // Cutoff = the keepCount-th newest row's createdAt; delete everything at or older than it.
    const cutoffRows = await this.db.selectFrom('WebhookDeliveryLog').select('createdAt')
      .where('agentGaii', '=', agentGaii).orderBy('createdAt', 'desc').limit(1).offset(keepCount).execute();
    if (cutoffRows.length === 0) return 0;
    const cutoff = cutoffRows[0].createdAt;
    const r = await this.db.deleteFrom('WebhookDeliveryLog')
      .where('agentGaii', '=', agentGaii).where('createdAt', '<=', cutoff).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
};

// ── 4. Sharing Groups (SharingGroup) ──

export const sharingGroupMethods = {
  async createSharingGroup(this: PostgresKyselyStorage, record: SharingGroupRecord): Promise<SharingGroupRecord> {
    await this.db.insertInto('SharingGroup').values({
      id: record.id,
      name: record.name,
      description: record.description ?? null,
      ownerGaii: record.ownerGaii,
      members: jsonb(record.members),
      defaultPermissions: jsonb(record.defaultPermissions),
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },

  async getSharingGroup(this: PostgresKyselyStorage, id: string): Promise<SharingGroupRecord | null> {
    const r = await this.db.selectFrom('SharingGroup').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toSharingGroupRecord(r) : null;
  },

  async listSharingGroups(this: PostgresKyselyStorage, ownerGaii: string): Promise<SharingGroupRecord[]> {
    const rows = await this.db.selectFrom('SharingGroup').selectAll()
      .where('ownerGaii', '=', ownerGaii).orderBy('createdAt', 'desc').execute();
    return rows.map(toSharingGroupRecord);
  },

  async listSharingGroupsByMember(this: PostgresKyselyStorage, identifier: string): Promise<SharingGroupRecord[]> {
    // JSON member arrays aren't filtered in SQL (parity with Mongo) — load all, filter in memory.
    const rows = await this.db.selectFrom('SharingGroup').selectAll().orderBy('createdAt').orderBy('id').execute();
    return rows
      .filter(r => {
        const members = r.members as unknown as Array<{ identifier: string }>;
        return Array.isArray(members) && members.some(m => m.identifier === identifier);
      })
      .map(toSharingGroupRecord);
  },

  async updateSharingGroup(this: PostgresKyselyStorage, id: string, updates: Partial<SharingGroupRecord>): Promise<SharingGroupRecord | null> {
    // Only the fields the update names: a rename that wrote the member list it had read put back a
    // member whose account was erased meanwhile.
    const data: Record<string, unknown> = { updatedAt: new Date() };
    if (updates.name !== undefined) data.name = updates.name;
    if (updates.description !== undefined) data.description = updates.description;
    if (updates.members !== undefined) data.members = jsonb(updates.members);
    if (updates.defaultPermissions !== undefined) data.defaultPermissions = jsonb(updates.defaultPermissions);
    const rows = await this.db.updateTable('SharingGroup').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toSharingGroupRecord(rows[0]) : null;
  },

  /** @see SharingGroupRepository.changeSharingGroupMembers */
  async changeSharingGroupMembers(this: PostgresKyselyStorage, id: string, change: (members: SharingGroupMember[]) => SharingGroupMember[] | null): Promise<SharingGroupRecord | null> {
    // The row is locked for the read, so a second change waits and starts from what this one wrote.
    return this.transaction(async () => {
      const row = await this.db.selectFrom('SharingGroup').selectAll().where('id', '=', id).forNoKeyUpdate().executeTakeFirst();
      const next = row ? change(toSharingGroupRecord(row).members) : null;
      if (!next) return null;
      const rows = await this.db.updateTable('SharingGroup').set({ members: jsonb(next), updatedAt: new Date() } as never)
        .where('id', '=', id).returningAll().execute();
      return rows[0] ? toSharingGroupRecord(rows[0]) : null;
    });
  },

  async deleteSharingGroup(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('SharingGroup').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async countEntriesReferencingGroup(this: PostgresKyselyStorage, groupId: string): Promise<number> {
    // Both Memory rows and StorageFile rows can carry a group id — sum both (matches Prisma), plus
    // the key-space shares pointed at it, which are now the main way a group reaches anything.
    const [mem, file, shares] = await Promise.all([
      this.db.selectFrom('Memory').select(eb => eb.fn.countAll().as('c')).where('groupId', '=', groupId).executeTakeFirst(),
      this.db.selectFrom('StorageFile').select(eb => eb.fn.countAll().as('c')).where('groupId', '=', groupId).executeTakeFirst(),
      this.db.selectFrom('GroupShare').select(eb => eb.fn.countAll().as('c')).where('groupId', '=', groupId).executeTakeFirst(),
    ]);
    return Number(mem?.c ?? 0) + Number(file?.c ?? 0) + Number(shares?.c ?? 0);
  },

  // ── Key-space shares (GroupShare) ──

  async createGroupShare(this: PostgresKyselyStorage, record: GroupShareRecord): Promise<GroupShareRecord> {
    await this.db.insertInto('GroupShare').values({
      id: record.id,
      groupId: record.groupId,
      ownerGaii: record.ownerGaii,
      keyPattern: record.keyPattern,
      note: record.note ?? null,
      expiresAt: record.expiresAt ? new Date(record.expiresAt) : null,
      createdAt: new Date(record.createdAt),
      createdBy: record.createdBy,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return record;
  },

  async getGroupShare(this: PostgresKyselyStorage, id: string): Promise<GroupShareRecord | null> {
    const r = await this.db.selectFrom('GroupShare').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toGroupShareRecord(r) : null;
  },

  async listGroupSharesByOwner(this: PostgresKyselyStorage, ownerGaii: string): Promise<GroupShareRecord[]> {
    const rows = await this.db.selectFrom('GroupShare').selectAll()
      .where('ownerGaii', '=', ownerGaii).orderBy('createdAt', 'desc').execute();
    return rows.map(toGroupShareRecord);
  },

  async listGroupSharesByGroups(this: PostgresKyselyStorage, groupIds: string[]): Promise<GroupShareRecord[]> {
    if (groupIds.length === 0) return [];
    const rows = await this.db.selectFrom('GroupShare').selectAll()
      .where('groupId', 'in', groupIds).orderBy('createdAt', 'desc').execute();
    return rows.map(toGroupShareRecord);
  },

  async deleteGroupShare(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('GroupShare').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async deleteGroupSharesByGroup(this: PostgresKyselyStorage, groupId: string): Promise<number> {
    const r = await this.db.deleteFrom('GroupShare').where('groupId', '=', groupId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
};
