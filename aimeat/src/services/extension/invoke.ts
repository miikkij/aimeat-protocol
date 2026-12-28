/**
 * @file src/services/extension/invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One extension action call, the whole sequence, for every surface that runs one on a
 *   caller's behalf: POST /v1/ext/:extName/:actionId, POST /v1/ext/:extName/:instanceId/:actionId and
 *   the node MCP tool aimeat_extension_invoke.
 *
 *   The sequence: resolve the extension and an optional version pin (name@version), refuse an
 *   inactive extension, instance or unknown action, read the caller's standing in the app the
 *   extension gates, run the paywall, build the sandbox context, run the script, refund a payment the
 *   script did not deliver, record the call duration and the capability call count, accrue the
 *   provider's beneficiary designation, and turn a failure into one answer: a workspace refusal keeps
 *   the workspace service's status and code, a timeout and the API call limit have their own codes,
 *   and the script's own error text is redacted of credential-shaped text before any caller sees it.
 *
 *   The MCP tool composed this sequence itself until 2026-10-16 and missed five parts of it: the
 *   redaction, the duration and count, the version pin, the app membership and ctx.buy.
 *
 *   What stays with the surface: how a refusal is written (the paywall writes into the surface's
 *   responder, an HTTP response or a recorder), the request's pay token, internal pass and app-tool
 *   name. Mail is the node's own service on every surface. ctx.buy takes no credential of the caller: the seller's
 *   action runs through this same sequence for the buying extension's own GEAI. The paywall function itself is passed in, so this service does not import the route
 *   module that holds it (dependency-cruiser services-do-not-import-routes).
 * @structure invokeExtensionAction · ExtensionInvokeArgs · ExtensionInvokeCaller · ExtensionInvokeOutcome
 * @usage
 *   const out = await invokeExtensionAction({ config, storage, enforcePaywall, extRef, actionId, input, caller, paywall: { res } });
 *   if (out.kind === 'ok') ... else if (out.kind === 'refused') ... // 'paywall': the responder already holds the answer
 * @version-history
 *   2026-12-28 — `storedName`: a run for a record that was found and checked already uses that record. A
 *     ctx.buy run read the name again for the buyer (security review portions 85 and 86, F-1).
 *   2026-12-26 — While the operator has extensions turned off a call is refused FEATURE_DISABLED on every
 *     path, unless the extension is one the node ships (feature-switch/shipped.ts; security review portion U8).
 *   2026-12-27 — A closed account's extension answers as a missing one, except to who holds a right to the
 *     call (./withheld.ts; consumer accounts phase 5).
 *   2026-12-25 — A call that finds the node's run slots all taken waits its turn, at most ten seconds,
 *     and is refused 503 only then (run-slots.ts requestExtensionRunSlot; Jouni, 2026-12-25).
 *   2026-12-25 — A plain extension name called from a published app is read for the app's owner, with the
 *     caller as its visitor; it was read for the caller alone (component-address/app-name-context.ts).
 *   2026-12-26 — ctx.person for an extension whose manifest declares `person_data` (person-data.ts).
 *   2026-12-25 — ctx.files.read of a file that is not public asks storage:read, and ctx.datapackage.publish
 *     and fail ask storage:write and memory:write, of the calling app, agent or ecosystem app, as the
 *     direct routes do (./caller-scope-ask.ts).
 *   2026-12-22 — ctx.caller.subscriptions holds only what the account that installed the extension sold: a
 *     subscription to another account's earlier extension of the same name opens nothing (security review
 *     portion 34, F-d1243c19fb).
 *   2026-12-22 — ctx.ai.fn is given what the caller may do, so an AI function in its owner's name with only
 *     some words keeps them in the functions its extension body calls (security review portion 33, C2).
 *   2026-12-22 — ctx.ai watches the installer's account from the start of the run: no job and no
 *     function for an account erased meanwhile (ai/account-watch.ts; security review portion 31).
 *   2026-12-20 — ctx.caller.app: the hosted app of an app grant's call, read from the grant record by
 *     the session's grant id, so an extension can allow an action only for its own page (`config.app`).
 *     Null for every caller that is not an app grant and for a run inside another run (audit finding
 *     F-ba3dfaa0e2: an extension could not tell its own page from another app holding ext:invoke).
 *   2026-12-17 — ctx.email uses the node's mail service (nodeContext().email) when the surface passes
 *     none, so an action that mails sends over MCP, a person's approved decision and an AI function's
 *     body as over REST; it answered false there (security review portion 27, C1).
 *   2026-12-17 — A visitor and a party are refused an action an app tool sells (a money price or a
 *     pacing amount), 401 UNAUTHORIZED and 403 PARTY_CANNOT_PAY, as for an action priced in its own
 *     manifest; it ran free for them while a signed-in caller paid the tool (security review portion
 *     27, C3).
 *   2026-12-18 — ctx.files.write asks storage:write of an app grant and an ecosystem app too, as POST
 *     /v1/storage does; an app published, or an ecosystem app approved, before the rule keeps writing
 *     (services/extension/files-write-keep.ts; F-c93e56827c, the owner's decision).
 *   2026-12-17 — A ctx.buy seller run takes its run slot when it leaves the buying run's seller queue,
 *     so a purchase waiting in the queue holds none (security review portion 26).
 *   2026-12-17 — buildExtensionNotify is called without recipientGaii, which it never read (coherence
 *     review remark 4).
 *   2026-12-16 — A call the paywall settled on an app-tool contract runs with that product's
 *     `lockedInput` laid over the caller's input (paywall.ts 3.5).
 *   2026-12-14 — ctx.datapackage of an extension owned by another account reads the caller's data
 *     packages with the caller's own credential and scopes, not as the caller's owner in person; the
 *     caller's own extension reads as before (services/datapackage/ext-capability.ts callerPackageReader).
 *   2026-12-14 — `expectAction`: a caller that checked the action before calling has the run use the
 *     definition it resolves only when that definition still passes the check; else 409 ACTION_CHANGED
 *     and nothing runs. An approved decision checked one definition and the run resolved the extension
 *     again, so an action replaced in between ran instead (security review 2026-12-14).
 *   2026-12-12 — ctx.ai.fn beside ctx.ai.start, as the installer (ai-fn-hook.ts), and `functionChain`: a run that is an
 *     AI function's body holds its calls to the function's lock (AI functions phase 2).
 *   v1.5.1 -- 2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-12-01 — ctx.caller.purchases: the paid purchases a call presented, of the app the extension
 *     gates, for a visitor too (commerce/product-sale.ts).
 *   2026-11-21 — API_LIMIT_EXCEEDED says every ctx call counts, ctx.memory's included (appdev pitfall
 *     ext/memory-ops-count-as-api-calls).
 *   2026-11-21 — The refusals say what to do: EXTENSION_INACTIVE names aimeat_extension_activate and its
 *     route, EXTENSION_TIMEOUT and API_LIMIT_EXCEEDED name the limit the run had, the manifest field that
 *     sets it and the node's ceiling.
 *   2026-11-21 — An action marked `decision: person`, called by an agent or an ecosystem app, runs
 *     nothing and files one approval request the person allows in person; the outcome is `awaiting`
 *     (services/extension/internal/person-decision.ts). A run inside another run is refused PERSON_DECIDES.
 *   2026-11-20 — The gated app is read through resolveGatedAppRef, so `config.app` named without
 *     `.html` gates the app's roster (services/extension-access/members-only.ts).
 *   2026-11-15 — ctx.files.write of an agent caller without storage:write is refused with the
 *     permission ask (services/permission-ask.ts), as POST /v1/storage refuses it (E2E audit M253).
 *   2026-11-09 — ctx.changed for the caller's run (services/extension/live-changed.ts).
 *   2026-11-08 — One label trail per run, shared by ctx.workspace, ctx.files and ctx.datapackage, so a
 *     package the run publishes keeps the labels of what it read (secaudit2026nov08b round 15).
 *   2026-11-08 — A named refusal answers EXTENSION_REFUSED with the script's code as `reason`, never
 *     the script's code as the response code (instruction audit re-check, round 2).
 *   2026-11-08 — A refusal the script names (`CODE: …`, not a platform code) keeps its code and a 4xx
 *     status instead of EXTENSION_ERROR 500 (extension-access/script-refusal.ts; Lifecycle Central's
 *     CLAIM_CONFLICT read as a node fault in the instruction audit).
 *   2026-11-04 — The running AI job service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveAiJobService (codebase analysis 2026-11-03, item D-i).
 *   v1.5.0 -- 2026-11-01 -- Caller kind `party` with `party`: a person registered to an app runs the
 *     extension that gates that app, and only that one (403 PARTY_NOT_FOR_EXTENSION, the same for an
 *     extension that does not exist), never a priced action (403 PARTY_CANNOT_PAY), with ctx.caller
 *     naming the party and its roster row, and none of the capabilities that act for an account
 *     (services/app-parties/iam-gate.ts; WP9d).
 *   v1.4.3 -- 2026-11-01 -- ctx.datapackage's producer names the extension, for the personal-data check
 *     of a public publish (services/datapackage/personal-guard.ts; plan doc-mvwxcas3dom3, D1.7).
 *   v1.4.2 -- 2026-10-27 -- The seller runs one run's ctx.buy calls start go through a per-run queue,
 *     at most SELLER_RUNS_PER_RUN at once; none is refused (secaudit2026oct26).
 *   v1.4.1 -- 2026-10-25 -- extRef may be `<owner>/<name>`; a bare name is the bare record, else the
 *     caller's own extension of that name (services/component-address.ts; owner namespaces wish,
 *     secaudit2026oct22).
 *   v1.4.0 -- 2026-10-25 -- Every run takes a slot of the node's pool of request-driven runs within the
 *     account's share (services/extension-run-slots.ts; extensions.run_slots, run_slots_per_account);
 *     a full one answers 503 EXTENSION_RUNS_BUSY with retryAfterSec. ctx.buy's seller run is admitted
 *     inside its buyer's slot (secaudit2026oct22, lead 817).
 *   v1.3.0 -- 2026-10-24 -- ctx.buy no longer receives the caller's bearer; the `bearer` argument is
 *     gone. The seller's action runs in-process for the buying extension's GEAI (services/
 *     extension-purchase.ts; secaudit2026oct22, ext-purchase:buy-forwards-outer-caller-bearer).
 *   v1.2.1 -- 2026-10-22 -- ctx.ai is told who wrote the code and who calls: the writer invoking its
 *     own extension starts jobs that read what it may read (ai-jobs/internal/ext-capability.ts attendedReadAs;
 *     secaudit 2026-10, v75).
 *   v1.2.0 — 2026-10-22 — ctx.files and ctx.datapackage ask the node's publish gate about the caller
 *     before a write or a publish makes something public (secaudit 2026-10, v68 and v69).
 *   v1.1.0 — 2026-10-18 — A visitor (caller kind `anonymous`) runs an action the manifest marks public,
 *     with no paywall, a read-only memory and none of the capabilities that act for a person;
 *     ctx.caller says `anonymous` and, for everyone, `adult` and `subscriptions` (Comicland v3 A-7, A-3, A-5).
 *   v1.0.0 — 2026-10-16 — Moved out of routes/extensions/actions.ts and mcp/extensions.ts (QA audit D2-05).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ExtensionRecord } from '../../storage/interface.js';
import type { ExtensionCtx } from './runtime.js';
import type { EmailService } from '../email.js';
import type { CallerKind } from '../caller-context.js';
import type { PaywallResponder } from '../extension-access/metered-response.js';
import type { enforcePaywall as EnforcePaywall } from '../extension-access/paywall.js';
import { applyLockedInput } from '../../models/app-tool-schemas.js';
import { executeExtensionAction } from './runtime.js';
import { emitChange } from '../event-bus.js';
import { makeExtensionFiles } from './internal/files.js';
import { makeExtensionDataPackage, callerPackageReader } from '../datapackage/ext-capability.js';
import { makeLabelTrail } from '../datapackage/label-trail.js';
import { invokingActor } from '../publish-requests/actors.js';
import { logger } from '../../utils/logger.js';
import { redactCredentialText } from '../../utils/redact-credentials.js';
import { getMember, accountOf } from '../app-members/members.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { resolveGatedAppRef } from '../extension-access/members-only.js';
import { buildExtensionCtx, buildExtensionWallet, buildExtensionNotify, buildExtensionEmail, unavailableEmail, sandboxLimits } from './internal/ctx.js';
import { buildExtensionChanged } from './live-changed.js';
import { capabilitiesOfRecord } from '../extension-record/capability-declaration.js';
import { attachExtensionWorkspace, workspaceRefusalFor, type ExtensionWorkspaceCapability } from './internal/workspace.js';
import { maybeExtensionAi } from '../ai-jobs/index.js';
import { nodeContext } from '../node/context.js';
import { watchAccount, type AccountWatch } from '../ai/account-watch.js';
import { takeDesignations } from '../../commerce/beneficiary-designation.js';
import { recordCallDuration } from '../telemetry/call-timing.js';
import { countCapabilityCall } from '../capabilities/record.js';
import { getEncryptionKey } from '../encryption.js';
import { getExtSecretKeys, getInstanceSecretKeys, decryptSecretFields } from '../extension-record/secrets.js';
import { resolveExtensionForCall, splitPinnedName } from '../component-address/versions.js';
import { readAdult, NOT_VERIFIED } from '../account-facts/adult-assurance.js';
import { extensionWithheld, mayCallWithheld } from './withheld.js';
import { activeSubscriptions } from '../../commerce/subscriptions.js';
import { requestExtensionRunSlot, occupyExtensionRunSlot, createRunQueue, SELLER_RUNS_PER_RUN } from '../extension-record/run-slots.js';
import { scriptRefusal, EXTENSION_REFUSED } from '../extension-access/script-refusal.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { permissionAskText } from '../permission-ask.js';
import { isPersonDecision, waitsForPerson, personDecidesText, PERSON_DECIDES } from '../extension-record/decision-mark.js';
import { askPersonToDecide } from './internal/person-decision.js';
import { wherePersonDecides } from './internal/decision-where.js';
import { purchasesForCall } from '../../commerce/product-sale.js';
import { extensionFnBuilder } from './ai-fn-hook.js';
import { appFilesWriteAsk } from './files-write-keep.js';
import { callerScopeAsks, callsOwnCode } from './internal/caller-scope-ask.js';
import { attachExtensionPerson } from './internal/person-data.js';
import { pricedAppToolsFor } from '../extension-access/priced-binding.js';
import { appNameContext, appOfGrant } from '../component-address/app-name-context.js';
import { extensionOff } from '../feature-switch/shipped.js';

/**
 * What kind of principal runs the action: the caller object's kind (services/caller-context.ts), or
 * `party`, a person registered to an app with no account here (services/app-parties/iam-gate.ts).
 */
export type InvokeCallerKind = CallerKind | 'party';

/** Who runs the action. Built by the surface from its own session, once. */
export interface ExtensionInvokeCaller {
  /** The resolved principal: whose namespace the call runs in and who pays. A party's identity for a party. */
  gaii: string;
  /** Who acted, for the money path: a hosted app's GEAI where `gaii` is its owner (callerPrincipal). */
  metered: string;
  /** The bare account name the principal acts for. A party acts for no account: its identity again. */
  owner: string;
  /** What kind of principal it is. */
  kind: InvokeCallerKind;
  roles: string[];
  /** What this credential may do, as the token granted it: the list requireScope reads. */
  scopes: string[];
  /** The hosted app grant behind the session, which needs an explicit permission to spend. */
  appGrantId?: string | null;
}

export type ExtensionInvokeOutcome =
  /** The call delivered. `result` has the provider's designation key removed. */
  | { kind: 'ok'; result: unknown; extName: string }
  /** Refused or failed before or during the run. `keepMessage`: the text is the extension author's
   *  answer and passes the 500 text filter (middleware/internal-error-text.ts). */
  | { kind: 'refused'; status: number; code: string; message: string; keepMessage?: boolean;
      /** With EXTENSION_REFUSED: the code the script named, which the caller reads as details.reason. */
      reason?: string;
      /** A retryable refusal (the run slots are full): the seconds a Retry-After carries. */
      retryAfterSec?: number }
  /** The paywall refused and has written its answer into the surface's responder. */
  | { kind: 'paywall' }
  /** The action is the person's decision and the caller an agent or an ecosystem app: nothing ran,
   *  one approval request waits for the person (person-decision.ts). The surface answers 202 with `body`. */
  | { kind: 'awaiting'; body: Record<string, unknown> };

/**
 * Whether a sandbox run ended by running out of time. QuickJS reports its interrupt as
 * `interrupted`; runtime.ts says `Script execution timed out` when it ended the thread itself.
 */
function isSandboxTimeout(message: string): boolean {
  return message.includes('Script execution timed out') || /\binterrupted\b/.test(message);
}

/** Which producer a data package descriptor records for this caller; 'manual' is the word for a
 *  person doing it themselves. */
function producerKindOf(kind: CallerKind): 'app' | 'agent' | 'manual' {
  if (kind === 'app' || kind === 'ecosystem') return 'app';
  if (kind === 'agent') return 'agent';
  return 'manual';
}

/** What a surface hands invokeExtensionAction. */
export interface ExtensionInvokeArgs {
  config: AimeatConfig;
  storage: Storage;
  /** services/extension-access/paywall.ts enforcePaywall, passed in by the surface. */
  enforcePaywall: typeof EnforcePaywall;
  /** `name`, `<owner>/<name>`, either with `@version`. */
  extRef: string;
  /**
   * `extRef` is the stored name of a record the caller of this function found and checked already: the run
   * uses that record and reads the name for nobody. Set by code that resolved it (a capability's invoke, a
   * purchase, an approved decision, a function's body), never from a header or a body of a request.
   */
  storedName?: boolean;
  /** The name a 404 gives when the extension is kept from the caller and the path held more than `extRef`. */
  unknownRef?: string;
  /** Run against this instance of the extension: its own config and namespace `ext:{name}.{id}`. */
  instanceId?: string;
  actionId: string;
  /**
   * The published app the request's page is, `owner/file.html`, from its Origin or Referer
   * (services/component-address/app-name-context.ts). It only says whose name a plain `extRef` is, and only when
   * the session names no app of its own; nothing is allowed because of it.
   */
  fromApp?: string | null;
  /** The HTTP method the request came with; an action declaring another method is refused. Omitted
   *  on a surface without methods (MCP), where every action is callable. */
  method?: string;
  input: Record<string, unknown>;
  caller: ExtensionInvokeCaller;
  paywall: { res: PaywallResponder; payToken?: string; internalPass?: string; namedAppTool?: string };
  correlationId?: string | null;
  /** The mail service; without one the node's own (nodeContext().email) is used, and only a node
   *  with none makes ctx.email answer false and log why. */
  emailService?: EmailService;
  /**
   * Whose share of the node's run slots this run takes (services/extension-record/run-slots.ts): the
   * caller's account by default, `visitor:<address>` for a visitor. 'inherited' for a run started
   * inside another run (ctx.buy's seller action), which runs within the slot its buyer holds.
   */
  admission?: { account: string } | 'inherited';
  /**
   * Set with caller kind `party`: the person registered to an app, verified by the surface
   * (services/app-parties/iam-gate.ts). The run is refused for every extension that does not gate
   * `appId`, and for a priced action.
   */
  party?: { appId: string; appOwner: string; ref: string; name: string; displayName: string };
  /**
   * The purchase ids the call presented (the header X-AIMEAT-Purchases, routes/extensions/actions.ts).
   * The run reads the paid ones of the app the extension gates as ctx.caller.purchases.
   */
  purchases?: string[];
  /**
   * The chain of AI functions this run is the body of (services/ai-functions/body-extension.ts): its
   * ctx.ai.fn calls are held to the function's declared calls and locks. Opaque here.
   */
  functionChain?: unknown;
  /**
   * The action as the caller checked it: the run goes ahead only when the definition it resolves and
   * runs passes this, else it answers 409 ACTION_CHANGED and runs nothing. For a caller that checked the
   * action before calling (an approved decision), so a definition replaced in between never runs.
   */
  expectAction?: (action: ExtensionRecord['actions'][number]) => boolean;
}

/** ctx.ai with ctx.ai.fn beside start and result, when the AI function service registered its builder. */
function withFunctionCall(
  ai: ExtensionCtx['ai'],
  args: { extName: string; installerGhii: string; asPrincipal?: string; chain?: unknown; caller?: { gaii: string; kind: string; scopes?: string[] }; account?: AccountWatch },
): ExtensionCtx['ai'] {
  const build = extensionFnBuilder();
  return ai && build ? { ...ai, fn: build(args) } : ai;
}

/**
 * The hosted app a call came from, as `owner/file.html` (the owner a bare account name), for
 * ctx.caller.app. Read from the app grant's record by the id the verified session carries
 * (`req.auth.app_grant`), never from anything the request sends. Null unless the caller is an app
 * grant: a run inside another run is the seller's, not the app's, and a grant that is gone, revoked,
 * another account's or unreadable names no app. The session check refuses a revoked grant before
 * this (auth/credential-revoked.ts); the read here is what makes the value the grant's own.
 */
async function callingAppOf(
  storage: Storage, caller: ExtensionInvokeCaller, admission: ExtensionInvokeArgs['admission'],
): Promise<string | null> {
  if (admission === 'inherited' || caller.kind !== 'app' || !caller.appGrantId) return null;
  return appOfGrant(storage, caller.appGrantId, caller.owner);
}

/** The one answer a party gets for an extension that is not its app's member check, or does not exist. */
const PARTY_NOT_FOR_EXTENSION = {
  kind: 'refused' as const, status: 403, code: 'PARTY_NOT_FOR_EXTENSION',
  message: 'This sign-in works only with the member check of the app it was made for.',
};

/**
 * Run one extension action as `caller`. Never throws for a refusal or a script failure; an error the
 * sequence did not expect (a storage failure) propagates to the surface's own error handler.
 *
 * The run takes a slot of the node's pool of request-driven runs first, within the account's share
 * (extensions.run_slots, extensions.run_slots_per_account). A full share answers 503
 * EXTENSION_RUNS_BUSY with `retryAfterSec`, before anything else is read or charged (lead 817); on a
 * full pool the call waits its turn first, for at most ten seconds (run-slots.ts).
 */
export async function invokeExtensionAction(args: ExtensionInvokeArgs): Promise<ExtensionInvokeOutcome> {
  if (args.admission === 'inherited') return invokeAdmitted(args);
  const account = args.admission?.account ?? ownerGhiiOf(args.caller.gaii);
  const slot = await requestExtensionRunSlot(args.config, account);
  if (!slot.ok) return { kind: 'refused', status: 503, code: slot.code, message: slot.message, retryAfterSec: slot.retryAfterSec };
  try {
    return await invokeAdmitted(args);
  } finally {
    slot.release();
  }
}

async function invokeAdmitted(args: ExtensionInvokeArgs): Promise<ExtensionInvokeOutcome> {
  const { config, storage, caller, instanceId, actionId } = args;
  // A person registered to an app: the surface verified it and names its app (services/app-parties/iam-gate.ts).
  const party = caller.kind === 'party' ? args.party ?? null : null;
  if (caller.kind === 'party' && (!party || instanceId)) return PARTY_NOT_FOR_EXTENSION;
  // A plain name is read for the caller, or for the app whose code wrote it, with the caller as its
  // visitor (services/component-address/address.ts). A party has no extensions of its own and signed in to one app.
  const callingApp = await callingAppOf(storage, caller, args.admission);
  const writtenIn = party ? party.appId : callingApp ?? args.fromApp ?? null;
  const account = party || caller.kind === 'anonymous' ? null : caller.owner;
  const resolved = await resolveExtensionForCall(storage, args.extRef,
    (writtenIn ? appNameContext({ storage, config }, writtenIn, account) : null) ?? (party ? party.appOwner : account),
    { storedName: args.storedName });
  const extName = resolved.name;
  // The caller's organism workspace, when the manifest declares it. Declared before the run so a
  // failure can tell a workspace refusal from a script error.
  let wsCap: Partial<ExtensionWorkspaceCapability> = {};
  const label = instanceId ? `${extName}/${instanceId}/${actionId}` : `${extName}/${actionId}`;

  // A party runs only the extension that gates its own app, and learns nothing about any other:
  // a missing extension and somebody else's answer the same, before the status or an action is read.
  if (party && (!resolved.ok || await resolveGatedAppRef(storage, resolved.ext) !== party.appId)) return PARTY_NOT_FOR_EXTENSION;
  // A closed account's extension, and one decided against, answers as a name nobody has, except to who
  // holds a right to the call (./withheld.ts). The answer names the extension as the caller wrote it, never its stored name.
  const installer = resolved.ok ? resolved.ext.installedBy : resolved.reason === 'version' ? (await storage.getExtension(extName))?.installedBy : null;
  if (installer && extensionWithheld({ name: extName, installedBy: installer }) && !(resolved.ok && await mayCallWithheld({ storage, config }, resolved.ext, actionId, {
    gaii: caller.metered ?? caller.gaii, bare: caller.kind === 'anonymous' || !!party,
    payToken: args.paywall.payToken, internalPass: args.paywall.internalPass, purchases: args.purchases,
  }))) {
    return party ? PARTY_NOT_FOR_EXTENSION
      : { kind: 'refused', status: 404, code: 'NOT_FOUND', message: `Extension "${splitPinnedName(args.unknownRef ?? args.extRef).name}" not found` };
  }
  if (!resolved.ok) {
    return { kind: 'refused', status: 404, code: 'NOT_FOUND', message: resolved.reason === 'version'
      ? `Version "${resolved.pinned}" of extension "${extName}" is not kept on this node`
      : `Extension "${extName}" not found` };
  }
  const ext = resolved.ext;
  // The operator's switch, before the status: activating it would not help the caller.
  const off = await extensionOff(storage, config, ext);
  if (off) return { kind: 'refused', status: off.status, code: off.code, message: off.message };
  if (ext.status !== 'active') {
    return {
      kind: 'refused', status: 503, code: 'EXTENSION_INACTIVE',
      message: `Extension "${extName}" is not active. Its installer switches it on with aimeat_extension_activate (POST /v1/extensions/${encodeURIComponent(ext.name)}/activate), or installs with activate: true; the app tools bound to its actions answer from then on.`,
    };
  }
  // Nobody signed in: only an action the manifest marks public, priced at nothing, runs for them.
  const visitor = caller.kind === 'anonymous';
  if (visitor) {
    const target = ext.actions.find(a => a.id === actionId);
    if (!target?.public || (target.tollMorsels ?? 0) > 0 || target.commercial?.payMoney || target.commercial?.plans?.length) {
      return { kind: 'refused', status: 401, code: 'UNAUTHORIZED', message: 'Sign in to use this action.' };
    }
  }
  // A party holds no wallet and no subscription, so it runs only an action priced at nothing.
  if (party) {
    const target = ext.actions.find(a => a.id === actionId);
    if (target && ((target.tollMorsels ?? 0) > 0 || target.commercial?.payMoney || target.commercial?.plans?.length)) {
      return { kind: 'refused', status: 403, code: 'PARTY_CANNOT_PAY', message: 'This action has a price, and a person registered to the app has no account to pay from.' };
    }
  }
  // Nobody signed in, or a person with no account here: the run acts for no account (see below).
  const bare = visitor || !!party;
  // The same action sold as an app tool (a money price or a pacing amount) costs what the tool costs,
  // as the paywall charges a signed-in caller (paywall.ts 3.5) and the app-tool route refuses a
  // visitor (paceFreeToolUse). Neither a visitor nor a party holds a wallet to pay it, so both are
  // refused as for an action priced in its own manifest; an action no tool sells runs as before
  // (security review portion 27, C3).
  if (bare && ext.actions.some(a => a.id === actionId)
    && (await pricedAppToolsFor(storage, `${ext.installedBy}@${config.nodeId}`, ext.name, actionId)).length) {
    return visitor
      ? { kind: 'refused', status: 401, code: 'UNAUTHORIZED', message: 'Sign in to use this action: it is sold as an app tool, and its price or pacing is paid from an account.' }
      : { kind: 'refused', status: 403, code: 'PARTY_CANNOT_PAY', message: 'This action is sold as an app tool, and a person registered to the app has no account to pay from.' };
  }

  // The caller's standing in the app this extension gates, resolved BEFORE the sandbox. A gate needs
  // the role, but the roster is private and must stay that way, so the node reads it here rather
  // than opening a lookup the sandbox could call. An extension declares which app it gates with
  // `config: { app: owner/file.html }`; without that it gets null and keeps its own membership model.
  // A party's row is keyed by its identity (services/app-parties/service.ts verifyLink), which
  // accountOf keeps whole, so it never reads as the app's owner.
  const gatedApp = visitor ? null : await resolveGatedAppRef(storage, ext);
  const callerAccount = accountOf(caller.gaii);
  const isAppOwner = !party && !!gatedApp && callerAccount === (gatedApp.split('/')[0] ?? '').toLowerCase();
  const appMember = gatedApp && !isAppOwner ? await getMember(storage, gatedApp, party ? party.ref : callerAccount) : null;
  // Verified adult yes or no, for an extension that serves adult content (services/account-facts/adult-assurance.ts):
  // the account holder's, whichever of their principals called; never anything about a visitor or a party.
  const adult = bare ? NOT_VERIFIED : await readAdult(storage, ownerGhiiOf(caller.gaii));
  // The caller's running subscriptions to this extension's plans (commerce/subscriptions.ts), sold by the
  // account that installed it: a namesake another account had here before is another extension.
  const subscriptions = bare ? [] : await activeSubscriptions(storage, ownerGhiiOf(caller.gaii), ext.name, Date.now(), ext.installedBy);
  // The paid purchases the call presented, of the app this extension gates (commerce/product-sale.ts).
  // Read for a visitor too: a buyer needs no account, and the purchase id is what they hold.
  const purchaseApp = args.purchases?.length ? (gatedApp ?? await resolveGatedAppRef(storage, ext)) : null;
  const purchases = purchaseApp ? await purchasesForCall(storage, config, purchaseApp, args.purchases ?? []) : [];

  let instanceConfig: Record<string, unknown> | undefined;
  if (instanceId) {
    const instance = await storage.getExtensionInstance(extName, instanceId);
    if (!instance) {
      return { kind: 'refused', status: 404, code: 'NOT_FOUND', message: `Instance "${instanceId}" not found for extension "${extName}"` };
    }
    if (instance.status !== 'active') {
      return { kind: 'refused', status: 503, code: 'INSTANCE_INACTIVE',
        message: `This copy of "${extName}" is switched off. Turn it on in Settings & Controls > Extensions and try again.` };
    }
    instanceConfig = instance.config;
  }

  const action = ext.actions.find(a => a.id === actionId);
  if (!action) {
    return { kind: 'refused', status: 404, code: 'NOT_FOUND', message: `Action "${actionId}" not found in extension "${extName}"` };
  }
  // The definition a caller checked before it asked for this run (a person's approved decision,
  // publish-decisions/internal/apply-extension-decision.ts): the run uses this very record, so a definition
  // that no longer passes the check runs nothing.
  if (args.expectAction && !args.expectAction(action)) {
    return { kind: 'refused', status: 409, code: 'ACTION_CHANGED', message: `Action "${actionId}" of extension "${extName}" changed after it was checked; nothing ran.` };
  }
  if (args.method && action.method !== 'POST' && action.method !== args.method) {
    return { kind: 'refused', status: 405, code: 'METHOD_NOT_ALLOWED', message: `Action "${actionId}" requires ${action.method}, got ${args.method}` };
  }

  // The person's own decision (`decision: person`): an agent's or an ecosystem app's call runs nothing
  // and is charged nothing. It files one request the person allows with one press, signed in
  // themselves, and the node then runs it as theirs (person-decision.ts). A run inside another run
  // (ctx.buy) has nobody to ask and is refused. Before the paywall, so nothing is taken.
  if (isPersonDecision(action) && waitsForPerson(caller.kind)) {
    if (args.admission === 'inherited') {
      return { kind: 'refused', status: 403, code: PERSON_DECIDES,
        message: personDecidesText(extName, action.id, await wherePersonDecides(config, storage, ext), 'another extension\'s run does not make it') };
    }
    const asked = await askPersonToDecide({ storage, config }, {
      ext, extRef: resolved.pinned ? `${extName}@${resolved.pinned}` : extName, instanceId, action, input: args.input, caller,
    });
    return asked.ok ? { kind: 'awaiting', body: asked.body } : { kind: 'refused', status: asked.status, code: asked.code, message: asked.message };
  }

  // Per-call paywall: owner-free / anti-abuse toll / priced payment (services/extension-access/paywall.ts).
  // Cross-owner invocation is intended (an extension is a sellable capability), so the paywall is
  // what makes it safe: the owner and their own principals are free, everyone else pays or holds an
  // entitlement.
  // A visitor's action has no price and no toll (checked above and at install), so nothing is charged;
  // a party's neither (checked above).
  const pay = bare ? { ok: true as const } : await args.enforcePaywall({
    config, storage, ext, action, callerGaii: caller.metered, res: args.paywall.res,
    payToken: args.paywall.payToken, internalPass: args.paywall.internalPass, namedAppTool: args.paywall.namedAppTool,
    session: { roles: caller.roles, scopes: caller.scopes, appGrantId: caller.appGrantId ?? null },
    input: args.input,
  });
  if (!pay.ok) return { kind: 'paywall' };
  // A call settled on an app-tool contract runs with the fields that product fixes laid over the
  // caller's input, as the app-tool route runs it (paywall.ts 3.5, models/app-tool-schemas.ts).
  const runInput = 'lockedInput' in pay && pay.lockedInput ? applyLockedInput({ lockedInput: pay.lockedInput }, args.input) : args.input;

  try {
    // Extension memory: `ext:{name}` (or `ext:{name}.{instanceId}`), no owner suffix, because apps
    // read it with getPublic('ext:{name}', key) without knowing the owner.
    const extMemoryOwner = instanceId ? `ext:${ext.name}.${instanceId}` : `ext:${ext.name}`;
    // The caller's organism workspace, as the caller, with the caller's own scopes deciding the
    // authority question the way requireScope would (services/extension/internal/workspace.ts). Each consumer
    // gets its own copy of the lists, so nothing the script does to ctx.caller reaches them.
    // One label trail for the run: what ctx.workspace, ctx.files and ctx.datapackage read, so a package
    // the run publishes keeps those labels (services/datapackage/label-trail.ts).
    const trail = makeLabelTrail({ storage, config });
    if (!bare) {
      wsCap = attachExtensionWorkspace({ config, storage, ext, actionId: action.id,
        caller: { gaii: caller.gaii, owner: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes] }, trail });
    }
    const callerView: ExtensionCtx['caller'] = {
      gaii: caller.gaii, owner: caller.owner, roles: [...caller.roles],
      // An extension action is one route for every action there will be, so a script that must
      // hold a scope word can only do it from here.
      scopes: [...caller.scopes],
      member: appMember,
      isAppOwner,
      anonymous: visitor,
      adult: { ...adult },
      subscriptions,
      purchases: purchases.map(p => ({ purchase: p.purchase, product: p.product, refs: p.refs, uses: p.uses, valid_until: p.valid_until, test: p.test })),
      // A person registered to the app: who it is, never the owner and never anonymous.
      ...(party ? { party: { ref: party.ref, name: party.name, displayName: party.displayName, app: party.appId } } : {}),
      // The hosted app behind an app grant, from the grant record; null for every other caller.
      app: callingApp,
    };
    // A visitor's run reads the extension's memory and may fetch. Everything that acts for a person
    // (their wallet, files, data packages, workspace, notifications, mail, purchases, AI jobs billed
    // to the installer) is left out, and the memory refuses writes (Comicland v3 A-7). A party's run
    // is built the same way, except that the extension's memory takes its writes: the party is a
    // known person of the app, and an IAM extension may keep what it decided about it.
    const sellerRuns = createRunQueue(SELLER_RUNS_PER_RUN);
    // An app grant's or an ecosystem app's ctx.files.write asks storage:write (F-c93e56827c).
    const appWriteAsk = bare ? undefined : await appFilesWriteAsk(storage, config.nodeId, caller);
    // What a file read and a package publish ask of this caller, as GET /v1/pub and POST /v1/datapackages do.
    const asks = bare ? {} : callerScopeAsks(config.baseUrl, ext, action.id, caller, callerView.app ?? null);
    // An account's caller: the branch below runs only when `bare` is false, so the kind is never `party`.
    const account = { ...caller, kind: caller.kind as CallerKind };
    const mailService = args.emailService ?? nodeContext().email ?? undefined;
    // Who pays for ctx.ai, watched from here: a script still running when that account is erased starts
    // no further model call. Read only for an extension that has the capability `ai`.
    const installer = !bare && capabilitiesOfRecord(ext).ai ? watchAccount(storage, `${ext.installedBy}@${config.nodeId}`) : undefined;
    const ctx: ExtensionCtx = bare ? buildExtensionCtx({
      config, storage, extMemoryOwner,
      extension: { name: ext.name, owner: ext.installedBy },
      capabilities: capabilitiesOfRecord(ext),
      caller: callerView,
      extConfig: decryptSecretFields(ext.config, getExtSecretKeys(ext), getEncryptionKey(config), { extension: ext.name }),
      instance: instanceId ? {
        id: instanceId,
        config: decryptSecretFields(instanceConfig ?? {}, getInstanceSecretKeys(ext), getEncryptionKey(config), { extension: ext.name, instance: instanceId }),
      } : undefined,
      logPrefix: instanceId ? `[ext:${ext.name}:${instanceId}:${party ? 'party' : 'visitor'}]` : `[ext:${ext.name}:${party ? 'party' : 'visitor'}]`,
      visitor,
    }) : buildExtensionCtx({
      config, storage, extMemoryOwner,
      extension: { name: ext.name, owner: ext.installedBy },
      capabilities: capabilitiesOfRecord(ext),
      workspace: wsCap.workspace,
      caller: callerView,
      // Secret config fields are decrypted for the field they are bound to, just before the VM.
      extConfig: decryptSecretFields(ext.config, getExtSecretKeys(ext), getEncryptionKey(config), { extension: ext.name }),
      instance: instanceId ? {
        id: instanceId,
        config: decryptSecretFields(instanceConfig ?? {}, getInstanceSecretKeys(ext), getEncryptionKey(config), { extension: ext.name, instance: instanceId }),
      } : undefined,
      logPrefix: instanceId ? `[ext:${ext.name}:${instanceId}]` : `[ext:${ext.name}]`,
      wallet: buildExtensionWallet({ config, storage, callerGaii: caller.gaii, extName: ext.name, ...(instanceId ? { trackingScope: instanceId } : {}) }),
      // A public file or package asks the node's publish gate about the caller, as the upload and
      // data package routes do (services/publish-requests/actors.ts; secaudit 2026-10, v68 and v69).
      files: makeExtensionFiles({ config, storage, callerGaii: caller.gaii, callerOwner: caller.owner, callerRoles: [...caller.roles], callerScopes: [...caller.scopes], extName: ext.name,
        publishers: [invokingActor(storage, config.nodeId, account)], trail,
        // A file write asks storage:write, as POST /v1/storage does. An agent without it is refused
        // with the permission ask that gives its person the one-press address (E2E audit M253).
        // An app grant and an ecosystem app are asked the same word, from the scopes their own grant
        // carries, except an app published before the rule (F-c93e56827c; files-write-keep.ts); their
        // refusal names who adds it, since no one-press page serves them.
        ...(caller.kind === 'agent' && !scopeIsCovered(caller.scopes, 'storage:write') ? {
          writeScopeAsk: permissionAskText({ baseUrl: config.baseUrl, agentGaii: caller.gaii, tool: `the extension action ${ext.name}/${action.id}`, words: ['storage:write'] }),
        } : appWriteAsk ? { writeScopeAsk: appWriteAsk } : {}),
        ...(asks.read ? { readScopeAsk: asks.read } : {}) }),
      // Data packages land in the OWNER's namespace whichever principal called, so one package has
      // one permanent address; `producedBy` still records the exact principal.
      datapackage: makeExtensionDataPackage({
        config, storage,
        ownerGhii: ownerGhiiOf(caller.gaii),
        // `extension` links the publish to the data maps of the apps that name this extension
        // (services/datapackage/personal-guard.ts); it is not stored.
        producedBy: { gaii: caller.gaii, kind: producerKindOf(account.kind), ref: `${ext.name}/${action.id}`, extension: ext.name },
        publishers: [invokingActor(storage, config.nodeId, account)],
        trail,
        // The owner's own extension, called by the owner or by a program of the owner's own, reads as the
        // owner in person; every other run reads as the caller's own credential may (ext-capability.ts).
        ...callerPackageReader(ext.installedBy, caller, callsOwnCode(ext.installedBy, caller, callerView.app ?? null)),
        ...(asks.publish ? { publishScopeAsk: asks.publish } : {}),
      }),
      // The person's own memory and files, declared by the manifest and allowed by the person: in a
      // purchased run the buying account's (person-data.ts).
      person: attachExtensionPerson({ config, storage, ext, actionId: action.id, caller, purchased: args.admission === 'inherited', trail }),
      // Background model calls are billed to the INSTALLER, read from the record, never the caller.
      ai: withFunctionCall(maybeExtensionAi({
        service: nodeContext().aiJobs, extName: ext.name, extOwner: ext.installedBy,
        nodeId: config.nodeId, createdBy: caller.gaii,
        // The code's writer invoking its own extension: its jobs read what it may read (v75).
        installedByPrincipal: ext.installedByPrincipal, caller, account: installer,
      }), {
        // ctx.ai.fn, as the installer like ctx.ai.start; the code's writer invoking its own extension runs as itself.
        extName: ext.name, installerGhii: `${ext.installedBy}@${config.nodeId}`,
        ...(ext.installedByPrincipal?.includes('#') && ext.installedByPrincipal === caller.gaii ? { asPrincipal: caller.gaii } : {}),
        ...(args.functionChain !== undefined ? { chain: args.functionChain } : {}),
        caller: { gaii: caller.gaii, kind: caller.kind, scopes: caller.scopes }, account: installer,
      }),
      buy: async (appRef: string, tool: string, buyInput?: Record<string, unknown>) => {
        const { buyForExtension } = await import('./internal/purchase.js');
        return buyForExtension({
          config, storage, extName: ext.name, extOwner: ext.installedBy,
          appRef, tool, input: buyInput ?? {},
          // The seller's action runs in-process through this same sequence, for the buying
          // extension's own GEAI; no session of this caller goes with it (secaudit2026oct22).
          // At most SELLER_RUNS_PER_RUN at once for this run, the rest queued (secaudit2026oct26).
          // The seller run counts in the run pool and the buying owner's share from when it leaves the
          // queue until it ends, never refused for it (run-slots.ts occupyExtensionRunSlot): a purchase
          // waiting in the queue holds no slot.
          runSellerAction: (run) => sellerRuns(async () => {
            const release = occupyExtensionRunSlot(run.slotAccount);
            try {
              return await invokeExtensionAction({
                config, storage, enforcePaywall: args.enforcePaywall, emailService: args.emailService,
                // The record the purchase was checked and charged for (purchase.ts sellerExtensionTarget).
                extRef: run.extRef, storedName: true, actionId: run.actionId, method: 'POST', input: run.input,
                caller: run.caller, paywall: { res: run.res, internalPass: run.internalPass },
                // Admitted as part of this run: taking a slot the refusing way could refuse a purchase mid-run.
                admission: 'inherited',
              });
            } finally {
              release();
            }
          }),
          correlationId: args.correlationId ?? null,
        });
      },
      notify: buildExtensionNotify({
        storage, config, extName: ext.name, recipientOwner: caller.owner,
      }),
      changed: buildExtensionChanged({ config, extName: ext.name, extOwner: ext.installedBy, callerOwner: caller.owner }),
      // The surface's mail service, else the node's own (services/node/context.ts), the one object
      // the REST router is handed: an action that mails sends alike over REST, MCP, a person's approved
      // decision and an AI function's body (security review portion 27, C1). Over MCP it answered false.
      email: mailService
        ? buildExtensionEmail({ storage, config, extName: ext.name, extConfig: ext.config, ownerName: caller.owner, emailService: mailService })
        // No mail service on this node. Refusing with a logged false is the behaviour every
        // extension was written against; an absent capability would be a TypeError in the guest.
        : unavailableEmail(ext.name, 'no mail service on this node'),
    });

    const limits = sandboxLimits(ext.limits, config);
    let result: unknown;
    // Time the DELIVERY, not the gate: a provider can only commit to a service level from what was
    // actually measured (call-timing.ts).
    const startedAt = Date.now();
    try {
      result = await executeExtensionAction(action.scriptContent, ctx, runInput, limits);
    } catch (execErr) {
      if (pay.refund) await pay.refund();   // never keep payment for a call that did not deliver
      throw execErr;
    }
    recordCallDuration(storage, `${ext.installedBy}@${config.nodeId}`, ext.name, action.id, Date.now() - startedAt);
    // The capability registry's call count, when the node counts direct calls (off by default).
    if (config.capabilityCallCounting) void countCapabilityCall(storage, `ext:${ext.name}:${action.id}`, true, Date.now() - startedAt);

    // The call delivered, so whoever the provider owes a share of it is booked, out of the provider's
    // own cut. The designation key is stripped before the buyer sees it, EXCEPT on an internal hop,
    // where the upstream route holds the settlement and is the only one that can accrue it.
    const shared = pay.upstream ? { designations: [], result } : takeDesignations(result);
    if (pay.accrue) await pay.accrue(shared.designations);
    emitChange('extensions');
    return { kind: 'ok', result: shared.result, extName };
  } catch (err) {
    const message = (err as Error).message;
    logger.error(`Extension action failed: ${label}`, { error: message, caller: caller.gaii });
    // A workspace refusal the script let through is the SERVICE's answer and keeps its status and code.
    const wsRefusal = workspaceRefusalFor(err, wsCap);
    if (wsRefusal) return { kind: 'refused', status: wsRefusal.status, code: wsRefusal.code, message: `Action "${actionId}" refused: ${wsRefusal.message}` };
    // The limit is named, and where it comes from: the manifest's `limits`, under the node's ceiling.
    const ran = sandboxLimits(ext.limits, config);
    if (isSandboxTimeout(message)) {
      return {
        kind: 'refused', status: 500, code: 'EXTENSION_TIMEOUT', keepMessage: true,
        message: `Action "${actionId}" timed out after ${ran.timeoutMs} ms, its time limit. The manifest's limits.timeout_ms sets it, up to this node's ceiling of ${config.extensionTimeoutMs} ms; work that takes longer belongs in a schedule or a background job.`,
      };
    }
    if (message.includes('API call limit exceeded')) {
      return {
        kind: 'refused', status: 500, code: 'API_LIMIT_EXCEEDED',
        message: `Action "${actionId}" exceeded API call limit: more than ${ran.maxApiCalls} ctx calls in one run. Every ctx call counts, each ctx.memory.get, set, list and delete included. The manifest's limits.max_api_calls sets it, up to this node's ceiling of ${config.extensionMaxApiCalls}; write many records with one ctx.workspace.publishRecords call instead of one call each, and keep a collection in one ctx.memory key rather than one key per item.`,
      };
    }
    // A refusal the script named (`CLAIM_CONFLICT: …`) is the caller's to act on, not a node fault.
    // The code stays the node's own; the script's code is the reason.
    const named = scriptRefusal(message);
    if (named) return { kind: 'refused', status: named.status, code: EXTENSION_REFUSED, reason: named.reason, message: `Action "${actionId}" refused: ${redactCredentialText(message)}`, keepMessage: true };
    // The script's own error is the extension author's answer to the caller, so it passes the 500
    // text filter; credential-shaped text is redacted first.
    return { kind: 'refused', status: 500, code: 'EXTENSION_ERROR', message: `Action "${actionId}" failed: ${redactCredentialText(message)}`, keepMessage: true };
  }
}
