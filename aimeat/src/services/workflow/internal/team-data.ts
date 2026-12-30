/**
 * @file src/services/workflow/internal/team-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a workspace workflow reads and writes. Its checks read the workspace's records,
 *   whichever member holds a copy: a personal workflow's checks read the owner's own keyspaces
 *   (eval-context.ts), and a workspace record written by one member is in that member's keyspace,
 *   so the owner-scope read would see only the holder's own. Its writes go through the workspace's
 *   draft and publish functions as the step's doer, so the workspace's write rule, agent policy,
 *   schema lock, versions and change events apply as they do to any member's write. A key names a
 *   record without its copy suffix; a read takes the published copy, then a record written before
 *   versions, then the draft.
 * @structure resolveTeamKey · buildTeamEvalCtx · writeTeamStepValue · TeamWriter
 * @usage import { buildTeamEvalCtx, writeTeamStepValue } from './team-data.js';
 * @version-history
 *   2026-12-30 -- spaceOfKey reads the manifest copies people and agents hold (place/manifest-copies.ts;
 *     security review portion 98).
 *   v1.3.0 -- 2026-12-24 -- readInput: the list of a fan-out goes into AI work, so a held one is refused
 *     CONTENT_HELD for the member whose AI does the step. A check reads a held record as before.
 *   v1.2.0 -- 2026-12-24 -- A record from before versions no longer hides the published copy, and
 *     resolveTeamKey reads by exact keys, so many records with the same beginning do not hide it either.
 *   v1.1.0 -- 2026-12-05 -- An agent that did a step writes with the caller agentSessionCaller builds, the one an MCP session of that agent gets.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowScope } from '../../../models/workflow-schemas.js';
import { presentMemories, presentMemory } from '../../classification/present-memory.js';
import { systemReader } from '../../classification/reader.js';
import { validateValueAgainstSchema } from '../../schema-validator.js';
import { workspaceCallerOf } from '../../workspace/ops-caller.js';
import { agentSessionCaller } from '../../caller-context.js';
import { manifestCopies, manifestSpaces } from '../../place/manifest-copies.js';
import { writeWorkspaceDraftsOp, publishWorkspaceOp } from '../../workspace/tool-ops.js';
import { globToRegExp, type SignalEvalCtx } from '../signal-eval.js';
import { wsKeyRoot } from '../team-rules.js';
import { StepWriteRefused } from '../step-write.js';
import { logger } from '../../../utils/logger.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { heldRecords } from '../../content/risk-titles.js';
import { AiInputHeldError } from '../../ai-inputs/inputs.js';

const COPIES = ['.latest', '.draft'] as const;

const fresher = (a: MemoryRecord | null, b: MemoryRecord): MemoryRecord => (!a || (b.updatedAt ?? '') > (a.updatedAt ?? '') ? b : a);

/**
 * The stored record a workspace key names. A key that names a copy (`.latest`, `.draft`) reads that
 * copy. Any other key reads the published copy, else the record under the key itself (written before
 * versions, or a part that has none, such as the manifest), else the draft. Across every member's
 * keyspace, the freshest copy of the one chosen. The rows are read by their exact keys: a window over
 * the prefix also holds every record whose name begins the same way, and can end before `.latest`.
 */
export async function resolveTeamKey(storage: Storage, key: string): Promise<MemoryRecord | null> {
  const wanted = COPIES.some(c => key.endsWith(c)) ? [key] : [`${key}.latest`, key, `${key}.draft`];
  const items = (await storage.getMemoryByKeysAnyOwner(wanted)).filter(r => !r.archived);
  for (const want of wanted) {
    const hit = items.filter(r => r.key === want).reduce<MemoryRecord | null>(fresher, null);
    if (hit) return hit;
  }
  return null;
}

/** A stored key without its copy suffix, which is how a workflow names a record. */
const bare = (key: string): string => { for (const c of COPIES) if (key.endsWith(c)) return key.slice(0, -c.length); return key; };

/**
 * The context a workspace workflow's checks are evaluated in. A key outside the workspace reads as
 * absent, whatever the definition says: the save refuses such a key, and this holds for a
 * definition saved before a rule existed.
 */
export function buildTeamEvalCtx(storage: Storage, config: AimeatConfig, holderGhii: string, run: WorkflowRun, scope: WorkflowScope): SignalEvalCtx {
  const root = wsKeyRoot(scope);
  // A workspace record is in the keyspace of the member who wrote it, so it is presented by the
  // node's own reader for that member: the reader of the member who holds the run would hide every
  // other member's record, and the check would say a record a member just wrote does not exist.
  const readers = new Map<string, ReturnType<typeof systemReader>>();
  const readerOf = (ownerGaii: string) => {
    const owner = ownerGhiiOf(ownerGaii) || holderGhii;
    let r = readers.get(owner);
    if (!r) { r = systemReader({ storage, config }, owner); readers.set(owner, r); }
    return r;
  };
  const shownAs = async (key: string, stored: MemoryRecord | null) => {
    const rec = stored ? await presentMemory(readerOf(stored.ownerGaii), stored) : null;
    return rec ? { key, value: rec.value } : null;
  };
  return {
    read: async (key) => (key.startsWith(root) ? shownAs(key, await resolveTeamKey(storage, key)) : null),
    readInput: async (key, member) => {
      if (!key.startsWith(root)) return null;
      const stored = await resolveTeamKey(storage, key);
      const who = member ? `${member}@${config.nodeId}` : holderGhii;
      if (stored && (await heldRecords({ storage, config }, { principal: who, ownerGhii: who, inPerson: false }, [stored])).size) throw new AiInputHeldError(key);
      return shownAs(key, stored);
    },
    listGlob: async (glob) => {
      if (!glob.startsWith(root)) return [];
      const star = glob.indexOf('*');
      const prefix = star >= 0 ? glob.slice(0, star) : glob;
      const re = globToRegExp(glob);
      const { items } = await storage.listAllMemory({ prefix, limit: 1000, excludeVersionRows: true });
      // One record per name, in resolveTeamKey's order: the published copy, the record from before
      // versions, the draft; the freshest holder's copy of the one chosen.
      const rank = (x: MemoryRecord): number => (x.key.endsWith('.latest') ? 2 : x.key.endsWith('.draft') ? 0 : 1);
      const chosen = new Map<string, MemoryRecord>();
      for (const r of items) {
        const name = bare(r.key);
        if (!re.test(name)) continue;
        const cur = chosen.get(name);
        if (!cur || rank(r) > rank(cur) || (rank(r) === rank(cur) && (r.updatedAt ?? '') > (cur.updatedAt ?? ''))) chosen.set(name, r);
      }
      const byOwner = new Map<string, MemoryRecord[]>();
      for (const r of chosen.values()) byOwner.set(r.ownerGaii, [...(byOwner.get(r.ownerGaii) ?? []), r]);
      const shown: MemoryRecord[] = [];
      for (const [owner, recs] of byOwner) shown.push(...await presentMemories(readerOf(owner), recs));
      return shown.map(r => ({ key: bare(r.key), value: r.value }));
    },
    vars: run.vars,
    llm: null,
    validateJsonSchema: (value, schema) => validateValueAgainstSchema(value, schema),
  };
}

/** Who a step's write is made as: the member who did the step, in person or through their agent. */
export interface TeamWriter {
  /** The member's account name. */
  owner: string;
  /** The member's agent, when the agent and not the person acted; its current scopes go with it. */
  agent?: { gaii: string; scopes: readonly string[] };
}

async function spaceOfKey(storage: Storage, scope: WorkflowScope, key: string): Promise<{ space: string; namespace: string; id: string } | null> {
  const root = wsKeyRoot(scope);
  if (!key.startsWith(root)) return null;
  const rest = bare(key).slice(root.length);
  const types = (await manifestCopies(storage, `${root}meta.manifest`))
    .flatMap(r => manifestSpaces<{ name?: unknown; namespace?: unknown; backing?: unknown }>(r.value))
    .filter(t => typeof t.namespace === 'string' && typeof t.name === 'string' && t.backing !== 'rows') as Array<{ name: string; namespace: string }>;
  // The longest declared namespace the key begins with, leaving one id with no dot in it.
  const hit = types
    .filter(t => rest.startsWith(`${t.namespace}.`) && !rest.slice(t.namespace.length + 1).includes('.') && rest.length > t.namespace.length + 1)
    .sort((a, b) => b.namespace.length - a.namespace.length)[0];
  return hit ? { space: hit.name, namespace: hit.namespace, id: rest.slice(hit.namespace.length + 1) } : null;
}

/** A record of a records space is an object; a model's text or a bare value is kept under one field. */
const asRecordValue = (value: unknown): Record<string, unknown> => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown>
    : typeof value === 'string' ? { text: value } : { value });

/**
 * Write a step's value as a workspace record and publish it, as the member who did the step. A
 * refusal of the draft is the step's failure, with the workspace's own code and reason. A refusal
 * of the publish alone (the organism asks a person before a publish) leaves the draft, which the
 * step's check reads when there is no published copy.
 */
export async function writeTeamStepValue(
  deps: { storage: Storage; config: AimeatConfig }, scope: WorkflowScope, writer: TeamWriter,
  w: { key: string; value: unknown; pipeline: string; provenanceId?: string },
): Promise<void> {
  const at = await spaceOfKey(deps.storage, scope, w.key);
  if (!at) {
    throw new StepWriteRefused('UNDECLARED_SPACE', 400, `"${w.key}" was not written: it names no record of a record space this workspace declares. A key is ${wsKeyRoot(scope)}<namespace>.<id>.`);
  }
  // An agent that did the step writes as itself, with the scopes its task ran on: the same caller
  // an MCP session of that agent gets, from the one builder.
  const agent = writer.agent ? agentSessionCaller(writer.agent.gaii, writer.owner, writer.agent.scopes, deps.config.nodeId, deps.storage) : null;
  const caller = workspaceCallerOf(agent
    ? { principal: agent.principal, ownerName: agent.owner, roles: [...agent.roles], scopes: agent.scopes }
    : { principal: `${writer.owner}@${deps.config.nodeId}`, ownerName: writer.owner, roles: ['owner'] }, deps.config);
  const draft = await writeWorkspaceDraftsOp(deps, caller, {
    organismId: scope.organism, ws: scope.ws, space: at.space, id: at.id, value: asRecordValue(w.value),
    pipeline: w.pipeline, ...(w.provenanceId ? { aiProvenanceId: w.provenanceId } : {}),
  });
  if (!draft.ok) throw new StepWriteRefused(draft.code, draft.status, `"${w.key}" was not written for ${writer.owner}: ${draft.message}`);
  const pub = await publishWorkspaceOp(deps, caller, { organismId: scope.organism, ws: scope.ws, namespace: at.namespace, id: at.id });
  if (!pub.ok) logger.info(`workspace workflow "${scope.id}": "${w.key}" stays a draft, the publish was refused (${pub.code})`);
}
