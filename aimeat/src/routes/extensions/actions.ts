/**
 * @file src/routes/extensions/actions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Extension action execution routes — instance-scoped (/v1/ext/:extName/:instanceId/:actionId)
 *   and default (/v1/ext/:extName/:actionId). Both run services/extension/invoke.ts, the sequence the
 *   node MCP tool aimeat_extension_invoke runs too, and render its answer as HTTP. Extracted from
 *   src/routes/extensions.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — The node's own request for a capability names the stored record, which runs as it is
 *     (auth/injected-request.ts injectedNamesStored; security review portions 85 and 86, F-1).
 *   2026-12-27 — A public action of a closed account's extension answers a visitor as an unknown one
 *     (services/extension/withheld.ts; consumer accounts phase 5).
 *   2026-12-25 — A plain extension name called from a published app's page is read for the app's owner,
 *     signed in or not (services/component-address/app-name-context.ts).
 *   2026-12-17 — The visitor and party runs start through startDetached: an error thrown in the run
 *     reaches the node's error handler and the request is answered; it was an unhandled rejection and
 *     the request stayed open (security review portion 27, F-a3db809c0f). The three runs answer
 *     through one renderer, answerOutcome (coherence review remark 1).
 *   2026-12-01 — The header X-AIMEAT-Purchases names the purchase ids a call presents; the run reads
 *     the paid ones of the gated app as ctx.caller.purchases (commerce/product-sale.ts).
 *   2026-11-21 — An agent's call of an action marked `decision: person` answers 202 with the approval
 *     request the person allows (services/extension/internal/person-decision.ts); nothing ran.
 *   2026-11-08 — A refusal the script named (EXTENSION_REFUSED) carries the script's code as
 *     error.details.reason (services/extension-access/script-refusal.ts).
 *   2026-11-01 — POST /v1/ext/:extName/:actionId takes a person registered to an app (an app party
 *     token) before the visitor path, for the extension that gates that app only
 *     (services/app-parties/iam-gate.ts; WP9d).
 *   2026-10-27 — A visitor's run share is keyed by visitorRunShareKey: IPv6 by its /64 network, as the
 *     visitor rate limiter keys it (secaudit2026oct26, extension-run-slots:visitor-share-keyed-on-raw-ip).
 *   2026-10-25 — Names live in the owner's namespace (services/component-address.ts): `:extName` may be
 *     an encoded `<owner>/<name>`; the three-segment path is the instance form or the literal
 *     `<owner>/<name>/<action>`, read so a
 *     bare name never reaches another account's code (owner namespaces wish, secaudit2026oct22).
 *   2026-10-25 — A run past the operator's run slots (extensions.run_slots, run_slots_per_account) is
 *     answered 503 EXTENSION_RUNS_BUSY with Retry-After; a visitor's share is counted per client
 *     address (services/extension-run-slots.ts; secaudit2026oct22, lead 817).
 *   2026-10-24 — The run no longer receives the request's bearer: ctx.buy runs the seller's action for
 *     the buying extension's GEAI (secaudit2026oct22, ext-purchase:buy-forwards-outer-caller-bearer).
 *   2026-10-21 — visitorOrSignIn asks isAnonymousPrincipal, so the minted anonymous token runs a public
 *     action as a visitor (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.18.0 — 2026-10-18 — A caller with no sign-in runs an action the manifest marks `public`, as a
 *     visitor, counted per client address on the catalogue limit; every other unsigned call still
 *     answers 401 (Comicland v3 A-7).
 *   v1.17.0 — 2026-10-16 — Both handlers call invokeExtensionAction (services/extension-invoke.ts), which
 *     holds the sequence that was written twice here and once more in mcp/extensions.ts. No change to
 *     what either route answers (QA audit D2-05).
 *   v1.16.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): ext:invoke on POST /v1/ext/:extName/:instanceId/:actionId, POST /v1/ext/:extName/:actionId. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.15.0 — 2026-10-09 — A failed action's own message and the timeout answer pass the 500 text
 *     filter (middleware/internal-error-text.ts) through keepErrorMessage; the script's message is
 *     redacted of credential-shaped text (secrets audit 2026-10-09, d4).
 *   v1.14.0 — 2026-10-09 — Secret config is decrypted for the field it is bound to (SecretBinding,
 *     services/extension-secrets.ts; secrets audit 2026-10-09, 1.1).
 *   v1.13.0 — 2026-10-05 — Both handlers pass the extension's capabilities to buildExtensionCtx
 *     (secaudit 2026-10, PKG-3).
 *   v1.12.0 — 2026-09-29 — Both handlers give ctx.files the caller's roles and scopes, so a file read
 *     passes the classification check as this caller (TARGET-082 V4).
 *   v1.11.1 — 2026-09-28 — A sandbox timeout answers EXTENSION_TIMEOUT again: QuickJS reports it as
 *     `interrupted`, which the old match missed, so it came back as EXTENSION_ERROR (found in V6 of
 *     the System 2 plan).
 *   v1.11.0 — 2026-09-06 — Both handlers pass the session's scopes into ctx.caller, so a script can
 *     hold a permission word the way a route holds one. Nothing reads it unless a script asks.
 *   v1.10.0 — 2026-09-05 — Both handlers attach ctx.workspace when the manifest declares it
 *     (services/extension-workspace.ts), as the caller with the caller's scopes, and answer a
 *     workspace refusal the script let through with the service's own status and code instead of
 *     a 500 EXTENSION_ERROR.
 *   v1.9.0 — 2026-09-03 — A direct call counts into the capability registry's stats when the node
 *     has switched counting on (AIMEAT_CAPABILITY_CALL_COUNTING); proxy calls always counted.
 *   v1.8.0 — 2026-09-03 — An action address may pin a version (name@version) through resolveExtensionForCall; an unknown version is a 404 that says so.
 *   v1.7.0 — 2026-08-10 — Both handlers resolve the gated app through resolveGatedApp instead of
 *     reading config.app directly.
 *   v1.6.0 — 2026-08-10 — Both handlers take their sandbox context from buildExtensionCtx instead
 *                         of assembling ~210 lines apiece. No behaviour change on this road; the
 *                         point is that the other three roads now get the same guards.
 *     refund-on-throw wrap (priced raw calls; design notes doc-r6tyr3o)
 *   v1.5.0 — 2026-07-30 — Accrue the provider's beneficiary shares after a delivered call, and strip
 *     the capability's `_revenue` designation key from what the buyer is shown.
 *   v1.4.0 — 2026-07-27 — Forward `x-aimeat-app-tool` to the paywall, so a caller holding contracts for
 *     several products sold on one action can name which one they mean.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/extensions.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — ctx.memory.getPublic owner-agent fallback batches into one listMemoryForOwners
 *   v1.2.0 — 2026-07-17 — Per-call paywall (enforcePaywall) before execute in both handlers +
 */
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth } from '../../auth/middleware.js';
import { injectedNamesStored } from '../../auth/injected-request.js';
import { success, error } from '../../middleware/envelope.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { EXT_HASH_REFERENCE_JS } from '../../services/extension/runtime.js';

/** The published hash, evaluated here so the served example is produced BY the served source. */
const aimeatHashRef: (s: string) => string =
  new Function(`${EXT_HASH_REFERENCE_JS}; return aimeatHash;`)() as (s: string) => string;
import { keepErrorMessage } from '../../middleware/internal-error-text.js';
import { callerPrincipal } from '../../utils/gaii.js';
import { callerOf } from '../../middleware/caller.js';
import { INTERNAL_PASS_HEADER } from '../../services/extension-access/internal-pass.js';
import { enforcePaywall, APP_TOOL_HEADER } from '../../services/extension-access/paywall.js';
import type { EmailService } from '../../services/email.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { invokeExtensionAction, type ExtensionInvokeOutcome } from '../../services/extension/invoke.js';
import { visitorMayCall } from '../../services/extension/withheld.js';
import { logger } from '../../utils/logger.js';
import { resolveExtensionForCall } from '../../services/component-address/versions.js';
import { extensionCallTarget, addressSegment, unknownCallRef } from '../../services/component-address/address.js';
import { appNameContext, appOfNamingRequest } from '../../services/component-address/app-name-context.js';
import type { NameReader } from '../../services/component-address/name-context.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { visitorRunShareKey } from '../../services/extension-record/run-slots.js';
import { appPartyForExtensionCall, partyBearer } from '../../services/app-parties/iam-gate.js';
import type { AppPartyCtx } from '../../services/app-parties/service.js';

export function registerExtensionActionRoutes(router: Router, config: AimeatConfig, storage: Storage, emailService?: EmailService): void {
  // ── GET /v1/ext-hash — the node's published ctx.hash, as source ──
  // An extension and a browser app (or an agent computing a commitment before it calls one) must
  // agree on the same hash byte for byte. That agreement used to depend on copying the function
  // out of a doc; a commitment hashed by a different function is silently wrong at reveal time,
  // which is exactly where it is most expensive. So the node serves the reference itself.
  router.get('/v1/ext-hash', (_req, res) => {
    res.json(success(config.nodeId, {
      name: 'aimeatHash',
      algorithm: 'FNV-1a 64-bit (two 32-bit lanes, hex-concatenated) — 16 lowercase hex chars',
      source: EXT_HASH_REFERENCE_JS,
      note: 'This is byte-for-byte the ctx.hash an extension runs in the sandbox. Use it whenever a '
        + 'value hashed outside the sandbox has to match one hashed inside it (sealed-bid commitments, '
        + 'idempotency keys, content fingerprints).',
      examples: [{ input: 'abc', output: aimeatHashRef('abc') }],
    }));
  });

  /**
   * The purchase ids a call presents: the header X-AIMEAT-Purchases, comma-separated, at most five.
   * They are only read: the run gets the paid ones of the app the extension gates.
   */
  const presentedPurchases = (req: Request): string[] =>
    String(req.header('x-aimeat-purchases') ?? '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 5);

  /**
   * Run one action for this request and answer it. `:extName` may pin a version (`name@1.2.0`): the
   * call then runs that kept version's code, with the live record's status, settings and instances.
   */
  const runAction = async (req: Request, res: Response, shape: PathShape): Promise<void> => {
    const session = callerOf(req, config.nodeId, storage);
    // The node's own request for a capability: the path holds the stored name of the record it checked.
    const storedName = shape === 'two' && injectedNamesStored(req);
    const fromApp = storedName ? null : await callingPage(req);
    const { extRef, instanceId } = await callTarget(req, shape, readerIn(fromApp, session.owner));
    const out = await invokeExtensionAction({
      config, storage, enforcePaywall, emailService,
      extRef, storedName, fromApp,
      ...(shape === 'three' ? { unknownRef: unknownCallRef(req.params.extName as string, req.params.instanceId as string) } : {}),
      instanceId,
      actionId: req.params.actionId as string,
      method: req.method,
      input: req.body as Record<string, unknown>,
      caller: {
        // Who PAYS and whose namespace this runs in is `gaii`; who ACTED may be a hosted app, and the
        // money path is where that distinction has to survive or nobody can be told an app spent.
        gaii: session.principal,
        metered: callerPrincipal(req.auth!, config.nodeId),
        owner: session.owner,
        kind: session.kind,
        roles: [...session.roles],
        scopes: [...session.scopes],
        appGrantId: req.auth!.app_grant ?? null,
      },
      purchases: presentedPurchases(req),
      paywall: {
        res,
        payToken: req.header('x-aimeat-pay-token') ?? undefined,
        internalPass: req.header(INTERNAL_PASS_HEADER) ?? undefined,
        namedAppTool: req.header(APP_TOOL_HEADER) ?? undefined,
      },
      correlationId: req.header('x-aimeat-correlation') ?? null,
    });
    answerOutcome(res, out, true);
  };

  /**
   * The one HTTP rendering of an invoke outcome, for the signed-in, visitor and party runs alike
   * (coherence review Q3, remark 1). `links`: the signed-in caller's answer names the extension.
   * A visitor and a party never reach `awaiting`: they are people, so nothing waits for one.
   */
  const answerOutcome = (res: Response, out: ExtensionInvokeOutcome, links: boolean): void => {
    if (out.kind === 'paywall') return;   // the paywall has answered
    if (out.kind === 'refused') {
      if (out.retryAfterSec) res.setHeader('Retry-After', String(out.retryAfterSec));
      const body = error(config.nodeId, out.code, out.message, undefined, out.reason ? { reason: out.reason } : undefined);
      res.status(out.status).json(out.keepMessage ? keepErrorMessage(body) : body);
      return;
    }
    // The person's own decision, asked of the person: nothing ran (services/extension/internal/person-decision.ts).
    if (out.kind === 'awaiting') {
      res.status(202).json(success(config.nodeId, out.body, [
        { description: 'Read the request', method: 'GET', url: `/v1/publish-requests/${encodeURIComponent(String(out.body.request_id))}` },
      ]));
      return;
    }
    res.json(links ? success(config.nodeId, out.result, [
      { description: 'View extension', method: 'GET', url: `/v1/extensions/${addressSegment(out.extName)}` },
    ]) : success(config.nodeId, out.result));
  };

  /**
   * Start a run Express does not await: the visitor limiter calls back synchronously and drops the
   * promise. Without a catch a throw in the run (a storage error, a bare name two accounts hold) was
   * an unhandled rejection and the request was never answered (F-a3db809c0f). The error goes to the
   * node's error handler, as an awaited handler's would; routes/webmcp.ts starts its detached invoke
   * the same way.
   */
  const startDetached = (res: Response, next: NextFunction, label: string, run: () => Promise<void>): void => {
    run().catch((err: unknown) => {
      logger.error('extension action: the detached run threw', { run: label, error: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) next(err);
    });
  };

  /**
   * Which extension and instance a path names (services/component-address/address.ts). Two segments: the
   * extension (a namespaced name arrives as one encoded segment, `alice%2Fweather`) and the action.
   * Three: the instance form (an encoded namespaced name in the first segment) and the literal
   * `<owner>/<name>/<action>` share it, and extensionCallTarget reads it in an order where a bare
   * name never reaches another account's code.
   */
  const callTarget = async (req: Request, shape: PathShape, who: NameReader): Promise<{ extRef: string; instanceId?: string }> => {
    const p = req.params as Record<string, string>;
    if (shape === 'three') return extensionCallTarget(storage, p.extName, p.instanceId, who);
    return { extRef: p.extName };
  };

  /**
   * The published app this call comes from, `owner/file.html`, or null: the app grant's of an app
   * session, else the page the browser names (services/component-address/app-name-context.ts). Whose name a
   * plain extension name is; an exact address asks nobody.
   */
  const callingPage = async (req: Request): Promise<string | null> =>
    String(req.params.extName).includes('/') ? null : appOfNamingRequest({ storage, config }, req);
  const readerIn = (app: string | null, caller: string | null): NameReader =>
    (app ? appNameContext({ storage, config }, app, caller) : null) ?? caller;

  /**
   * A caller with no sign-in, on an action the manifest marks `public` (Comicland v3 A-7): run it for
   * nobody in particular, counted per client address. Anything else goes on to requireAuth, so an
   * unknown extension, an unknown action and an action that is not public all answer 401 alike and a
   * visitor learns nothing about what exists.
   */
  const visitorLimit = rateLimit(() => ({ ...config.rateLimits.catalogue, keyBy: 'ip' }));
  const visitorOrSignIn = (shape: PathShape) => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.auth && !isAnonymousPrincipal(req.auth)) { next(); return; }
    const fromApp = await callingPage(req);
    const who = readerIn(fromApp, null);
    const target = await callTarget(req, shape, who);
    const resolved = await resolveExtensionForCall(storage, target.extRef, who);
    const action = resolved.ok ? resolved.ext.actions.find(a => a.id === req.params.actionId) : undefined;
    // A closed account's extension answers a visitor as an unknown one, unless the call brings a paid purchase.
    if (!action?.public || (resolved.ok && !(await visitorMayCall({ storage, config }, resolved.ext, action.id, presentedPurchases(req))))) { next(); return; }
    visitorLimit(req, res, () => { startDetached(res, next, 'visitor', () => runVisitor(req, res, { ...target, fromApp })); });
  };
  const runVisitor = async (req: Request, res: Response, target: { extRef: string; instanceId?: string; fromApp: string | null }): Promise<void> => {
    const nobody = `anonymous@${config.nodeId}`;
    const out = await invokeExtensionAction({
      config, storage, enforcePaywall,
      extRef: target.extRef, instanceId: target.instanceId, fromApp: target.fromApp, actionId: req.params.actionId as string,
      method: req.method, input: (req.body ?? {}) as Record<string, unknown>,
      caller: { gaii: nobody, metered: nobody, owner: '', kind: 'anonymous', roles: [], scopes: [], appGrantId: null },
      paywall: { res },
      purchases: presentedPurchases(req),
      correlationId: req.header('x-aimeat-correlation') ?? null,
      // A visitor has no account: its share of the run slots is counted per client address.
      admission: { account: visitorRunShareKey(req.ip) },
    });
    answerOutcome(res, out, false);
  };

  /**
   * A person registered to an app, calling with the app's sign-in (an app party token; the security
   * reasoning is in services/app-parties/iam-gate.ts). Every party token on this path is answered
   * here and never goes on: not to the visitor path, which would read it as nobody, and not to
   * requireAuth. The app is the token's own; extension-invoke.ts runs only the extension that gates it.
   */
  const partyOrNext = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!partyBearer(req)) { next(); return; }
    const v = await appPartyForExtensionCall({ storage, config }, req);
    if (!v.ok) { res.status(v.status).json(error(config.nodeId, v.code, v.message)); return; }
    visitorLimit(req, res, () => { startDetached(res, next, 'party', () => runParty(req, res, v.ctx)); });
  };
  const runParty = async (req: Request, res: Response, p: AppPartyCtx): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    const out = await invokeExtensionAction({
      config, storage, enforcePaywall,
      extRef: req.params.extName as string, actionId: req.params.actionId as string,
      method: req.method, input: (req.body ?? {}) as Record<string, unknown>,
      caller: { gaii: p.partyRef, metered: p.partyRef, owner: p.partyRef, kind: 'party', roles: [], scopes: [], appGrantId: null },
      party: { appId: p.appId, appOwner: p.owner, ref: p.partyRef, name: p.party.name, displayName: p.party.displayName },
      paywall: { res },
      purchases: presentedPurchases(req),
      correlationId: req.header('x-aimeat-correlation') ?? null,
      // A party has no account: its share of the run slots is its own.
      admission: { account: p.partyRef },
    });
    answerOutcome(res, out, false);
  };

  // ── POST /v1/ext/:extName/:instanceId/:actionId — Instance-scoped action execution ──
  // Runs against one instance: its own config, and the namespace `ext:{name}.{instanceId}`. The same
  // path is the literal form of `<owner>/<name>/<action>` (callTarget decides).
  router.post('/v1/ext/:extName/:instanceId/:actionId', visitorOrSignIn('three'), requireAuth(), requireRestScope('ext:invoke'), async (req, res) => {
    await runAction(req, res, 'three');
  });

  // ── POST /v1/ext/:extName/:actionId — Dynamic action execution ──
  // A person registered to the app this extension gates calls it here too (partyOrNext).
  router.post('/v1/ext/:extName/:actionId', partyOrNext, visitorOrSignIn('two'), requireAuth(), requireRestScope('ext:invoke'), async (req, res) => {
    await runAction(req, res, 'two');
  });
}

/** How many segments the action path had: the decision callTarget makes from it. */
type PathShape = 'two' | 'three';
