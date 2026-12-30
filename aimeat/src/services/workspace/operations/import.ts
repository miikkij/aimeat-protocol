/**
 * @file src/services/workspace/operations/import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Restore a workspace export ZIP as a NEW workspace in a target organism. Unzips with
 *   yauzl, remaps the organism/workspace ids in every key (record + document IDS ARE PRESERVED, so
 *   [[wiki-links]] and cross-references stay valid), re-locks the JSON schemas, re-creates the image
 *   binaries (DEDUPED — skipped if the target storage key already exists), rewrites image URLs in
 *   document markdown to the new keys, and registers the new workspace under the importer.
 *
 *   THE ARCHIVE IS UNTRUSTED INPUT. Whoever made the ZIP chose every key and every visibility in it,
 *   so the restore applies the same write rules the ordinary doors apply
 *   (services/workspace/operations/import-gates.ts): a level this caller may not set here is narrowed and named
 *   in `clamped`, an image key that falls outside the new workspace root is not written and is named
 *   in `skipped`, and the image bytes go through services/stored-files/write.ts, which carries the
 *   key fence, the app-owned-key refusal and the file ceilings.
 * @structure importWorkspace(storage, config, { orgId, importerGaii, importerOwner, caller, zip }) -> result
 * @usage import { importWorkspace } from './import.js';
 * @version-history
 *   2026-12-30 -- A picture address with a per cent sign that codes nothing stays as written and no longer
 *     ends the import (V1-7). A record nested too deep is not restored and is named in `skipped`; an
 *     archive whose manifest, readme, settings or rows are is refused before the first write (security
 *     review portion 98, V1-5).
 *   2026-12-30 -- The archive's manifest takes the types every other manifest write is held to: a field or a
 *     space of a wrong type is left out and named in `skipped` (internal/restored-manifest.ts).
 *   2026-12-30 -- The registry is written through registryRecordOf (security review portion 98, V3-4).
 *   2026-12-30 -- An open public form in the archive asks the publish gate, as the define call does: it is
 *     stored switched off and the owner is asked, where the importer may not open one alone.
 *   2026-12-28 -- The workspace's permission to use AI is written down for the new workspace, or named in
 *     `considerations`, which also say that classification labels stay behind; `carried` says both as data
 *     (security review portion 88).
 *   2026-12-26 -- The restored schema locks answer to the room of the organism (services/place/lock-room.ts;
 *     security review portion 72, F-7e4aeccbbb).
 *   2026-12-26 -- The room of a restore is asked with its keys: an archive can hold skill versions
 *     (services/quota/room.ts; change-prover).
 *   2026-12-26 -- The rows, the locks and the registry entry are written only while the importer's account
 *     stands (accountsNow): a lock written after its erasure named the next account of the released name.
 *     An erasure meanwhile answers ACCOUNT_GONE and leaves nothing (security review portion 59).
 *   2026-12-23 -- The restored readme is checked for content risk as the restored documents are (security
 *     review portion 41).
 *   2026-12-22 — The room of the records is held while they are written (services/quota/room.ts).
 *   2026-12-13 -- The rows are written first of the writes, in one step with the row quota count
 *     (transfer-rows.ts writeRestoredRows), so a parallel append cannot take the restore past the quota
 *     and a refusal still restores nothing (F-167076e0a1).
 *   2026-12-13 -- Everything a restore writes is planned first and held to the limits a direct write
 *     answers to, before the first write: the memory ceilings over every record (413 QUOTA_EXCEEDED),
 *     the size bounds of a section index (400 INVALID_INPUT), and a schema lock only for a namespace
 *     the archive's manifest declares as a space, named in `skipped` otherwise (security audit
 *     2026-12-13, F-8c0ad3864f, F-8f628ee7ce and F-91a6098ed6). A refusal is a RestoreRefused with
 *     its status and code.
 *   2026-12-07 -- The importer holds the restored workspace again, as the maker holds a new one
 *     (services/workspace/provision.ts v1.9.0); a departure or an erasure moves it to the organism.
 *   2026-12-05 -- A restored workspace is held by the organism's own namespace, as a new one is: its
 *     schema locks, manifest, readme, config, sections, sources and registry entry. The importer is
 *     named as its creator (services/place/own-namespace.ts).
 *   2026-11-21 -- A restored published document and every restored row get their content risk marks at
 *     the intake point (content/risk-intake.ts).
 *   2026-10-20 -- The restore applies the write rules the archive's values would otherwise skip
 *     (secaudit 2026-10, workspace-import:restore-skips-write-gates): the organism-membership
 *     audience rule, the closed node, the label's audience cap and the publish gate decide each
 *     item's level (`clamped`); an image key is confined to the new workspace root and stored
 *     through writeStorageFile, so the app-owned keys and the file ceilings hold (`skipped`); and
 *     the workspace share is restored through setWorkspaceShareOp, never written raw. Every caller
 *     passes `caller`, the session's own facts, because a gate a door can forget is not a gate.
 *   2026-10-19 -- The workspace registry entry is appended on the registry's version (updateRecord),
 *     not written from the copy read before (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-15 -- The rows of the row spaces are restored (`rows` in the result), held to the
 *     workspace and organism row quotas before anything is written; a bundle made before then
 *     carries none (feature-list audit #68).
 *   v1.1.0 -- 2026-09-13 -- A record in a space the bundle's manifest does not declare is not written
 *     and is named in `skipped_undeclared` (undeclaredSpaceRefusal decides, as on every write door).
 *   v1.0.0 -- 2026-06-09 -- Initial: ZIP import with id remap, schema re-lock, image dedup + URL rewrite.
 */
import type { Storage, StoredVisibility } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { WorkspaceExportJson, ExportObject, ExportImage } from './export.js';
import { WS_EXPORT_VERSION } from './export.js';
import { safeUnzip, BACKUP_ZIP_LIMITS } from '../../compression/safe-zip.js';
import { logger } from '../../../utils/logger.js';
import { undeclaredSpaceRefusal, isPlatformWorkspaceNamespace, type WriteObjectType } from '../../place/undeclared-space.js';
import { manifestSpaces } from '../../place/manifest-copies.js';
import { STORAGE_URL_RE, storageKeyOfUrl } from '../internal/storage-url.js';
import { restoredManifest } from '../internal/restored-manifest.js';
import { prepareRowRestore, writeRestoredRows } from '../internal/transfer-rows.js';
import { labelsIn, labelsNote, type ExportLabels } from '../internal/transfer-labels.js';
import { carryPermission, tellOfCarried, type ToldPermission } from '../../ai-permission/carry.js';
import { forgetWorkspacePermission } from '../../ai-permission-record/record.js';
import { updateRecord } from '../../record-cas.js';
import { AccountGoneError, accountsNow } from '../../account/late-write.js';
import { invalidateSchemaLockCache } from '../../../storage/schema-lock-cache.js';
import { wipeWorkspaceStores } from './delete-op.js';
import { writeStorageFile } from '../../stored-files/write.js';
import { memoryTarget } from '../../classification/label-rows.js';
import { fileTarget } from '../../classification/labels.js';
import { setWorkspaceShareOp } from '../share.js';
import { contentRiskAfterWrite, contentRiskTextOf } from '../../content/risk-intake.js';
import {
  importCallerContext, outsideWorkspaceRoot, restoredLevel, RestoreRefused,
  type ImportCaller, type RestoreClamp, type RestoreSkip,
} from './import-gates.js';
import { memoryCeilings } from '../../memory/ceilings.js';
import { memoryRoom, reserveRoom } from '../../quota/room.js';
import { storedSectionsBoundError } from './sections.js';
import { MAX_SCHEMA_CHARS } from './change-core.js';
import { storeOrganismLocks } from '../../place/lock-room.js';
import { registryRecordOf } from '../../place/meta-read.js';
import { fileFormAsk, formOpeningAsk } from '../../publish-requests/intake-form-ask.js';
import type { PublishRequester } from '../../publish-requests/store.js';
import { deeperThan, JSON_MAX_DEPTH } from '../../../utils/json-depth.js';
import { cutText } from '../../../utils/stored-value.js';

export type { ImportCaller } from './import-gates.js';
export { RestoreRefused } from './import-gates.js';

/** Allowed entry layout for a single-workspace ZIP — anything else is rejected as a bad format. */
const WORKSPACE_ALLOW = (n: string) => n === 'workspace.json' || /^images\/[A-Za-z0-9._-]+$/.test(n);

/** The workspace's own share record, which is restored through its service and never written raw. */
const SHARE_OBJECT = (o: ExportObject): boolean => o.namespace === 'meta' && o.id === 'share' && o.role === '';

export interface ImportResult {
  ws: string; objects: number; documents: number; images: number; images_deduped: number; schemas: number;
  /** Rows restored into the workspace's row spaces. */
  rows: number;
  /** Records the bundle carried in spaces its own manifest does not declare: not written, and named
   *  here, because a write into an undeclared space is refused on every door (2026-09-13). */
  skipped_undeclared?: Array<{ namespace: string; id: string; role: string }>;
  /** What the restore did not write at all: an image key outside the new workspace, or one a write
   *  door refuses (services/workspace/operations/import-gates.ts). */
  skipped?: RestoreSkip[];
  /** What the restore stored at a narrower level than the archive named, and why. */
  clamped?: RestoreClamp[];
  /** What to keep in mind, in sentences to hand the person: what became of the workspace's permission to
   *  use AI, and that its classification labels stayed behind. Absent when it had neither. */
  considerations?: string[];
  /** The same as data, for a page that says it in the reader's language. */
  carried?: ImportCarried[];
}

/** What became of one place's permission to use AI and of its labels. `ws` is null for the organism itself. */
export interface ImportCarried { ws: string | null; name: string; permission?: ToldPermission; labels?: ExportLabels }

/** One place's part of `carried`; empty when there is nothing to tell. */
export function carriedOf(ws: string | null, name: string, permission?: ToldPermission, labels?: ExportLabels | null): ImportCarried[] {
  return permission || labels ? [{ ws, name, ...(permission ? { permission } : {}), ...(labels ? { labels } : {}) }] : [];
}

/** Safely unzip a backup ZIP into a filename → Buffer map (hardened: bomb/traversal/format guards).
 *  Pass the format allowlist for the layout you expect; throws ZipSecurityError on a hostile/malformed
 *  archive. Used by the workspace import and (with the organism allowlist) the bundle import. */
export async function unzipBuffer(zip: Buffer, allowName?: (n: string) => boolean): Promise<Map<string, Buffer>> {
  return safeUnzip(zip, { ...BACKUP_ZIP_LIMITS, allowName });
}

/** Import a single standalone workspace ZIP. */
export async function importWorkspace(
  storage: Storage,
  config: AimeatConfig,
  opts: { orgId: string; importerGaii: string; importerOwner: string; caller: ImportCaller; zip: Buffer },
): Promise<ImportResult> {
  const files = await unzipBuffer(opts.zip, WORKSPACE_ALLOW);
  const jsonBuf = files.get('workspace.json');
  if (!jsonBuf) throw new Error('workspace.json missing from the ZIP');
  let data: WorkspaceExportJson;
  try { data = JSON.parse(jsonBuf.toString('utf8')); } catch { throw new Error('workspace.json is not valid JSON'); }
  return restoreWorkspace(storage, config, {
    orgId: opts.orgId, importerGaii: opts.importerGaii, importerOwner: opts.importerOwner,
    caller: opts.caller, data, images: files,
  });
}

/** Restore a workspace from already-parsed data + an image map (filename → bytes). The reusable core
 *  shared by the single-workspace import and the organism bundle import. */
export async function restoreWorkspace(storage: Storage, config: AimeatConfig, opts: RestoreOpts): Promise<ImportResult> {
  // The room its records take is held until the last one is written (services/quota/room.ts).
  const taken: Array<() => Promise<void>> = [];
  try { return await restoreInto(storage, config, opts, taken); } finally { for (const release of taken) await release(); }
}

interface RestoreOpts {
  orgId: string; importerGaii: string; importerOwner: string; caller: ImportCaller;
  data: WorkspaceExportJson; images: Map<string, Buffer>;
  /** The organism was made by this import from a bundle (services/organism-transfer/import.ts). */
  newOrganism?: boolean;
}

async function restoreInto(storage: Storage, config: AimeatConfig, opts: RestoreOpts, taken: Array<() => Promise<void>>): Promise<ImportResult> {
  const { orgId, importerGaii, importerOwner, caller, data, images: imageFiles } = opts;
  if (!data || data.aimeatWorkspaceExport !== WS_EXPORT_VERSION || !data.manifest) {
    throw new Error('Unrecognised workspace export (wrong format/version)');
  }
  // The nesting a value may have (utils/json-depth.ts), as every request body is held to it. Too deep in the
  // archive's own parts refuses it before the first write; an object that is too deep is left out below.
  const parts = Object.entries(data).filter(([part]) => part !== 'objects').map(([, value]) => value);
  // Three more: the body of a row lies in the archive, its list of rows and the row.
  if (deeperThan(parts, JSON_MAX_DEPTH + 3)) {
    throw new RestoreRefused(400, 'INVALID_INPUT', `The archive's manifest, readme, settings or rows are nested more than ${JSON_MAX_DEPTH} levels, which no record of this node may be. Nothing was restored.`);
  }
  // Every reader of a workspace relies on the types of its manifest, so the restore stores no others.
  const restoredMan = restoredManifest(data.manifest);
  if (!restoredMan) throw new Error('Unrecognised workspace export (its manifest is not an object)');
  const { manifest } = restoredMan;
  // The importer's account as it is now: the workspace is restored only while it stands.
  const accounts = await accountsNow(storage, null, [importerGaii]);

  const newWs = 'ws-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const oldRoot = `organism.${data.source.organismId}.w.${data.source.ws}`;
  const newRoot = `organism.${orgId}.w.${newWs}`;
  const now = new Date().toISOString();
  const WHERE = 'workspace import';

  /** What the archive asked for and did not get, named in the result rather than failing the restore. */
  const clamped: RestoreClamp[] = [];
  const skipped: RestoreSkip[] = [];
  if (restoredMan.leftOut.length) {
    skipped.push({ key: `${newRoot}.meta.manifest`, reason: `These parts of the archive's manifest are not of the type a manifest takes, so they were left out: ${restoredMan.leftOut.join(', ')}.` });
  }

  // 0) The rows of the row spaces, built and held to the workspace and organism quotas BEFORE
  // anything is written, so a bundle that does not fit is refused with nothing half restored
  // (feature-list audit #68). A bundle made before 2026-10-15 carries no `rows`.
  const rowPlan = await prepareRowRestore({ storage, config }, { orgId, ws: newWs, manifest, rows: data.rows, importerIdentity: importerGaii });

  // THE IMPORTER HOLDS THE RESTORED WORKSPACE, as the maker holds a new one (services/workspace/provision.ts):
  // the schema locks, the meta records and the registry entry, like the content. When the importer's
  // account is erased or the importer leaves, place-held.ts moves them to the organism.
  const holder = importerGaii;
  const writeAs = async (owner: string, key: string, value: unknown, visibility: StoredVisibility) => {
    const prev = await storage.getMemory(owner, key);
    await storage.setMemory({
      key, ownerGaii: owner, value, visibility, tags: [], ttlHours: null,
      version: prev ? prev.version + 1 : 1, createdAt: prev?.createdAt ?? now, updatedAt: now,
    });
  };
  const writeMem = (key: string, value: unknown, visibility: StoredVisibility = 'private') => writeAs(importerGaii, key, value, visibility);
  const writeMeta = (key: string, value: unknown) => writeAs(holder, key, value, 'private');

  // 0b) A section index is held to the size bounds a request to PUT .../workspace/sections is held to,
  // in the same words: an index of any size was stored, and every read of the workspace then repaired
  // it (security audit 2026-12-13, F-8f628ee7ce).
  for (const [type, secs] of Object.entries(data.sections || {})) {
    const tooLarge = storedSectionsBoundError(secs);
    if (tooLarge) throw new RestoreRefused(400, 'INVALID_INPUT', `The section index of "${type}" in this archive is too large: ${tooLarge} Nothing was restored.`);
  }

  // 1a) The schema locks, decided before anything is written. A lock is set only for a namespace the
  // archive's own manifest declares as a space, as a record is written only into one; a lock for any
  // other namespace protects no space and is one more lock every memory write on the node compares
  // against (security audit 2026-12-13, F-91a6098ed6). A schema larger than adding a space allows is
  // not locked either. Each one left out is named in `skipped`.
  const bundleTypes = manifestSpaces<WriteObjectType>(manifest);
  const declaredNs = new Set(bundleTypes.map(o => o.namespace).filter((n): n is string => typeof n === 'string' && !!n));
  const schemaPlan: Array<{ ns: string; schema: Record<string, unknown>; mode: 'open' | 'strict' }> = [];
  for (const [ns, sc] of Object.entries(data.schemas || {})) {
    if (!sc || !sc.schema || typeof sc.schema !== 'object' || Array.isArray(sc.schema)) continue;
    // A namespace name with a glob character is not a space (not a permission word test).
    if (!declaredNs.has(ns) || /\*/.test(ns)) {
      skipped.push({ key: `${newRoot}.${ns}`, reason: 'The archive locks a schema for a namespace its own manifest does not declare as a space, so no lock was set.' });
      continue;
    }
    if (JSON.stringify(sc.schema).length > MAX_SCHEMA_CHARS) {
      skipped.push({ key: `${newRoot}.${ns}`, reason: `The archive's schema for "${ns}" is larger than ${MAX_SCHEMA_CHARS} characters, so no lock was set.` });
      continue;
    }
    schemaPlan.push({ ns, schema: sc.schema as Record<string, unknown>, mode: sc.mode === 'open' ? 'open' : 'strict' });
  }

  // 2a) Images, planned: the old-key → new-URL map for the markdown rewrite, and the level of each.
  // The remapped key is CONFINED to the new workspace root: the archive names the key, and one that
  // falls outside is a write into some other part of the importer's namespace, which is how an
  // app-owned key (`apps/icons/…`) was reachable through a restore (secaudit 2026-10).
  const remapKey = (key: string): string => {
    if (key.startsWith(`${oldRoot}.`)) return `${newRoot}.${key.slice(oldRoot.length + 1)}`;
    const legacy = `organism.${data.source.organismId}.img.`;
    if (key.startsWith(legacy)) return `${newRoot}.img.${key.slice(legacy.length)}`;
    return key;
  };
  const urlByOldKey = new Map<string, string>();
  const imagePlan: Array<{ img: ExportImage; newKey: string; visibility: StoredVisibility }> = [];
  for (const img of (data.images || []) as ExportImage[]) {
    const newKey = remapKey(img.key);
    if (outsideWorkspaceRoot(newRoot, newKey)) {
      skipped.push({ key: img.key, reason: 'The archive names a storage key outside this workspace, so the image was not restored.' });
      continue;
    }
    const level = await restoredLevel({ storage, config }, caller,
      { key: newKey, target: fileTarget(importerGaii, newKey) }, img.visibility, WHERE);
    if (level.clamp) clamped.push(level.clamp);
    const isPublic = level.visibility === 'public';
    urlByOldKey.set(img.key, isPublic ? `/v1/pub/${importerGaii}/${newKey}` : `/v1/storage/${encodeURIComponent(newKey)}`);
    imagePlan.push({ img, newKey, visibility: level.visibility });
  }
  const rewrite = (md: unknown): unknown => typeof md === 'string'
    ? md.replace(STORAGE_URL_RE, (whole, keyEnc) => urlByOldKey.get(storageKeyOfUrl(keyEnc)) || whole)
    : md;

  // 3a) The meta records: manifest (id → target org), readme, config, sections, sources. All private:
  // these are the workspace's own meta records, and who reads the workspace is decided by its access rules.
  const metaPlan: Array<{ key: string; value: unknown }> = [{ key: `${newRoot}.meta.manifest`, value: { ...manifest, id: orgId } }];
  if (data.readme != null) metaPlan.push({ key: `${newRoot}.meta.readme`, value: data.readme });
  if (data.config != null) metaPlan.push({ key: `${newRoot}.meta.config`, value: data.config });
  for (const [type, secs] of Object.entries(data.sections || {})) metaPlan.push({ key: `${newRoot}.meta.sections.${type}`, value: secs });
  if (data.sources != null) metaPlan.push({ key: `${newRoot}.meta.sources`, value: data.sources });

  // 4a) Objects (records + documents), planned — preserve ids, rewrite image URLs in markdown.
  // A record in a space the bundle's own manifest does not declare is not written: the refusal every
  // write door applies (undeclaredSpaceRefusal) decides it here too. The import is not refused for it,
  // because that would make a backup of a workspace holding one stray record unrestorable; the skipped
  // records are named in the result instead.
  const skippedUndeclared: Array<{ namespace: string; id: string; role: string }> = [];
  let objects = 0, documents = 0;
  let shareValue: unknown = undefined;
  const objectPlan: Array<{ o: ExportObject; key: string; value: unknown }> = [];
  const formGate = { caller: importCallerContext({ storage, config }, caller), ...(caller.app ? { app: caller.app } : {}) };
  const heldForms = new Map<string, { formId: string; requester: PublishRequester | null }>();
  for (const o of (data.objects || []) as ExportObject[]) {
    if (deeperThan(o.value)) {
      skipped.push({
        key: `${newRoot}.${o.namespace}.${o.id}${o.role ? `.${o.role}` : ''}`,
        reason: `The record is nested more than ${JSON_MAX_DEPTH} levels, which no record of this node may be, so it was not restored.`,
      });
      continue;
    }
    // The share is a decision about who may read this workspace, not content: it is restored
    // through setWorkspaceShareOp below, which asks the label cap and the publish gate.
    if (SHARE_OBJECT(o)) { shareValue = o.value; continue; }
    if (!isPlatformWorkspaceNamespace(o.namespace)
      && undeclaredSpaceRefusal(o.namespace, bundleTypes, { organismId: orgId, ws: newWs })) {
      skippedUndeclared.push({ namespace: o.namespace, id: o.id, role: o.role });
      continue;
    }
    const suffix = o.role === '' ? '' : `.${o.role}`;
    const key = `${newRoot}.${o.namespace}.${o.id}${suffix}`;
    let value = o.value;
    if (value && typeof value === 'object' && 'markdown' in (value as Record<string, unknown>)) {
      value = { ...(value as Record<string, unknown>), markdown: rewrite((value as Record<string, unknown>).markdown) };
      documents++;
    } else {
      objects++;
    }
    // A public form the archive names as open is open here when this caller may open one. Otherwise it is
    // stored switched off and the owner is asked once the workspace is registered (step 6b). Read from
    // the key it is stored under, so no spelling of the archive's parts names a form this misses.
    const formId = key.startsWith(`${newRoot}.meta.intake.`) ? key.slice(`${newRoot}.meta.intake.`.length) : '';
    if (formId && (value as { enabled?: unknown } | null)?.enabled) {
      const opening = formOpeningAsk({ storage, config }, formGate, true, null);
      if (opening.kind !== 'allowed') {
        value = { ...(value as Record<string, unknown>), enabled: false };
        heldForms.set(key, { formId, requester: opening.kind === 'ask' ? opening.requester : null });
      }
    }
    objectPlan.push({ o, key, value });
  }

  // 0c) The memory ceilings every memory write answers to (services/memory/ceilings.ts): the size of
  // one value, the keys one principal may hold and the byte quota, over every record this restore
  // writes, as stored, BEFORE the first write. The restore wrote them raw, so one archive put values
  // past the per-value limit and any number of keys under the importer (security audit 2026-12-13,
  // F-8c0ad3864f). Every key is under the new workspace root, so none exists yet; a key the archive
  // names twice is one write, as it is stored.
  const plannedWrites = new Map<string, unknown>();
  for (const m of metaPlan) plannedWrites.set(m.key, m.value);
  for (const p of objectPlan) plannedWrites.set(p.key, p.value);
  const planned = [...plannedWrites].map(([key, value]) => ({ key, value }));
  const fits = await memoryCeilings({ storage, config }, importerGaii, planned, new Map(planned.map(p => [p.key, null])));
  if (!fits.ok) {
    const at = fits.refusal.index !== undefined ? `${planned[fits.refusal.index]!.key.slice(newRoot.length + 1)}: ` : '';
    const said = fits.refusal.message.trim();
    throw new RestoreRefused(fits.refusal.status, fits.refusal.code, `${at}${said}${said.endsWith('.') ? '' : '.'} Nothing was restored.`);
  }
  const room = await reserveRoom({ storage, config }, memoryRoom({ storage, config }, importerGaii, fits.measured.addedBytes, caller, undefined, [...plannedWrites.keys()]));
  if (!room.ok) throw new RestoreRefused(413, 'QUOTA_EXCEEDED', `${room.reason} Nothing was restored.`);
  taken.push(room.release);

  // 0e) The permission to use AI on the material, before any of it is written, so no AI reads it in
  // between. A step 0d that is refused takes it away again.
  const name = cutText(String(data.name || newWs).replace(/\s+/g, ' '), 200);
  const importingAs = () => importCallerContext({ storage, config }, caller);
  const permission = await carryPermission({ storage, config }, importingAs, {
    orgId, ws: newWs, name, newOrganism: opts.newOrganism === true,
    sameOrganism: data.source.organismId === orgId && data.source.nodeId === config.nodeId,
  }, data.aiPermission);

  // 0d) The rows of the row spaces, as prepared above, FIRST of the writes: the quota is counted in the
  // same step as their write (transfer-rows.ts writeRestoredRows, F-167076e0a1), so an append in the
  // organism meanwhile that leaves no room refuses the restore with nothing written. A row of a space
  // the bundle's manifest does not declare as a row space is named with the skipped records.
  // 1) The schema locks go in the same step, and all of it only while the importer's account stands: a
  // lock and a row outlive the account they name, and an erased name is released to the next account.
  const rows = await accounts.write(async () => {
    const written = await writeRestoredRows({ storage, config }, rowPlan.records);
    const full = await storeOrganismLocks(storage, config, orgId, schemaPlan.map(({ ns, schema, mode }) => ({
      keyPattern: `${newRoot}.${ns}`, applyTo: 'prefix' as const, schemaJson: schema,
      schemaMode: mode, lockedBy: holder, setAt: now, updatedAt: now,
    })));
    // Thrown inside the step, so the rows above go too.
    if (full) throw new RestoreRefused(full.status, full.code, `${full.message} Nothing was restored.`);
    return written;
  }).catch(async (e: unknown) => {
    if (permission.rule) await forgetWorkspacePermission(storage, orgId, newWs);
    throw e;
  });
  invalidateSchemaLockCache(); // a memory write before the commit cached the locks without these
  skippedUndeclared.push(...rowPlan.skipped);
  const schemas = schemaPlan.length;

  // 2b) Images: re-create the binaries (deduped). The bytes go through
  // services/stored-files/write.ts, so the key fence, the app-owned-key refusal and the per-file and
  // account ceilings hold here as they do on POST /v1/storage.
  let imagesCreated = 0, imagesDeduped = 0;
  for (const { img, newKey, visibility } of imagePlan) {
    const bin = imageFiles.get(img.file);
    if (!bin) continue;
    const existing = await storage.getStorageFile(importerGaii, newKey).catch(err => { logger.warn('remapKey: continuing after a suppressed failure', { error: String(err) }); return null; });
    if (existing) { imagesDeduped++; continue; }   // already present — reuse, don't duplicate
    const stored = await writeStorageFile({ storage, config }, importerGaii, {
      key: newKey, data: bin, mimeType: img.mimeType || 'application/octet-stream', visibility,
    });
    if (!stored.ok) { skipped.push({ key: newKey, reason: stored.message }); continue; }
    imagesCreated++;
  }

  // 3b) The meta records, as planned.
  for (const m of metaPlan) await writeMeta(m.key, m.value);
  // The readme is content from outside as the documents below are, so its risk marks are written too.
  if (data.readme != null) contentRiskAfterWrite({ storage, config }, { kind: 'memory', owner: holder, key: `${newRoot}.meta.readme` }, { point: 'intake' });

  // 4b) The objects, as planned, each at the level this caller may set here.
  for (const { o, key, value } of objectPlan) {
    const level = await restoredLevel({ storage, config }, caller,
      { key, target: memoryTarget(importerGaii, key) }, o.visibility, WHERE);
    if (level.clamp) clamped.push(level.clamp);
    await writeMem(key, value, level.visibility);
    // A restored, published document is content from outside: its risk marks are written beside it.
    if (o.role === 'latest') contentRiskAfterWrite({ storage, config }, { kind: 'memory', owner: importerGaii, key }, { point: 'intake' });
  }

  // 4c) The rows written at 0d are content from outside: their risk marks are written beside them.
  for (const r of rowPlan.records) {
    contentRiskAfterWrite({ storage, config }, { kind: 'row', org: orgId, ws: newWs, space: r.namespace, id: r.rowId }, { point: 'intake', text: contentRiskTextOf(r.body) });
  }

  // 5) Register the new workspace under the importer, naming the importer as its creator, on the
  // registry's version: a workspace created or imported in the same organism meanwhile stays in the list.
  // Only while the importer's account stands. Erased meanwhile, nothing of the restore stays: the erasure
  // does not know a workspace that is not registered, and what was written after it names the released name.
  const regKey = `organism.${orgId}.meta.workspaces`;
  const entry = { id: newWs, name: data.name || newWs, createdAt: now, createdBy: importerOwner };
  try {
    await accounts.write(() => updateRecord(storage, holder, regKey, registryRecordOf,
      (reg) => ({ ...reg, workspaces: [...reg.workspaces, entry] }),
      { tag: 'workspaces', tags: (prev) => prev?.tags ?? [], visibility: (prev) => prev?.visibility ?? 'private' }));
  } catch (e) {
    if (e instanceof AccountGoneError) {
      await wipeWorkspaceStores({ storage, config }, orgId, newWs);
      for (const { newKey } of imagePlan) await storage.deleteStorageFile(importerGaii, newKey);
    }
    throw e;
  }

  // 6) The share, now that the workspace is registered. Through its own service, so the label cap and
  // the publish gate decide what an archive may open here.
  if (shareValue && typeof shareValue === 'object' && !Array.isArray(shareValue)) {
    await restoreShare({ storage, config }, caller, { orgId, ws: newWs, share: shareValue as Record<string, unknown> }, clamped, skipped);
  }

  // 6b) The public forms stored switched off because this caller may not open one alone: the owner is asked.
  for (const [key, held] of heldForms) {
    const stored = await storage.getMemory(importerGaii, key);
    if (!stored) continue;
    const asked = held.requester
      ? await fileFormAsk({ storage, config }, formGate, held.requester, { org: orgId, ws: newWs, formId: held.formId }, stored.value) : {};
    clamped.push({
      key, asked: 'open', stored: 'switched off', reason: 'needs_the_owner',
      message: asked.publishRequest
        ? 'Opening this public form waits for the owner, who approves it with one press; the form itself was restored.'
        : `The form was restored switched off. ${asked.warnings?.[0]?.message ?? 'Its owner opens it.'}`,
    });
  }

  if (permission.rule) await tellOfCarried({ storage, config }, importingAs(), await storage.getOrganism(orgId), name, permission.rule);
  const labels = labelsIn(data.labels);
  const considerations = [...permission.said, ...(labels ? [labelsNote(name, labels)] : [])];
  const carried = carriedOf(newWs, name, permission.told, labels);

  return {
    ws: newWs, objects, documents, rows, images: imagesCreated, images_deduped: imagesDeduped, schemas,
    ...(considerations.length ? { considerations } : {}),
    ...(carried.length ? { carried } : {}),
    ...(skippedUndeclared.length ? { skipped_undeclared: skippedUndeclared } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(clamped.length ? { clamped } : {}),
  };
}

/**
 * Restore the workspace's share through setWorkspaceShareOp.
 *
 * THE PASSWORD IS NOT IN THE BUNDLE. The export masks the share's scrypt hash (services/secret-
 * records.ts), and a hash cannot be turned back into a password anyway, so a password share is
 * restored as 'account' — signed-in accounts only, which is closed rather than open — and the
 * narrowing is named. An end date already past is dropped: the share service refuses one, and a
 * target whose end has passed is not shared in any case.
 */
async function restoreShare(
  deps: { storage: Storage; config: AimeatConfig },
  caller: ImportCaller,
  what: { orgId: string; ws: string; share: Record<string, unknown> },
  clamped: RestoreClamp[],
  skipped: RestoreSkip[],
): Promise<void> {
  const { orgId, ws, share } = what;
  const key = `organism.${orgId}.w.${ws}.meta.share`;
  const asked = share.access;
  const access = asked === 'open' || asked === 'account' || asked === 'organism' ? asked : 'account';
  if (access !== asked) {
    clamped.push({
      key, asked: String(asked ?? 'password'), stored: access, reason: 'share_password_not_carried',
      message: 'A share password never leaves a backup, so this workspace is shared with signed-in accounts instead. Set a new password to share it that way again.',
    });
  }
  const nowMs = Date.now();
  const until: Record<string, string> = {};
  for (const [k, d] of Object.entries((share.until ?? {}) as Record<string, unknown>)) {
    const t = typeof d === 'string' ? Date.parse(d) : NaN;
    if (Number.isFinite(t) && t > nowMs) until[k] = new Date(t).toISOString();
  }
  const result = await setWorkspaceShareOp(deps, { sub: caller.principal, owner: caller.owner }, {
    orgId, ws,
    body: {
      public: typeof share.public === 'boolean' ? share.public : false,
      spaces: share.spaces, docs: share.docs, until, access,
    },
  }, { caller: importCallerContext(deps, caller), ...(caller.app ? { app: caller.app } : {}) });
  if (!result.ok) skipped.push({ key, reason: result.message });
  else if (result.asked) {
    clamped.push({
      key, asked: String(asked ?? access), stored: 'held', reason: 'needs_the_owner',
      message: 'Opening this workspace to anyone with the link waits for the owner; everything else was restored.',
    });
  }
}
