/**
 * @file src/services/cortex/upsert.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The cortex redeploy: create a cortex, or replace an installed one in place. PUT
 *   /v1/cortex/:name, aimeat_cortex_install with update:true and a presigned cortex ZIP under an
 *   installed name (routes/upload.ts) all call upsertCortex(). Extracted from src/routes/cortex.ts to
 *   satisfy max-file-lines, and moved from src/routes/cortex/upsert.ts to this service folder on
 *   2026-11-13 so the MCP tool imports no route file.
 * @structure CortexUpsertResult · upsertCortex(deps, caller, input, mayReplaceOthers) ·
 *   redeployOneAtATime · redeployCortex
 * @usage const out = await upsertCortex({ storage, config }, caller, { name, manifest, libs });
 * @version-history
 *   2026-12-26 — A re-activation refused after step 0 asked (ActivationRefusedError: the memory room or a board
 *     another request took meanwhile) leaves the record inactive and answers the refusal, as a lock limit does.
 *     Step 0 asks the memory limits through activationRefusal (security review portion 71, Q3; U5 decision 17).
 *   2026-12-26 — Only the lib files the manifest declares are stored, with a warning naming the others
 *     (dropUndeclaredLibs; F-77c7bfbc48, decision 13). The update branch runs one redeploy of a name at a
 *     time (redeployOneAtATime: serialByKey and a held lease) on the record read under it, so two at once
 *     no longer leave an activation recorded nowhere (F-22b07aeafc). Security review portion 71.
 *   2026-12-26 — Refused FEATURE_DISABLED while the operator has cortex turned off, on any path
 *     (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-26 — One it creates carries the mark cortex.private_parts gives (services/cortex/parts.ts), and
 *     is placed once more when another install took its plain name meanwhile (create-placed.ts).
 *   2026-12-25 — A redeploy makes the parts at the visibility the stored record says (services/cortex/parts.ts).
 *   2026-12-25 — A new cortex answers 429 CORTEX_LIMIT past the account's own limit (quota/install-quotas.ts).
 *   2026-12-25 — A plain name another account holds is no longer refused 403: the redeploy lands on the
 *     caller's own `<caller>/<name>`, made when there is none (component-address/address.ts).
 *   2026-12-26 — A new cortex whose account is erased before its first version is kept answers 410 too, and
 *     a refused one frees its reserved place at once (security review portion 60).
 *   2026-12-25 — A cortex this creates, its library files and its first kept version are stored only
 *     while the installing account stands, 410 ACCOUNT_GONE (security review portion 60).
 *   2026-12-26 — A redeploy changes the cortex's record and removes its old activation only while the
 *     installing account stands, so the next account of the name keeps its own cortex as it is
 *     (security review portion 59).
 *   2026-12-25 — A redeploy sets no schema lock for an account erased while it runs: 410 ACCOUNT_GONE
 *     (security review portion 59).
 *   2026-12-25 — A redeploy by the operator keeps the cortex's schema locks node-wide (Core 6.6), and so
 *     does one by the operator's agent for the locks that were. One that finds no room for its locks at
 *     the last step answers 413 and leaves the cortex inactive with the new version stored.
 *   2026-12-21 — A new cortex reserves its name with the ceiling's count (quota/install-quotas.ts `reserve`;
 *     security review portion 29, F-5b86eef8f8).
 *   2026-12-19 — upsertCortex refuses `spec.shelf: node` from anyone but an operator before its
 *     first write, and a library on the node's shelf takes a file up to the node's file size
 *     (services/cortex-record/library.ts).
 *   2026-12-14 — upsertCortex's publishGate may be the answer a ZIP upload address carried (DoorGate).
 *   2026-11-13 — Moved unchanged from src/routes/cortex/upsert.ts, so mcp/cortex.ts imports no route
 *     file (structure programme 2026-11, unit 2).
 *   2026-11-13 — The activation functions come from services/cortex/activation.ts, where ./activation.ts
 *     moved (structure programme 2026-11, unit 4).
 *   v1.7.3 — 2026-10-29 — The create branch under a bare name an erasure or the held-name settlement
 *     freed asks the earlier library's callers first (services/cortex-holder-change.ts; round 8c).
 *   v1.7.2 — 2026-10-29 — The create branch refuses a new name that starts with aimeat- to anyone but an
 *     operator, 409 NAME_RESERVED (services/component-name-prefix.ts; secaudit2026oct26 round 8c).
 *   v1.7.1 — 2026-10-26 — The owner is additive: a bare name is the bare record as before (403 for
 *     another account's), a new cortex keeps its bare name (Jouni, 2026-10-26).
 *   v1.7.0 — 2026-10-25 — Names live in the owner's namespace (services/component-address.ts): the
 *     address names the caller's own cortex (or `<owner>/<name>` as written), and a new one lands in
 *     the installer's namespace or on a bare name they released (owner namespaces wish,
 *     secaudit2026oct22).
 *   v1.6.4 — 2026-10-25 — A kept version records the acting principal (caller.gaii, an agent's GAII
 *     when an agent wrote it) as its writer, as an extension version does: who wrote a version is
 *     public provenance (Jouni, 2026-10-25, secaudit2026oct22 lead 98).
 *   v1.6.3 — 2026-10-25 — The create branch refuses a name the node ships to anyone but an operator,
 *     409 NAME_RESERVED (reservedNameRefusal; secaudit2026oct22).
 *   v1.6.2 — 2026-10-25 — The create branch inserts the record before it writes a lib byte and
 *     answers 409 CONFLICT on a collision with nothing written, as installCortex does
 *     (secaudit2026oct22).
 *   v1.6.1 — 2026-10-24 — The redeploy pre-pass hands activationRefusal the record's installedBy, so a
 *     board-template whose board id another account holds is refused with 409 BOARD_ID_TAKEN before
 *     the first write (secaudit2026oct22).
 *   v1.6.0 — 2026-10-18 — The create branch asks the publish gate as installCortex does: a manifest
 *     asking for `public` by an agent without publish:public creates the cortex private, and the
 *     answer carries `asked` (services/cortex-visibility.ts; plan doc-mvcn6c7e4e5q, V4). The update
 *     branch keeps the visibility the cortex has, as before.
 *   v1.5.0 — 2026-09-28 — A cortex a managed package install owns is refused a redeploy, 409
 *     MANAGED_BY_PACKAGE (services/managed-install/package-managed.ts).
 *   v1.4.0 — 2026-09-26 — The presigned cortex upload replaces an installed cortex through
 *     upsertCortex, with mayReplaceOthers false (secaudit 2026-09, R4 4b).
 *   v1.3.0 — 2026-09-26 — The redeploy of an active cortex tears down and re-activates as the caller
 *     (CortexActor), so its actions are published under the caller's resolved identity, as a plain
 *     activation publishes them (secaudit 2026-09, R3 7c).
 *   v1.2.0 — 2026-09-24 — upsertCortex refuses other lib bytes under a kept version (409
 *     VERSION_EXISTS) before its first write, and its create branch keeps the version it creates
 *     (secaudit 2026-09, A6-7).
 *   v1.1.0 — 2026-09-24 — A redeploy of an active cortex asks the activation's board ceiling before
 *     its first write (db8a5635a633). The ceiling refused inside that activation, after the lib
 *     bytes, the manifest and the old activation's teardown, and the redeploy answered 500 with the
 *     cortex half replaced. It answers 403 BOARD_QUOTA now, with nothing changed.
 *   v1.0.0 — 2026-09-24 — Extracted from src/routes/cortex.ts v1.6.1 (pure move, max-file-lines).
 */
import type { CortexExtensionRecord } from '../../storage/interface.js';
import { invalidateSchemaLockCache } from '../../storage/schema-lock-cache.js';
import { emitChange } from '../event-bus.js';
import { parseCortexManifest, validateNamespaceOwnership } from '../cortex-record/manifest.js';
import { keptPartsHolders } from './parts.js';
import { createPlacedCortex } from './internal/create-placed.js';
import { cortexInstallRefusal } from '../quota/install-quotas.js';
import {
  accountGoneRefusal, libsWithoutContent, missingLibsMessage, reservedNameRefusal, dropUndeclaredLibs, type CortexCaller,
  type CortexDeps, type CortexOutcome, type CortexRefusal,
} from './lifecycle.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { waitForHeldLease, releaseHeldLease } from '../process-lease.js';
import { ActivationRefusedError, activateExtension, activationRefusal, deactivateExtension, schemaLocksOf, type ActivationLocks } from './activation.js';
import { SchemaLockLimitError } from '../schema-lock/limit.js';
import { accountsNow, AccountGoneError, type AccountsNow } from '../account/late-write.js';
import { operatorNodeWideLocks } from '../schema-lock/place.js';
import { refreshCortexDependencies } from '../dependency-map.js';
import { managedChangeRefusal } from '../managed-install/package-managed.js';
import { cortexPublishAsk, fileCortexAsk } from './visibility.js';
import type { DoorAsk, DoorGate } from '../publish-requests/door.js';
import {
  snapshotCortexVersion, keptVersionRefusal, cortexCodeOf, cortexLibsAfterDeploy,
} from '../component-address/versions.js';
import { logger } from '../../utils/logger.js';
import {
  cortexToUpdate, placeCortexInstall, settleReclaimed, splitComponentAddress, shortNameOf,
} from '../component-address/address.js';
import { nodePrefixRefusal } from '../component-address/name-prefix.js';
import { noteCortexHolderChange } from './holder-change.js';
import { shelfRefusal, shelfAsked, libFileLimitKb, libFileSizeKb } from '../cortex-record/library.js';
import { featureOff } from '../feature-switch/switch.js';

/** What an upsert did. `record` carries what the answer and lib_urls are built from. */
export type CortexUpsertResult =
  | { action: 'created'; record: CortexExtensionRecord; warnings?: string[]; asked?: DoorAsk }
  | { action: 'unchanged'; record: CortexExtensionRecord }
  | {
    action: 'updated';
    record: Pick<CortexExtensionRecord, 'name' | 'namespace' | 'version' | 'status' | 'components'>;
    reinitialized: boolean;
    warnings?: string[];
  };

const upsertRefusal = (status: number, code: string, message: string, details?: unknown): { ok: false; refusal: CortexRefusal } =>
  ({ ok: false, refusal: { status, code, message, details } });

/**
 * Create a cortex, or replace an installed one in place: PUT /v1/cortex/:name,
 * aimeat_cortex_install with update:true, and a presigned cortex ZIP under an installed name.
 * Extracted from the PUT handler unchanged, so the redeploy has one implementation whichever
 * endpoint or MCP tool asks for it. The tool could only create, and its description sent an agent to
 * this route over HTTP, which an MCP-only agent cannot reach.
 *
 * Redeploy without a live gap. Unlike the old deactivate→DELETE→re-POST dance, an existing cortex
 * keeps its identity and stays served for the whole call: lib bytes are swapped in place (overwrite,
 * never delete-then-recreate for files that persist, so GET /libs never 404s mid-upsert), and for an
 * ACTIVE cortex init is re-run (re-activate alone skips init, so new behaviour would not go live
 * otherwise). Updating an existing cortex never consumes a quota slot. Identical bytes are a no-op.
 *
 * `input.name` is the address the caller named (the URL on PUT); left out, the manifest's own
 * metadata.name is the address. `mayReplaceOthers` decides whether an operator may replace a cortex
 * another owner installed; it defaults to `caller.isOperator`, which is the HTTP door's answer. The
 * tool passes false, as its lifecycle tools already do (mcp/cortex.ts says why), while still
 * letting the operator's namespace claim through as its install does.
 */
export async function upsertCortex(
  deps: CortexDeps,
  caller: CortexCaller,
  /** `publishGate`: the door's caller; a new cortex whose manifest asks for `public` asks the gate.
   *  `accounts`: the installing account, read by a caller that did other work first. */
  input: { name?: string; manifest: unknown; libs?: unknown; publishGate?: DoorGate; accounts?: AccountsNow },
  mayReplaceOthers: boolean = caller.isOperator,
): Promise<CortexOutcome<CortexUpsertResult>> {
  const { storage, config } = deps;
  const { manifest, libs } = input;
  const off = featureOff(config, 'cortex');
  if (off) return upsertRefusal(off.status, off.code, off.message, off.details);
  const accounts = input.accounts ?? await accountsNow(storage, caller.ownerName);

  if (!manifest || typeof manifest !== 'string') {
    return upsertRefusal(400, 'INVALID_INPUT', 'manifest is required and must be a YAML string');
  }

  // Manifest size limit (reuse lib size config as a reasonable upper bound)
  const manifestSizeKb = Buffer.byteLength(manifest, 'utf-8') / 1024;
  if (manifestSizeKb > config.cortexMaxLibSizeKb) {
    return upsertRefusal(413, 'MANIFEST_TOO_LARGE',
      `Manifest size ${Math.round(manifestSizeKb)}KB exceeds limit of ${config.cortexMaxLibSizeKb}KB`);
  }

  // The node's own shelf of libraries is the operator's to fill (services/cortex-record/library.ts).
  const shelf = shelfRefusal(manifest, caller.isOperator);
  if (shelf) return upsertRefusal(shelf.status, shelf.code, shelf.message);

  // Validate + normalise lib payload. One file's ceiling is the cortex setting, or the node's file
  // size for a library on the node's shelf.
  const fileLimitKb = libFileLimitKb(config, shelfAsked(manifest) === 'node');
  const newLibs: Record<string, string> = {};
  if (libs && typeof libs === 'object') {
    for (const [filename, content] of Object.entries(libs as Record<string, unknown>)) {
      if (typeof content !== 'string') {
        return upsertRefusal(400, 'INVALID_INPUT', `libs["${filename}"] must be a string`);
      }
      const sizeKb = libFileSizeKb(filename, content);
      if (sizeKb > fileLimitKb) {
        return upsertRefusal(413, 'QUOTA_EXCEEDED',
          `Lib "${filename}" is ${sizeKb.toFixed(1)}KB, max is ${fileLimitKb}KB`);
      }
      newLibs[filename] = content;
    }
  }

  const ownerName = caller.ownerName;
  const result = parseCortexManifest(manifest, ownerName, newLibs);
  if (!result.ok || !result.extension) {
    return upsertRefusal(400, 'INVALID_MANIFEST', 'Manifest validation failed', {
      errors: result.errors,
      warnings: result.warnings,
    });
  }
  const parsed = result.extension;
  // Only the files the manifest declares are stored (lifecycle.ts dropUndeclaredLibs says why).
  const undeclared = dropUndeclaredLibs(parsed.components, newLibs);
  if (undeclared) (result.warnings ??= []).push(undeclared);
  const address = input.name ?? parsed.name;

  // The manifest's name identifies the resource — it must match the URL (either may carry the owner).
  if (shortNameOf(parsed.name) !== shortNameOf(address)) {
    return upsertRefusal(400, 'NAME_MISMATCH',
      `Manifest metadata.name "${parsed.name}" does not match URL name "${address}"`);
  }

  // Namespace ownership check (operators can use any namespace)
  if (!caller.isOperator && !validateNamespaceOwnership(parsed.namespace, ownerName)) {
    return upsertRefusal(403, 'NAMESPACE_DENIED',
      `This add-on is filed under "${parsed.namespace}", which belongs to somebody else. File it under "${ownerName}" or under "community" instead.`);
  }

  // Which record the address names (services/component-address/address.ts): `<owner>/<name>` as written (or the
  // alias of a bare record its holder holds); for a plain name the bare record when the caller may
  // replace it, else the caller's own `<caller>/<name>`.
  const installer = { owner: ownerName, operator: caller.isOperator, replacesOthers: mayReplaceOthers };
  let existing = await cortexToUpdate(storage, installer, address);
  const target = input.name ? splitComponentAddress(input.name) : null;
  if (!existing && target && target.owner !== ownerName) {
    // The URL names another account's namespace, where only that account creates a name.
    return upsertRefusal(403, 'NAMESPACE_DENIED',
      `"${input.name}" is in the namespace of the account "${target.owner}". Install it under your own name, "${ownerName}/${target.name}".`);
  }
  if (!existing) {
    // A new cortex takes the plain name while it is free; `<owner>/<name>` when the URL asks for it in
    // full or another account holds or released the plain name.
    if (target) parsed.name = address;
    const placed = await placeCortexInstall(storage, installer, parsed);
    if (placed.warning) (result.warnings ??= []).push(placed.warning);
    if (placed.notice) (result.warnings ??= []).push(placed.notice);
    if (placed.takenByOther && !mayReplaceOthers) return upsertRefusal(403, 'FORBIDDEN', 'Not your extension');
    existing = placed.existing;
  }
  const name = existing ? existing.name : parsed.name;
  parsed.name = name;

  // ── CREATE branch — brand-new cortex, so the node's ceiling applies. It used to say "mirrors
  // POST" and then write the check out again; a mirror kept in step by hand is not a mirror.
  if (!existing) {
    const reserved = reservedNameRefusal(name, caller);
    if (reserved) return { ok: false, refusal: reserved };
    // A name with the node's prefix is kept for what the node ships next (component-name-prefix.ts).
    const prefixed = await nodePrefixRefusal(storage, 'cortex', name, caller);
    if (prefixed) return { ok: false, refusal: prefixed };
    // The name is reserved with the count, so a second install at the same moment counts it (F-5b86eef8f8).
    const overQuota = await cortexInstallRefusal({ storage, config }, true,
      { owner: caller.ownerName, isOperator: caller.isOperator }, { reserve: name });
    if (overQuota) return upsertRefusal(overQuota.status, overQuota.code, overQuota.message);
    // A lib component with no bytes is refused before anything is written, as installCortex does:
    // recorded and never served, it answered 201 and the app 404'd on the script.
    const missing = libsWithoutContent(parsed.components, newLibs);
    if (missing.length) return upsertRefusal(400, 'INVALID_MANIFEST', missingLibsMessage(missing));
    // The publish gate, as installCortex asks it (services/cortex/visibility.ts; plan doc-mvcn6c7e4e5q, V4).
    const ask = cortexPublishAsk(deps, input.publishGate, undefined, parsed.visibility);
    if (ask?.kind === 'refused') return upsertRefusal(ask.status, ask.code, ask.message);
    if (ask) parsed.visibility = 'private';
    // Claim the name FIRST, then write the bytes, as installCortex does. The lib table is keyed on
    // (name, file) with no owner, so a lib written before the insert replaced the bytes of whoever
    // took the name between the read above and the insert (the boot seeder or another install).
    let record: CortexExtensionRecord;
    try {
      const made = await createPlacedCortex(deps, installer, parsed, accounts);
      if (!made.ok) return upsertRefusal(made.status, made.code, made.message);
      record = made.record;
      if (made.notice) (result.warnings ??= []).push(made.notice);
    } catch (e: unknown) {
      return accountGoneRefusal(e, storage, parsed.name);
    }
    // A name an erasure or a settlement freed asks the earlier library's callers first (cortex-holder-change.ts).
    await noteCortexHolderChange(deps, record, caller.gaii);
    await settleReclaimed(storage, 'cortex', record.name);
    try {
      await accounts.write(async () => {
        for (const [filename, content] of Object.entries(newLibs)) {
          await storage.setCortexLibFile(record.name, filename, content);
        }
      });
      // Kept like every install, so `name@version` answers for what this created (A6-7).
      await accounts.write(() => snapshotCortexVersion(storage, record, newLibs, caller.gaii)).catch(err => {
        if (err instanceof AccountGoneError) throw err;
        logger.warn('PUT /v1/cortex/:name: version not kept', { name: record.name, version: parsed.version, error: String(err) });
      });
    } catch (e) {
      return accountGoneRefusal(e, storage, record.name);
    }
    emitChange('cortex');
    const asked = await fileCortexAsk(deps, input.publishGate, ask, record);
    return { ok: true, value: { action: 'created', record, warnings: result.warnings, asked } };
  }

  // ── UPDATE branch, one redeploy of a name at a time (redeployOneAtATime says why). ──
  return redeployOneAtATime(deps, name, async () => {
    // Read again under the lock: the record read above may be the one another redeploy just replaced.
    const current = await storage.getCortexExtension(name);
    if (!current) return upsertRefusal(404, 'NOT_FOUND', `The cortex "${name}" was removed while this redeploy waited. Install it again.`);
    return redeployCortex(deps, caller, { manifest, newLibs, parsed, result, accounts }, current, mayReplaceOthers);
  });
}

/**
 * Run one redeploy of `name` at a time, across the processes that share the database. A redeploy
 * reads the record, tears its activation down, activates its own and writes the artifacts whole, so
 * two at once tore the same activation down twice and the last write recorded one new activation: the
 * other's schema locks, boards and actions were recorded nowhere, and no deactivation or uninstall
 * removed them (security review portion 71, F-22b07aeafc). serialByKey orders this process's
 * redeploys and the held lease `cortex-redeploy.<name>` (services/process-lease.ts) another's.
 */
async function redeployOneAtATime<T>(deps: CortexDeps, name: string, work: () => Promise<T>): Promise<T> {
  return serialByKey(`cortex-redeploy:${name}`, async () => {
    const lease = `cortex-redeploy.${name}`;
    await waitForHeldLease(deps.storage, deps.config, lease);
    try {
      return await work();
    } finally {
      await releaseHeldLease(deps.storage, deps.config, lease);
    }
  });
}

/** The update branch of upsertCortex, run under redeployOneAtATime on the record read under it. */
async function redeployCortex(
  deps: CortexDeps, caller: CortexCaller,
  input: {
    manifest: string; newLibs: Record<string, string>; parsed: CortexExtensionRecord;
    result: { warnings?: string[] }; accounts: AccountsNow;
  },
  existing: CortexExtensionRecord, mayReplaceOthers: boolean,
): Promise<CortexOutcome<CortexUpsertResult>> {
  const { storage, config } = deps;
  const { manifest, newLibs, parsed, result, accounts } = input;
  const ownerName = caller.ownerName;
  const name = existing.name;
  // Only the installing owner, or an operator the door lets through, may replace it.
  if (existing.installedBy !== ownerName && !mayReplaceOthers) {
    return upsertRefusal(403, 'FORBIDDEN', 'Not your extension');
  }
  // The new activation is for the caller and the installer. The record itself is the installer's: the next
  // account of an erased installer's name may have a cortex of the same name by the time this one writes.
  const forActivation = await accountsNow(storage, caller.gaii, [existing.installedBy]);
  const holderStands = await accountsNow(storage, null, [existing.installedBy]);
  // A library a managed package install owns is its code, and it changes with the package
  // (services/managed-install/package-managed.ts). Asked of the installing owner's instances, whoever calls.
  const managed = await managedChangeRefusal(storage, existing.installedBy, 'cortex', name, 'code');
  if (managed) return upsertRefusal(managed.status, managed.code, managed.message, managed.details);

  // Idempotency — identical manifest + identical lib bytes ⇒ no-op (no churn, no re-init).
  const currentLibs: Record<string, string> = {};
  for (const comp of existing.components) {
    if (comp.type === 'lib') {
      const content = await storage.getCortexLibFile(name, comp.filename);
      if (content !== null) currentLibs[comp.filename] = content;
    }
  }
  // A lib the new manifest names must arrive now or already be stored under that filename.
  const missingOnUpdate = libsWithoutContent(parsed.components, newLibs, new Set(Object.keys(currentLibs)));
  if (missingOnUpdate.length) return upsertRefusal(400, 'INVALID_MANIFEST', missingLibsMessage(missingOnUpdate));
  const newKeys = Object.keys(newLibs).sort();
  const curKeys = Object.keys(currentLibs).sort();
  const libsEqual = newKeys.length === curKeys.length
    && newKeys.every((k, i) => k === curKeys[i])
    && newKeys.every(k => newLibs[k] === currentLibs[k]);
  if (existing.manifest.trim() === manifest.trim() && libsEqual) {
    return { ok: true, value: { action: 'unchanged', record: existing } };
  }
  // A kept version is immutable: other lib bytes under it are refused before the first write (A6-7).
  const kept = await keptVersionRefusal(storage, 'cortex', name, parsed.version,
    cortexCodeOf(await cortexLibsAfterDeploy(storage, name, parsed.components, newLibs, currentLibs)));
  if (kept) return upsertRefusal(kept.status, kept.code, kept.message);

  const wasActive = existing.status === 'active';
  const gaii = caller.gaii;
  const now = new Date().toISOString();

  // 0) REFUSE BEFORE THE FIRST WRITE. An active cortex is re-activated in step 3, and activation is
  //    where the public-board ceiling refuses. Asked there, a refusal arrived with the new bytes
  //    served, the new manifest stored and the old activation already torn down, and nothing put
  //    them back. So the same question is asked here first, counting the boards step 3 deletes
  //    before it opens the new ones (activationRefusal's `replacing`). Invariant 14, db8a5635a633.
  // Read before step 3 removes the old locks: the operator's stay on every account whoever redeploys.
  const locks: ActivationLocks = {
    nodeWide: caller.isOperator,
    stays: wasActive ? await operatorNodeWideLocks(storage, config.nodeId, caller.ownerName, schemaLocksOf(existing)) : undefined,
  };
  if (wasActive) {
    const ceiling = await activationRefusal({ ...existing, components: parsed.components }, config, storage, gaii, false, existing, locks);
    if (ceiling) return upsertRefusal(ceiling.status, ceiling.code, ceiling.message);
  }

  // 1) Swap lib bytes in place FIRST. Files present in both old and new are overwritten
  //    atomically (per-row), so the live app sees new code immediately and never 404s. A lib row names
  //    no owner, so one stored after an erasure would stay under a name that is free.
  try {
    await accounts.write(async () => {
      for (const [filename, content] of Object.entries(newLibs)) {
        await storage.setCortexLibFile(name, filename, content);
      }
    });
  } catch (e) {
    return accountGoneRefusal(e, storage, name);
  }

  // 2) Persist the new manifest + components while preserving identity (status stays as-is,
  //    installedAt/installedBy/visibility/activatedAt unchanged), so GET reflects the new
  //    shape and the lib-serve route keeps returning bytes.
  await holderStands.write(() => storage.updateCortexExtension(name, {
    namespace: parsed.namespace,
    shortName: parsed.shortName,
    apiVersion: parsed.apiVersion,
    version: parsed.version,
    description: parsed.description,
    author: parsed.author,
    license: parsed.license,
    tags: parsed.tags,
    labels: parsed.labels,
    aimeatCompat: parsed.aimeatCompat,
    manifest,
    components: parsed.components,
  }));

  // 3) Re-run init for an active cortex so new behaviour actually goes live (a plain
  //    re-activate would skip init). Tear down the OLD side-effects (schemas/actions/boards/
  //    prompts/ontologies; seed-data + lib files are preserved by deactivateExtension), then
  //    activate the NEW components. An inactive cortex has no live side-effects — init waits
  //    for the next /activate.
  let reinitialized = false;
  if (wasActive) {
    await holderStands.write(() => deactivateExtension(existing, storage, caller));
    invalidateSchemaLockCache(); // the storage did it before the commit
    const reinitBase: CortexExtensionRecord = {
      ...existing,
      version: parsed.version,
      components: parsed.components,
      activationArtifacts: {
        schemaKeys: [],
        promptKeys: [],
        actionIds: [],
        boardIds: [],
        ontologyKeys: [],
        seedDataKeys: existing.activationArtifacts.seedDataKeys,  // preserve user seed-data tracking
        ...keptPartsHolders(existing),
        libFiles: [],  // repopulated from the new lib components
      },
    };
    let artifacts: CortexExtensionRecord['activationArtifacts'];
    try {
      artifacts = await activateExtension(reinitBase, config, storage, { ...caller, accounts: forActivation }, false, locks);
    } catch (err) {
      if (!(err instanceof SchemaLockLimitError) && !(err instanceof ActivationRefusedError) && !(err instanceof AccountGoneError)) throw err;
      // Another request took the room since step 0 asked, or the account of the caller or the installer was
      // removed. The old activation is gone, so the record says inactive and activating it is what remains.
      // With the installer gone the record went too, and this answers ACCOUNT_GONE without a write.
      await holderStands.write(() => storage.updateCortexExtension(name, { status: 'inactive', activatedAt: undefined, activationArtifacts: reinitBase.activationArtifacts }));
      if (err instanceof AccountGoneError) throw err;
      return upsertRefusal(err.refusal.status, err.refusal.code, `${err.refusal.message} The new version is stored but not active: activate the cortex when there is room.`);
    }
    await holderStands.write(() => storage.updateCortexExtension(name, {
      status: 'active',
      activatedAt: now,
      activationArtifacts: artifacts,
    }));
    reinitialized = true;
  }

  // 4) Remove stale lib files (present before, absent now) LAST, so the served set is only
  //    ever a superset of what the live app references during the swap.
  const newLibNames = new Set<string>();
  for (const comp of parsed.components) {
    if (comp.type === 'lib') newLibNames.add(comp.filename);
  }
  for (const comp of existing.components) {
    if (comp.type === 'lib' && !newLibNames.has(comp.filename)) {
      await storage.deleteCortexLibFile(name, comp.filename);
    }
  }

  // 5) The dependency map follows the served set: read the libraries as they now are (a component
  //    kept without new bytes keeps its old ones) and replace this cortex's edges.
  const servedLibs: Record<string, string> = {};
  for (const comp of parsed.components) {
    if (comp.type !== 'lib') continue;
    const content = await storage.getCortexLibFile(name, comp.filename);
    if (content !== null) servedLibs[comp.filename] = content;
  }
  await refreshCortexDependencies(storage, name, parsed.version, servedLibs)
    .catch(err => logger.warn('PUT /v1/cortex/:name: dependency map not refreshed', { name, error: String(err) }));
  // 6) The version just deployed joins the kept ones; apps pinned to the previous one keep loading it.
  const nowStored = await storage.getCortexExtension(name);
  if (nowStored) {
    await snapshotCortexVersion(storage, nowStored, servedLibs, caller.gaii)
      .catch(err => logger.warn('PUT /v1/cortex/:name: version not kept', { name, version: parsed.version, error: String(err) }));
  }

  emitChange('cortex');
  return {
    ok: true,
    value: {
      action: 'updated',
      record: {
        name: parsed.name,
        namespace: parsed.namespace,
        version: parsed.version,
        status: wasActive ? 'active' : existing.status,
        components: parsed.components,
      },
      reinitialized,
      warnings: result.warnings,
    },
  };
}
