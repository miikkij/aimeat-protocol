/**
 * @file src/services/identity/internal/moved-made.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflows and data products of a home move. A person made them, and one service of the
 *   node keeps each as a record it acts on, so the old home's record is never stored as it came: the
 *   new home saves what the person wrote through the save that service has, in the person's name, with
 *   every check a save makes. One that names something that is not here (an agent, a source) is
 *   refused, kept at the old home and named to the person.
 *
 *   They are taken after the records and the files, which they name. A workflow that starts another
 *   one is tried again after the others, so the order in which they arrive does not matter.
 *
 *   A WORKFLOW ARRIVES WITH ITS TIMER OFF. The old home runs it until its copy is removed there, and a
 *   workflow that runs at both homes does its work twice. A workflow that starts by itself starts here
 *   once the person saves it here; `waiting` names them.
 *
 *   The old home removes its copy through the same services, so no timer is left for a definition
 *   that is gone.
 * @structure isMadeByPerson(key) · isInstalledCopy(key, value) · takeMade(deps, person, made) · removeMade(deps, person, key)
 * @usage const out = await takeMade(deps, move.ghii, [{ owner, key: 'workflows.def.daily', value }]);
 * @version-history
 *   2026-12-26 — A moved workflow keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   2026-12-25 — A definition saved for an account that was erased meanwhile is taken back (change-prover).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
 */
import { isDeepStrictEqual } from 'node:util';
import type { WorkflowDef } from '../../../models/workflow-schemas.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { callerFromAuth, type CallerContext } from '../../caller-context.js';
import { DATAPRODUCT_KEY_PREFIX, asDefinition, normaliseDefinition } from '../../dataproduct-record/definition.js';
import { defineProduct, deleteProduct } from '../../dataproduct/service.js';
import { afterWorkflowDelete } from '../../workflow/after-save.js';
import { defInputOf } from '../../workflow-record/def-versions.js';
import { DEF_LIST_PREFIX, deleteWorkflow, saveWorkflow } from '../../workflow/store.js';
import type { MoveDeps, NotMoved } from '../../identity-record/move-store.js';

type Deps = Pick<MoveDeps, 'storage' | 'config'>;

/** A definition as the old home sent it, under the person's address there. */
export interface MadeThing { owner: string; key: string; value: unknown }

/** Whether the record at `key` is the definition of a workflow or a data product. */
export const isMadeByPerson = (key: string): boolean => [DEF_LIST_PREFIX, DATAPRODUCT_KEY_PREFIX].some(p => key.startsWith(p) && key.length > p.length && !key.slice(p.length).includes('.'));

/** Whether a workflow definition is the installed copy of a workspace's workflow, which belongs to the workspace. */
export const isInstalledCopy = (key: string, value: unknown): boolean => key.startsWith(DEF_LIST_PREFIX) && !!(value as Partial<WorkflowDef> | null | undefined)?.scope;

const inName = (deps: Deps, person: string): CallerContext => {
  const name = localAccountName(person);
  return callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, deps.config.nodeId, deps.storage);
};

/** What the author wrote of a definition, without what a node stamps on it, or null when it is none. */
function writtenPart(key: string, value: unknown): unknown {
  if (key.startsWith(DEF_LIST_PREFIX)) return Array.isArray((value as Partial<WorkflowDef> | null)?.steps) ? defInputOf(value as WorkflowDef) : null;
  const def = asDefinition(value);
  const read = def ? normaliseDefinition(key.slice(DATAPRODUCT_KEY_PREFIX.length), def as unknown as Record<string, unknown>) : null;
  return read?.ok ? read.definition : null;
}

/** Save one definition as the person would. Null when it is here now, else why the service refused it. */
async function saveOne(deps: Deps, person: string, made: MadeThing): Promise<string | null> {
  const { storage, config } = deps;
  const written = writtenPart(made.key, made.value);
  if (!written) return 'it is not a definition';
  const who = inName(deps, person);
  if (made.key.startsWith(DEF_LIST_PREFIX)) {
    const saved = await saveWorkflow(storage, config, person, who.owner, made.key.slice(DEF_LIST_PREFIX.length), written, person,
      { ...who.auth, principal: who.principal }, { expectedVersion: 0, storedDefinition: true });
    return saved.ok ? null : (saved.errors ?? ['refused']).join('; ');
  }
  const out = await defineProduct({ deps: { storage, config }, caller: who }, made.key.slice(DATAPRODUCT_KEY_PREFIX.length), made.value as Record<string, unknown>);
  // Stored, and its schedule was refused: the definition is here, and its page says that it has none.
  return out.ok || await storage.getMemory(person, made.key) ? null : `${out.code}: ${out.message}`;
}

/**
 * Take the definitions of a move under `person`, their address here. Answers how many are here, which are
 * not, and the workflows that start by themselves, which wait for the person. `moving` is asked after
 * each save with what takes it back, and throws when the account was erased meanwhile (assertMoving).
 */
export async function takeMade(
  deps: Deps, person: string, things: MadeThing[], moving: (takeBack: () => Promise<unknown>) => Promise<void> = async () => undefined,
): Promise<{ taken: number; notMoved: NotMoved[]; waiting: string[] }> {
  const notMoved: NotMoved[] = [];
  const here: MadeThing[] = [];
  let open: MadeThing[] = [];
  for (const t of things) {
    const held = await deps.storage.getMemory(person, t.key);
    if (!held) { open.push(t); continue; }
    // The same one, from a copy that stopped and started again, or another of that name, which stays.
    const written = writtenPart(t.key, t.value);
    if (written && isDeepStrictEqual(written, writtenPart(t.key, held.value))) here.push(t);
    else notMoved.push({ owner: t.owner, key: t.key, kind: 'record', why: 'held' });
  }
  // A round that saves nothing is the last: what is left names something that is not here.
  for (let saved = true; saved && open.length;) {
    saved = false;
    const left: MadeThing[] = [];
    for (const t of open) {
      // A value that makes the save throw is kept at the old home too: thrown on, it would stop the whole move.
      const why = await saveOne(deps, person, t).catch((err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (why) { logger.info('A moved definition was not saved here', { person, key: t.key, why }); left.push(t); continue; }
      await moving(async () => { await removeMade(deps, person, t.key); await deps.storage.bulkDeleteMemory([{ ownerGaii: person, key: t.key }]); });
      here.push(t);
      saved = true;
    }
    open = left;
  }
  notMoved.push(...open.map(t => ({ owner: t.owner, key: t.key, kind: 'record' as const, why: 'refused' as const })));
  const waiting = here.filter(t => t.key.startsWith(DEF_LIST_PREFIX) && (t.value as Partial<WorkflowDef>).trigger?.kind !== 'manual')
    .map(t => t.key.slice(DEF_LIST_PREFIX.length));
  return { taken: here.length, notMoved, waiting };
}

/** Remove a definition that moved, at the old home, with the timers and triggers it has there. */
export async function removeMade(deps: Deps, person: string, key: string): Promise<void> {
  const { storage, config } = deps;
  if (key.startsWith(DEF_LIST_PREFIX)) {
    const id = key.slice(DEF_LIST_PREFIX.length);
    await deleteWorkflow(storage, person, id);
    await afterWorkflowDelete({ storage, config }, { id, holderGhii: person });
    return;
  }
  const out = await deleteProduct({ deps: { storage, config }, caller: inName(deps, person) }, key.slice(DATAPRODUCT_KEY_PREFIX.length));
  if (!out.ok) await storage.deleteMemory(person, key);
}
