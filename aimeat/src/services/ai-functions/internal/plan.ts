/**
 * @file src/services/ai-functions/internal/plan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The update plan: when a function B gets a new version, every function A of the same
 *   account whose current version locks B is tested with B's new version, and A's lock moves only
 *   when its tests pass. The package update plan is the model (spec doc-mxjp18xajruw section 17).
 *
 *   THE TEST is A's eval set of kind `function` (services/evals/): each case runs A once per repeat,
 *   with B's new version in place of the locked one (the chain's override, chain.ts), no cache, as
 *   the account that published B. Every expectation the node reads (contains, not_contains) must
 *   hold in every repeat. A set with a `judge` expectation needs the caller's own AI to judge, which
 *   an unattended plan does not have, so the plan stops at needs-review and the pin stays.
 *
 *   WHEN IT PASSES, A is published again as a patch version (1.2.0 → 1.2.1) with the moved lock and
 *   nothing else changed, by the account that published B, and that publish starts the plans of the
 *   functions that lock A. When it does not, nothing moves: the plan says why (failed, no-tests,
 *   needs-review, needs-ai-use, error), and A's detail lists it (ops.ts functionDetailFor).
 *
 *   ONE PLAN RECORD per pair (A, B) in the account's service namespace: the newest replaces the one
 *   before, so the plans of an account are bounded by its functions and their calls.
 * @structure UpdatePlan · startUpdatePlans · plansFor
 * @version-history
 *   v1.0.3 — 2026-12-25 — A plan's version keeps the words the node kept for the version it copies.
 *   2026-12-25 — The version a plan publishes and its row are written only while the account stands, held to
 *     the write itself (services/account/late-write.ts; security review portion 60).
 *   v1.0.2 — 2026-12-22 — A plan's version keeps the writer of the version it copies and the time its grants
 *     were given (security review portion 33, F-9036d5c202).
 *   v1.0.1 — 2026-12-22 — A plan whose account is erased while its tests run asks for no further case,
 *     publishes nothing and is not written (ai/account-watch.ts; security review portion 31).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { localAccountOf, ownerGhiiOf } from '../../../utils/gaii.js';
import { principalCaller } from '../../caller-facts.js';
import { aiCallerOfPrincipal } from '../../ai/caller-context.js';
import { watchAccount, type AccountWatch } from '../../ai/account-watch.js';
import { accountsNow, type AccountsNow } from '../../account/late-write.js';
import { serviceRecords } from '../../service-records.js';
import { readEvalSet } from '../../evals-record/eval-sets.js';
// grade.ts, not eval-run.ts: the eval runner runs functions, and importing it closed a cycle back here.
import { gradeAnswer } from '../../evals-record/grade.js';
import { functionRef, grantedAtOf, type AiFunctionDefinition, type AiFunctionRecord } from '../../ai-functions-record/definition.js';
import { publishFunctionVersion, rowFor, upsertRow } from '../../ai-functions-record/store.js';
import { dependentsOf } from './references.js';
import { runAiFunction, FunctionRunError } from '../run.js';

export type PlanStatus = 'running' | 'moved' | 'failed' | 'no-tests' | 'needs-review' | 'needs-ai-use' | 'error';

export interface UpdatePlan {
  /** The function whose lock may move. */
  function: string;
  /** The function that got a new version, and the versions of its lock before and after. */
  dependency: string;
  from: string;
  to: string;
  status: PlanStatus;
  /** Cases passed of cases run. */
  passed?: number;
  of?: number;
  /** The first failures, cut. */
  failures?: string[];
  /** The version of `function` the plan published with the moved lock. */
  published?: string;
  reason?: string;
  by: string;
  startedAt: string;
  endedAt?: string;
}

const PLAN_PREFIX = 'aifn-plan.';
const plans = (storage: Storage) => serviceRecords<UpdatePlan>(storage, PLAN_PREFIX);
const keyOf = (name: string, dependency: string) => `${name}.${Buffer.from(dependency, 'utf8').toString('hex')}`;

/** Who publishes and pays for the tests: the principal that published the new version. */
export interface PlanActor { principal: string; ownerGhii: string; aiAllowed: boolean }

interface Deps { storage: Storage; config: AimeatConfig }

function nextPatch(version: string): string {
  const [a, b, c] = version.split('.').map(Number);
  return `${a}.${b}.${(c ?? 0) + 1}`;
}

/** A plan still running after this long was left by a process that stopped. */
const PLAN_STALE_MS = 30 * 60_000;

/** The plans of one function, newest first. A plan a stopped process left running reads as an error. */
export async function plansFor(storage: Storage, ownerGhii: string, name: string): Promise<UpdatePlan[]> {
  const all = await plans(storage).list(ownerGhii);
  const now = Date.now();
  return all.filter(p => p.key.startsWith(`${name}.`)).map(p => p.value)
    .map(p => (p.status === 'running' && now - Date.parse(p.startedAt) > PLAN_STALE_MS
      ? { ...p, status: 'error' as const, reason: 'The plan did not finish: the node stopped while its tests ran. Publish the dependency again to start it again.' } : p))
    .sort((x, y) => y.startedAt.localeCompare(x.startedAt));
}

/**
 * Remove every plan that names a function the account removed: its own plans (key `<name>.`) and the
 * plans of other functions whose dependency it was. Called by the delete (ops.ts).
 */
export async function removePlansNaming(storage: Storage, ownerGhii: string, name: string, ref: string): Promise<number> {
  const r = plans(storage);
  let removed = 0;
  for (const p of await r.list(ownerGhii)) {
    if (p.key.startsWith(`${name}.`) || p.value.function === ref || p.value.dependency === ref) {
      if (await r.delete(ownerGhii, p.key)) removed++;
    }
  }
  return removed;
}

async function write(storage: Storage, ownerGhii: string, name: string, plan: UpdatePlan): Promise<void> {
  await plans(storage).put(ownerGhii, keyOf(name, plan.dependency), plan);
}

/**
 * Start the plans for every function that locks `dependency` at another version than `to`. Each
 * plan runs in the background; the publish that started them has answered already.
 */
export async function startUpdatePlans(deps: Deps, actor: PlanActor, dependency: string, to: string): Promise<UpdatePlan[]> {
  const started: UpdatePlan[] = [];
  const account = watchAccount(deps.storage, actor.ownerGhii);
  const accounts = await accountsNow(deps.storage, actor.ownerGhii);
  // The tests run the account's functions, so only the account's own side runs them: an operator who
  // published another owner's function starts no run in that owner's name (secreview phase 2, finding 3).
  const ownersSide = ownerGhiiOf(actor.principal) === actor.ownerGhii;
  for (const a of await dependentsOf(deps.storage, actor.ownerGhii, dependency)) {
    const def = a.versions.find(v => v.version === a.current)?.def;
    const lock = def?.calls.find(c => c.function === dependency);
    if (!def || !lock || lock.version === to) continue;
    const runs = actor.aiAllowed && ownersSide;
    const reason = !ownersSide
      ? 'The new version was published by someone outside this account, so its tests did not run in the account\'s name. The owner publishes the new lock, or publishes the dependency again.'
      : 'The tests run the function on your AI, which needs the permission ai:use; the one that published the new version does not hold it.';
    const plan: UpdatePlan = {
      function: functionRef(localAccountOf(a.ownerGhii) ?? a.ownerGhii, a.name), dependency, from: lock.version, to,
      status: runs ? 'running' : !ownersSide ? 'needs-review' : 'needs-ai-use', by: actor.principal, startedAt: new Date().toISOString(),
      ...(runs ? {} : { reason }),
    };
    await write(deps.storage, actor.ownerGhii, a.name, plan);
    started.push(plan);
    if (runs) {
      setImmediate(() => {
        runPlan(deps, actor, a, def, plan, account, accounts).catch(err => logger.warn('ai-function update plan failed', { function: plan.function, error: String(err) }));
      });
    }
  }
  return started;
}

async function runPlan(
  deps: Deps, actor: PlanActor, a: AiFunctionRecord, def: AiFunctionDefinition, plan: UpdatePlan, account: AccountWatch, accounts: AccountsNow,
): Promise<void> {
  // A plan of an account that was erased meanwhile has no place to be written to.
  const end = async (change: Partial<UpdatePlan>): Promise<void> => {
    if (await account.gone()) { logger.info('ai-function update plan ended: the account was removed while its tests ran'); return; }
    await write(deps.storage, actor.ownerGhii, a.name, { ...plan, ...change, endedAt: new Date().toISOString() });
  };
  const set = await readEvalSet(deps.storage, actor.ownerGhii, { kind: 'function', name: a.name })
    ?? await readEvalSet(deps.storage, actor.ownerGhii, { kind: 'function', name: plan.function });
  if (!set || set.cases.length === 0) {
    return end({ status: 'no-tests', reason: `${plan.function} has no tests (an eval set of kind function), so its lock stays at ${plan.from}. Write its tests with aimeat_eval_set, or publish it with the new lock yourself.` });
  }
  if (set.cases.some(c => c.expect.some(e => e.kind === 'judge'))) {
    return end({ status: 'needs-review', reason: `The tests of ${plan.function} have a judge expectation, which your own AI judges in an eval run. Run aimeat_eval_run, then publish the new lock yourself.` });
  }
  const session = { principal: actor.principal, ownerGhii: actor.ownerGhii, payer: principalCaller(actor.principal).payer, visitor: false, anonymous: false };
  const caller = { session, ai: aiCallerOfPrincipal(actor.principal), aiAllowed: true, appId: 'ai-function:update-plan' };
  let passed = 0;
  const failures: string[] = [];
  try {
    for (const c of set.cases) {
      let ok = true;
      for (let r = 0; r < set.repeats && ok; r++) {
        let answer: string;
        await account.mustBeThere();
        try {
          const out = await runAiFunction(deps, caller, a, JSON.parse(c.prompt), { version: a.current, noCache: true, override: { [plan.dependency]: plan.to } });
          answer = JSON.stringify(out.output);
        } catch (err) {
          await account.mustBeThere();
          if (!(err instanceof FunctionRunError || err instanceof SyntaxError)) throw err;
          answer = err instanceof FunctionRunError ? `${err.code}: ${err.message}` : 'INPUT_SHAPE: the case prompt is not a JSON object';
        }
        const fails = gradeAnswer(answer, c.expect, []);
        if (fails.length) { ok = false; if (failures.length < 3) failures.push(`${c.id}: ${fails.join('; ')}`.slice(0, 300)); }
      }
      if (ok) passed++;
    }
  } catch (err) {
    return end({ status: 'error', reason: `The tests could not run: ${String((err as Error)?.message ?? err).slice(0, 300)}` });
  }
  if (passed < set.cases.length) {
    return end({ status: 'failed', passed, of: set.cases.length, failures, reason: `${set.cases.length - passed} of ${set.cases.length} cases failed with ${plan.dependency} ${plan.to}, so the lock stays at ${plan.from}.` });
  }
  // Every case passed: the same definition with the moved lock, as the next patch version.
  const next: AiFunctionDefinition = { ...def, version: nextPatch(def.version), calls: def.calls.map(c => (c.function === plan.dependency ? { ...c, version: plan.to } : c)) };
  try {
    await account.mustBeThere();
    // The version is the one it copies with a lock moved, so its writer and the time its grants were given
    // stay: a run in the owner's name asks what that writer holds now (run.ts ownerWordsNow), and a name in
    // the grants holds for the account that held it then (reach.ts). The words it kept at an update stay too.
    const copied = a.versions.find(v => v.version === def.version);
    const rec = await accounts.write(() => publishFunctionVersion(deps.storage, a.ownerGhii, next, copied?.publishedBy ?? actor.principal,
      copied ? { grantedAt: grantedAtOf(copied), ...(copied.keptWords ? { keptWords: copied.keptWords } : {}) } : {}));
    const cap = await deps.storage.getCapability(plan.function);
    const current = rec.versions.find(v => v.version === rec.current)?.def ?? next;
    if (cap) await accounts.write(() => upsertRow(deps.storage, rowFor(localAccountOf(a.ownerGhii) ?? a.ownerGhii, a.ownerGhii, current, { visibility: cap.visibility, status: cap.status, now: new Date().toISOString(), createdAt: cap.createdAt })));
  } catch (err) {
    return end({ status: 'error', passed, of: set.cases.length, reason: `The tests passed, but the new version was not published: ${String((err as Error)?.message ?? err).slice(0, 300)}` });
  }
  await end({ status: 'moved', passed, of: set.cases.length, published: next.version });
  // The functions that lock this one are tested with its new version in turn.
  await startUpdatePlans(deps, actor, plan.function, next.version);
}
