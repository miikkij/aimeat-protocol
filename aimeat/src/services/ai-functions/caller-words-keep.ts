/**
 * @file src/services/ai-functions/caller-words-keep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI functions of the once-only step services/scope-keep/caller-scope-keep.ts. A function
 *   whose body is an extension action runs it with a caller's permission words (body-extension.ts), so
 *   since 2026-12-25 the action asks for storage:write and memory:write where it publishes a data package,
 *   and an ecosystem app for storage:read. What ran before that date keeps running (Jouni, 2026-12-25).
 *
 *   IN THE OWNER'S NAME (runAs owner) the words of the function decide. Each stored version published
 *   before the step, whose action asks a word its ownerScopes do not name, gets that word beside its
 *   definition (AiFunctionVersion.keptWords): the definition, which a pinned version promises, stays as it
 *   is, and run.ts ownerWordsNow reads both. The words a version needs are those of its own action and of
 *   the functions it calls that run as their caller, because a function called from its body is held to its
 *   words (run.ts `narrow`). Two cases get nothing:
 *     - ownerScopes names the word and the agent that wrote the version no longer holds it. The save
 *       refuses a word its writer does not hold (references.ts), so the owner took it away afterwards;
 *     - the writer is gone, and then the version runs nothing in the owner's name anyway.
 *   A word the writer held at the step ends when the owner takes it from the writer. One the writer did
 *   not hold (`writerHeld: false`) ends when the version does: with a new version, or the function.
 *
 *   AS ITS CALLER the words are the caller's own, so functionCallsOf() says which principal is recorded as
 *   having run which function, and the step gives the words to the principal. The records are:
 *     - the function's trace (trace.ts): each successful run with its caller and version, the newest
 *       TRACE_MAX runs of the last TRACE_DAYS days;
 *     - the usage row of POST /v1/capabilities/:id/invoke, which names the function and not the version;
 *     - the usage row of aimeat_capabilities_invoke, which names nothing. It counts for a function that
 *       existed then and whose trace no longer reaches back to that time.
 * @structure KeptFunction · keepFunctionWords(storage, nodeId, owners, asking, cutoff, onKept) ·
 *   functionCallsOf(storage, account, asking, cutoff)
 * @usage
 *   await keepFunctionWords(storage, config.nodeId, owners, asking, cutoff, async kept => { … });
 *   const ran = await functionCallsOf(storage, { name: 'alice', ghii: 'alice@node' }, asking, cutoff);
 * @version-history
 *   v1.0.1 — 2026-12-26 — keepFunctionWords hands on each function as it is written, so a run that stops halfway is told.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { isValidGHII } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { principalKindOf } from '../caller-facts.js';
import { eachUsageCall, type AskingExtension, type AskingExtensions } from '../extension/asking-extensions.js';
import { madeBefore } from '../once-only-step.js';
import { saverAuthority } from '../workflow-authority/trigger-authority.js';
import { functionRef, parseFunctionRef, withDefaults, type AiFunctionDefinition, type AiFunctionRecord, type AiFunctionVersion, type KeptWord } from '../ai-functions-record/definition.js';
import { functionRecords } from '../ai-functions-record/store.js';
import { readRuns, TRACE_DAYS, TRACE_MAX } from './internal/trace.js';

/** What ctx.datapackage.publish asks its caller for (services/extension/internal/caller-scope-ask.ts). */
const PUBLISH = ['storage:write', 'memory:write'] as const;

interface Account { name: string; ghii: string }

/** One function that got words, and the words, over all of its versions. */
export interface KeptFunction { id: string; owner: string; name: string; words: string[] }

/**
 * What the body of `def` asks of the caller it runs as: its own action, and the functions of the same
 * account it calls that run as their caller, at the versions it locks. A function of another account runs
 * its body in that account's name or not at all.
 */
async function bodyAsks(storage: Storage, asking: AskingExtensions, account: Account, def: AiFunctionDefinition, seen = new Set<string>()): Promise<AskingExtension[]> {
  const key = `${def.name}@${def.version}`;
  if (seen.has(key) || def.body.kind === 'prompt') return [];
  seen.add(key);
  const out: AskingExtension[] = [];
  if (def.body.kind === 'extension') {
    const { extension, action } = def.body;
    for (const e of await asking.resolve(extension, account.name)) {
      const asks = e.installedBy === account.name ? e.asksOf.get(action) : undefined;
      if (asks) out.push({ ...e, asks });
    }
  }
  for (const c of def.calls) {
    const called = parseFunctionRef(c.function);
    if (called?.ownerName !== account.name) continue;
    const at = (await functionRecords(storage).get(account.ghii, called.name))?.versions.find(v => v.version === c.version);
    const inner = at && withDefaults(at.def);
    if (inner && inner.runAs.default !== 'owner') out.push(...await bodyAsks(storage, asking, account, inner, seen));
  }
  return out;
}

/** The words one version in its owner's name gets, or none. */
async function wordsFor(storage: Storage, asking: AskingExtensions, account: Account, version: AiFunctionVersion): Promise<KeptWord[]> {
  const def = withDefaults(version.def);
  if (def.runAs.default !== 'owner') return [];
  if (!(await bodyAsks(storage, asking, account, def)).some(e => e.asks.publish)) return [];
  const kind = principalKindOf(version.publishedBy);
  const writer = kind === 'person' ? null : await saverAuthority(storage, { kind: kind === 'eco' ? 'ecosystem' : 'agent', id: version.publishedBy });
  if (writer?.gone) return [];
  const words = PUBLISH.map(word => ({
    word, named: scopeIsCovered(def.runAs.ownerScopes, word), writerHeld: !writer || scopeIsCovered(writer.scopes, word),
  }));
  if (words.some(w => w.named && !w.writerHeld)) return [];
  return words.filter(w => !w.named).map(({ word, writerHeld }) => ({ word, writerHeld }));
}

/** Give the stored versions of every function that runs in its owner's name the words its body now needs. */
export async function keepFunctionWords(
  storage: Storage, nodeId: string, owners: readonly string[], asking: AskingExtensions, cutoff: number,
  onKept: (kept: KeptFunction) => Promise<void>,
): Promise<void> {
  for (const owner of owners) {
    const account = { name: owner, ghii: `${owner}@${nodeId}` };
    if (!isValidGHII(account.ghii)) continue;
    for (const { key, value: rec } of await functionRecords(storage).list(account.ghii)) {
      const kept = new Map<string, KeptWord[]>();
      for (const v of rec.versions) {
        if (!madeBefore(v.publishedAt, cutoff)) continue;
        const words = await wordsFor(storage, asking, account, v);
        if (words.length) kept.set(`${v.version} ${v.publishedAt}`, words);
      }
      if (!kept.size) continue;
      await functionRecords(storage).update(account.ghii, key, live => {
        const now = live ?? rec;
        return { ...now, versions: now.versions.map(v => ({ ...v, ...withKept(kept.get(`${v.version} ${v.publishedAt}`)) })) };
      }, { existingOnly: true });
      await onKept({ id: functionRef(owner, rec.name), owner, name: rec.name, words: [...new Set([...kept.values()].flat().map(k => k.word))].sort() });
    }
  }
}

const withKept = (words: KeptWord[] | undefined): Pick<AiFunctionVersion, 'keptWords'> => (words ? { keptWords: words } : {});

const REST_RUN = 'POST /v1/capabilities/:id/invoke';
const MCP_RUN = 'aimeat_capabilities_invoke';

/** A function of the account whose body runs as its caller and asks that caller for something. */
interface AskingFunction { rec: AiFunctionRecord; byVersion: Map<string, AskingExtension[]>; tracedFrom: number }

/**
 * What each principal of `account` is recorded as having run as itself before `cutoff`, as the extensions
 * whose words it was not asked for then. The owner in person holds every word and is left out.
 */
export async function functionCallsOf(storage: Storage, account: Account, asking: AskingExtensions, cutoff: number): Promise<Map<string, AskingExtension[]>> {
  const out = new Map<string, AskingExtension[]>();
  if (!isValidGHII(account.ghii)) return out;
  const functions = new Map<string, AskingFunction>();
  const add = (principal: string, f: AskingFunction, version?: string): void => {
    if (principalKindOf(principal) === 'person') return;
    // The version that ran, where it is known and kept, and the one a caller that pins none gets.
    const versions = version ? [version, f.rec.current] : [...f.byVersion.keys()];
    out.set(principal, [...(out.get(principal) ?? []), ...versions.flatMap(v => f.byVersion.get(v) ?? [])]);
  };
  for (const { value: rec } of await functionRecords(storage).list(account.ghii)) {
    const byVersion = new Map<string, AskingExtension[]>();
    for (const v of rec.versions) {
      const def = withDefaults(v.def);
      if (def.runAs.default === 'owner' || !madeBefore(v.publishedAt, cutoff)) continue;
      const asks = await bodyAsks(storage, asking, account, def);
      if (asks.length) byVersion.set(v.version, asks);
    }
    if (!byVersion.size) continue;
    const runs = await readRuns(storage, account.ghii, rec.name);
    const oldest = runs.length >= TRACE_MAX ? Date.parse(runs.at(-1)!.at) : 0;
    const f = { rec, byVersion, tracedFrom: Math.max(oldest, Date.now() - TRACE_DAYS * 86_400_000) };
    functions.set(functionRef(account.name, rec.name), f);
    // A run the content check held never reached the action.
    for (const r of runs) if (!r.held && Date.parse(r.at) < cutoff) add(r.caller, f, r.version);
  }
  if (!functions.size) return out;
  await eachUsageCall(storage, account.ghii, r => (r.surface === 'http' && r.coordinate === REST_RUN) || (r.surface === 'mcp' && r.coordinate === MCP_RUN), cutoff, row => {
    if (row.surface === 'http') {
      const target = (row.meta as { target?: unknown } | undefined)?.target;
      const f = typeof target === 'string' ? functions.get(target) : undefined;
      if (f) add(row.actorGaii, f);
      return;
    }
    const at = Date.parse(row.ts);
    for (const f of functions.values()) if (at >= Date.parse(f.rec.createdAt) && at < f.tracedFrom) add(row.actorGaii, f);
  });
  return out;
}
