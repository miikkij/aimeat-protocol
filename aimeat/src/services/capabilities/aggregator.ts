/**
 * @file src/services/capabilities/aggregator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Background job that scans extensions, actions, and cortex modules
 *   to auto-create/update capability records.
 * @version-history
 *   v1.10.2 - 2026-12-26 - The tools of an app only its owner opens make no capability, and
 *     removeAppToolCapabilities takes the rows they had away when the owner closes the app.
 *   v1.10.1 - 2026-12-26 - The cleanup step leaves a row written after the scan began, and reads an
 *     extension itself before and after it changes a row of it: an extension that went live while the
 *     scan ran was disabled, and its actions answered 410 until the next scan.
 *   v1.10.0 - 2026-12-22 - Security review portion 33: the scan's row of a source is the one whose id is the
 *     source ref, never a person's own capability over the same source; a row of another account under
 *     that id is written whole (takeOver); app tools come from public manifests of apps the operator did
 *     not hide; a cortex that is not public has a private row.
 *   v1.9.0 - 2026-11-04 - Each part of the scan reads the rows of its source refs in one query
 *     (capabilityLookup over getCapabilitiesBySourceRefs) instead of one getCapabilityBySourceRef per
 *     ref; after the scan writes a row, every later ref is read on its own as before. The app-tool and
 *     offering parts read their manifests first, then the rows, then write (codebase analysis
 *     2026-11-03, item C7).
 *   v1.8.2 - 2026-10-25 - A cortex capability's usage line takes its address from cortexLibPath, the
 *     two segments of a cortex named `<owner>/<name>` (owner namespaces wish, secaudit2026oct22).
 *   v1.8.1 - 2026-10-24 - The cleanup step leaves a row whose operatorOverride.disabled is set as it
 *     is: it neither disables nor deletes it, so the operator's switch and the note the extension-ref
 *     boot step writes stay (secaudit2026oct22). Only a row the scan disabled itself is deleted later.
 *   v1.8.0 - 2026-10-16 - The cleanup step runs for a source type only when that type's scan
 *     completed: a scan that throws (or an owner's app manifests that cannot be read) changes no
 *     row of its type, and the result lists `failedScans`. An action row switches on again like
 *     the other kinds, and an insert of an id that already exists is taken as the existing row
 *     (its source ref restored) instead of stopping the scan (QA audit F2-01).
 *   v1.7.0 - 2026-10-13 - The pacing amount is written as `cost.toll_morsels`, its 4.0.0 name
 *     (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.6.0 - 2026-10-13 - aggregateExtensionCapabilities and aggregateExtensionNow: the extension
 *     part of the scan for ONE extension, which a package install and an activation run before they
 *     answer. The scan's own extension loop calls the same function, so the rows are made one way.
 *   v1.5.0 - 2026-10-11 - A capability's `cost.morsels` is the pacing amount per use: an action's
 *     tollMorsels, an app tool's tollMorsels plus its old price.morsels, an offer's normalized
 *     tollMorsels. A morsel is pacing, not a price.
 *   v1.4.0 - 2026-09-03 - An extension's or cortex's capability is owned by the installer's GHII
 *     (`alice@node-id`), not the bare name the extension record carries: every route compares
 *     ownerGhii against resolveIdentity(), so the bare name made "hide from agents" a 403 for the
 *     owner on 315 of 322 extension rows on aimeat.io. The refresh branches repair existing rows.
 *   v1.3.0 - 2026-09-03 - Two more sources, so the registry is what an agent can find by name here:
 *     every owner's app tool manifests (`apps.{appId}.tools`, one entry per tool) and every agent's
 *     PUBLIC offers (`agents.{agent}.offers`), both as discovery entries whose usage names the
 *     contract door. A cortex is marked callable:false (a library the app loads, nothing the server
 *     runs), existing records included. Wish wish-kyvykkyydet-rekisteri-ja-sivu.
 *   v1.2.0 - 2026-08-17 - Both scans use the `lean` listings (no extension source, no cortex
 *     manifest/seed-data): this job reads schemas and metadata, never code, and the full loads were
 *     measured at +203 MB of native churn per cron run on production.
 *   v1.1.0 - 2026-07-13 - Cortex capabilities now refresh when the source version or the
 *     derived usage (exports/api_surface/prompt) changes — previously a cortex capability
 *     was only updated when its exports were missing entirely, so a manifest enrichment
 *     or version bump never reached GET /v1/capabilities.
 *   v1.0.0 - 2026-05-02 - Initial aggregator
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CapabilityRecord, CortexLibComponent, CortexPromptComponent, MemoryRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { localAccountName } from '../../utils/gaii.js';
import { isNodeSeedLock } from '../../utils/node-seed-lock.js';
import { cortexLibPath } from '../component/address.js';
import { publicManifestTools } from '../../commerce/app-tool-catalog.js';
import type { AppTool } from '../../models/app-tool-schemas.js';
import { OffersDocSchema, normalizeOfferPacing, TOLL_MORSELS_MAX, type Offer, type OffersDoc } from '../../models/offer-schemas.js';

/**
 * An app tool's pacing amount per use: `tollMorsels`, plus a 3.26.x `price.morsels`, which is pacing
 * now (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). Read through a loose
 * shape so the old field is found whether or not the tool schema still declares it.
 */
function toolPacing(tool: object): number {
  const t = tool as { tollMorsels?: number; price?: { morsels?: number } | null };
  const toll = (t.tollMorsels ?? 0) + (t.price?.morsels && t.price.morsels > 0 ? t.price.morsels : 0);
  return Math.min(toll, TOLL_MORSELS_MAX);
}

function makeSchemaHash(input: unknown, output: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(input ?? {}) + JSON.stringify(output ?? {}))
    .digest('hex').slice(0, 16);
}

function makeDefaultTrust() {
  return { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null };
}

function makeDefaultStats() {
  return { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null };
}

/**
 * The GHII a capability is owned by. `installedBy` on an extension or cortex record is the bare
 * owner name (`alice`), and every ownership check on the routes compares against
 * `resolveIdentity(...)`, which is `alice@node-id`; storing the bare name made the owner a stranger
 * to their own entries. A value that already carries a node stays as it is.
 */
function ownerGhiiOf(installedBy: string | null | undefined, nodeId: string): string {
  if (!installedBy) return `operator@${nodeId}`;
  return installedBy.includes('@') ? installedBy : `${installedBy}@${nodeId}`;
}

/**
 * Insert a capability row, or take the row that already holds its id. Two runs of the scan at
 * once (the boot run, an install, the operator's trigger) can both see a ref as new, and a row
 * whose source ref was patched away from its id is not found by ref; in both cases the plain
 * INSERT failed on the primary key and stopped the scan part-way, which then disabled every row
 * the scan had not reached. An auto-generated row's id IS its source ref, so the existing row's
 * ref is set back to it, and a row of another account becomes the scan's row in every field (takeOver).
 * Answers true when a row was created. Any other error propagates.
 */
async function createOrAdopt(storage: Storage, cap: CapabilityRecord, lookup?: CapabilityLookup): Promise<boolean> {
  lookup?.wrote();
  try {
    await storage.createCapability(cap);
    return true;
  } catch (err) {
    const existing = await storage.getCapability(cap.id);
    if (!existing) throw err;
    if (ofAnotherAccount(existing, cap.ownerGhii)) await takeOver(storage, lookup, existing, cap);
    else if (existing.source.ref !== cap.source.ref || existing.source.type !== cap.source.type) {
      await updateRow(storage, lookup, existing.id, { source: cap.source, updatedAt: cap.updatedAt });
    }
    return false;
  }
}

/** True when the row belongs to another account than its source does. A bare name and its GHII are one account. */
const ofAnotherAccount = (row: Pick<CapabilityRecord, 'ownerGhii'>, owner: string): boolean =>
  localAccountName(row.ownerGhii) !== localAccountName(owner);

/**
 * The row under a source's id becomes what the scan makes of that source: its texts, schemas, status,
 * visibility, webhook and counters were another account's, and the refresh alone would show them under
 * the source's owner. The operator's switch and the count of the stored vouches stay.
 */
async function takeOver(storage: Storage, lookup: CapabilityLookup | undefined, existing: CapabilityRecord, cap: CapabilityRecord): Promise<void> {
  const made: Partial<CapabilityRecord> = { ...cap, trust: { ...cap.trust, vouchCount: existing.trust?.vouchCount ?? 0 } };
  for (const kept of ['id', 'scope', 'createdAt', 'operatorOverride'] as const) delete made[kept];
  await updateRow(storage, lookup, existing.id, made);
  logger.info('Capability aggregator: a row of another account now follows its source', { capability: existing.id });
}

/** updateCapability for a row the scan found, telling the lookup that the scan wrote. */
async function updateRow(storage: Storage, lookup: CapabilityLookup | undefined, id: string, updates: Partial<CapabilityRecord>): Promise<void> {
  lookup?.wrote();
  await storage.updateCapability(id, updates);
}

/** The scan's own row of each ref (its id IS the ref) for one part of the scan, read in one query. */
export interface CapabilityLookup {
  get(ref: string): Promise<CapabilityRecord | null>;
  /** The scan wrote a row: from now on every ref is read on its own again, as it is in the store. */
  wrote(): void;
}

/**
 * The rows of `refs` in one read (getCapabilitiesBySourceRefs), answering each `get` with the row the
 * scan makes for that ref, or null. A person's own capability over the same source has an id of its own
 * and is not that row: the scan once took it, and its owner became the source's. A ref not in `refs`, and every ref
 * after the scan wrote a row (a create may adopt a row by its id and move its source ref), is read on
 * its own, so a lookup never answers from a row the scan has changed. A run in which nothing changed,
 * the usual one, costs one read per part instead of one per ref (codebase analysis 2026-11-03, C7).
 */
export async function capabilityLookup(storage: Storage, refs: string[]): Promise<CapabilityLookup> {
  const asked = new Set(refs);
  const known = new Map<string, CapabilityRecord>();
  for (const row of asked.size ? await storage.getCapabilitiesBySourceRefs([...asked]) : []) {
    if (row.id === row.source.ref) known.set(row.id, row);
  }
  let fresh = true;
  return {
    async get(ref) {
      if (fresh && asked.has(ref)) return known.get(ref) ?? null;
      return ownRowOf(storage, ref);
    },
    wrote() { fresh = false; },
  };
}

/** The scan's own row of one ref, read on its own. A row that holds the id under another source answers null (createOrAdopt sets it right). */
async function ownRowOf(storage: Storage, ref: string): Promise<CapabilityRecord | null> {
  const row = await storage.getCapability(ref);
  return row && row.source.ref === ref ? row : null;
}

/** The source ref of one extension action's capability row. */
const extensionRef = (extName: string, actionId: string): string => `ext:${extName}:${actionId}`;

/** What the aggregator reads of one extension: its name, its actions' shapes and who installed it. */
type AggregatedExtension = Awaited<ReturnType<Storage['listExtensions']>>[number];

/**
 * One active extension's actions as capability rows: a row is made for a new action, switched on
 * again when the extension came back, and refreshed when its version, shape or owner changed.
 * `seenRefs`, when given, collects the refs for the full scan's cleanup.
 *
 * Exported so that whatever makes an extension live can do this for that one extension BEFORE it
 * answers (a package install, an activation). The full scan walks every owner, agent, app tool list
 * and cortex on the node and runs on a five-minute clock; an app tool is bound to the row
 * `ext:<name>:<action>`, so until 2026-10-13 every tool of a freshly installed package answered 404
 * CAPABILITY_NOT_FOUND until that clock came round.
 */
export async function aggregateExtensionCapabilities(
  config: AimeatConfig, storage: Storage, ext: AggregatedExtension, seenRefs?: Set<string>, lookup?: CapabilityLookup,
): Promise<{ created: number; updated: number }> {
  let created = 0, updated = 0;
  if (ext.status !== 'active' || !ext.actions) return { created, updated };
  const now = new Date().toISOString();
  for (const action of ext.actions) {
    const ref = extensionRef(ext.name, action.id);
    seenRefs?.add(ref);
    const existing = lookup ? await lookup.get(ref) : await ownRowOf(storage, ref);
    const schemaHash = makeSchemaHash(action.inputSchema, action.outputSchema);

    if (!existing || ofAnotherAccount(existing, ownerGhiiOf(ext.installedBy, config.nodeId))) {
      const cap: CapabilityRecord = {
        id: ref, name: `${ext.name}: ${action.id}`,
        summary: (action as { description?: string }).description || ext.description || '',
        ownerGhii: ownerGhiiOf(ext.installedBy, config.nodeId),
        visibility: 'public', scope: 'local', status: 'active',
        rejectionReason: null, deprecationMessage: null, replacedBy: null,
        source: { type: 'extension', ref, version: ext.version },
        authRequired: 'registered', callable: true,
        inputSchema: action.inputSchema || null,
        outputSchema: action.outputSchema || null,
        exports: null,
        usage: `await AIMEAT.capabilities.invoke('${ref}', input)`,
        whenToUse: '', whenNotToUse: '',
        examples: [], dependencies: [], schemaHash,
        webhookUrl: null, cost: null, trustRequired: null,
        trust: makeDefaultTrust(), redactedFields: [],
        operatorOverride: null, stats: makeDefaultStats(),
        tags: [], createdAt: now, updatedAt: now,
      };
      if (existing) { await takeOver(storage, lookup, existing, cap); updated++; }
      else if (await createOrAdopt(storage, cap, lookup)) created++;
    } else if (existing.status === 'disabled') {
      // Re-enable: source is active again (extension was reinstalled)
      await updateRow(storage, lookup, existing.id, {
        status: 'active',
        source: { type: 'extension', ref, version: ext.version },
        inputSchema: action.inputSchema || null,
        outputSchema: action.outputSchema || null,
        schemaHash, updatedAt: now,
      });
      updated++;
    } else if (existing.source.version !== ext.version || existing.schemaHash !== schemaHash
      || existing.ownerGhii !== ownerGhiiOf(ext.installedBy, config.nodeId)) {
      // The owner is repaired too: rows written before 2026-09-03 carry the bare installer name,
      // which no route's `ownerGhii === resolveIdentity(...)` check ever matched.
      await updateRow(storage, lookup, existing.id, {
        source: { type: 'extension', ref, version: ext.version },
        ownerGhii: ownerGhiiOf(ext.installedBy, config.nodeId),
        inputSchema: action.inputSchema || null,
        outputSchema: action.outputSchema || null,
        schemaHash, updatedAt: now,
      });
      updated++;
    }
  }
  return { created, updated };
}

/**
 * The same, for an extension that just went live, by name. Never throws: the install or the
 * activation that calls it has already happened, and the five-minute scan makes the rows if this
 * could not.
 */
export async function aggregateExtensionNow(config: AimeatConfig, storage: Storage, name: string): Promise<void> {
  try {
    const ext = await storage.getExtension(name);
    if (ext) await aggregateExtensionCapabilities(config, storage, ext);
  } catch (err) {
    logger.error('Capability aggregator: the rows of an extension that just went live were not made; the next scan makes them', { extension: name, error: String(err) });
  }
}

/**
 * Remove the scan's rows of one app's tools, for an app that was just closed to everyone but its owner:
 * a row names the app and its tool to every caller, and the scan would first disable it and then delete
 * it, up to ten minutes later. A row the operator switched off stays, as in the scan's cleanup, and so
 * does a capability a person made over the same source. The scan makes the rows again when the app
 * opens for more people. Never throws: the setting is already stored, and the scan removes what stayed.
 */
export async function removeAppToolCapabilities(storage: Storage, ownerName: string, filename: string): Promise<void> {
  const prefix = `app-tool:${ownerName}/${filename}:`;
  try {
    for (const cap of await storage.listCapabilitiesBySourceType('app-tool')) {
      if (cap.id !== cap.source.ref || !cap.id.startsWith(prefix) || cap.operatorOverride?.disabled) continue;
      await storage.deleteCapability(cap.id);
    }
  } catch (err) {
    logger.error('Capability aggregator: the rows of a closed app\'s tools were not removed; the next scans remove them', { app: `${ownerName}/${filename}`, error: String(err) });
  }
}

/**
 * The name of the extension whose action a ref names, when that extension is on and has the action now;
 * null otherwise. The scan's cleanup asks it, because its own list of extensions was read earlier.
 */
async function liveExtensionOf(storage: Storage, ref: string): Promise<string | null> {
  const [kind, name, actionId] = ref.split(':');
  if (kind !== 'ext' || !name || !actionId) return null;
  const ext = await storage.getExtension(name);
  return ext?.status === 'active' && ext.actions?.some(a => a.id === actionId) ? ext.name : null;
}

/** The five source types the scan reads, in the order it reads them. */
const SCANNED_SOURCE_TYPES = ['extension', 'action', 'cortex', 'app-tool', 'offering'] as const;

export interface CapabilityAggregationResult {
  created: number;
  updated: number;
  disabled: number;
  /** Source types whose scan did not complete this run; their rows were left exactly as they were. */
  failedScans: string[];
}

export async function runCapabilityAggregation(config: AimeatConfig, storage: Storage): Promise<CapabilityAggregationResult> {
  let created = 0, updated = 0, disabled = 0;
  const seenRefs = new Set<string>();
  const now = new Date().toISOString();
  // A source type enters this set only when its scan ran to the end. The cleanup step (6) reads
  // "not seen" as "source gone", which is true only for a complete scan: a scan that stopped
  // part-way has not seen the rows after the failure, and would disable them on one run and
  // delete them on the next.
  const completed = new Set<string>();

  // 1. Scan active extensions. `lean`: schemas and metadata only — this scan never executes code,
  // and loading every action's full source cost +203 MB of native churn per cron run on production
  // (memory trace 2026-08-17).
  try {
    const extensions = await storage.listExtensions({ lean: true });
    const lookup = await capabilityLookup(storage, extensions.flatMap(ext =>
      (ext.status === 'active' && ext.actions ? ext.actions.map(a => extensionRef(ext.name, a.id)) : [])));
    for (const ext of extensions) {
      const made = await aggregateExtensionCapabilities(config, storage, ext, seenRefs, lookup);
      created += made.created;
      updated += made.updated;
    }
    completed.add('extension');
  } catch (err) { logger.error('Capability aggregator: extension scan failed; its rows stay as they were this run', { error: String(err) }); }

  // 2. Scan published actions (discovery only, callable: false)
  try {
    const actions = await storage.listActions();
    const actionRef = (a: (typeof actions)[number]) => `action:${a.providerGaii}:${a.id}`;
    const lookup = await capabilityLookup(storage, actions.map(actionRef));
    for (const action of actions) {
      const ref = actionRef(action);
      seenRefs.add(ref);
      const existing = await lookup.get(ref);

      if (!existing || ofAnotherAccount(existing, action.providerGaii)) {
        const schemaHash = makeSchemaHash(action.inputSchema, action.outputSchema);
        const cap: CapabilityRecord = {
          id: ref, name: action.displayName || action.id,
          summary: action.description || '',
          ownerGhii: action.providerGaii,
          visibility: 'public', scope: 'local', status: 'active',
          rejectionReason: null, deprecationMessage: null, replacedBy: null,
          source: { type: 'action', ref, version: action.updatedAt },
          authRequired: 'registered', callable: false,
          inputSchema: action.inputSchema || null,
          outputSchema: action.outputSchema || null,
          exports: null,
          usage: `POST /v1/work/request with { action_id: '${action.id}', provider_gaii: '${action.providerGaii}', input: {...} }`,
          whenToUse: '', whenNotToUse: '',
          examples: [], dependencies: [], schemaHash,
          webhookUrl: null,
          // `cost.toll_morsels` holds the action's PACING amount per use, not a price.
          cost: action.pricing ? { toll_morsels: action.pricing.tollMorsels || 0 } : null,
          trustRequired: null,
          trust: makeDefaultTrust(), redactedFields: [],
          operatorOverride: null, stats: makeDefaultStats(),
          tags: action.tags || [], createdAt: now, updatedAt: now,
        };
        if (existing) { await takeOver(storage, lookup, existing, cap); updated++; }
        else if (await createOrAdopt(storage, cap, lookup)) created++;
      } else if (existing.status === 'disabled') {
        // Re-enable: the action is published again. Without this branch an action row stayed
        // disabled after one missed scan until the next one deleted it.
        await updateRow(storage, lookup, existing.id, { status: 'active', source: { type: 'action', ref, version: action.updatedAt }, updatedAt: now });
        updated++;
      }
    }
    completed.add('action');
  } catch (err) { logger.error('Capability aggregator: action scan failed; its rows stay as they were this run', { error: String(err) }); }

  // 3. Scan active cortex modules (callable in browser). `lean`: no raw manifest YAML, no seed-data
  // entries — this scan reads lib exports/api_surface and prompt content only.
  try {
    const cortexList = await storage.listCortexExtensions({ status: 'active', lean: true });
    logger.info(`Capability aggregator: found ${cortexList.length} active cortex modules`);
    const lookup = await capabilityLookup(storage, cortexList.map(c => `cortex:${c.name}`));
    for (const cortex of cortexList) {
      const ref = `cortex:${cortex.name}`;
      seenRefs.add(ref);
      const existing = await lookup.get(ref);

      // Extract lib component exports and API surface from cortex manifest
      const components = cortex.components || [];
      const libComponents = components.filter((c): c is CortexLibComponent => c.type === 'lib');
      const promptComponents = components.filter((c): c is CortexPromptComponent => c.type === 'prompt');

      let apiSurface = '';
      let libExports: string[] = [];
      let libFilename = `${cortex.name}.js`;
      for (const lib of libComponents) {
        if (lib.exports) libExports = libExports.concat(lib.exports);
        const surface = (lib as { apiSurface?: string }).apiSurface || lib.api_surface;
        if (surface) apiSurface += surface + '\n';
        // An asset (a stylesheet, a worker, a .wasm) is not the script a caller loads.
        if (lib.filename && !lib.asset) libFilename = lib.filename;
      }

      // Extract prompt content for usage guidance
      let promptContent = '';
      for (const p of promptComponents) {
        if (p.content) promptContent += p.content + '\n';
      }

      const usageLines = [`await loadScript('${cortexLibPath(cortex.name, libFilename)}')`];
      if (apiSurface) usageLines.push('\nAPI:\n' + apiSurface.trim());

      // A cortex that is not public has a private row. Only that direction is the scan's: a row the owner
      // hid stays hidden while the cortex is public, and services/cortex/visibility.ts shows the row again
      // when the owner makes the cortex public again. A cortex this node ships is everyone's to read
      // whatever its word says (services/cortex/lifecycle.ts canSeeCortex), so its row is left alone.
      const hide = cortex.visibility !== 'public' && existing?.visibility !== 'private' && !isNodeSeedLock(cortex.installedBy)
        ? { visibility: 'private' as const } : {};
      if (!existing || ofAnotherAccount(existing, ownerGhiiOf(cortex.installedBy, config.nodeId))) {
        const cap: CapabilityRecord = {
          id: ref, name: cortex.name,
          summary: cortex.description || '',
          ownerGhii: ownerGhiiOf(cortex.installedBy, config.nodeId),
          visibility: cortex.visibility === 'public' ? 'public' : 'private',
          scope: 'local', status: 'active',
          rejectionReason: null, deprecationMessage: null, replacedBy: null,
          source: { type: 'cortex', ref, version: cortex.version },
          // A cortex is a library the app loads in the browser; nothing on the server runs it, so it is
          // findable here and never callable. Saying callable:true made `callable=true` lists lie.
          authRequired: 'registered', callable: false,
          inputSchema: null, outputSchema: null,
          exports: libExports.length > 0 ? libExports.map(name => ({
            name, description: '', inputSchema: {}, outputSchema: {}, example: null,
          })) : null,
          usage: usageLines.join('\n'),
          whenToUse: promptContent ? promptContent.slice(0, 500) : '',
          whenNotToUse: '',
          examples: [],
          dependencies: [{ type: 'sdk', id: 'aimeat-data', required: true, minVersion: null }],
          schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
          trust: makeDefaultTrust(), redactedFields: [],
          operatorOverride: null, stats: makeDefaultStats(),
          tags: cortex.tags || [], createdAt: now, updatedAt: now,
        };
        if (existing) { await takeOver(storage, lookup, existing, cap); updated++; }
        else if (await createOrAdopt(storage, cap, lookup)) created++;
      } else if (existing.status === 'disabled') {
        // Re-enable: cortex is active again (was reinstalled)
        await updateRow(storage, lookup, existing.id, {
          status: 'active', callable: false, ...hide,
          source: { type: 'cortex', ref, version: cortex.version },
          exports: libExports.length > 0 ? libExports.map(name => ({
            name, description: '', inputSchema: {}, outputSchema: {}, example: null,
          })) : existing.exports,
          usage: usageLines.join('\n'),
          updatedAt: now,
        });
        updated++;
      } else if (
        existing.source.version !== cortex.version
        || hide.visibility !== undefined
        || existing.usage !== usageLines.join('\n')
        || (existing.exports === null && libExports.length > 0)
        || existing.callable === true
        || existing.ownerGhii !== ownerGhiiOf(cortex.installedBy, config.nodeId)
      ) {
        // Refresh: the source version bumped, the derived usage (exports/api_surface/prompt)
        // changed, exports were missing, or the record still says callable from before cortexes
        // were marked browser-only — mirror the extension branch so a manifest enrichment actually
        // reaches GET /v1/capabilities.
        await updateRow(storage, lookup, existing.id, {
          callable: false, ...hide,
          ownerGhii: ownerGhiiOf(cortex.installedBy, config.nodeId),
          source: { type: 'cortex', ref, version: cortex.version },
          summary: cortex.description || existing.summary,
          exports: libExports.length > 0 ? libExports.map(name => ({
            name, description: '', inputSchema: {}, outputSchema: {}, example: null,
          })) : existing.exports,
          usage: usageLines.join('\n'),
          whenToUse: promptContent ? promptContent.slice(0, 500) : existing.whenToUse,
          updatedAt: now,
        });
        updated++;
      }
    }
    completed.add('cortex');
  } catch (err) { logger.error('Capability aggregator: cortex scan failed; its rows stay as they were this run', { error: String(err) }); }

  // 4. Scan every owner's app tool manifests (`apps.{appId}.tools`): each tool is a discovery entry.
  // The call itself goes through the contract door (EXCHANGE offering → aimeat_app_tool_invoke), so
  // the entry is not callable here; its usage names that door. Only a manifest anybody may read makes
  // one (publicManifestTools), and only for an app the operator did not hide.
  try {
    const owners = await storage.listOwners();
    // One unreadable owner does not stop the other owners' tools from being refreshed, but it
    // makes the scan incomplete: the cleanup cannot tell that owner's tools from removed ones.
    let everyOwnerRead = true;
    // Every owner's manifests first, then their rows in one read (capabilityLookup), then the writes.
    const manifests: Array<{ ownerName: string; ownerGhii: string; appId: string; tools: AppTool[]; version: string }> = [];
    for (const owner of owners) {
      const ownerGhii = `${owner.name}@${config.nodeId}`;
      let records: MemoryRecord[] = [];
      try {
        records = (await storage.listMemory(ownerGhii, { prefix: 'apps.' })).filter(r => /^apps\..+\.tools$/.test(r.key));
      } catch (err) {
        logger.warn('Capability aggregator: an owner\'s app manifests could not be read; their tools stay as they were', { owner: owner.name, error: String(err) });
        everyOwnerRead = false;
        records = [];
      }
      for (const rec of records) {
        // The one test of "may this manifest be served" (commerce/app-tool-catalog.ts): a private one, or
        // one shared with a group, makes no row, and the cleanup below removes the rows it had.
        const tools = publicManifestTools(rec, config);
        const doc = rec.value as { version?: number; updatedAt?: string } | null;
        if (tools) manifests.push({ ownerName: owner.name, ownerGhii, appId: rec.key.replace(/^apps\./, '').replace(/\.tools$/, ''), tools, version: String(doc?.version ?? doc?.updatedAt ?? '1') });
      }
    }
    // An app the operator hid and an app only its owner opens are on no public list, their tools included
    // (listPublicAppTools has the same rule).
    const closedApps = new Set((manifests.length ? await storage.findClosedApps(manifests.map(m => ({ ownerName: m.ownerName, filename: m.appId }))) : [])
      .map(a => `${a.ownerName}/${a.filename}`));
    const appToolRef = (ownerName: string, appId: string, tool: string) => `app-tool:${ownerName}/${appId}:${tool}`;
    const shown = manifests.filter(m => !closedApps.has(`${m.ownerName}/${m.appId}`));
    const lookup = await capabilityLookup(storage, shown.flatMap(m => m.tools.map(t => appToolRef(m.ownerName, m.appId, t.name))));
    for (const { ownerName, ownerGhii, appId, tools, version } of shown) {
      for (const tool of tools) {
        const ref = appToolRef(ownerName, appId, tool.name);
        seenRefs.add(ref);
        const existing = await lookup.get(ref);
        const schemaHash = makeSchemaHash(tool.inputSchema, tool.outputSchema);
        const morsels = toolPacing(tool);
        const fields = {
          name: `${appId}: ${tool.name}`,
          summary: tool.description || '',
          inputSchema: (tool.inputSchema as Record<string, unknown> | undefined) ?? null,
          outputSchema: (tool.outputSchema as Record<string, unknown> | undefined) ?? null,
          usage: `aimeat_app_tool_invoke { app_id: '${appId}', tool: '${tool.name}', input: {...} } under a contract for this app tool (aimeat_exchange_offerings → aimeat_exchange_accept), or the owner's own apps free of charge`,
          cost: morsels ? { toll_morsels: morsels } : null,
          schemaHash,
        };
        if (!existing || ofAnotherAccount(existing, ownerGhii)) {
          const cap: CapabilityRecord = {
            id: ref, ...fields,
            ownerGhii, visibility: 'public', scope: 'local', status: 'active',
            rejectionReason: null, deprecationMessage: null, replacedBy: null,
            source: { type: 'app-tool', ref, version },
            authRequired: 'registered', callable: false,
            exports: null, whenToUse: '', whenNotToUse: '', examples: [], dependencies: [],
            webhookUrl: null, trustRequired: null,
            trust: makeDefaultTrust(), redactedFields: [], operatorOverride: null, stats: makeDefaultStats(),
            tags: [], createdAt: now, updatedAt: now,
          };
          if (existing) { await takeOver(storage, lookup, existing, cap); updated++; }
          else if (await createOrAdopt(storage, cap, lookup)) created++;
        } else if (existing.status === 'disabled' || existing.schemaHash !== schemaHash || existing.summary !== fields.summary || existing.usage !== fields.usage || existing.source.version !== version) {
          await updateRow(storage, lookup, existing.id, { ...fields, status: 'active', source: { type: 'app-tool', ref, version }, updatedAt: now });
          updated++;
        }
      }
    }
    if (everyOwnerRead) completed.add('app-tool');
  } catch (err) { logger.error('Capability aggregator: app-tool scan failed; its rows stay as they were this run', { error: String(err) }); }

  // 5. Scan every agent's published offers (`agents.{agent}.offers`): a PUBLIC offer is a discovery
  // entry, priced or not. The work is commissioned through the offer's own door (a work request, or
  // an EXCHANGE contract when the offer is listed), so the entry is not callable here.
  try {
    const agents = await storage.listAgents();
    // Every agent's offers first, then their rows in one read (capabilityLookup), then the writes.
    const offerDocs: Array<{ agent: (typeof agents)[number]; parsed: { data: OffersDoc } }> = [];
    for (const agent of agents) {
      const rec = await storage.getMemory(agent.gaii, `agents.${agent.name}.offers`);
      if (!rec) continue;
      const parsed = OffersDocSchema.safeParse(rec.value);
      if (parsed.success) offerDocs.push({ agent, parsed });
    }
    const offeringRef = (agent: (typeof agents)[number], offerId: string) => `offering:${agent.owner}/${agent.name}:${offerId}`;
    const lookup = await capabilityLookup(storage, offerDocs.flatMap(({ agent, parsed }) =>
      (parsed.data.offers as Offer[]).filter(o => o.visibility === 'public').map(o => offeringRef(agent, o.id))));
    for (const { agent, parsed } of offerDocs) {
      for (const offer of parsed.data.offers as Offer[]) {
        if (offer.visibility !== 'public') continue;
        const ref = offeringRef(agent, offer.id);
        seenRefs.add(ref);
        const existing = await lookup.get(ref);
        const schemaHash = makeSchemaHash(offer.inputSchema, offer.outputSchema);
        // The offer's pacing amount; an old `price.morsels` adds to it (normalizeOfferPacing).
        const morsels = normalizeOfferPacing(offer).tollMorsels ?? 0;
        const version = String(parsed.data.version ?? parsed.data.updatedAt ?? '1');
        const fields = {
          name: offer.title || `${agent.name}: ${offer.id}`,
          summary: offer.ask || '',
          inputSchema: (offer.inputSchema as Record<string, unknown> | undefined) ?? null,
          outputSchema: (offer.outputSchema as Record<string, unknown> | undefined) ?? null,
          usage: offer.exchange === true
            ? `Listed on EXCHANGE: contract it (aimeat_exchange_offerings → aimeat_exchange_accept) and start the task with aimeat_exchange_work; the agent delivers later.`
            : `Ask the agent's owner for this work: aimeat_dm_send to ${agent.name}#${agent.owner}, or a work request naming offer '${offer.id}'.`,
          cost: morsels ? { toll_morsels: morsels } : null,
          schemaHash,
          tags: (offer.tags ?? []) as string[],
        };
        if (!existing || ofAnotherAccount(existing, agent.owner)) {
          const cap: CapabilityRecord = {
            id: ref, ...fields,
            ownerGhii: `${agent.owner}@${config.nodeId}`, visibility: 'public', scope: 'local', status: 'active',
            rejectionReason: null, deprecationMessage: null, replacedBy: null,
            source: { type: 'offering', ref, version },
            authRequired: 'registered', callable: false,
            exports: null, whenToUse: offer.example ? String(offer.example).slice(0, 500) : '', whenNotToUse: '', examples: [], dependencies: [],
            webhookUrl: null, trustRequired: null,
            trust: makeDefaultTrust(), redactedFields: [], operatorOverride: null, stats: makeDefaultStats(),
            createdAt: now, updatedAt: now,
          };
          if (existing) { await takeOver(storage, lookup, existing, cap); updated++; }
          else if (await createOrAdopt(storage, cap, lookup)) created++;
        } else if (existing.status === 'disabled' || existing.schemaHash !== schemaHash || existing.summary !== fields.summary || existing.usage !== fields.usage || existing.source.version !== version) {
          await updateRow(storage, lookup, existing.id, { ...fields, status: 'active', source: { type: 'offering', ref, version }, updatedAt: now });
          updated++;
        }
      }
    }
    completed.add('offering');
  } catch (err) { logger.error('Capability aggregator: offering scan failed; its rows stay as they were this run', { error: String(err) }); }

  // 6. Disable or delete capabilities whose sources are gone, for the source types whose scan
  // completed. A failed scan changes no row of its type.
  const failedScans = SCANNED_SOURCE_TYPES.filter(t => !completed.has(t));
  for (const sourceType of SCANNED_SOURCE_TYPES) {
    if (!completed.has(sourceType)) continue;
    try {
      const existing = await storage.listCapabilitiesBySourceType(sourceType);
      for (const cap of existing) {
        // A row the operator switched off (operatorOverride.disabled, also set by the extension-ref
        // boot step in services/capabilities/extension-ref.ts) is the operator's decision and is left
        // exactly as it is. The scan read it as "source gone", disabled it on one run and deleted it
        // with its note on the next (secaudit2026oct22).
        if (cap.operatorOverride?.disabled) continue;
        // A row written after the scan began may belong to a source installed after this scan listed
        // its type. The next scan reads both.
        if (cap.updatedAt > now) continue;
        if (!seenRefs.has(cap.source.ref)) {
          // An extension that went live after the list was read is not gone. Its activation writes no
          // row when the row is active and unchanged, so the row's time does not show it.
          if (sourceType === 'extension' && await liveExtensionOf(storage, cap.source.ref)) continue;
          if (cap.status === 'active') {
            await storage.updateCapability(cap.id, { status: 'disabled', updatedAt: now });
            disabled++;
          } else if (cap.status === 'disabled' && cap.source.type !== 'manual') {
            // Clean up stale disabled auto-generated capabilities
            await storage.deleteCapability(cap.id);
            disabled++;
          }
          // It may also go live between that read and this write, and then its activation can have read
          // the row before the write. An activation that comes later makes the row itself.
          const live = sourceType === 'extension' ? await liveExtensionOf(storage, cap.source.ref) : null;
          if (live) await aggregateExtensionNow(config, storage, live);
        }
      }
    } catch (err) { logger.error('Capability aggregator: cleanup scan failed', { error: String(err) }); }
  }

  if (created || updated || disabled || failedScans.length) {
    logger.info(`Capability aggregation: ${created} created, ${updated} updated, ${disabled} disabled`, { failedScans });
  }

  return { created, updated, disabled, failedScans };
}
