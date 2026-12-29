/**
 * @file src/services/workspace/operations/lost-workspaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workspaces whose records exist and whose manifest is gone. Until 2026-12-05 a
 *   workspace's manifest and registry entry were memory records of the account that registered it,
 *   and an account erasure deleted them: the other members' records stayed in the store, and the
 *   workspace stopped opening for everyone (services/workspace/place-held.ts says what holds them
 *   now). Nothing can bring the lost manifest back, and nothing here invents one.
 *
 *   THE FINDER reads, and changes nothing. A workspace is lost when memory rows lie under
 *   `organism.<id>.w.<ws>.` of an organism that exists and no copy of its manifest counts
 *   (services/place/meta-read.ts). For each one it says what the rows themselves show: how many
 *   there are and under how many holders, the newest write, and its SPACES: each namespace a record
 *   lies in, whether its records are documents (a value with a `markdown` text) or records, and
 *   whether a schema lock for the namespace is still stored.
 *
 *   WHAT CAN BE REBUILT, AND WHAT CANNOT. The shape (which spaces, of which kind, held to which
 *   stored schema) can be read from positive evidence, so a rebuild writes a manifest that declares
 *   exactly those spaces, under the organism's own namespace, and registers the workspace there.
 *   Lost for good: the workspace's name (unless a registry entry still names it), its description
 *   and readme, each space's write role and rules (every rebuilt space takes the default), its
 *   sections, pinned apps and sharing settings, a row space's declaration (rows are stored in a
 *   table of their own, which no memory row describes), and every member's role: the grants were
 *   the erased creator's consents. After a rebuild the organism's owners and admins read the
 *   workspace and give the roles again. A workspace whose rows name no usable space is listed as not
 *   rebuildable, with the reason.
 *
 *   THE DECISION IS THE OPERATOR'S (CLAUDE.md of the area, backend rule: what a start step cannot
 *   decide on evidence becomes one incident on the Security page). reportLostWorkspacesOnce names
 *   the rebuildable ones in one incident, one entry each, action 'rebuild' or 'keep', at the first
 *   start after the update; reportLostWorkspaces is the same on the operator's request.
 * @structure LostWorkspace · findLostWorkspaces · LOST_WORKSPACES_INCIDENT_TYPE · reportLostWorkspaces ·
 *   reportLostWorkspacesOnce · rebuildLostWorkspace (EntryActor)
 * @usage const lost = await findLostWorkspaces({ storage, config });
 * @version-history
 *   2026-12-30 — A rebuild is not held to the limit of active spaces (place/space-room.ts).
 *   2026-12-26 — The schema locks are listed without their schemas (security review portion 72).
 *   2026-12-26 — An incident that could not be written is an error, so the start step does not finish and the
 *     operator's check does not answer with the id of an incident that is not there (security review portion 59).
 *   2026-12-25 — The key scan pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-12-05 — Initial (a workspace and its content stay when the writer's account is
 *     erased or the writer leaves).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { claimOnceOnlyStep } from '../../once-only-step.js';
import { recordRequiredIncident, listSecurityIncidents, type IncidentEntry } from '../../security-incident.js';
import { emitChange } from '../../event-bus.js';
import { updateRecord } from '../../record-cas.js';
import { validateMemoryWrite } from '../../schema-validator.js';
import { organismNamespace } from '../../place/own-namespace.js';
import { readWorkspaceMetaRecord, findWorkspaceRegistration, type WorkspaceRegistryEntry } from '../../place/meta-read.js';
import { backfillManifestEnvelope, normalizeObjectTypes } from '../meta.js';
import { isNodeReservedPart } from '../../place/record-key.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One space the rows of a lost workspace show. */
export interface LostSpace {
  namespace: string;
  mode: 'document' | 'records';
  records: number;
  /** A schema lock for the namespace is still stored. */
  schema: boolean;
}

export interface LostWorkspace {
  organism_id: string;
  organism_name: string;
  ws: string;
  /** The name a registry entry still gives it, when one is left. */
  name: string | null;
  /** Memory rows under the workspace, history rows left out. */
  records: number;
  /** How many identities hold them. */
  holders: number;
  /** The newest write among them. */
  newest: string;
  spaces: LostSpace[];
  rebuildable: boolean;
  /** Why not, when it is not. */
  reason?: string;
}

/** The incident's type, which services/incident-acts/decisions.ts dispatches on. */
export const LOST_WORKSPACES_INCIDENT_TYPE = 'lost_workspaces';

/** The record under `system@<nodeId>` that says this node has run the start step. */
export const LOST_WORKSPACES_STEP_KEY = 'migrations.2026-12-05.lost-workspaces';

const PAGE = 1000;

/** Every workspace whose rows exist and whose manifest is gone, by organism name then id. */
export async function findLostWorkspaces(deps: Deps): Promise<LostWorkspace[]> {
  const { storage, config } = deps;
  interface Seen { org: string; ws: string; rows: Array<{ rel: string; owner: string; key: string }>; holders: Set<string>; newest: string }
  const seen = new Map<string, Seen>();
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemoryMeta({ prefix: 'organism.', archived: 'include', excludeVersionRows: true, limit: PAGE, after });
    for (const m of items) {
      const at = /^organism\.([^.]+)\.w\.([^.]+)\.(.+)$/.exec(m.key);
      if (!at) continue;
      const [, org, ws, rel] = at as unknown as [string, string, string, string];
      // A request for access is the asker's own record, not the workspace's.
      if (rel.startsWith('access.')) continue;
      const id = `${org}/${ws}`;
      const s = seen.get(id) ?? { org, ws, rows: [], holders: new Set<string>(), newest: '' };
      s.rows.push({ rel, owner: m.ownerGaii, key: m.key });
      s.holders.add(m.ownerGaii);
      if (String(m.updatedAt) > s.newest) s.newest = String(m.updatedAt);
      seen.set(id, s);
    }
    if (items.length < PAGE) break;
    after = items.at(-1);
  }

  const out: LostWorkspace[] = [];
  const organisms = new Map<string, { name: string } | null>();
  for (const s of seen.values()) {
    if (!organisms.has(s.org)) organisms.set(s.org, await storage.getOrganism(s.org));
    const organism = organisms.get(s.org);
    // Rows of an organism that no longer exists are another matter: there is no place to open.
    if (!organism) continue;
    if (await readWorkspaceMetaRecord(storage, s.org, s.ws, 'meta.manifest', config.nodeId, { archived: 'include' })) continue;

    // The spaces the rows show. A stored schema lock names its namespace exactly; without one the
    // namespace is the key without its last part, the record's id.
    const root = `organism.${s.org}.w.${s.ws}.`;
    const locked = (await storage.listSchemas(root, { heads: true })).map(x => x.keyPattern.slice(root.length)).filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const spaces = new Map<string, { records: Set<string>; sample: { owner: string; key: string } | null }>();
    for (const row of s.rows) {
      if (row.rel.startsWith('meta.') || row.rel.startsWith('skills.')) continue;
      const base = row.rel.replace(/\.(latest|draft)$/, '');
      const ns = locked.find(l => base.startsWith(`${l}.`)) ?? base.split('.').slice(0, -1).join('.');
      if (!ns) continue;
      const sp = spaces.get(ns) ?? { records: new Set<string>(), sample: null };
      sp.records.add(base);
      if (!sp.sample && !row.rel.endsWith('.draft')) sp.sample = { owner: row.owner, key: row.key };
      spaces.set(ns, sp);
    }
    const found: LostSpace[] = [];
    for (const [namespace, sp] of spaces) {
      const sample = sp.sample ? await storage.getMemory(sp.sample.owner, sp.sample.key) : null;
      const isDoc = typeof (sample?.value as { markdown?: unknown } | null | undefined)?.markdown === 'string';
      found.push({ namespace, mode: isDoc ? 'document' : 'records', records: sp.records.size, schema: locked.includes(namespace) });
    }
    found.sort((a, b) => a.namespace.localeCompare(b.namespace));
    const reserved = found.filter(f => isNodeReservedPart(f.namespace));
    const reason = !found.length ? 'its rows lie in no space: only records the node kept for the workspace itself are left'
      : reserved.length ? `its rows lie under a name the node keeps for itself (${reserved.map(r => r.namespace).join(', ')})`
      : undefined;
    const reg = await findWorkspaceRegistration(storage, s.org, s.ws, { nodeId: config.nodeId });
    out.push({
      organism_id: s.org, organism_name: organism.name, ws: s.ws, name: reg?.entry.name ?? null,
      records: s.rows.length, holders: s.holders.size, newest: s.newest, spaces: found,
      rebuildable: !reason, ...(reason ? { reason } : {}),
    });
  }
  return out.sort((a, b) => a.organism_name.localeCompare(b.organism_name) || a.ws.localeCompare(b.ws));
}

const entryId = (w: { organism_id: string; ws: string }): string => `${w.organism_id}/${w.ws}`;

function entryOf(w: LostWorkspace): IncidentEntry {
  const spaces = w.spaces.map(s => `${s.namespace} (${s.mode === 'document' ? 'documents' : 'records'}, ${s.records})`).join(', ');
  return {
    // `where` is the workspace as the entry's own sentence names it, so the page does not say it twice.
    id: entryId(w), kind: 'lost_workspace', where: w.name ?? w.ws, action: 'rebuild', status: 'open',
    what: `workspace ${w.ws} of "${w.organism_name}" has ${w.records} record(s) under ${w.holders} holder(s) and no manifest; its records show the spaces ${spaces}`,
    params: { organism: w.organism_name, ws: w.name ?? w.ws, records: w.records, spaces: w.spaces.map(s => s.namespace).join(', ') },
  };
}

/**
 * Name the rebuildable lost workspaces that no open incident names yet in one Security page
 * incident, one entry each. Changes nothing else. Returns the incident's id (null when there was
 * nothing new to name) and what the finder found.
 */
export async function reportLostWorkspaces(deps: Deps, source: 'boot' | 'operator'): Promise<{ incident_id: string | null; workspaces: LostWorkspace[] }> {
  const { storage, config } = deps;
  const workspaces = await findLostWorkspaces(deps);
  const named = new Set<string>();
  for (const i of (await listSecurityIncidents(storage, config)).items) {
    if (i.type !== LOST_WORKSPACES_INCIDENT_TYPE || i.status !== 'open') continue;
    for (const e of i.entries ?? []) if (e.status === 'open') named.add(e.id);
  }
  const fresh = workspaces.filter(w => w.rebuildable && !named.has(entryId(w)));
  if (!fresh.length) return { incident_id: null, workspaces };
  const cannot = workspaces.filter(w => !w.rebuildable).length;
  const made = await recordRequiredIncident(storage, config, {
    type: LOST_WORKSPACES_INCIDENT_TYPE,
    code: 'WORKSPACE_MANIFEST_LOST',
    actorGhii: `system@${config.nodeId}`,
    actorName: 'node',
    // The Security page has a word for each source (`incidents.source.<source>`).
    source: source === 'boot' ? 'boot' : 'lost_workspace_check',
    detail: `${fresh.length} workspace(s) hold records and have no manifest, so no member can open them. Until 2026-12-05 an account erasure deleted `
      + 'the manifest of every workspace the erased person had made. Nothing was changed. "rebuild" writes a manifest that declares the spaces the '
      + 'records themselves show, held by the shared place; the name, the description, each space\'s rules and every member\'s role were lost, so after a '
      + 'rebuild the place\'s owners and admins open the workspace and give the roles again. "keep" leaves it as it is. Decide each on the Security page, '
      + 'or with POST /v1/admin/security/incidents/{id}/resolve { "name": "<organism id>/<workspace id>", "resolution": "rebuild" | "keep" }.'
      + (cannot ? ` ${cannot} more cannot be rebuilt from their records; GET /v1/admin/workspaces/lost lists them with the reason.` : ''),
    entries: fresh.map(entryOf),
    params: { count: String(fresh.length), cannot: String(cannot) },
  });
  emitChange('security');
  return { incident_id: made.id, workspaces };
}

/** The start step: once per node, name the workspaces older erasures left without a manifest. */
export async function reportLostWorkspacesOnce(storage: Storage, config: AimeatConfig): Promise<number | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, LOST_WORKSPACES_STEP_KEY);
  if (!claim) return null;
  try {
    const { incident_id, workspaces } = await reportLostWorkspaces({ storage, config }, 'boot');
    if (incident_id) logger.warn(`${workspaces.length} workspace(s) have records and no manifest and need the operator's decision; see the Security page`);
    await claim.finish({ at: new Date().toISOString(), workspaces: workspaces.map(entryId) });
    return workspaces.length;
  } catch (err) {
    await claim.release();
    throw err;
  }
}

const registryOf = (v: unknown): { workspaces: WorkspaceRegistryEntry[] } =>
  ({ workspaces: ((v as { workspaces?: WorkspaceRegistryEntry[] } | undefined)?.workspaces) ?? [] });

/**
 * The offered action of one entry (services/incident/incident-entries.ts EntryActor): write the manifest the
 * records show, under the organism's own namespace, and register the workspace there. The evidence
 * is read again now, and a workspace that has a manifest by now is left alone.
 */
export async function rebuildLostWorkspace(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const [org, ws] = entry.id.split('/') as [string, string];
  const lost = (await findLostWorkspaces({ storage, config })).find(w => w.organism_id === org && w.ws === ws);
  if (!lost) return 'the workspace has a manifest by now; nothing was rebuilt';
  if (!lost.rebuildable) throw new Error(`Workspace ${ws} cannot be rebuilt: ${lost.reason}.`);
  const holder = organismNamespace(org);
  const root = `organism.${org}.w.${ws}`;
  const now = new Date().toISOString();
  const name = lost.name ?? `Workspace ${ws}`;
  // One space per namespace the records show, each with the defaults a new space takes; the space's
  // name is the namespace's last part, with a number when two namespaces end alike.
  const used = new Set<string>();
  const objectTypes = lost.spaces.map((s) => {
    const last = s.namespace.split('.').pop() || 'space';
    let spaceName = last;
    for (let n = 2; used.has(spaceName); n++) spaceName = `${last}-${n}`;
    used.add(spaceName);
    return { name: spaceName, namespace: s.namespace, backing: 'memory', mode: s.mode, writeRole: 'member' };
  });
  const manifest = backfillManifestEnvelope({
    name, kind: 'project', status: 'active',
    summary: `Rebuilt on ${now.slice(0, 10)} from its records. The original name, description, rules and member roles were lost with the account that made it.`,
    objectTypes: normalizeObjectTypes(objectTypes as Array<Record<string, unknown>>),
  }, { orgId: org, fallbackName: name });
  // The spaces exist already, so the limit of active spaces does not stop the rebuild.
  const valid = await validateMemoryWrite(`${root}.meta.manifest`, manifest, storage, { restoring: true });
  if (!valid.valid) throw new Error('The rebuilt manifest was rejected by the manifest schema: ' + JSON.stringify(valid.errors));
  const made = await storage.createMemoryIfAbsent({
    key: `${root}.meta.manifest`, ownerGaii: holder, value: manifest, visibility: 'private', tags: ['rebuilt'], ttlHours: null,
    version: 1, createdAt: now, updatedAt: now,
  });
  if (!made) throw new Error(`The shared place holds a manifest record for ${ws} already; nothing was written.`);
  await storage.createMemoryIfAbsent({
    key: `${root}.meta.readme`, ownerGaii: holder, visibility: 'private', tags: ['rebuilt'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    value: `# ${name}\n\nThis workspace was rebuilt on ${now.slice(0, 10)} from its records by the people who run this server. Its original name, description, rules and member roles were lost with the account that made it. The owners and admins of this shared place can rename it and give members their roles again.`,
  });
  await updateRecord(storage, holder, `organism.${org}.meta.workspaces`, registryOf,
    (cur) => ({ workspaces: [...cur.workspaces.filter(w => w.id !== ws), { id: ws, name, createdBy: holder, createdAt: now, rebuiltAt: now } as WorkspaceRegistryEntry] }),
    { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' });
  emitChange('organisms');
  return `workspace ${ws} was rebuilt with ${objectTypes.length} space(s): ${lost.spaces.map(s => s.namespace).join(', ')}`;
}
