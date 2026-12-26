/**
 * @file src/services/classification/row-address-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-per-node start step that carries the labels of workspace rows, and the
 *   exceptions made for rows, from the key they were stored under until 2026-12-22
 *   (`<ws>/<display name of the space>/<rowId>`) to the row's label address (row-address.ts:
 *   `<ws>/<namespace>/<rowId>`).
 *
 *   WHICH ROW A STORED KEY MEANS, from the workspace manifest and the stored rows only:
 *   1. The spaces whose display name and a row id together spell the key. Until now a read of those
 *      rows found this label, so each of them keeps it: two rows when both spelled the same key.
 *      Where several fit, the ones whose row exists; where none has a row, all of them, so a row that
 *      is restored later comes back with its label.
 *   2. None, and the key names a space by its namespace: the key is the row's address already. Such a
 *      label was accepted and never read; now it applies.
 *   3. None, because the space has another name now: the one space of the workspace that holds a row
 *      of that id which existed when the label was set.
 *   A key that fits several rows in step 3 stays as it is, and one incident on the Security page names
 *   how many there are. A key with no row left at all stays and protects nothing, as before.
 *
 *   TWO PASSES, for a deploy without a gap, where the previous version still reads the old keys while
 *   this one starts. moveRowLabelsOnce writes each label to its address and keeps the old key;
 *   SETTLE_AFTER_MS later (or at the first start after that) settleRowLabelsOnce takes over a change
 *   the previous version made meanwhile and removes the old keys. An old key that is another row's
 *   address in the new form is removed in the first pass, because there it would label the wrong row.
 *
 *   A PASS THAT STOPS HALFWAY runs again from the same input. A key can be one row's old key and
 *   another row's address, so once such an address is written, the stored labels no longer say what the
 *   old key meant. The labels under those keys are therefore kept in a record of the node before the
 *   first write (BEFORE_PREFIX), a second run reads them from there, and the second pass deletes the
 *   record. The process that started tries an unfinished first pass again every RETRY_MS, and the
 *   second pass never starts before the first has finished.
 * @structure ROW_ADDRESS_STEP_KEY · ROW_ADDRESS_SETTLE_KEY · BEFORE_PREFIX · SETTLE_AFTER_MS ·
 *   ROW_ADDRESS_INCIDENT_TYPE · moveRowLabelsOnce() · moveRowLabelsBeforeServing() · settleRowLabelsOnce()
 * @usage await moveRowLabelsBeforeServing(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-26 — The first pass does not finish when its incident could not be written (security review portion 59).
 *   v1.1.0 — 2026-12-23 — moveRowLabelsBeforeServing: a start waits for the process that runs the
 *     first pass, and an unfinished pass is an incident on the Security page (security review
 *     portion 51, F-fe85d26e6d).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { Storage, ContentLabelRow } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { recordRequiredIncident, recordSecurityIncident } from '../security-incident.js';
import { readWorkspaceMetaRecord } from '../place/meta-read.js';
import { isRowBackedSpace } from '../place/meta-read.js';
import type { ClassificationPolicy } from './defaults.js';
import { moveRowExceptions } from './exceptions.js';
import { isSetLabel, strictestRow } from './label-rows.js';
import { policyFor } from './policy.js';
import { parseRowKey, rowTarget } from './internal/row-address.js';

/** The records under `system@<nodeId>` that say each pass has run. */
export const ROW_ADDRESS_STEP_KEY = 'migrations.rowlabels2026dec22.moved';
export const ROW_ADDRESS_SETTLE_KEY = 'migrations.rowlabels2026dec22.settled';
/** Per organism, the labels under the keys that are both an old key and an address, as they were before the first write. */
export const BEFORE_PREFIX = `${ROW_ADDRESS_STEP_KEY}.before.`;
/** How long the old keys stay for a previous version that still serves on the same database. */
export const SETTLE_AFTER_MS = 20 * 60_000;
/** How often a process tries a first pass again that failed here, or that another process has not finished. */
const RETRY_MS = 60_000;
/** How often one address is written again when somebody changed its label at the same moment. */
const WRITE_ATTEMPTS = 5;
export const ROW_ADDRESS_INCIDENT_TYPE = 'row_label_address';
/** The node opened before the first pass had finished. */
const ROW_MOVE_INCIDENT_TYPE = 'row_label_move_unfinished';
/** How long a start waits for the process that runs the first pass, and how often it looks. */
const START_WAIT_MS = 30_000;
const START_POLL_MS = 500;

const ORG_PAGE = 100;
const LABEL_PAGE = 500;

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'classificationMode'> };
interface Space { name: string; namespace: string }
/** What a stored key means: the addresses its label belongs at, or null when several rows fit and none is certain. */
type Meaning = { keys: string[]; /** The key is an address of a space the workspace has. */ declared: boolean } | null;

/** One organism's reader of stored row keys; a workspace's manifest is read once. */
function keyReader(deps: Deps, orgId: string): (key: string, at: string) => Promise<Meaning> {
  const manifests = new Map<string, Promise<Space[]>>();
  const spacesOf = (ws: string): Promise<Space[]> => {
    let known = manifests.get(ws);
    if (!known) {
      known = readWorkspaceMetaRecord(deps.storage, orgId, ws, 'meta.manifest', deps.config.nodeId, { archived: 'include' }).then(rec => {
        const types = (rec?.value as { objectTypes?: unknown } | null | undefined)?.objectTypes;
        return (Array.isArray(types) ? types as Array<{ name?: unknown; namespace?: unknown; backing?: unknown } | null> : []).flatMap(t => {
          const name = t?.name ?? t?.namespace;
          const namespace = t?.namespace ?? t?.name;
          return t && isRowBackedSpace(t) && typeof name === 'string' && typeof namespace === 'string' ? [{ name, namespace }] : [];
        });
      });
      manifests.set(ws, known);
    }
    return known;
  };

  return async (key, at) => {
    const slash = key.indexOf('/');
    const ws = key.slice(0, slash);
    const rest = key.slice(slash + 1);
    const spaces = slash > 0 ? await spacesOf(ws) : [];
    const address = (namespace: string, rowId: string) => rowTarget(orgId, ws, namespace, rowId).key;
    const now = parseRowKey(key);
    const declared = !!now && spaces.some(s => s.namespace === now.namespace);

    // 1. The spaces that this key was read for until now, by their display name.
    const named = spaces.filter(s => rest.length > s.name.length + 1 && rest.startsWith(`${s.name}/`))
      .map(s => ({ namespace: s.namespace, rowId: rest.slice(s.name.length + 1) }));
    if (named.length) {
      const held = named.length < 2 ? named
        : (await Promise.all(named.map(async n => (await deps.storage.getWorkspaceRow(orgId, ws, n.namespace, n.rowId)) ? [n] : []))).flat();
      return { keys: [...new Set((held.length ? held : named).map(n => address(n.namespace, n.rowId)))], declared };
    }
    // 2. Set with the namespace: the address already.
    if (declared) return { keys: [key], declared };
    // 3. The space has another name now: the row itself says where it is.
    const found = new Set<string>();
    for (let i = rest.indexOf('/'); i > 0; i = rest.indexOf('/', i + 1)) {
      const rowId = rest.slice(i + 1);
      if (!rowId) break;
      for (const namespace of new Set(spaces.map(s => s.namespace))) {
        const row = await deps.storage.getWorkspaceRow(orgId, ws, namespace, rowId);
        if (row && row.createdAt <= at) found.add(address(namespace, rowId));
      }
    }
    if (found.size > 1) return null;
    return { keys: found.size ? [...found] : [key], declared };
  };
}

/** Every row label of one organism; read whole before the first write, because the writes add keys. */
async function rowLabels(storage: Storage, scope: string): Promise<ContentLabelRow[]> {
  const out: ContentLabelRow[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await storage.listContentLabels({ scope, kind: 'row', limit: LABEL_PAGE, ...(after !== undefined ? { after } : {}) });
    out.push(...page);
    if (page.length < LABEL_PAGE) return out;
    after = page[page.length - 1]!.key;
  }
}

/** The one label for an address from the labels that belong there: the strictest somebody set, as a document's copies fold. */
function foldedLabel(policy: ClassificationPolicy, key: string, sources: ContentLabelRow[], id: string): ContentLabelRow {
  const set = sources.filter(isSetLabel);
  const best = strictestRow(policy, set.length ? set : sources)!;
  return {
    ...best, id, key, suggestion: best.suggestion ?? sources.find(s => s.suggestion)?.suggestion ?? null, history: [...best.history],
    // The newest of them, so the second pass takes the old key for changed only when it was.
    updatedAt: sources.reduce((max, s) => (s.updatedAt > max ? s.updatedAt : max), best.updatedAt),
  };
}

/** When the label of a row was last set. A suggestion, or its refusal, changes `updatedAt` and not this. */
function setAt(row: ContentLabelRow): string {
  const set = row.history.filter(h => h.action === 'set' || h.action === 'accept').at(-1);
  return set?.at ?? (isSetLabel(row) ? row.history[0]?.at ?? row.updatedAt : '');
}

/** The labels an earlier, unfinished run found under keys it then wrote to; a null says nothing was stored there. */
type Before = Array<{ key: string; row: ContentLabelRow | null }>;

async function readBefore(deps: Deps, orgId: string): Promise<Before | null> {
  const value = (await deps.storage.getMemory(`system@${deps.config.nodeId}`, `${BEFORE_PREFIX}${orgId}`))?.value as { labels?: Before } | undefined;
  return value?.labels ?? null;
}

async function keepBefore(deps: Deps, orgId: string, labels: Before): Promise<void> {
  const at = new Date().toISOString();
  await deps.storage.createMemoryIfAbsent({
    key: `${BEFORE_PREFIX}${orgId}`, ownerGaii: `system@${deps.config.nodeId}`, value: { labels }, visibility: 'private', tags: ['migration'],
    ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
}

async function eachOrganism(storage: Storage, run: (orgId: string) => Promise<void>): Promise<void> {
  for (let page = 1; ; page++) {
    const orgs = await storage.listOrganisms({ page, perPage: ORG_PAGE, archived: 'include' });
    for (const o of orgs) await run(o.id);
    if (orgs.length < ORG_PAGE) return;
  }
}

/**
 * The first pass on one organism. `since` is when this node first tried the step: a label set at a
 * declared address after that was set by this version, so the key is the address and no old key.
 * Answers how many addresses got a label and how many keys no row could be told for.
 */
async function moveOrganism(deps: Deps, orgId: string, since: string): Promise<{ moved: number; unclear: number }> {
  const { storage } = deps;
  const stored = await rowLabels(storage, `organism:${orgId}`);
  if (!stored.length) return { moved: 0, unclear: 0 };
  const before = await readBefore(deps, orgId);
  const kept = new Set(before?.map(b => b.key));
  const rows = [...stored.filter(r => !kept.has(r.key) || setAt(r) > since), ...(before ?? []).flatMap(b => (b.row ? [b.row] : []))];
  const read = keyReader(deps, orgId);
  const policy = await policyFor(storage, deps.config, `organism:${orgId}`);
  const byKey = new Map(stored.map(r => [r.key, r]));
  const plan = new Map<string, ContentLabelRow[]>();
  const misplaced: ContentLabelRow[] = [];
  let unclear = 0;
  let moved = 0;
  for (const row of rows) {
    const means = await read(row.key, row.updatedAt);
    if (!means) { unclear++; continue; }
    if (means.declared && setAt(row) > since) means.keys = [row.key];
    for (const key of means.keys) plan.set(key, [...(plan.get(key) ?? []), row]);
    if (means.declared && !means.keys.includes(row.key)) misplaced.push(row);
  }
  if (!before) {
    const both: Before = [];
    for (const key of plan.keys()) {
      const asOldKey = await read(key, since);
      if (asOldKey?.keys.length !== 1 || asOldKey.keys[0] !== key) both.push({ key, row: byKey.get(key) ?? null });
    }
    if (both.length) await keepBefore(deps, orgId, both);
  }
  for (const [key, sources] of plan) {
    if (sources.length === 1 && sources[0]!.key === key && sources[0] === byKey.get(key)) continue;
    await writeFolded(deps, policy, key, sources, byKey.get(key) ?? null);
    moved++;
  }
  for (const row of misplaced) if (!plan.has(row.key)) await storage.deleteContentLabel(row);
  return { moved, unclear };
}

/** Store the folded label at its address. A label somebody set there meanwhile joins the fold, so it is never lost. */
async function writeFolded(deps: Deps, policy: ClassificationPolicy, key: string, sources: ContentLabelRow[], there: ContentLabelRow | null): Promise<void> {
  let from = sources;
  let on = there;
  for (let i = 0; i < WRITE_ATTEMPTS; i++) {
    const label = foldedLabel(policy, key, from, on?.id ?? randomUUID());
    if (await deps.storage.putContentLabel(label, { unchangedSince: on })) return;
    on = await deps.storage.getContentLabel({ kind: 'row', scope: label.scope, key }) ?? null;
    from = on ? [...sources.filter(s => s.key !== key), on] : sources;
  }
  throw new Error(`The label of ${key} changed every time it was moved to its address.`);
}

/**
 * What the address holds after the previous version changed the old key since `since`: the old key's
 * label when it was SET later than the address's own, else only a suggestion that came later. Null
 * when there is nothing to take over.
 */
function takenOver(old: ContentLabelRow, there: ContentLabelRow | null, since: string): ContentLabelRow | null {
  if (!there) return { ...old, id: randomUUID() };
  const thereAt = setAt(there);
  if (setAt(old) > since && setAt(old) > thereAt) return { ...old, id: there.id, key: there.key };
  const s = old.suggestion;
  if (!s || s.at <= since || s.at <= thereAt || (there.suggestion && there.suggestion.at >= s.at)) return null;
  return { ...there, suggestion: s, updatedAt: s.at > there.updatedAt ? s.at : there.updatedAt };
}

/** Write what takenOver answers to one address; false when somebody else changed it at every try. */
async function takeOver(storage: Storage, old: ContentLabelRow, key: string, since: string): Promise<boolean> {
  for (let i = 0; i < WRITE_ATTEMPTS; i++) {
    const there = await storage.getContentLabel({ kind: 'row', scope: old.scope, key }) ?? null;
    const label = takenOver(old, there, since);
    if (!label || await storage.putContentLabel({ ...label, key }, { unchangedSince: there })) return true;
  }
  return false;
}

/** The second pass on one organism: a change made under an old key since the first pass, then the old key goes. */
async function settleOrganism(deps: Deps, orgId: string, since: string): Promise<number> {
  const { storage } = deps;
  const rows = await rowLabels(storage, `organism:${orgId}`);
  const read = keyReader(deps, orgId);
  let removed = 0;
  for (const row of rows) {
    const means = await read(row.key, row.updatedAt);
    // An address of a declared space is the new form, whoever wrote it.
    if (!means || means.declared || means.keys.includes(row.key)) continue;
    let carried = true;
    for (const key of means.keys) {
      carried = await takeOver(storage, row, key, since) && carried;
    }
    // Somebody changed the address at every try: the old key stays, protects nothing and is listed.
    if (!carried) continue;
    await storage.deleteContentLabel(row);
    removed++;
  }
  return removed;
}

type FirstPassResult = { ran: boolean; moved?: number; unclear?: number };

/** The first pass, once per node; arms the second, or another try when the first did not finish. */
export async function moveRowLabelsOnce(storage: Storage, config: Deps['config']): Promise<FirstPassResult> {
  const deps: Deps = { storage, config };
  try {
    const result = await runFirstPass(deps);
    await armSettle(deps);
    return result;
  } catch (err) {
    armRetry(deps);
    throw err;
  }
}

/** Any row label on the node? Without one there is nothing a start must wait for. */
async function hasRowLabels(storage: Storage): Promise<boolean> {
  for (let page = 1; ; page++) {
    const orgs = await storage.listOrganisms({ page, perPage: ORG_PAGE, archived: 'include' });
    for (const o of orgs) {
      if ((await storage.listContentLabels({ scope: `organism:${o.id}`, kind: 'row', limit: 1 })).length) return true;
    }
    if (orgs.length < ORG_PAGE) return false;
  }
}

/**
 * The first pass as a start runs it, before the node serves: a read looks only at the address, so a
 * labelled row served earlier reads with the label of its space. When another process holds the pass
 * this one waits for it, at most `waitMs`. When the pass fails or is not finished by then, the node
 * opens, because it always starts, and one incident on the Security page tells the operator (security
 * review portion 51, F-fe85d26e6d). A node with no row labels never waits and records nothing.
 */
export async function moveRowLabelsBeforeServing(
  storage: Storage, config: Deps['config'], waitMs: number = START_WAIT_MS,
): Promise<void> {
  const deps: Deps = { storage, config };
  let why: string;
  try {
    if ((await moveRowLabelsOnce(storage, config)).ran || await firstPass(deps) || !await hasRowLabels(storage)) return;
    for (const until = Date.now() + waitMs; Date.now() < until;) {
      await new Promise<void>(resolve => { setTimeout(resolve, START_POLL_MS); });
      if (await firstPass(deps)) return;
    }
    why = `another process had not finished it in ${Math.round(waitMs / 1000)} seconds`;
  } catch (err) {
    logger.error('Failed to move the row labels to the address of their row; trying again every minute', { error: String(err) });
    why = 'it failed; the log says why';
  }
  try {
    if (!await hasRowLabels(storage)) return;
    await recordSecurityIncident(storage, config, {
      type: ROW_MOVE_INCIDENT_TYPE, code: 'ROW_LABELS_NOT_MOVED', actorGhii: `system@${config.nodeId}`, source: 'boot',
      detail: `The node started before the classifications of workspace rows were at their new address: ${why}. Until they are, a classified row is read with the classification of its row space. The node tries again every minute. When the log no longer says that the move failed, check a classified row and resolve this entry.`,
      params: {},
    });
  } catch (err) {
    logger.error('The unfinished move of the row labels could not be put on the Security page', { error: String(err) });
  }
}

async function runFirstPass(deps: Deps): Promise<FirstPassResult> {
  const { storage, config } = deps;
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ROW_ADDRESS_STEP_KEY);
  if (!claim) return { ran: false };
  try {
    let moved = 0;
    let unclear = 0;
    await eachOrganism(storage, async orgId => {
      const r = await moveOrganism(deps, orgId, claim.ruleSince);
      moved += r.moved;
      unclear += r.unclear;
    });
    const readers = new Map<string, ReturnType<typeof keyReader>>();
    const exceptions = await moveRowExceptions(deps, async (orgId, key, at) => {
      if (at > claim.ruleSince) return key;   // made by this version, at the row's address
      const read = readers.get(orgId) ?? keyReader(deps, orgId);
      readers.set(orgId, read);
      const means = await read(key, at);
      // An exception lets one item through, so it never spreads to a second row, and it never stays
      // at a key that is now the address of a row it was not made for.
      if (!means || means.keys.includes(key) || (means.keys.length > 1 && !means.declared)) return key;
      return means.keys[0]!;
    });
    if (unclear) {
      await recordRequiredIncident(storage, config, {
        type: ROW_ADDRESS_INCIDENT_TYPE, code: 'ROW_LABEL_UNPLACED', actorGhii: `system@${config.nodeId}`, source: 'boot',
        detail: `${unclear} classifications of workspace rows were set before their row space got another name, and more than one row fits each of them, so they apply to no row. They are kept as they were. The organism's creator or an admin sees them in the classification list (GET /v1/classification/labels?level=organism&kind=row) and classifies the right rows again.`,
        params: { count: String(unclear) },
      });
    }
    await claim.finish({ at: new Date().toISOString(), since: claim.ruleSince, moved, exceptions, unclear });
    if (moved || exceptions || unclear) logger.info('classification: row labels moved to the address of their row', { moved, exceptions, unclear });
    return { ran: true, moved, unclear };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** Try the first pass again from this process: the labels protect nothing until it has finished. */
function armRetry(deps: Deps): void {
  setTimeout(() => void moveRowLabelsOnce(deps.storage, deps.config)
    .catch(err => logger.error('Failed to move the row labels to the address of their row; trying again', { error: String(err) })), RETRY_MS).unref();
}

/** Run the second pass now when its time has come, or when it does. A process that ends first leaves it to the next start. */
async function armSettle(deps: Deps): Promise<void> {
  const owner = `system@${deps.config.nodeId}`;
  if (await deps.storage.getMemory(owner, ROW_ADDRESS_SETTLE_KEY)) return;
  const moved = await firstPass(deps);
  if (!moved) return armRetry(deps);
  const wait = SETTLE_AFTER_MS - (Date.now() - Date.parse(moved.at));
  const settle = async (): Promise<void> => {
    try {
      await settleRowLabelsOnce(deps.storage, deps.config);
    } catch (err) {
      logger.error('Failed to remove the former keys of the row labels; the next start tries again', { error: String(err) });
    }
  };
  if (wait <= 0) return settle();
  setTimeout(() => void settle(), wait).unref();
}

/** The record of a FINISHED first pass; null when it has not run, still runs or stopped halfway. */
async function firstPass(deps: Deps): Promise<{ at: string; since: string } | null> {
  const rec = await deps.storage.getMemory(`system@${deps.config.nodeId}`, ROW_ADDRESS_STEP_KEY);
  const v = rec?.value as { at?: unknown; since?: unknown } | undefined;
  return typeof v?.at === 'string' && typeof v.since === 'string' ? { at: v.at, since: v.since } : null;
}

/** The second pass, once per node, after the first has finished. */
export async function settleRowLabelsOnce(storage: Storage, config: Deps['config']): Promise<{ ran: boolean; removed?: number }> {
  const owner = `system@${config.nodeId}`;
  const moved = await firstPass({ storage, config });
  if (!moved) return { ran: false };
  const claim = await claimOnceOnlyStep(storage, owner, ROW_ADDRESS_SETTLE_KEY);
  if (!claim) return { ran: false };
  try {
    let removed = 0;
    await eachOrganism(storage, async orgId => { removed += await settleOrganism({ storage, config }, orgId, moved.since); });
    for (const rec of await storage.listMemory(owner, { prefix: BEFORE_PREFIX })) await storage.deleteMemory(owner, rec.key, owner);
    await claim.finish({ at: new Date().toISOString(), removed });
    return { ran: true, removed };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
