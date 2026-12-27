/**
 * @file test/unit/once-only-step-incident.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-only start step that names something on the Security page does not record itself
 *   as run when that incident could not be written: the start fails, the claim goes, and the next start
 *   names it (services/security-incident.ts, recordRequiredIncident). recordSecurityIncident answers a
 *   failed write with `recorded: false` and does not throw, so before 2026-12-26 each of these steps
 *   wrote its finished record and the operator never saw the question.
 *
 *   One case per step, each on SQLite in memory: what the step names is stored, the first run cannot
 *   write the incident, and the second run writes exactly one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/once-only-step-incident.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-26 -- The step for the rows older account erasures left.
 *   2026-12-27 -- The outsider accounts open past their last day (security review portion 72, item 8).
 *   v1.0.0 -- 2026-12-26 -- Initial (security review portion 59).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { listSecurityIncidents, SECURITY_INCIDENT_PREFIX } from '../../src/services/security-incident.js';
import { settleNamesLeftOnce, NAMES_LEFT_KEY } from '../../src/services/owner/names-left-once.js';
import { settleRowsLeftOnce, ROWS_LEFT_KEY } from '../../src/services/owner/rows-left-once.js';
import { moveErasedLockHoldersOnce, ERASED_LOCK_HOLDERS_KEY } from '../../src/services/csm/erased-lock-holders.js';
import { clearErasedGroupMembersOnce, ERASED_GROUP_MEMBERS_KEY } from '../../src/services/conversation/erased-members.js';
import { reportAnonymousPrincipalRecordsOnce, ANONYMOUS_PRINCIPAL_RECORDS_KEY } from '../../src/services/incident/anonymous-principal-records.js';
import { reportStrayAgentFacesOnce, STRAY_AGENT_FACES_KEY } from '../../src/services/app/stray-agent-faces.js';
import { assignAppIdsOnce, APP_ID_MIGRATION_KEY } from '../../src/services/app-space/id-migration.js';
import { reportErasureLeftoverSchedulesOnce, ERASURE_LEFTOVER_SCHEDULES_KEY } from '../../src/services/incident/erasure-leftover-schedules.js';
import { flagOrphanPeerApprovalsOnce, FEDERATION_ORPHAN_APPROVALS_KEY } from '../../src/services/federation/orphan-approvals.js';
import { EXTERNAL_GAII } from '../../src/services/account/external.js';
import { EXTERNAL_OPEN_KEY, reportOpenExternalsOnce } from '../../src/services/account/external-open-once.js';
import { nameClosedSignInPeersOnce, FED16_SIGNIN_STEP_KEY } from '../../src/services/federation/signin-permission-step.js';
import { placeKnowledgeLinkOwnersOnce, KNOWLEDGE_LINK_OWNER_STEP_KEY } from '../../src/services/knowledge/link-owner-keep.js';
import { bindPackageGrantKeysOnce, PACKAGE_GRANT_KEYS_KEY } from '../../src/services/packages/sale/package-grant-key-migration.js';
import { writeGrant } from '../../src/services/package-grants/package-grant-shards.js';
import { classifySubdomainSiteOriginsOnce, SUBDOMAIN_SITE_ORIGIN_STEP_KEY } from '../../src/services/subdomain/site-origin-keep.js';
import { reportLostWorkspacesOnce, LOST_WORKSPACES_STEP_KEY } from '../../src/services/workspace/operations/lost-workspaces.js';
import { moveAppPartiesToTablesOnce, APP_PARTIES_MOVED_KEY } from '../../src/services/app-parties/move-to-tables.js';
import { partyDataKey } from '../../src/services/app-parties/contract.js';
import { moveRowLabelsOnce, ROW_ADDRESS_STEP_KEY } from '../../src/services/classification/row-address-move.js';
import { markPlatformFeeWritersOnce, PLATFORM_FEE_WRITERS_STEP_KEY } from '../../src/commerce/platform-fee-writers.js';
import { putRecord } from '../../src/commerce/platform-fee.js';

const NODE = 'once-only-incident';
const config = { ...loadConfig().config, nodeId: NODE, classificationMode: 'all' } as AimeatConfig;
const EARLY = '2026-02-01T00:00:00.000Z';
const REGISTERED = '2026-10-01T00:00:00.000Z';
const alice = `alice@${NODE}`;

const account = (s: Storage, name: string, createdAt = REGISTERED) =>
  s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
const record = (s: Storage, key: string, value: unknown, extra: Record<string, unknown> = {}) =>
  s.setMemory({ key, ownerGaii: alice, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: EARLY, updatedAt: EARLY, ...extra } as never);
const organism = (s: Storage) => s.createOrganism({
  id: 'org1', name: 'Org', description: '', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice],
  admins: [], members: [], agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
  moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false },
  memoryNamespace: 'organism.org1', createdAt: EARLY, updatedAt: EARLY,
} as never);

/** The same storage, which cannot write an incident while `down.now` is true. */
function withoutIncidents(storage: Storage, down: { now: boolean }): Storage {
  return new Proxy(storage, {
    get(t, p) {
      const v = Reflect.get(t, p, t) as unknown;
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        if (down.now && p === 'setMemory' && String((a[0] as { key?: string }).key).startsWith(SECURITY_INCIDENT_PREFIX)) throw new Error('the store is not answering');
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    },
  });
}

interface Step { name: string; key: string; type: string; stored: (s: Storage) => Promise<unknown>; run: (s: Storage) => Promise<unknown> }

const STEPS: Step[] = [
  {
    name: 'the names older erasures left', key: NAMES_LEFT_KEY, type: 'erased_account_names', run: s => settleNamesLeftOnce(s, config),
    stored: async s => {
      await account(s, 'bob');
      await s.createGHII({ ghii: `bob@${NODE}`, username: 'bob', nodeId: NODE, ownerName: 'bob', displayName: 'bob', verificationLevel: 0, totpEnabled: false, createdAt: REGISTERED, updatedAt: REGISTERED });
      await record(s, 'notes.old', { text: 'x' });
      await s.archiveMemoryByKey('notes.old', { archivedRoot: 'rec:notes.old', archivedBy: `bob@${NODE}`, archivedAt: EARLY, match: 'exact' });
    },
  },
  {
    name: 'the rows older erasures left', key: ROWS_LEFT_KEY, type: 'erased_account_rows', run: s => settleRowsLeftOnce(s, config),
    stored: s => s.createDirectMessage({
      id: 'm1', ownerGhii: `bob@${NODE}`, conversationId: 'c1', senderGhii: alice, recipientGhii: `bob@${NODE}`, body: 'To the first bob.',
      status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: NODE, createdAt: EARLY, deliveredAt: EARLY,
    } as never),
  },
  {
    name: 'the schema locks of erased accounts', key: ERASED_LOCK_HOLDERS_KEY, type: 'erased_lock_holders', run: s => moveErasedLockHoldersOnce(s, config),
    stored: async s => {
      await account(s, 'bob');
      await s.setSchema({ keyPattern: 'plans.', applyTo: 'prefix', schemaJson: { type: 'object' }, schemaMode: 'open', lockedBy: `bob@${NODE}`, setAt: EARLY, updatedAt: EARLY });
    },
  },
  {
    name: 'the group members of erased accounts', key: ERASED_GROUP_MEMBERS_KEY, type: 'erased_group_members', run: s => clearErasedGroupMembersOnce(s, config),
    stored: async s => {
      await account(s, 'alice', EARLY);
      await account(s, 'bob');
      const bob = `bob@${NODE}`;
      await s.createConversation({ id: 'g1', kind: 'group', subject: 'Plans', createdBy: alice, participants: [alice, bob], createdAt: EARLY, updatedAt: EARLY } as never);
      await s.createDirectMessage({
        id: 'm1', ownerGhii: alice, conversationId: 'g1', senderGhii: bob, recipientGhii: 'group:g1', body: 'From the first bob.',
        status: 'delivered', direction: 'inbound', origin: 'local', originNodeId: NODE, createdAt: EARLY, deliveredAt: EARLY,
      } as never);
    },
  },
  {
    name: 'the records of the shared anonymous agent', key: ANONYMOUS_PRINCIPAL_RECORDS_KEY, type: 'anonymous_principal_records', run: s => reportAnonymousPrincipalRecordsOnce(s, config),
    stored: s => record(s, 'skills.note.manifest', {}, { ownerGaii: `anonymous@${NODE}`, visibility: 'public' }),
  },
  {
    name: 'the stray copies of an app\'s description for AIs', key: STRAY_AGENT_FACES_KEY, type: 'stray_agent_faces', run: s => reportStrayAgentFacesOnce(s, config),
    stored: async s => {
      await s.createApp({
        ownerGaii: alice, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
        manifest: { name: 'club', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
        mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: EARLY,
      } as never);
      await record(s, 'apps.club.html.agentface', 'text', { ownerGaii: `bob@${NODE}`, visibility: 'public' });
    },
  },
  {
    name: 'the app grants that name no app file', key: APP_ID_MIGRATION_KEY, type: 'app_grants_without_app', run: s => assignAppIdsOnce(s, config),
    stored: s => s.createAppGrant({
      grantId: 'g-1', app: 'alice', appName: 'alice', appOrigin: 'https://app.test', owner: 'bob', gaii: `bob@${NODE}`,
      scopes: ['memory:read'], refreshTokenHash: null, createdAt: EARLY, lastUsedAt: null, revoked: false,
    } as never),
  },
  {
    name: 'the schedules of erased accounts', key: ERASURE_LEFTOVER_SCHEDULES_KEY, type: 'erasure_leftover_schedules', run: s => reportErasureLeftoverSchedulesOnce(s, config),
    stored: s => s.createScheduledJob({
      id: 'schedule:s1', name: 'digest', displayName: 'Digest', type: 'ai', cron: '0 7 * * *', enabled: true,
      createdBy: `claude#gone@${NODE}`, ownerScope: `gone@${NODE}`, createdAt: EARLY, updatedAt: EARLY,
    } as never),
  },
  {
    name: 'the approvals of peers that are gone', key: FEDERATION_ORPHAN_APPROVALS_KEY, type: 'federation_orphan_approvals', run: s => flagOrphanPeerApprovalsOnce(s, config, []),
    stored: s => s.createPeeringRequest({
      id: 'r1', fromNodeId: 'gone', fromNodeUrl: 'https://gone.example', toNodeId: NODE, publicKey: 'a2V5', status: 'approved', createdAt: EARLY, updatedAt: EARLY,
    }),
  },
  {
    name: 'the outsider accounts open past their last day', key: EXTERNAL_OPEN_KEY, type: 'external_accounts_open', run: s => reportOpenExternalsOnce(s, config),
    stored: async s => {
      await account(s, 'carol', EARLY);
      await record(s, 'external.carol', { organisms: [], at: EARLY, until: EARLY, closedAt: EARLY }, { ownerGaii: EXTERNAL_GAII });
    },
  },
  {
    name: 'the peers whose sign-in checks stopped', key: FED16_SIGNIN_STEP_KEY, type: 'federated_signin_closed',
    run: s => nameClosedSignInPeersOnce(s, config, [{ nodeId: 'closed', status: 'active', tier: 'member', allowFederatedAuth: false } as never]),
    stored: async () => undefined,
  },
  {
    name: 'the knowledge links with no owner', key: KNOWLEDGE_LINK_OWNER_STEP_KEY, type: 'knowledge_link_owner', run: s => placeKnowledgeLinkOwnersOnce(s, config),
    stored: async s => {
      await account(s, 'alice', EARLY);
      await account(s, 'bob', EARLY);
      await record(s, 'packages/kit/manifest', {}, { ownerGaii: `bob@${NODE}`, visibility: 'public' });
      await s.createLink({ source: 'packages/kit/manifest', target: 'packages/other/manifest', relation: 'references', description: 'x', linked_by: 'alice', linked_at: EARLY } as never, '');
    },
  },
  {
    name: 'the package grants bound to no key', key: PACKAGE_GRANT_KEYS_KEY, type: 'package_grants_unbound', run: s => bindPackageGrantKeysOnce(s, config),
    stored: s => writeGrant(s, 'kit::alice', 'aimeat-gone-003', { nodeId: 'aimeat-gone-003', updatesUntil: null, grantedAt: EARLY, grantedBy: 'alice', updatedAt: EARLY } as never),
  },
  {
    name: 'the subdomains of unknown origin', key: SUBDOMAIN_SITE_ORIGIN_STEP_KEY, type: 'subdomain_site_origin', run: s => classifySubdomainSiteOriginsOnce(s, config),
    stored: s => s.createSubdomainSite({ subdomain: 'brand', kind: 'app', target: 'alice/notes.html', enabled: true, createdBy: alice, createdAt: EARLY, updatedAt: EARLY } as never),
  },
  {
    name: 'the workspaces without a manifest', key: LOST_WORKSPACES_STEP_KEY, type: 'lost_workspaces', run: s => reportLostWorkspacesOnce(s, config),
    stored: async s => { await organism(s); await record(s, 'organism.org1.w.ws1.notes.n1.latest', { markdown: 'x' }); },
  },
  {
    name: 'the app users left in memory', key: APP_PARTIES_MOVED_KEY, type: 'app_party_move_left', run: s => moveAppPartiesToTablesOnce(s, config),
    stored: s => record(s, partyDataKey('alice/shop.html', 'uid-nobody', 'cart'), { items: [] }),
  },
  {
    name: 'the row labels no single row fits', key: ROW_ADDRESS_STEP_KEY, type: 'row_label_address', run: s => moveRowLabelsOnce(s, config),
    stored: async s => {
      await organism(s);
      await s.createMembership({ id: 'ms1', organismId: 'org1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: EARLY } as never);
      await record(s, 'organism.org1.meta.workspaces', { workspaces: [{ id: 'ws1', name: 'One', createdAt: EARLY, createdBy: 'alice' }] });
      await record(s, 'organism.org1.w.ws1.meta.manifest', { manifestVersion: '1', name: 'One', kind: 'project',
        objectTypes: [{ name: 'log', namespace: 'ops.log', backing: 'rows' }, { name: 'other', namespace: 'ops.other', backing: 'rows' }] });
      for (const namespace of ['ops.log', 'ops.other']) await s.appendWorkspaceRows([{
        id: `row-${namespace}`, organismId: 'org1', wsId: 'ws1', namespace, rowId: 'both', k1: '', k2: '', k3: '', occurredAt: EARLY, createdAt: EARLY, updatedAt: EARLY,
        createdBy: alice, updatedBy: alice, body: { m: 1 }, bytes: 10,
      } as never]);
      const at = REGISTERED;
      await s.putContentLabel({
        id: 'label-1', kind: 'row', scope: 'organism:org1', key: 'ws1/Former name/both', ownerGaii: null, label: 'luottamuksellinen', source: 'human', locked: true,
        suggestion: null, justification: null, humanSaid: null, history: [{ at, by: alice, source: 'human', action: 'set', from: 'sisainen', to: 'luottamuksellinen' }], setBy: alice, updatedAt: at,
      } as never);
    },
  },
  {
    name: 'the fee records nothing decides', key: PLATFORM_FEE_WRITERS_STEP_KEY, type: 'platform_fee_records', run: s => markPlatformFeeWritersOnce(s, config),
    stored: async s => {
      await account(s, 'carol', EARLY);
      await putRecord(s, `carol@${NODE}`, 'commerce.platform-fee.tc-1', {
        fee: 3_000_000, currency: 'EUR', mode: 'receivable', handler: 'test.money', sellerGhii: `carol@${NODE}`, buyerGhii: `bob@${NODE}`, trackingCode: 'tc-1', at: EARLY,
      });
    },
  },
];

describe('a start step whose Security page incident could not be written', () => {
  it.each(STEPS.map(step => [step.name, step] as const))('asks again at the next start: %s', async (_name, step) => {
    const real = new SqliteStorage(':memory:') as unknown as Storage & { close(): void };
    const down = { now: true };
    const s = withoutIncidents(real, down);
    try {
      await step.stored(s);
      await expect(step.run(s)).rejects.toThrow('could not be written');
      expect(await real.getMemory(`system@${NODE}`, step.key)).toBeNull();

      down.now = false;
      await step.run(s);
      const named = (await listSecurityIncidents(real, config)).items.filter(i => i.type === step.type);
      expect(named).toHaveLength(1);
      expect(await real.getMemory(`system@${NODE}`, step.key)).not.toBeNull();
    } finally { real.close(); }
  });
});
