/**
 * @file src/services/compliance/regulated-ai.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which content belongs to a regulated data domain, and what an AI model outside this
 *   server gets of it (plan doc-mwnnp9xz9814, feature audit item 1.3). The content reader
 *   (classification/reader.ts) asks this in show(), useForAi() and leave(), beside the label.
 *
 *   WHERE THE DOMAIN COMES FROM. A register of processing names its domains and the containers its
 *   data sits in (an organism, a workspace, an app), as the classification floor reads them
 *   (domain-floor.ts containersInForce: what each register does to each container it names).
 *   Content is in a domain when it, or a container it sits in (classification/containers.ts
 *   containersOf), is named by a register with that domain. The same reach as the floor: an app's
 *   data is its own namespace (`eco:<app>#<owner>@<node>`), not what a hosted app writes into its
 *   owner's namespace, which no rule tells apart from the owner's own.
 *
 *   THE MODE. The operator's mode of each of the content's domains (config regulatedAiModes, a
 *   domain not named is notify), tightened by the register's own `aiMode`: the strictest holds, so
 *   a register cannot open what the operator closed. data/compliance-domains.ts says what each mode does.
 *
 *   INDEPENDENT OF THE CLASSIFICATION SWITCH. The mode is the operator's and the register keeper's
 *   choice about the law, so it holds with classification off too.
 *
 *   COST. Nothing is stored for it: the index is built in this process from the stored registers
 *   (compliance-record/docs.ts listDocs, one read, and one read of the memberships of each register's keeper),
 *   kept, and built again when a register changes (the 'compliance' change event) and after
 *   INDEX_TTL_MS, which also covers a change of who manages an organism. One build runs at a time. With
 *   no register naming a domain the index is empty, and a reader asks nothing more.
 *
 *   WHEN IT CANNOT BE BUILT the last index holds. When none was built yet, a node whose operator set a
 *   mode stricter than notify keeps content from an outside model and says to try again; on any other
 *   node content goes as it does with no register.
 *
 *   HOW THE READER GETS IT. registerRegulatedSource() hands regulatedOf() to the reader's gate at start
 *   (classification/regulated-gate.ts setRegulatedSource), so the classification family imports
 *   nothing of compliance (check:family-index).
 *
 *   THE MARKS (written by the gate). What happened is written to the classification audit: action `regulated`
 *   for content that went to an outside model under notify or protect (with what protect replaced, by
 *   kind and count) and for a use of an exception that opened protect or local; `refused` for what
 *   was held back; `exception` for an attempt on block content while an exception was in force,
 *   which marks the attempt as exceptional and opens nothing. The compliance report lists them.
 *
 *   THE DATA MAP. appDomainModes() answers an app's data map read (compliance/data-map-access.ts) with
 *   the mode of each domain its rows name, and says whether a register puts it in force yet.
 * @structure RegulatedFact · regulatedOf() · modeOfDomains() · appDomainModes() · registerRegulatedSource() · resetRegulatedIndex()
 * @usage
 *   const facts = await regulatedOf(deps, targets);     // null for content outside every domain
 *   if (facts[i]?.mode === 'block') { … }
 * @version-history
 *   v1.2.0 — 2026-12-24 — Security review portion 52: a container a person with the right to it confirmed
 *     stays regulated as confirmed (F-212261fd73); one build at a time, one membership read per keeper,
 *     and a new build only after a change of a register (F-617bb1944d); the last index holds when a build
 *     fails (F-4cc63dfc0a).
 *   v1.1.0 — 2026-11-21 — appDomainModes(): the mode of each domain an app's data map names.
 *   v1.0.0 — 2026-11-21 — Initial (plan doc-mwnnp9xz9814, feature audit item 1.3).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { onChangeEvent } from '../event-bus.js';
import { aiModesOf, stricterAiMode, type RegulatedAiMode } from '../../data/compliance-domains.js';
import { appTarget, containersOf, isContainerKind } from '../classification/containers.js';
import { targetId } from '../classification/label-rows.js';
import { setRegulatedSource, type RegulatedFact } from '../classification/regulated-gate.js';
import { listDocs } from '../compliance-record/docs.js';
import { containersInForce, managerLookup } from './domain-floor.js';

export interface RegulatedDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'nodeId'> & { regulatedAiModes?: readonly string[] };
}

export type { RegulatedFact };

interface IndexEntry { domains: string[]; aiMode?: RegulatedAiMode; register: string }

/** How long the index is kept when nothing changes: a change of who manages an organism is seen by then. */
const INDEX_TTL_MS = 5 * 60_000;
/** How long the last index stands in after a build that failed, before the registers are read again. */
const RETRY_MS = 5_000;

type IndexMap = Map<string, IndexEntry[]>;

// The index is out of date on the 'compliance' change event, which reaches every process through the bus.
// process-local: derived from the stored registers; each process builds its own, after the event or after INDEX_TTL_MS. `gen` is the generation it was built in.
let index: { nodeId: string; at: number; gen: number; map: IndexMap } | null = null;
// process-local: the build in progress, so concurrent readers wait for one read of the registers.
let building: Promise<void> | null = null;
// process-local: whether this process listens for the change event yet.
let listening = false;
// process-local: bumped by every change of a register, so a build that started before one is followed by another.
let generation = 0;
// process-local: the last build that failed (when, and in which generation), null after one that did not, and how many failed.
let failed: { at: number; gen: number } | null = null;
let failures = 0;

/** Every register's key starts with this (docs.ts docKey). */
const REGISTERS_PREFIX = 'compliance.registers';

async function build(deps: RegulatedDeps): Promise<IndexMap> {
  const map: IndexMap = new Map();
  const manages = managerLookup(deps.storage);
  for (const { scope, doc } of await listDocs(deps.storage, deps.config.nodeId, 'registers')) {
    for (const reg of doc.items) {
      // What the register may not move, it does not make regulated either (domain-floor.ts containersInForce).
      for (const { target, domains, aiMode, inScope } of await containersInForce(scope, reg, deps.config.nodeId, manages)) {
        if (!inScope || !domains.length) continue;
        const id = targetId(target);
        const at = map.get(id) ?? [];
        at.push({ domains: [...domains], ...(aiMode ? { aiMode } : {}), register: reg.id });
        map.set(id, at);
      }
    }
  }
  return map;
}

/**
 * The index of this node, built on first use and kept (see COST). One build runs at a time: a reader
 * that comes after a change waits for the build in progress and then for one that saw the change. When
 * a build fails, the last index holds; null when there is none.
 */
async function indexOf(deps: RegulatedDeps): Promise<IndexMap | null> {
  if (!listening) {
    listening = true;
    // An event that names its keys and no register among them changes nothing here.
    onChangeEvent(evt => { if (evt.domain === 'compliance' && (!evt.keys || evt.keys.some(k => k.startsWith(REGISTERS_PREFIX)))) generation++; });
  }
  const nodeId = deps.config.nodeId;
  const wanted = generation;
  const last = (): IndexMap | null => (index?.nodeId === nodeId ? index.map : null);
  const fresh = (): boolean => !!index && index.nodeId === nodeId && index.gen >= wanted && Date.now() - index.at < INDEX_TTL_MS;
  while (!fresh()) {
    if (failed && failed.gen >= wanted && Date.now() - failed.at < RETRY_MS && last()) return last();
    const failedBefore = failures;
    building ??= (async () => {
      const gen = generation;
      try {
        index = { nodeId, at: Date.now(), gen, map: await build(deps) };
        failed = null;
      } catch (err) {
        failed = { at: Date.now(), gen };
        failures++;
        logger.warn('compliance: the regulated data domains could not be read; the last answer holds, and without one content is held back from an outside AI model where the operator set a mode stricter than notify', { error: String(err) });
      } finally {
        building = null;
      }
    })();
    await building;
    if (failures !== failedBefore) return last();
  }
  return last();
}

/** What holds for content while no index was ever read: a strict node waits, any other works as before. */
function withoutIndex(operator: readonly string[] | undefined): RegulatedFact | null {
  const strict = Object.entries(aiModesOf(operator)).filter(([, mode]) => mode !== 'notify').map(([domain]) => domain);
  return strict.length ? { domains: strict, registers: [], container: '', mode: 'local', unavailable: true } : null;
}

/** The mode of content in these domains: the operator's strictest, then the registers' own. */
export function modeOfDomains(domains: readonly string[], registerModes: ReadonlyArray<RegulatedAiMode | undefined>, operator: readonly string[] | undefined): RegulatedAiMode {
  const modes = aiModesOf(operator);
  let mode: RegulatedAiMode = 'notify';
  for (const d of domains) mode = stricterAiMode(mode, modes[d] ?? 'notify');
  for (const m of registerModes) if (m) mode = stricterAiMode(mode, m);
  return mode;
}

/**
 * For each target, what makes it regulated and its mode, or null. Reads the index once (usually from
 * this process's copy); an empty index answers nulls without looking further.
 */
export async function regulatedOf(deps: RegulatedDeps, targets: ReadonlyArray<ContentLabelTarget | null>): Promise<Array<RegulatedFact | null>> {
  if (!targets.some(Boolean)) return targets.map(() => null);
  const map = await indexOf(deps);
  if (!map) {
    const wait = withoutIndex(deps.config.regulatedAiModes);
    return targets.map(t => (t ? wait : null));
  }
  if (!map.size) return targets.map(() => null);
  return targets.map(t => {
    if (!t) return null;
    const ids = [...(isContainerKind(t.kind) ? [targetId(t)] : []), ...containersOf(t).map(c => targetId(c.target))];
    let container: string | null = null;
    const entries: IndexEntry[] = [];
    for (const id of ids) {
      const hit = map.get(id);
      if (!hit) continue;
      container ??= id;
      entries.push(...hit);
    }
    if (!container) return null;
    const domains = [...new Set(entries.flatMap(e => e.domains))];
    return {
      domains, container,
      registers: [...new Set(entries.map(e => e.register))],
      mode: modeOfDomains(domains, entries.map(e => e.aiMode), deps.config.regulatedAiModes),
    };
  });
}

/** What an outside AI model gets of an app's data in one regulated domain, as the app's data map shows it. */
export interface AppDomainMode {
  mode: RegulatedAiMode;
  /** True when a register names the app with this domain, so the content reader applies `mode` now. */
  inForce: boolean;
}

/**
 * For each domain the app's data map names, and each domain a register names the app with, the mode
 * an outside AI model gets of the app's data. In force: the mode the content reader applies to the
 * app's data (regulatedOf, the strictest of all its domains and registers). Not in force: the
 * operator's mode for that domain, which the reader applies once a register names the app with it.
 * The app is addressed as domain-floor.ts containersOfRegister addresses it.
 */
export async function appDomainModes(
  deps: RegulatedDeps, ownerName: string, app: string, mapDomains: readonly string[],
): Promise<Record<string, AppDomainMode>> {
  const [read] = await regulatedOf(deps, [appTarget(`${ownerName}@${deps.config.nodeId}`, app)]);
  // Registers that could not be read name no app: the operator's mode is shown, as for one no register names.
  const fact = read?.unavailable ? null : read;
  const out: Record<string, AppDomainMode> = {};
  for (const d of new Set([...mapDomains, ...(fact?.domains ?? [])])) {
    const inForce = !!fact?.domains.includes(d);
    out[d] = { mode: inForce && fact ? fact.mode : modeOfDomains([d], [], deps.config.regulatedAiModes), inForce };
  }
  return out;
}

/**
 * Hand this index to the content reader (classification/regulated-gate.ts). Called once at start by
 * every process that serves reads (server-bootstrap/process-buffers.ts).
 */
export function registerRegulatedSource(): void {
  setRegulatedSource((deps, targets) => regulatedOf(deps, targets));
}

/** Test seam: forget the index. */
export function resetRegulatedIndex(): void {
  index = null;
  failed = null;
  generation++;
}
