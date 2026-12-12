/**
 * @file src/services/ai-functions/references.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a definition names outside itself, checked when it is published: the workflow
 *   version or the extension action its body runs, and each function its `calls` lock, at a version
 *   that function keeps, reachable by the writer, with no cycle back to this function.
 *
 *   A run asks each of them again (body-workflow.ts, body-extension.ts, chain.ts): this check tells
 *   the author while they write the function, the run's check is the one that holds.
 * @structure checkReferences · dependentsOf
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { Storage } from '../../storage/interface.js';
import { getDefVersion } from '../workflow/def-versions.js';
import { findExtension } from '../component/address.js';
import { functionRef, parseFunctionRef, type AiFunctionDefinition, type AiFunctionRecord } from './definition.js';
import { functionRecords } from './store.js';
import { reachableFunction } from './job.js';
import { pickVersion, FunctionRunError } from './run.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** How many function versions a cycle check reads before it stops and refuses. */
const GRAPH_READS_MAX = 200;

export async function checkReferences(
  storage: Storage, owner: { ghii: string; name: string }, writer: string, def: AiFunctionDefinition,
): Promise<{ ok: true } | Refusal> {
  const self = functionRef(owner.name, def.name);
  if (def.body.kind === 'workflow') {
    if (!(await getDefVersion(storage, owner.ghii, def.body.workflow, def.body.version))) {
      return refuse(400, 'WORKFLOW_VERSION_NOT_FOUND', `function.body names version ${def.body.version} of the workflow ${def.body.workflow}, which this account does not keep. Save the workflow and name a version it keeps.`);
    }
  }
  if (def.body.kind === 'extension') {
    const ext = await findExtension(storage, def.body.extension, owner.name, 'manage');
    const action = def.body.action;
    // Same answer whether the extension is missing or another account's: which extensions exist is not a stranger's business.
    if (!ext || ext.installedBy !== owner.name) return refuse(400, 'EXTENSION_NOT_FOUND', `function.body names the extension ${def.body.extension}, which is not installed in this account.`);
    if (!ext.actions.some(a => a.id === action)) return refuse(400, 'EXTENSION_NOT_FOUND', `The extension ${def.body.extension} has no action ${action}.`);
  }

  // Each locked call: a function the writer may run, at a version it keeps; then no path back to this function.
  const pending: Array<{ ref: string; version: string; path: string[] }> = [];
  for (const c of def.calls) {
    if (c.function === self) return refuse(409, 'FUNCTION_CYCLE', `${self} names itself in its calls.`);
    try {
      const rec = await reachableFunction(storage, writer, c.function);
      pickVersion(rec, c.version);
    } catch (err) {
      if (err instanceof FunctionRunError) return refuse(400, err.code === 'VERSION_NOT_FOUND' ? 'CALL_VERSION_NOT_FOUND' : 'CALL_NOT_FOUND', `function.calls: ${err.message}`);
      throw err;
    }
    pending.push({ ref: c.function, version: c.version, path: [self, c.function] });
  }
  let reads = 0;
  const seen = new Set<string>();
  while (pending.length) {
    const next = pending.shift()!;
    const key = `${next.ref}@${next.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (++reads > GRAPH_READS_MAX) return refuse(409, 'CALL_GRAPH_TOO_LARGE', `The functions ${self} calls reach more than ${GRAPH_READS_MAX} function versions; a chain that wide cannot be checked for a cycle.`);
    const parsed = parseFunctionRef(next.ref)!;
    const rec = await readByName(storage, parsed, owner);
    const at = rec?.versions.find(v => v.version === next.version)?.def;
    for (const c of at?.calls ?? []) {
      if (c.function === self) return refuse(409, 'FUNCTION_CYCLE', `${self} would call itself: ${[...next.path, self].join(' → ')}.`);
      pending.push({ ref: c.function, version: c.version, path: [...next.path, c.function] });
    }
  }
  return { ok: true };
}

/** A function record by its ref; another account's is read by the GHII its name makes on this node. */
async function readByName(storage: Storage, parsed: { ownerName: string; name: string }, owner: { ghii: string; name: string }): Promise<AiFunctionRecord | null> {
  // A function id names an account of this node (definition.ts parseFunctionRef): its GHII ends with this node's id, as the owner's does.
  const ghii = parsed.ownerName === owner.name ? owner.ghii : `${parsed.ownerName}${owner.ghii.slice(owner.ghii.lastIndexOf('@'))}`;
  return functionRecords(storage).get(ghii, parsed.name);
}

/** The functions of this account whose current version's calls name `ref`: what an update plan tests. */
export async function dependentsOf(storage: Storage, ownerGhii: string, ref: string): Promise<AiFunctionRecord[]> {
  const out: AiFunctionRecord[] = [];
  for (const { value: rec } of await functionRecords(storage).list(ownerGhii)) {
    const cur = rec.versions.find(v => v.version === rec.current)?.def;
    if (cur?.calls?.some(c => c.function === ref)) out.push(rec);
  }
  return out;
}
