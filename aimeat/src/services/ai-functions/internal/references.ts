/**
 * @file src/services/ai-functions/internal/references.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a definition names outside itself, checked when it is published: the workflow
 *   version or the extension action its body runs, and each function its `calls` lock, at a version
 *   that function keeps, reachable by the writer, with no cycle back to this function.
 *
 *   A run asks each of them again (body-workflow.ts, body-extension.ts, chain.ts): this check tells
 *   the author while they write the function, the run's check is the one that holds.
 * @structure bodyExtensionOf · checkReferences · dependentsOf
 * @version-history
 *   v1.3.0 — 2026-12-28 — bodyExtensionOf: which extension a body names, one answer for the save and the run.
 *   v1.2.0 — 2026-12-12 — An app binding takes the app's name without `.html` and is stored as the resolved `<owner>/<file>.html` (app-ref.ts).
 *   v1.1.0 — 2026-12-12 — Phase 3: the node as payer for an operator's function only, grants of this node, bindings to the owner's own app or organism.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { ExtensionRecord, Storage } from '../../../storage/interface.js';
import { getDefVersion } from '../../workflow-record/def-versions.js';
import { findExtension } from '../../component-address/address.js';
import { functionRef, parseFunctionRef, type AiFunctionDefinition, type AiFunctionRecord } from '../../ai-functions-record/definition.js';
import { functionRecords } from '../../ai-functions-record/store.js';
import { reachableFunction } from '../job.js';
import { pickVersion, FunctionRunError } from '../run.js';
import { organismMemberGate } from '../../organism-read/member.js';
import { resolveOwnerAppRef, isHtmlAppFile } from '../../app-record/app-ref.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** How many function versions a cycle check reads before it stops and refuses. */
const GRAPH_READS_MAX = 200;

/**
 * The extension a function's body names: the one its owner has installed under that name, or null. The
 * check at the save and every run (body-extension.ts) ask this one function, so a run never uses another
 * account's extension, whoever holds the plain name and whoever runs the function.
 */
export async function bodyExtensionOf(storage: Storage, ownerName: string, extension: string): Promise<ExtensionRecord | null> {
  const ext = await findExtension(storage, extension, ownerName, 'manage');
  return ext?.installedBy === ownerName ? ext : null;
}

export async function checkReferences(
  storage: Storage, owner: { ghii: string; name: string }, writer: string, def: AiFunctionDefinition, writerIsOperator = false,
  writerHolds?: (word: string) => boolean,
): Promise<{ ok: true } | Refusal> {
  const self = functionRef(owner.name, def.name);
  // In the owner's name, a function holds only words its writer holds itself: an agent cannot give a
  // function a permission its owner never gave the agent (secreview phase 3, finding 1). A writer whose
  // words are not known gives none. run.ts narrows again to the writer's words at each run.
  if (def.runAs.allowed.includes('owner')) {
    const missing = def.runAs.ownerScopes.filter(w => !writerHolds || !writerHolds(w));
    if (missing.length) {
      return refuse(403, 'SCOPE_DENIED', `function.runAs.ownerScopes names ${missing.join(', ')}, which you do not hold yourself. A function runs in its owner's name only with words its writer holds.`);
    }
  }
  // Phase 3, who: the node pays only for a function the operator makes (the node's own pack); a binding
  // names one of the owner's own apps, or a workspace workflow of an organism the owner is in; a grant
  // names an identity of this node.
  if (def.payers.allowed.includes('node') && !writerIsOperator) {
    return refuse(403, 'NODE_PAYER_OPERATOR_ONLY', 'function.payers: the node pays only for a function its operator makes. Let the owner (you) or the caller pay.');
  }
  const node = owner.ghii.slice(owner.ghii.lastIndexOf('@') + 1);
  for (const g of def.visibility.grants) {
    if (!g.startsWith('organism:') && !g.endsWith(`@${node}`)) return refuse(400, 'GRANT_NOT_LOCAL', `function.visibility.grants: ${g} is not an identity of this node.`);
  }
  for (const b of def.visibility.bindings) {
    if ('app' in b) {
      // The app's name as a person writes it (`shop`, `alice/shop`, `alice/shop.html`) resolves to the
      // stored `<owner>/<file>.html` here, and the binding keeps that form: the app grant names it so.
      const named = b.app.includes('/') ? b.app : `${owner.name}/${b.app}`;
      const resolved = await resolveOwnerAppRef(storage, named);
      const [appOwner, file] = resolved.split('/');
      if (appOwner !== owner.name) return refuse(400, 'BINDING_NOT_YOURS', `function.visibility.bindings: ${b.app} is not one of your apps; a function is bound to its owner's own app.`);
      if (!file || !isHtmlAppFile(file) || !(await storage.getAppIdentityByApp(owner.ghii, file))) return refuse(400, 'BINDING_APP_NOT_FOUND', `function.visibility.bindings: you have no published app ${b.app}.`);
      b.app = resolved;
    } else {
      const gate = await organismMemberGate(storage, b.workflow.organism, { owner: owner.name });
      if (!gate.ok) return refuse(400, 'BINDING_NOT_YOURS', `function.visibility.bindings: you are not a member of the organism ${b.workflow.organism}.`);
    }
  }
  if (def.body.kind === 'workflow') {
    if (!(await getDefVersion(storage, owner.ghii, def.body.workflow, def.body.version))) {
      return refuse(400, 'WORKFLOW_VERSION_NOT_FOUND', `function.body names version ${def.body.version} of the workflow ${def.body.workflow}, which this account does not keep. Save the workflow and name a version it keeps.`);
    }
  }
  if (def.body.kind === 'extension') {
    const ext = await bodyExtensionOf(storage, owner.name, def.body.extension);
    const action = def.body.action;
    // Same answer whether the extension is missing or another account's: which extensions exist is not a stranger's business.
    if (!ext) return refuse(400, 'EXTENSION_NOT_FOUND', `function.body names the extension ${def.body.extension}, which is not installed in this account.`);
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
