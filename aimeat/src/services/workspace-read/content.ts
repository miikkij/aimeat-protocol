/**
 * @file src/services/workspace-read/content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one loader of an organism workspace's content (TARGET-082, spec §13.2 group 2).
 *   It loads the records under the workspace, decides the read with decideWorkspaceRead (membership,
 *   the manifest, the ecosystem allowlist: services/place/access.ts) and passes what may be read
 *   through the classification reader. The surfaces keep their own answer shapes: the REST read
 *   builds its object map, readWorkspaceOp its index and its batch-open, from the same records.
 *
 *   Before this file, GET /v1/organisms/:id/workspace and readWorkspaceOp (node MCP, ctx.workspace)
 *   each loaded and decided on their own, and they had drifted: the MCP path admitted an agent the
 *   organism does not list (agentAccess 'listed') and did not give an organism manager the automatic
 *   read the REST path gives. One loader, one decision.
 *
 *   `accessorGaii` is the identity each surface has always decided with: the resolved identity on
 *   REST, the owner GHII on readWorkspaceOp. Keeping it is what keeps a grant that names the owner
 *   working for the owner's agent; the reader carries who is really asking, for classification.
 * @structure WorkspaceContentArgs · WorkspaceContent · loadWorkspaceContent()
 * @usage
 *   const got = await loadWorkspaceContent({ storage, config }, reader, { sub, ownerName, accessorGaii }, { organismId, ws });
 *   if (!got.ok) return refuse(got.status, got.code, got.message);
 * @version-history
 *   2026-12-29 — `spaces`: at most four windows run together, a namespace under another picked one is not read
 *     again, and one read has a limit of windows (50, then one window of the workspace) and of rows (50 000,
 *     `truncated`). It started one window for each namespace of the manifest at once (security review, M-1).
 *   2026-12-25 — A read in a private organism the caller has no relation to answers as in a missing one
 *     (place/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-25 — `spaces`: only the records of the named spaces are loaded, each in a window of its own, with the
 *     workspace's meta records. A page that shows two kinds read every value of the workspace, and past 5000 rows
 *     a space whose keys sort later was cut from the answer.
 *   2026-12-23 — The descriptor leaves out a readme held from an AI for its content risk marks (security
 *     review portion 41): an overview gave its first line.
 *   2026-12-17 — A read the decision allows is signalled to the usage watch as which place was read
 *     (kind 11; services/usage-watch/watch.ts).
 *   2026-12-16 — archived:'only' asks storage for archived rows alone and reads the active manifest
 *     and readme by their keys. One window of 5000 rows held active and archived rows together and
 *     the archived ones were kept after it, so past 5000 active rows the archive read and the
 *     overview's archived count lost archived records whose keys sort later. The active read and its
 *     window are unchanged.
 *   2026-12-13 — The organism-level read decides on the organism manifest's copy that counts
 *     (readOrganismMetaCopy), not on the first copy stored, and leaves out the named workspaces'
 *     rows, which each workspace's own read decides: a demoted admin's own copy opened the read and
 *     every workspace's rows with it (F-3d481db4d2).
 *   2026-11-11 — An agent the organism does not admit hears the organism's own refusal
 *     (agentBarredMessage), not "Not an active member of this organism": the admin's own agent was
 *     refused an extension action's workspace read that way, and the owner is a member.
 *   2026-11-08 — Every value it hands out (`items` and `hydrate`) passes the credential mask
 *     (shownMemoryValue), as presentMemories does: the share record's password and calendar key hashes
 *     read as has_password and has_ics_key (secaudit2026nov08 round 14,
 *     workspace-content:reserved-workspace-records-served-through-declared-namespace-unmasked).
 *   2026-11-04 — No per-key getMemory for a storage without getMemoryByKeys: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   v1.2.0 — 2026-11-04 — `truncated`: the workspace holds more rows than one read loads (5 000), which
 *     the read used to leave out with nothing to say so. `valuesOnDemand`: the rows without their
 *     values, decided and passed through the reader the same way, and `hydrate` reads the values a
 *     caller opens, so opening one record no longer loads every value of the workspace (codebase
 *     analysis 2026-11-03, item C7).
 *   v1.1.0 — 2026-09-29 — TARGET-082 review: `manRec` and the descriptor's manifest and readme pass
 *     reader.show. They came from the unfiltered load, so a structure overview handed an AI the
 *     readme's first line and the workspace name whatever their label.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. The REST workspace read and readWorkspaceOp load here.
 */
import type { Storage, MemoryRecord, OrganismRecord } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import type { AimeatConfig } from '../../config.js';
import { decideWorkspaceRead } from '../place/access.js';
import { agentBarred, agentBarredMessage } from '../place/agent-access.js';
import { workspaceMetaReader, type WorkspaceMetaReader } from '../place/meta-read.js';
import { memoryTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import { heldFromReaderMany, recordRiskItem, riskReaderOfContent } from '../content/risk-read.js';
import { shownMemoryValue } from '../secret/records.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { knownOrganism } from '../place/known-to.js';
import { watchSignal } from '../usage-watch/watch.js';

export interface WorkspaceContentArgs {
  organismId: string;
  /** Null or absent: the organism's legacy root (`organism.{id}.`), kept for un-scoped callers. */
  ws?: string | null;
  /** include: active and archived content. only: archived content plus the manifest and readme. */
  archived?: 'include' | 'only';
  /**
   * Load the rows without their values (a named workspace only): `items` are the same rows, decided
   * and passed through the reader the same way, with `value` undefined, and the caller reads the
   * values it needs with `hydrate`. The manifest and the readme come whole. For a read that opens a
   * few records of a large workspace.
   */
  valuesOnDemand?: boolean;
  /**
   * Load the records of these spaces alone (a named workspace only), each by its name or its namespace, with the
   * workspace's meta records, on which the read is decided as before. A name the manifest does not declare adds nothing.
   */
  spaces?: string[];
}

/** The most rows one read loads. Past it, `truncated` says so. */
export const WORKSPACE_READ_ROWS = 5000;
/**
 * The bounds of a read that names spaces. The manifest, which a member writes, says how many namespaces a
 * name stands for, so each window is not free: past SPACE_WINDOWS_MAX namespaces the workspace is read as
 * one window, as without names, and the windows of one read together stop at SPACE_ROWS_MAX rows.
 */
const SPACE_WINDOWS_MAX = 50;
const SPACE_ROWS_MAX = 10 * WORKSPACE_READ_ROWS;
/** How many windows of one read run at the same time. */
const WINDOWS_AT_ONCE = 4;

export interface WorkspaceCaller {
  /** The session principal (token `sub`): an organism agent is admitted by it. */
  sub: string | undefined;
  /** The bare account name. Memberships are keyed by it. */
  ownerName: string | undefined;
  /** The identity the manifest decision is made with (see the header). */
  accessorGaii: string;
}

export type WorkspaceContent =
  | { ok: false; status: number; code: string; message: string }
  | {
      ok: true;
      organism: OrganismRecord;
      /** `organism.{id}.w.{ws}.` or `organism.{id}.`, with the trailing dot. */
      root: string;
      manager: boolean;
      canRead: boolean;
      /** The manifest the read was decided on; null when there is none or it may not be read. */
      manRec: MemoryRecord | null;
      /** What this reader may see. Empty when the workspace may not be read. */
      items: MemoryRecord[];
      /** The meta-record picker for a named workspace; null on the legacy root. */
      meta: WorkspaceMetaReader | null;
      /**
       * What a member sees of a workspace they may not read: its manifest and readme (the name and
       * the one-line description an overview lists). Null when there are none.
       */
      descriptor: { manifest: MemoryRecord | null; readme: MemoryRecord | null };
      /**
       * The workspace holds more rows than one read loads (WORKSPACE_READ_ROWS, in key order), so
       * `items` is not all of it. The rows past the window used to be left out with nothing to say so.
       */
      truncated: boolean;
      /**
       * `items` rows with their values read from the store, in the order given; a row gone since the
       * load is left out. With `valuesOnDemand` this is how a value is read; otherwise it answers the
       * rows as they are.
       */
      hydrate: (rows: MemoryRecord[]) => Promise<MemoryRecord[]>;
    };

export async function loadWorkspaceContent(
  deps: { storage: Storage; config: AimeatConfig },
  reader: ContentReader,
  who: WorkspaceCaller,
  args: WorkspaceContentArgs,
): Promise<WorkspaceContent> {
  const { storage, config } = deps;
  const organism = await storage.getOrganism(args.organismId);
  if (!organism) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
  const ws = args.ws ?? null;
  const root = ws ? `organism.${organism.id}.w.${ws}.` : `organism.${organism.id}.`;

  // excludeVersionRows: a read collapses each instance to `.latest`/`.draft`/bare and never surfaces
  // `.version.N` history, so those rows are dropped in SQL rather than loaded to be skipped.
  const lazy = !!args.valuesOnDemand && !!ws;
  const list = (opts: ListOpts): Promise<{ items: MemoryRecord[]; total: number }> => lazy
    ? storage.listAllMemoryMeta(opts).then(r => ({ items: r.items.map(metaAsRecord), total: r.total }))
    : storage.listAllMemory(opts);
  /** The workspace's meta records and those of the named spaces, as one window. */
  async function spaceWindows(names: string[]): Promise<{ items: MemoryRecord[]; total: number }> {
    const own = await list({ prefix: `${root}meta.`, limit: WORKSPACE_READ_ROWS, excludeVersionRows: true });
    const picked = await workspaceMetaReader(storage, organism!.id, config.nodeId).pick(ws!, 'meta.manifest', own.items);
    const man = picked && lazy ? (await hydrateRows(storage, [picked]))[0] : picked;
    const types = ((man?.value as { objectTypes?: unknown } | undefined)?.objectTypes ?? []) as Array<{ name?: unknown; namespace?: unknown }>;
    const asked = new Set<unknown>(names);
    const wanted = new Set((Array.isArray(types) ? types : [])
      .filter(t => asked.has(t?.name) || asked.has(t?.namespace))
      .map(t => t.namespace).filter((n): n is string => typeof n === 'string' && !!n));
    if (wanted.size > SPACE_WINDOWS_MAX) {
      const all = await scan(root);
      const items = all.items.filter(r => underAny(r.key.slice(root.length), wanted));
      return { items, total: all.total > all.items.length ? items.length + 1 : items.length };
    }
    return readWindows(wanted, args.archived ? await scan(`${root}meta.`) : own);
  }
  /** The windows of `wanted` beside the meta one, WINDOWS_AT_ONCE at a time, no row read twice. */
  async function readWindows(wanted: ReadonlySet<string>, meta: Window): Promise<Window> {
    const rows: MemoryRecord[] = [...meta.items];
    // `last`: every row of the namespace up to and with this one is held; the window was `cut` after it.
    type Read = { ns: string; last?: MemoryRecord; cut: boolean };
    const done: Read[] = [{ ns: 'meta', last: meta.items.at(-1), cut: meta.total > meta.items.length }];
    const outerOf = (ns: string): Read | undefined =>
      done.filter(d => liesUnder(ns, d.ns)).sort((a, b) => b.ns.length - a.ns.length)[0];
    let left = [...wanted].sort((a, b) => a.length - b.length);
    let stopped = false;
    while (left.length && !(stopped = rows.length >= SPACE_ROWS_MAX)) {
      // A namespace under another one still to be read waits for it: that window may hold its rows.
      const now = left.filter(ns => !left.some(o => o !== ns && liesUnder(ns, o))).slice(0, WINDOWS_AT_ONCE);
      left = left.filter(ns => !now.includes(ns));
      const read = await Promise.all(now.map(async (ns): Promise<{ read: Read; items: MemoryRecord[] }> => {
        const outer = outerOf(ns);
        if (outer && !outer.cut) return { read: { ns, last: outer.last, cut: false }, items: [] };
        const prefix = `${root}${ns}.`;
        const held = outer ? rows.filter(r => r.key.startsWith(prefix)).length : 0;
        // As many rows of this space as one window holds are here already.
        if (held >= WORKSPACE_READ_ROWS) return { read: { ns, last: outer!.last, cut: true }, items: [] };
        const got = await scan(prefix, WORKSPACE_READ_ROWS - held, outer?.last);
        return { read: { ns, last: got.items.at(-1) ?? outer?.last, cut: got.total > held + got.items.length }, items: got.items };
      }));
      for (const r of read) { done.push(r.read); for (const row of r.items) rows.push(row); }
    }
    return { items: rows.sort(byKeyThenOwner), total: rows.length + (stopped || done.some(d => d.cut) ? 1 : 0) };
  }
  // Archived-only asks storage for the archived rows alone, so the window of WORKSPACE_READ_ROWS
  // holds archived rows only. It read active and archived rows in one window and kept the archived
  // ones after it, so past 5000 active rows an archived record whose key sorts later was left out of
  // the archive read and the overview's archived count (archivedRecordCount).
  const scan = (prefix: string, limit = WORKSPACE_READ_ROWS, after?: MemoryRecord): Promise<Window> => list({
    prefix, limit, excludeVersionRows: true, ...(args.archived ? { archived: args.archived } : {}),
    ...(after ? { after: { key: after.key, ownerGaii: after.ownerGaii } } : {}),
  });
  const window = ws && args.spaces ? await spaceWindows(args.spaces) : await scan(root);
  // Archived-only keeps the active manifest and readme so the workspace shell renders, read by their
  // own keys (an archived copy is in the window). EXACT keys, not a `meta.` prefix: an objectType
  // namespace can itself start with `meta.`.
  const shell = args.archived === 'only' ? await shellRows(list, root) : [];
  const rows = shell.length ? [...window.items, ...shell].sort(byKeyThenOwner) : window.items;
  // The legacy root holds every named workspace's rows too (`organism.{id}.w.{ws}.…`). Those are read
  // per workspace, each with its own decision, so the root's one decision admits none of them, as its
  // schema and publish paths already treat them (F-3d481db4d2).
  const loaded = ws ? rows : rows.filter(r => !r.key.startsWith(`${root}w.`));
  const truncated = window.total > window.items.length;
  // Every value handed out passes the credential mask (services/secret/records.ts), the half of
  // presentMemories the reader does not do: the share record shows has_password, never its hash.
  const hydrate = lazy ? async (rows: MemoryRecord[]) => (await hydrateRows(storage, rows)).map(masked) : async (rows: MemoryRecord[]) => rows;
  /** One picked meta record, whole. */
  const whole = async (r: MemoryRecord | null): Promise<MemoryRecord | null> => (r ? (await hydrate([r]))[0] ?? null : null);

  // The copy of the manifest that counts (services/workspace/meta.ts). On the legacy root it is the
  // organism manifest's copy that counts (readOrganismMetaCopy: the newest of a current creator or
  // admin), never the first the store returns: a demoted admin's own copy stays under their
  // identity, and taking it made them its creator here and opened the read (F-3d481db4d2).
  const meta = ws ? workspaceMetaReader(storage, organism.id, config.nodeId) : null;
  const manifest = meta ? await whole(await meta.pick(ws!, 'meta.manifest', loaded)) : await readOrganismMetaCopy(storage, organism.id, 'meta.manifest');
  const decision = await decideWorkspaceRead(storage, config, organism, who.sub, who.ownerName, who.accessorGaii, ws, { manRec: manifest });
  if (!decision.member) {
    // A private organism the caller has no relation to answers as a missing one (place/known-to.ts).
    if (!(await knownOrganism(storage, organism.id, { principal: who.sub, owner: who.ownerName }))) {
      return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Organism not found' };
    }
    // An agent the organism does not admit (agentAccess 'listed', not on its list) is refused here as
    // a non-member, and it hears why: its owner can be an active member, admin included, and "Not an
    // active member" sent that owner looking at the wrong setting (2026-11-11).
    const message = who.sub && agentBarred(organism, who.sub) ? agentBarredMessage(organism, who.sub) : 'Not an active member of this organism';
    return { ok: false, status: 403, code: 'ACCESS_DENIED', message };
  }

  const target = (r: MemoryRecord) => memoryTarget(r.ownerGaii, r.key);
  const items = decision.canRead ? (await reader.show(loaded, target)).map(masked) : [];
  const readme = meta ? await whole(await meta.pick(ws!, 'meta.readme', loaded)) : (loaded.find(r => r.key === `${root}meta.readme`) ?? null);
  // The read is DECIDED on the stored manifest, but what is HANDED OUT (the manifest, the readme a
  // member sees of a workspace they may not read, and the name an overview takes from them) passes
  // the reader like every other record (TARGET-082 review): a label that hides the manifest or the
  // readme from this reader hides it here too.
  const shownOne = async (r: MemoryRecord | null): Promise<MemoryRecord | null> => (r ? (await reader.show([r], target))[0] ?? null : null);
  // A readme held from an AI for its content risk marks is left out of what an overview takes from here;
  // the workspace read asks the same of the copy it gives, and says that it is held (risk-read.ts).
  const notHeld = async (r: MemoryRecord | null): Promise<MemoryRecord | null> =>
    (r && ws && (await heldFromReaderMany({ storage, config }, riskReaderOfContent(reader), [recordRiskItem(r)]))[0] ? null : r);
  const shownManifest = await shownOne(manifest);
  const manRec = !decision.canRead ? null : decision.manRec === manifest ? shownManifest : await shownOne(decision.manRec);
  // A shared place's content read: the usage watch counts the places one caller reads in a short time
  // (kind 11 of the brief: a member taking shared data out in bulk). Only which place, never its content.
  if (decision.canRead && ws) {
    // An agent by its own identity; a person by their full identity (an owner's token names the bare account).
    const actor = who.sub && (who.sub.includes('#') || who.sub.includes('@')) ? who.sub : who.accessorGaii;
    watchSignal({ name: 'shared_read', actor, target: `${organism.id}/${ws}`, entry: 'workspace', n: items.length });
  }
  return {
    ok: true, organism, root, manager: decision.manager, canRead: decision.canRead,
    manRec, items, meta,
    descriptor: { manifest: shownManifest, readme: await notHeld(await shownOne(readme)) },
    truncated, hydrate,
  };
}

type ListOpts = NonNullable<Parameters<Storage['listAllMemory']>[0]>;
/** One read of rows in key order; `total` past the rows given says that it was cut. */
type Window = { items: MemoryRecord[]; total: number };

/** Does everything under namespace `ns` lie under `outer` too? */
const liesUnder = (ns: string, outer: string): boolean => ns === outer || ns.startsWith(`${outer}.`);

/** Is `rel`, a key after the workspace root, a meta record or under one of `namespaces`? */
function underAny(rel: string, namespaces: ReadonlySet<string>): boolean {
  if (rel.startsWith('meta.')) return true;
  for (let at = rel.indexOf('.'); at >= 0; at = rel.indexOf('.', at + 1)) if (namespaces.has(rel.slice(0, at))) return true;
  return false;
}

/** The active manifest and readme rows of `root` (every owner's copy), exact keys only. */
async function shellRows(list: (opts: ListOpts) => Promise<{ items: MemoryRecord[] }>, root: string): Promise<MemoryRecord[]> {
  const out: MemoryRecord[] = [];
  for (const key of [`${root}meta.manifest`, `${root}meta.readme`]) {
    const { items } = await list({ prefix: key, limit: 100, excludeVersionRows: true });
    out.push(...items.filter(r => r.key === key));
  }
  return out;
}

/** The order the storage reads answer in: key, then owner, as BINARY (COLLATE "C" on PostgreSQL). */
function byKeyThenOwner(a: MemoryRecord, b: MemoryRecord): number {
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return a.ownerGaii < b.ownerGaii ? -1 : a.ownerGaii > b.ownerGaii ? 1 : 0;
}

/** The row with its value as a generic door may show it; the same object when the mask changes nothing. */
function masked(r: MemoryRecord): MemoryRecord {
  const value = shownMemoryValue(r.key, r.value);
  return value === r.value ? r : { ...r, value };
}

/** A META row as a record without its value: the fields the decision and the reader use. */
function metaAsRecord(m: MemoryMetaRow): MemoryRecord {
  return {
    key: m.key, ownerGaii: m.ownerGaii, value: undefined, visibility: m.visibility, tags: m.tags,
    ttlHours: m.ttlHours ?? null, version: m.version, createdAt: m.createdAt, updatedAt: m.updatedAt,
    flagCount: m.flagCount, archived: m.archived,
    ...(m.groupId ? { groupId: m.groupId } : {}), ...(m.workspaceRef ? { workspaceRef: m.workspaceRef } : {}),
    ...(m.allowedOrigins?.length ? { allowedOrigins: m.allowedOrigins } : {}),
    ...(m.aiProvenanceId ? { aiProvenanceId: m.aiProvenanceId } : {}),
  };
}

/**
 * The rows with their values, one read per owner (getMemoryByKeys), in the order given. A row the
 * reader marked with a classification warning keeps the mark. A row gone since the load is left out.
 */
async function hydrateRows(storage: Storage, rows: MemoryRecord[]): Promise<MemoryRecord[]> {
  const keysByOwner = new Map<string, Set<string>>();
  for (const r of rows) {
    const keys = keysByOwner.get(r.ownerGaii) ?? new Set<string>();
    keys.add(r.key);
    keysByOwner.set(r.ownerGaii, keys);
  }
  const full = new Map<string, MemoryRecord>();
  for (const [owner, keys] of keysByOwner) {
    const got = await storage.getMemoryByKeys(owner, [...keys]);
    for (const r of got) full.set(`${r.ownerGaii}\u0000${r.key}`, r);
  }
  return rows.flatMap(r => {
    const f = full.get(`${r.ownerGaii}\u0000${r.key}`);
    if (!f) return [];
    const warned = (r as { classificationWarning?: unknown }).classificationWarning;
    return [warned ? { ...f, classificationWarning: warned } as MemoryRecord : f];
  });
}
