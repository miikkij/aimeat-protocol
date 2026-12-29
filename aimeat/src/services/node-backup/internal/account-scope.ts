/**
 * @file src/services/node-backup/internal/account-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose content the restore of one account may bring back, and which of the account's records
 *   stay out. Decided on what is true on the server NOW: the agents, the apps and the organisms the person
 *   has today, not the ones the backup names.
 *
 *   ORGANISMS. In an organism with other members the person's own records of a workspace that still exists
 *   come back, and nothing else: a workspace the others deleted stays deleted. In an organism whose only
 *   member is the person, what the organism itself holds is the person's too, and a deleted workspace comes
 *   back whole. Who may enter, a public link and an intake form never come back with it.
 *
 *   RECORDS THE SERVER ACTS ON (utils/reserved-keys.ts), credentials (services/secret/records.ts) and
 *   workflow definitions stay out: they give rights, move money or start work. So do three kinds of record
 *   that a job of the server reads and acts on (STARTS_WORK). A conversation with the AI is the person's own
 *   text and comes back. A living document is content and comes back paused (account-write.ts).
 * @structure ItemKind · LeftOutReason · AccountScope · scopeOf(deps, owner) · placeOfRecord(scope, holder, key) ·
 *   placeOfWorkspace(scope, organismId, ws) · readersNow · appAccessNow · isPriceOrAccess · isLivingConfigKey
 * @usage const place = placeOfRecord(scope, holder, key); if ('out' in place) left.add(place.out);
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { StageAccount } from '../../../storage/backup/account-stage.js';
import { loadOwnerAgents } from '../../owner-scope/owner-identity.js';
import { isReservedServerKey } from '../../../utils/reserved-keys.js';
import { isSecretRecordKey } from '../../secret/records.js';
import { isKycKey } from '../../kyc/store.js';
import { workspaceRegistrations, type WorkspaceRegistryEntry } from '../../place/meta-read.js';
import { organismNamespace } from '../../place/own-namespace.js';
import { isNodeReservedPart } from '../../place/record-key.js';
import { WORKFLOWS_NAMESPACE } from '../../place/workflow-space.js';

/** What a thing is, as the page and the tools name it. */
export type ItemKind = 'app' | 'app_data' | 'memory' | 'chat' | 'workspace' | 'file' | 'message' | 'bookkeeping' | 'link';

/** Why something the backup has of the account is not brought back. */
export type LeftOutReason = 'removed_agent' | 'server_record' | 'secret' | 'expired' | 'in_bin' | 'not_member' | 'workspace_deleted'
  | 'place_setting' | 'price_or_access' | 'app_moved' | 'own_file_store' | 'moderated';

interface OrganismNow {
  /** The person is its only member. */
  alone: boolean;
  /** The workspaces it has. */
  workspaces: ReadonlySet<string>;
}

export interface AccountScope {
  who: StageAccount;
  organisms: ReadonlyMap<string, OrganismNow>;
  /** When each of the person's agents was made. */
  agents: ReadonlyMap<string, string>;
  /** Workspaces of the backup that are gone from an organism whose only member is the person: `<organism>/<ws>`. */
  lost: Map<string, WorkspaceRegistryEntry>;
}

export async function scopeOf({ storage, config }: { storage: Storage; config: AimeatConfig }, owner: string): Promise<AccountScope> {
  const ghii = `${owner}@${config.nodeId}`;
  const agents = await loadOwnerAgents(storage, owner);
  const organisms = new Map<string, OrganismNow>();
  for (const m of await storage.listMembershipsByGhii(owner)) {
    if (m.status !== 'active' || organisms.has(m.organismId) || !await storage.getOrganism(m.organismId)) continue;
    const members = await storage.listMembers(m.organismId, { status: 'active' });
    organisms.set(m.organismId, {
      alone: members.length === 1,
      workspaces: new Set((await workspaceRegistrations(storage, m.organismId, { nodeId: config.nodeId })).keys()),
    });
  }
  return {
    who: {
      owner, ghii,
      // The bare name is where the seed records of what the person installed are.
      identities: new Set([owner, ghii, ...agents.map(a => a.gaii)]),
      apps: new Set(),
      organisms: new Set([...organisms].filter(([, o]) => o.alone).flatMap(([id]) => [id, organismNamespace(id)])),
    },
    organisms, agents: new Map(agents.map(a => [a.gaii, a.createdAt])), lost: new Map(),
  };
}

/** What a deleted workspace needs to be one again. Its members, its public link and its forms are not in the list. */
const WORKSPACE_PARTS: ReadonlySet<string> = new Set(['meta.manifest', 'meta.readme', 'meta.sections', 'meta.rules', 'meta.structure', 'meta.colors']);
const partOf = (rel: string) => rel.split('.').slice(0, 2).join('.');

/** Whether content of a workspace has a place to come back to. */
export function placeOfWorkspace(scope: AccountScope, organismId: string, ws: string): { out: LeftOutReason } | { lost: boolean } {
  const organism = scope.organisms.get(organismId);
  if (!organism) return { out: 'not_member' };
  if (organism.workspaces.has(ws)) return { lost: false };
  return scope.lost.has(`${organismId}/${ws}`) ? { lost: true } : { out: 'workspace_deleted' };
}

/** Who may read a thing that comes back: what an organism or a workspace opened is kept only where the person has a place in it now. */
export function readersNow(scope: AccountScope, visibility: string, ref: string): { visibility: string; workspaceRef: string | null } {
  const organism = /^organism:(.+)$/.exec(visibility)?.[1];
  if (organism) return { visibility: scope.organisms.has(organism) ? visibility : 'private', workspaceRef: ref || null };
  if (visibility !== 'workspace') return { visibility, workspaceRef: ref || null };
  const kept = ref.split(/\s+/).filter((at) => { const [org, ws] = at.split('/'); return Boolean(org && ws) && !('out' in placeOfWorkspace(scope, org, ws)); });
  return kept.length > 0 ? { visibility, workspaceRef: kept.join(' ') } : { visibility: 'private', workspaceRef: null };
}

/** Who may open an app that comes back: an organism the person has left since is no longer opened to. */
export function appAccessNow(scope: AccountScope, access: string): string {
  const organism = /^organism:(.+)$/.exec(access)?.[1];
  return organism && !scope.organisms.has(organism) ? 'owner' : access;
}

/** A record that says at what price something is sold, or who reads an app's data. An agent's offers, an app's tools and its data map. */
export const isPriceOrAccess = (key: string): boolean => /^agents\..+\.offers$/.test(key) || /^apps\..+\.(tools|datamap)$/.test(key);

/** Automatic replies (message/tracked-response.ts), report subscriptions (reports/subscriptions.ts) and saved searches (reuse/watches.ts): a job acts on the record itself. */
const STARTS_WORK = /^(tracked-response|reports\.sub|reuse\.watch)\./;

/** A living document's settings, which the pulse (living/pulse.ts) reads. */
export const isLivingConfigKey = (key: string): boolean => /^organism\.[^.]+\.w\.[^.]+\.living\.[^.]+\.latest$/.test(key);

export function placeOfRecord(scope: AccountScope, holder: string, key: string): { out: LeftOutReason } | { kind: ItemKind } {
  if (isSecretRecordKey(key)) return { out: 'secret' };
  if (isKycKey(key)) return { out: 'server_record' };
  const inOrganism = /^organism\.([^.]+)\.(.+)$/.exec(key);
  if (inOrganism) {
    const [, organismId, rest] = inOrganism;
    const inWorkspace = /^w\.([^.]+)\.(.+)$/.exec(rest);
    if (!inWorkspace) {
      if (!scope.organisms.has(organismId)) return { out: 'not_member' };
      return isNodeReservedPart(rest) || rest.startsWith('meta.') ? { out: 'place_setting' } : { kind: 'workspace' };
    }
    const [, ws, rel] = inWorkspace;
    const place = placeOfWorkspace(scope, organismId, ws);
    if ('out' in place) return place;
    if (rel === WORKFLOWS_NAMESPACE || rel.startsWith(`${WORKFLOWS_NAMESPACE}.`)) return { out: 'server_record' };
    if (isNodeReservedPart(rel) && !(place.lost && WORKSPACE_PARTS.has(partOf(rel)))) return { out: 'place_setting' };
    return { kind: 'workspace' };
  }
  if (key.startsWith('chat.')) return { kind: 'chat' };
  if (isReservedServerKey(key) || STARTS_WORK.test(key)) return { out: 'server_record' };
  return { kind: holder.startsWith('app:') ? 'app_data' : 'memory' };
}
