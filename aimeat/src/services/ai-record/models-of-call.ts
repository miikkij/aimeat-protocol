/**
 * @file src/services/ai-record/models-of-call.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The models one AI call may use, carried from the read of its content to the call. A rule of
 *   the content can depend on the model (the permission to use AI on an organism's material, a label that
 *   refuses an outside model, a regulated data domain), and the content is read before the call is made. So
 *   the caller makes one of these from the options of its call, gives it to the read
 *   (classification/reader.ts useForAi) and to the call itself:
 *
 *   - The read narrows it: the models of the call are planned with the planner the call uses, and a rule
 *     that lets some of them have the content stays on the call. A rule that lets none of them is the
 *     read's refusal.
 *   - The planner of the call asks allows() for every model it considers (ai/internal/route-plan.ts,
 *     decide/service.ts), so a fallback model, a plan made again and a provider the account changed
 *     meanwhile are held to the same rules.
 *
 *   Nothing is planned until a rule asks: content with no such rule costs nothing more than before.
 *   A leaf: the two planners, their callers and the classification reader import it, and it imports none.
 * @structure ModelPlan · ModelsOfCall · modelsOfCall()
 * @usage
 *   const models = modelsOfCall(aiCallPlan(deps, { payer, ...call }));
 *   await reader.useForAi(targets, { capability: 'text', models });
 *   await completeForOwner(storage, config, payer, { ...call, prompt, models });
 * @version-history
 *   v1.0.1 — 2026-12-28 — When two reads for one call leave no model, the second is judged by a model its own
 *     rule refuses, never by one that only the first rule refuses (change proof of portion 89).
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 89, E-2).
 */

/** Plans one call without making it. The planner asks `models.allows()` for each model it considers. */
export type ModelPlan = (models: ModelsOfCall) => Promise<unknown>;

/** A model as the rules name it: `<provider type>:<model id>` (services/ai/policy.ts refOf). */
type Fits = (ref: string) => boolean;

export interface ModelsOfCall {
  /** Whether the call may use this model: every rule of the content read for it lets it. */
  allows(ref: string): boolean;
  /**
   * Hold the call to the models `fits` accepts. `left`: the models that may answer then. When it is
   * empty, `first` is a model that would have answered and that `fits` refuses, if any: the content is
   * judged by it, is refused, and the call goes on without it, not held to `fits`.
   */
  narrow(fits: Fits): Promise<{ left: string[]; first?: string }>;
  /** Hold the call to one more rule without a plan. */
  hold(fits: Fits): void;
}

/** A refusal of a planner: an error with a code and a status of its own, not a fault of the node. */
const isRefusal = (err: unknown): boolean => {
  const e = err as { code?: unknown; status?: unknown } | null;
  return typeof e?.code === 'string' && typeof e.status === 'number';
};

/**
 * The models of one call, or of the calls that are given the same content (one plan each). Each call is
 * still held on its own: a call none of whose models is allowed is refused by its own planner.
 */
export function modelsOfCall(...plans: ModelPlan[]): ModelsOfCall {
  const rules: Fits[] = [];
  /** What the planner asked about while a plan of narrow() runs. */
  let asked: Array<{ ref: string; ok: boolean }> | null = null;
  /** The models that may answer after the last narrow(), so a second read does not plan again. */
  let known: string[] = [];
  const models: ModelsOfCall = {
    allows(ref) {
      const ok = rules.every(fits => fits(ref));
      asked?.push({ ref, ok });
      return ok;
    },
    async narrow(fits) {
      const still = known.filter(fits);
      rules.push(fits);
      if (still.length) { known = still; return { left: still }; }
      const seen: Array<{ ref: string; ok: boolean }> = [];
      for (const plan of plans) {
        asked = [];
        try { await plan(models); } catch (err) {
          // The call meets the planner's own refusal (no key, a spent budget) when it is made.
          if (!isRefusal(err)) throw err;
        } finally { seen.push(...asked); asked = null; }
      }
      const left = [...new Set(seen.filter(s => s.ok).map(s => s.ref))];
      if (!left.length) {
        // A model that `fits` refuses, so whoever judges the content by it refuses it too. One that only an
        // earlier rule refuses would let the content in, and the call goes to the models of that earlier rule.
        const first = seen.find(s => !fits(s.ref))?.ref ?? known[0];
        // Every model passes `fits` and another rule keeps them all out: the call is held to `fits` as well.
        if (first !== undefined || !seen.length) rules.pop();
        return { left, ...(first ?? seen[0]?.ref ? { first: first ?? seen[0]!.ref } : {}) };
      }
      known = left;
      return { left };
    },
    hold(fits) {
      rules.push(fits);
      known = known.filter(fits);
    },
  };
  return models;
}
