/**
 * @file src/routes/ai-decide.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The doors onto the decision provider (TARGET-080, AIMEAT.decide): ask, read what was
 *   decided, record a person's review, and the owner's own settings.
 *
 *   NONE OF THESE HANDLERS DOES THE WORK. Each calls services/decide/, which the MCP tools call too,
 *   so the scrubber, the data-map rule, the budget and the record happen where they were written once.
 *
 *   ASKING SPENDS AI MONEY, SO IT ASKS THE SAME GATE /v1/ai/complete ASKS (auth/ai-gate.ts): an owner
 *   session, or a token carrying `ai:use`. An app-grant token reaches it that way and is then held to
 *   its data map. The settings door is the owner in person (requireOwnerPrincipal): an app or agent
 *   that could set the key or the policy could turn off the scrubbing of its own traffic.
 *
 *   WHOSE RECORD. The payer and owner of every decision is the HUMAN: an agent or an app acts in their
 *   name on permissions they granted, and the owner sees everything their agents hold. The principal
 *   that asked is recorded beside it, as given.
 * @structure decideRouter(config, storage)
 * @usage mounted in server-bootstrap/routes-loader.ts
 * @version-history
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   2026-12-25 — GET /v1/ai/decisions takes `before_id` beside `before`, so a page boundary inside one
 *     millisecond skips no decision (security review portion 61a, F-3ab503a057).
 *   2026-12-24 — An app's caller carries its scopes (appActor), so a run over stored records asks memory:read
 *     of it (services/decide/runs.ts; security review portion 33, F-a2e515a103).
 *   v1.9.1 — 2026-12-23 — A decision counts under the app the token names, with its author, and an app that
 *     asks for its own decisions finds them under its bare name too (coherence review of portion 42, C1).
 *   v1.9.0 — 2026-12-23 — A decision and a run a hosted app asked for name the app as who asked, so it no
 *     longer reviews its own decision. The list of decisions follows the viewer rule of the runs
 *     (decideReaderOf), with `omitted` and the note (security review portion 42).
 *   v1.8.0 — 2026-12-22 — PUT /v1/ai/decide/providers/:id/key sets a provider's key alone, or lets the
 *     saved one go to the provider's new address; a saved provider is answered as the list shows it
 *     (security review portion 31, F-e3659c17ab).
 *   v1.7.2 — 2026-12-22 — The four routes that set or remove a decision model key name the agent that
 *     did it in the owner's name on the account event (security review portion 31, coherence C8).
 *   v1.7.1 — 2026-10-25 — An agent's run carries its roles and scopes (readerAs), so the run reads as
 *     that agent and its clearance applies (secaudit2026oct22).
 *   v1.7.0 — 2026-10-22 — The run routes carry whether the caller reads as the owner (readsAsOwner):
 *     any other caller's keys and prefix read only what the memory route shows it, and it lists,
 *     reads, resumes and stops only the runs it started; a list with runs left out carries `omitted`
 *     and the note, and a hidden run is 404 with the note (secaudit 2026-10, v83, v84).
 *   v1.6.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     decide, runs and resume lose the path limiter (decideForOwner, startDecideRun and
 *     resumeDecideRun count); the two key tests count the account on the route (aiCallLimit).
 *   v1.5.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.4.0 — 2026-09-25 — POST /v1/ai/decisions/:id/review hands the service the reviewer as the
 *     principal that acted (callerPrincipal, so an app is its GEAI) and whether it is the owner in
 *     person; the service refuses the principal that asked for the decision (403 OWN_DECISION).
 *   v1.3.3 — 2026-09-24 — PUT /v1/ai/decide/settings hands the whole body to writeDecideSettings,
 *     which checks every field before it writes any (273435328c90). The door stored the key and the
 *     provider choice first and read the policy last, so a refused request had replaced the key.
 *   v1.3.2 — 2026-09-24 — The federated test is isForeignPrincipal(), the one question (secaudit 2026-09, F-1).
 *   v1.3.1 — 2026-09-23 — The five owner-only doors here say what they are and what an agent's own
 *     way in is, instead of the sign-in gate's sentence about the account:security permission.
 *   v1.3.0 — 2026-09-23 — Decision providers: `provider` on a call and a run and in the list filter;
 *     GET/PUT/DELETE /v1/ai/decide/providers; the settings door takes the owner's default provider
 *     and each agent's.
 *   v1.2.0 — 2026-09-20 — `rule` on POST /v1/ai/decide and on a run; the decisions list filters by
 *     rule and by principal. The rules' own doors are routes/ai-decide-rules.ts.
 *   v1.1.0 — 2026-09-19 — Key tests: the owner's (POST /v1/ai/decide/settings/test, the key that would
 *     pay for them) and the operator's (POST /v1/admin/decide/test, the node's key).
 *   v1.0.0 — 2026-09-19 — Initial (TARGET-080).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireOperator } from '../auth/middleware.js';
import { testDecideKey } from '../services/decide/key-test.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { requireOwnerPrincipal, isOwnerPrincipal } from '../auth/account-security.js';
import { aiCallLimit } from '../middleware/ai-call-limit.js';
import { retryAfterOf } from '../services/account/limits.js';
import { success, error } from '../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../middleware/single-query.js';
import { validateBody } from '../models/schemas.js';
import { DecideProviderKeyBody } from '../models/write-body-schemas.js';
import { resolveIdentity, isForeignPrincipal, callerPrincipal } from '../utils/gaii.js';
import { isOwnerInPerson } from '../auth/effective-scopes.js';
import { AiCompletionError } from '../services/ai/completion.js';
import { agentNameOf } from '../services/ai/agent-keys.js';
import {
  decideForOwner, listDecisions, getDecision, reviewDecision, DecideError,
  type DecideCaller, type DecideInput,
} from '../services/decide/service.js';
import { verifiedAppOf } from '../services/decide/asking-app.js';
import {
  decideSettingsView, writeDecideSettings, clearOwnDecideKey,
} from '../services/decide/settings.js';
import {
  startDecideRun, getDecideRun, listDecideRuns, resumeDecideRun, stopDecideRun, runSummary, runViewerOf,
  type RunItem,
} from '../services/decide/runs.js';
import { callerOf } from '../middleware/caller.js';
import { aiSettingsOwner } from '../middleware/ai-settings-caller.js';
import { readsAsOwner, READ_AS_OWNER_NOTE } from '../services/owner-scope/scope-read.js';
import {
  providersView, putOwnerProvider, deleteOwnerProvider, setOwnerProviderKey, confirmOwnerProviderKeyHosts,
} from '../services/decide/providers.js';

/** The human whose account a decision belongs to, whoever asked. */
export function decideOwnerOf(auth: NonNullable<Request['auth']>, nodeId: string): string {
  if (isForeignPrincipal(auth)) return resolveIdentity(auth, nodeId);
  return `${auth.owner}@${nodeId}`;
}

/** Who is asking, in the shape the service takes. */
export function decideCallerOf(req: Request, nodeId: string, bodyAppId?: unknown): DecideCaller {
  const auth = req.auth!;
  const appRef = (auth as { app?: string }).app;
  return {
    gaii: decideOwnerOf(auth, nodeId),
    // Who asked, in the form the review compares with: a hosted app by its own GEAI and not as its owner
    // (security review portion 42, F-bd8c40781d).
    principal: callerPrincipal(auth, nodeId),
    ...(appRef ? { appRef } : {}),
    // The app the token names wins over the stated one, with its author (decide/asking-app.ts):
    // an app cannot bill another app's quota.
    ...(typeof bodyAppId === 'string' && bodyAppId ? { appId: bodyAppId } : {}),
    isOwner: isOwnerPrincipal(auth),
  };
}

/**
 * The same caller with what it may read: a decision run reads the owner's records, and the runs, the list
 * of decisions and the quality numbers hold what others of the owner asked. It reads as the owner
 * (owner-scope-read.ts) when it is the owner in person, an app grant or an agent holding
 * memory:read-as-owner. Any other caller reads what the memory route would show it and sees what it asked
 * for itself (secaudit 2026-10, v83, v84; security review portion 42, F-0124176a08).
 */
export function decideReaderOf(req: Request, config: AimeatConfig, storage: Storage, bodyAppId?: unknown): DecideCaller {
  // No real auth (none, or the anonymous identity) reads as nobody; callerOf refuses both.
  const who = req.auth && !req.auth.anonymous ? callerOf(req, config.nodeId, storage) : null;
  const readsAll = who ? readsAsOwner(who) : false;
  // An agent's run reads the owner's records as that agent, so its clearance applies (secaudit2026oct22).
  const readerAs = who?.kind === 'agent' ? { roles: who.roles, scopes: who.scopes } : undefined;
  const caller = decideCallerOf(req, config.nodeId, bodyAppId);
  const appActor = who?.kind === 'app' ? { principal: caller.gaii, roles: who.roles, scopes: who.scopes, app: caller.appRef } : undefined;
  return { ...caller, readsAll, ...(readerAs ? { readerAs } : {}), ...(appActor ? { appActor } : {}) };
}

/**
 * Why an agent is refused on the provider and settings doors, in its own terms.
 *
 * The gate's own sentence is written for the sign-in doors it was built for: on these it says "this
 * changes how the account is signed into" and tells an agent to ask for the account:security
 * permission, which describes another door. The same correction the rule doors took on 2026-09-20.
 */
const OWNER_SETS_THE_MODEL =
  'Where the decision model is, what pays for it and what the scrubber lets through are the account '
  + "holder's to set, so only they change them. An agent reads them with aimeat_decide_settings and "
  + 'names a provider per call or per rule; it does not add one.';

/** The body of a decide request, as the service takes it. Shape is checked by the service. */
export function decideInputOf(body: Record<string, unknown>): DecideInput {
  return {
    state: body.state,
    // Passed through as given when present, so a caller who sends them BESIDE a rule is refused by
    // the service rather than silently ignored here.
    ...(body.questions !== undefined ? { questions: body.questions as DecideInput['questions'] } : {}),
    ...(body.rule !== undefined ? { rule: body.rule as string } : {}),
    ...(typeof body.provider === 'string' && body.provider ? { provider: body.provider } : {}),
    ...(body.bands !== undefined ? { bands: body.bands } : {}),
    ...(typeof body.subject === 'string' ? { subject: body.subject.slice(0, 500) } : {}),
    ...(typeof body.gates === 'string' ? { gates: body.gates.slice(0, 500) } : {}),
    ...((body.thresholds && typeof body.thresholds === 'object' && !Array.isArray(body.thresholds))
      || (body.rule !== undefined && body.thresholds !== undefined)
      ? { thresholds: body.thresholds as Record<string, unknown> } : {}),
    ...(Array.isArray(body.names) ? { names: (body.names as unknown[]).filter((n): n is string => typeof n === 'string').slice(0, 1000) } : {}),
    ...(body.public_content === true ? { publicContent: true } : {}),
    ...(body.cache === false ? { cache: false } : {}),
  };
}

export function decideRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // testDecideKey is reached by no MCP tool, so the two key tests count the account's AI call limit
  // on the route. decide, runs and resume are counted in their services, which the MCP tools share.
  const keyTestLimit = aiCallLimit(config);

  const fail = (res: Response, e: unknown) => {
    if (e instanceof DecideError || e instanceof AiCompletionError) {
      const details = e instanceof DecideError || e.code === 'KEY_HOSTS_CHANGED' ? e.details : undefined;
      const retry = (details as { retry_after_ms?: number } | undefined)?.retry_after_ms;
      if (retry) res.setHeader('Retry-After', String(Math.ceil(retry / 1000)));
      // The account's AI call limit (services/account/limits.ts) says when to come back.
      const limited = retryAfterOf(e);
      if (limited !== undefined) res.setHeader('Retry-After', String(limited));
      return res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, details));
    }
    return res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', (e as Error).message));
  };

  const runCallerOf = (req: Request, bodyAppId?: unknown): DecideCaller => decideReaderOf(req, config, storage, bodyAppId);
  /** A run that is absent, or hidden from this caller, answers the same; a narrowed caller is told why. */
  const noSuchRun = (res: Response, caller: DecideCaller) => res.status(404).json(error(config.nodeId, 'NOT_FOUND',
    runViewerOf(caller).all ? 'No such run.' : `No such run. ${READ_AS_OWNER_NOTE}`));

  // ── POST /v1/ai/decide ── ask the decision model
  router.post('/v1/ai/decide', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const r = await decideForOwner(storage, config, decideCallerOf(req, config.nodeId, body.app_id), decideInputOf(body));
      res.json(success(config.nodeId, r, [
        { description: 'Read this decision back', method: 'GET', url: `/v1/ai/decisions/${r.decision_id}` },
        { description: 'Record that a person confirmed or overrode it', method: 'POST', url: `/v1/ai/decisions/${r.decision_id}/review` },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decisions ── what an AI decided, newest first
  router.get('/v1/ai/decisions', requireAuth(), singleQuery(config.nodeId, 'subject', 'app_id', 'rule', 'principal', 'provider', 'before', 'before_id'), numberQuery(config.nodeId, 'limit'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    const q = req.query as Record<string, string | undefined>;
    try {
      const caller = runCallerOf(req);
      const r = await listDecisions(storage, caller.gaii, {
        subject: q.subject, appId: q.app_id, askedBy: verifiedAppOf(caller), rule: q.rule, principal: q.principal, provider: q.provider, before: q.before,
        beforeId: q.before_id, limit: q.limit ? wholeQuery(q.limit, 0) : undefined,
      }, runViewerOf(caller));
      res.json(success(config.nodeId, { decisions: r.items, total: r.total, ...(r.omitted > 0 ? { omitted: r.omitted, note: READ_AS_OWNER_NOTE } : {}) }));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decisions/:id ──
  router.get('/v1/ai/decisions/:id', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const row = await getDecision(storage, decideOwnerOf(req.auth!, config.nodeId), req.params.id as string);
      if (!row) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such decision.'));
      res.json(success(config.nodeId, row));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/decisions/:id/review ── a person confirmed or overrode it. The reviewer is named as
  //    the principal that acted (an app by its GEAI, not by its owner's GHII), and the service refuses
  //    the principal that asked for the decision unless it is the owner in person.
  router.post('/v1/ai/decisions/:id/review', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const reviewer = { principal: callerPrincipal(req.auth!, config.nodeId), inPerson: isOwnerInPerson(req.auth!) };
      const row = await reviewDecision(storage, decideOwnerOf(req.auth!, config.nodeId),
        reviewer, req.params.id as string, (req.body ?? {}) as Record<string, unknown>);
      if (!row) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such decision.'));
      res.json(success(config.nodeId, row));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/decide/runs ── one decision over many records, in the background
  router.post('/v1/ai/decide/runs', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const input = decideInputOf(body);
      const run = await startDecideRun(storage, config, runCallerOf(req, body.app_id), {
        ...(input.rule !== undefined ? { rule: input.rule } : {}),
        ...(input.provider !== undefined ? { provider: input.provider } : {}),
        ...(input.questions !== undefined ? { questions: input.questions } : {}),
        ...(body.items !== undefined ? { items: body.items as RunItem[] } : {}),
        ...(body.keys !== undefined ? { keys: body.keys as string[] } : {}),
        ...(body.prefix !== undefined ? { prefix: body.prefix as string } : {}),
        ...(body.fields !== undefined ? { fields: body.fields as string[] } : {}),
        ...(input.gates ? { gates: input.gates } : {}),
        ...(input.thresholds ? { thresholds: input.thresholds } : {}),
        ...(input.names ? { names: input.names } : {}),
      });
      res.status(202).json(success(config.nodeId, runSummary(run), [
        { description: 'Read the run and its results', method: 'GET', url: `/v1/ai/decide/runs/${run.id}` },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decide/runs ──
  router.get('/v1/ai/decide/runs', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const caller = runCallerOf(req);
      const { runs, omitted } = await listDecideRuns(storage, caller.gaii, runViewerOf(caller));
      res.json(success(config.nodeId, { runs, ...(omitted > 0 ? { omitted, note: READ_AS_OWNER_NOTE } : {}) }));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decide/runs/:id ──
  router.get('/v1/ai/decide/runs/:id', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const caller = runCallerOf(req);
      const run = await getDecideRun(storage, caller.gaii, req.params.id as string, runViewerOf(caller));
      if (!run) return noSuchRun(res, caller);
      res.json(success(config.nodeId, run));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/decide/runs/:id/resume ──
  router.post('/v1/ai/decide/runs/:id/resume', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const caller = runCallerOf(req);
      const run = await resumeDecideRun(storage, config, caller, req.params.id as string);
      if (!run) return noSuchRun(res, caller);
      res.status(202).json(success(config.nodeId, runSummary(run)));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/decide/runs/:id/stop ──
  router.post('/v1/ai/decide/runs/:id/stop', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const caller = runCallerOf(req);
      const run = await stopDecideRun(storage, caller.gaii, req.params.id as string, runViewerOf(caller));
      if (!run) return noSuchRun(res, caller);
      res.json(success(config.nodeId, runSummary(run)));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decide/settings ── never the key, so an agent with ai:use may read it too; only the
  //    owner in person may CHANGE it (the two doors below).
  router.get('/v1/ai/decide/settings', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const gaii = decideOwnerOf(req.auth!, config.nodeId);
      // An agent is also told what its owner set for IT: the name of its key's variable, its gate.
      const agent = agentNameOf(resolveIdentity(req.auth!, config.nodeId), gaii);
      res.json(success(config.nodeId, await decideSettingsView(storage, config, gaii, agent)));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/decide/settings ── own key and data policy
  router.put('/v1/ai/decide/settings', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), async (req: Request, res: Response) => {
    const gaii = decideOwnerOf(req.auth!, config.nodeId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      // The key, the provider choice and the policy: all checked before any is written.
      await writeDecideSettings(storage, config, gaii, body, aiSettingsOwner(req, config.nodeId, storage).acting);
      res.json(success(config.nodeId, await decideSettingsView(storage, config, gaii)));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/decide/settings/test ── one tiny real call on the key that would pay for this owner
  router.post('/v1/ai/decide/settings/test', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), keyTestLimit, async (req: Request, res: Response) => {
    try {
      res.json(success(config.nodeId, await testDecideKey(storage, config, { gaii: decideOwnerOf(req.auth!, config.nodeId), which: 'mine' })));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/admin/decide/test ── the operator tests the node's own key
  router.post('/v1/admin/decide/test', requireAuth(), requireOperator(storage), keyTestLimit, async (req: Request, res: Response) => {
    try {
      res.json(success(config.nodeId, await testDecideKey(storage, config, { gaii: decideOwnerOf(req.auth!, config.nodeId), which: 'node' })));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/decide/providers ── every provider this owner may use, and who chose which. Never a
  //    key, so an agent with ai:use reads it too; only the owner in person adds or removes one.
  router.get('/v1/ai/decide/providers', requireAuth(), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const gaii = decideOwnerOf(req.auth!, config.nodeId);
      const agent = agentNameOf(resolveIdentity(req.auth!, config.nodeId), gaii);
      res.json(success(config.nodeId, await providersView(storage, config, gaii, agent)));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/decide/providers/:id ── the owner's own provider: their address, their key. In
  //    person only: an agent or app that could write one could send the owner's states anywhere.
  router.put('/v1/ai/decide/providers/:id', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), async (req: Request, res: Response) => {
    const gaii = decideOwnerOf(req.auth!, config.nodeId);
    try {
      const p = await putOwnerProvider(storage, config, gaii, req.params.id as string, req.body ?? {}, aiSettingsOwner(req, config.nodeId, storage).acting);
      // As the list shows it, so a saved key that is held after a change of address is said at once.
      const providers = await providersView(storage, config, gaii);
      res.json(success(config.nodeId, { provider: providers.providers.find(v => v.id === p.id), providers }));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/decide/providers/:id/key ── the owner in person. { api_key } sets the key alone;
  //    { confirm_hosts } lets the saved key go to the address the provider has now, for a provider
  //    whose address changed (services/ai/key-binding.ts).
  router.put('/v1/ai/decide/providers/:id/key', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), validateBody(DecideProviderKeyBody, config.nodeId), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { api_key?: unknown; confirm_hosts?: unknown };
    try {
      const { owner, acting } = aiSettingsOwner(req, config.nodeId, storage);
      const id = req.params.id as string;
      if (body.confirm_hosts !== undefined && body.api_key === undefined) {
        return res.json(success(config.nodeId, { confirmed: await confirmOwnerProviderKeyHosts(storage, owner, id, body.confirm_hosts, acting) }));
      }
      await setOwnerProviderKey(storage, config, owner, id, body.api_key, acting);
      res.json(success(config.nodeId, { saved: true }));
    } catch (e) { fail(res, e); }
  });

  // ── DELETE /v1/ai/decide/providers/:id ── remove it, its key, and any choice that named it
  router.delete('/v1/ai/decide/providers/:id', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), async (req: Request, res: Response) => {
    const gaii = decideOwnerOf(req.auth!, config.nodeId);
    try {
      if (!(await deleteOwnerProvider(storage, config, gaii, req.params.id as string, aiSettingsOwner(req, config.nodeId, storage).acting))) {
        return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such provider of yours. A provider of this server is the operator\'s to remove.'));
      }
      res.json(success(config.nodeId, await providersView(storage, config, gaii)));
    } catch (e) { fail(res, e); }
  });

  // ── DELETE /v1/ai/decide/settings/key ── forget the owner's own key
  router.delete('/v1/ai/decide/settings/key', requireAuth(), requireOwnerPrincipal(OWNER_SETS_THE_MODEL), async (req: Request, res: Response) => {
    const gaii = decideOwnerOf(req.auth!, config.nodeId);
    try {
      await clearOwnDecideKey(storage, gaii, aiSettingsOwner(req, config.nodeId, storage).acting);
      res.json(success(config.nodeId, await decideSettingsView(storage, config, gaii)));
    } catch (e) { fail(res, e); }
  });

  return router;
}
