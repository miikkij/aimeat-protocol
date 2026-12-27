/**
 * @file ai-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's model policy and the node's recommended models (System 2 plan, V2;
 *   docs/internal/llmproviderintegrations/05). The policy decides which models every AI call of this
 *   owner may use; the decision itself is made in the gate (services/ai/policy-gate.ts), never here.
 *
 *   WHO MAY CHANGE IT. The owner in person writes at once. An agent of theirs holding
 *   memory:write-reserved (outside the `*` bundle, as for aimeat_operator_ai_config) proposes and then
 *   confirms with the token the proposal returned; the AI shows the owner the change in between. An
 *   app never changes it: an app that could loosen the rule set on it is the thing the rule is for.
 * @structure
 *   - aiCallerOf(req) — who is calling, as the policy's switches name it (owner, agent, app)
 *   - aiPolicyRouter(config, storage)
 *     GET  /v1/ai/policy       — the policy, the node's recommendations, whether it covers the caller
 *     PUT  /v1/ai/policy       — owner: apply; agent: propose, then confirm with confirm_token
 *     GET  /v1/ai/recommended  — the node's recommended models per capability
 * @version-history
 *   v1.4.0 — 2026-12-22 — PUT: `apps` or `agents` left out keeps the stored lists, `{}` clears them, and an
 *     entry without a list is 400 AI_POLICY_INVALID. `if_updated_at`, which the AI models page sends,
 *     answers 409 VERSION_CONFLICT when the policy changed after it was read (security review portion 31).
 *   v1.3.0 — 2026-12-22 — Security review portion 31. PUT decides the caller in aiSettingsActor, so an
 *     agent holding account:security proposes a change of its owner's policy as over MCP; it had written
 *     to its own namespace (F-bbe1948e32). The app names in `apps` are resolved after the caller check
 *     (F-b684bcd262). GET answers an app with its own rules only (F-e3d4f08a66).
 *   v1.2.3 — 2026-11-20 — PUT takes `apps` keys named without `.html` (services/app/app-ref-inputs.ts).
 *   v1.2.2 — 2026-11-04 — The payer is the request's caller's (`callerOf(req).payer`), the answer
 *     aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   v1.2.1 — 2026-10-05 — aiCallerOf decides through services/ai/caller-context.ts, the rule every
 *     AI entry point uses now (secaudit 2026-10, AI-3).
 *   v1.2.0 — 2026-10-02 — aiCallerOf carries the request's language, so an AI refusal's `fix` is in
 *     the person's language.
 *   v1.1.0 — 2026-09-28 — System 2 plan, V5: aiCallerOf names the owner's chat agent `chat`, and GET
 *     /v1/ai/policy answers applies_to_caller from the chat switch for it.
 *   v1.0.0 — 2026-09-28 — Initial (V2 of the System 2 plan).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { callerOf } from '../middleware/caller.js';
import { aiSettingsActor } from '../middleware/ai-settings-caller.js';
import { AiCompletionError } from '../services/ai-record/errors.js';
import { policyView, recommendedModelsOf, setOwnerAiPolicy } from '../services/ai/policy-store.js';
import type { CallerClass, OwnerAiPolicy } from '../services/ai/policy.js';
import { aiCallerFromCredential } from '../services/ai/caller-context.js';
import { detectLocale, localeFromCookie } from '../i18n.js';
import type { RequestLanguage } from '../services/ai/ai-fix-words.js';
import { appRefCtxFor, normalizeAppRefInput } from '../services/app/app-ref-inputs.js';

/** The scope an agent needs to propose a change to its owner's policy. Outside the `*` bundle. */
const POLICY_WRITE_SCOPE = 'memory:write-reserved';

/**
 * Who is calling an AI route, in the words of the owner's policy switches. An app is identified from
 * its app grant (the token's own `app`), never from a body field; an agent from the principal.
 *
 * The owner's built-in chat agent (`chat#<owner>@<node>`, services/chat/agent.ts) is `chat`, so the
 * switch "the node's chat" covers its model calls: on the node route they arrive at /v1/llm with that
 * agent's token (System 2 plan, V5). The name is read from the verified principal, never a body field.
 *
 * `lang` is the request's word on the person's language (the interface's cookie, the browser's
 * Accept-Language), for the sentence a refusal carries (services/ai/ai-fix-words.ts).
 */
export function aiCallerOf(req: Request, nodeId: string): { caller: CallerClass; verifiedApp?: string; lang?: RequestLanguage } {
  const auth = req.auth!;
  const lang = requestLanguageOf(req);
  const withLang = lang ? { lang } : {};
  // The one rule for every entry point (services/ai/caller-context.ts). The agent's name is not
  // returned here: the routes pass the payer's agent themselves (callerOf(req).payer).
  const who = aiCallerFromCredential(auth, resolveIdentity(auth, nodeId));
  return { caller: who.caller, ...(who.verifiedApp ? { verifiedApp: who.verifiedApp } : {}), ...withLang };
}

/** What the request says about the person's language, or undefined when it says nothing. */
function requestLanguageOf(req: Request): RequestLanguage | undefined {
  const chosen = localeFromCookie(req.headers?.cookie);
  const browser = req.headers?.['accept-language'];
  if (!chosen && !browser) return undefined;
  return { ...(chosen ? { chosen } : {}), ...(browser ? { browser: detectLocale(browser) } : {}) };
}

export function aiPolicyRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  const fail = (res: Response, e: unknown) => {
    if (e instanceof AiCompletionError) {
      return res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
    }
    return res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', (e as Error).message));
  };

  // ── GET /v1/ai/policy ── never a key, so an app or agent with ai:use may read what binds it.
  router.get('/v1/ai/policy', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const { payer } = callerOf(req, config.nodeId, storage).payer;
      const { caller, verifiedApp } = aiCallerOf(req, config.nodeId);
      // An app reads what applies to itself (policyView), as it reads its own roles on GET /v1/ai/roles.
      const view = await policyView(storage, config, payer, caller === 'app' ? verifiedApp ?? '' : undefined);
      const key = caller === 'agent' ? 'agents' : caller === 'app' ? 'apps' : caller === 'chat' ? 'chat' : 'owner';
      const appliesTo: Partial<OwnerAiPolicy['appliesTo']> = view.policy.appliesTo;
      res.json(success(config.nodeId, {
        ...view,
        applies_to_caller: view.policy.mode !== 'open' && appliesTo[key] === true,
      }, [
        { description: 'Change the policy (the owner, or an agent proposing)', method: 'PUT', url: '/v1/ai/policy' },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/policy ── the owner applies; an agent proposes and then confirms.
  router.put('/v1/ai/policy', requireAuth(), requireScope(POLICY_WRITE_SCOPE), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // One shape, the one both MCP twins send: { policy, confirm_token }; `if_updated_at` is the page's.
    if (!body.policy || typeof body.policy !== 'object' || Array.isArray(body.policy)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'Send { policy: { mode, ... } }, and confirm_token when confirming a proposal.'));
    }
    const ifUpdatedAt = body.if_updated_at;
    if (ifUpdatedAt !== undefined && ifUpdatedAt !== null && typeof ifUpdatedAt !== 'string') {
      return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'if_updated_at is the updatedAt of the policy you read, or null when it had none.'));
    }
    try {
      const who = aiSettingsActor(req, config.nodeId, storage, {
        ownerOnly: 'Only the owner, or an agent of theirs proposing a change the owner confirms, may change the model policy.',
        scope: POLICY_WRITE_SCOPE,
        scopeDenied: `Proposing a model policy needs the ${POLICY_WRITE_SCOPE} permission, which the owner grants to an agent that administers the account.`,
      }, body.confirm_token);
      if ('refusal' in who) return res.status(403).json(error(config.nodeId, who.refusal.code, who.refusal.message));
      // `alice/shop` as an `apps` key names `alice/shop.html` (services/app/app-ref-inputs.ts). After the
      // caller check, because it reads the database once per key.
      await normalizeAppRefInput('aimeat_ai_policy_set', body, appRefCtxFor(storage, config.nodeId, req.auth!.owner));
      res.json(success(config.nodeId, await setOwnerAiPolicy(storage, who.owner, body.policy, who.actor, { ifUpdatedAt })));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/recommended ── the operator's list; it restricts nobody until an owner chooses it.
  router.get('/v1/ai/recommended', requireAuth(), requireScope('ai:use'), (req: Request, res: Response) => {
    res.json(success(config.nodeId, { recommended: recommendedModelsOf(config) }, [
      { description: 'Use the recommended models as your policy', method: 'PUT', url: '/v1/ai/policy' },
    ]));
  });

  return router;
}
