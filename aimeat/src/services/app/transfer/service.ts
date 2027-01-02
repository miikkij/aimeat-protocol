/**
 * @file src/services/app/transfer/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moving an app to another owner: the offer, its answer and the operator's custody (app
 *   space spec §9 and §10, plan Development doc-mxf06bhe66q5, rulings of 2026-12-08). REST
 *   (routes/apps/transfer.ts), the MCP tool and the CLI (through REST) call these functions; the move
 *   itself is steps.ts.
 *
 *   WHO. The owner offers and cancels, in person or through an agent holding `app:write`; an app's own
 *   token never gives its app away. The recipient accepts or declines, the same way. An app in
 *   operator custody is offered, cancelled and given on by any operator account (ruling 1).
 *
 *   AN APP IS NOT PUSHED ON ANYONE. The recipient accepts; an offer expires after the operator's
 *   `apps.transfer_offer_days`. A recipient who already has an app of the same file name is refused at
 *   the offer when the offerer may see that app, and always at the accept, naming the name. The
 *   recipient accepts the offer they read: a changed offer is read again first.
 *
 *   AN ORGANISM'S APP (spec §19). Only an owner or admin of the organism offers it and withdraws the
 *   offer; the responsible person alone is refused unless they are one (rule 2). By default it stays in
 *   the organism: the recipient must be an active member (rule 4), the grants people gave it move with
 *   it (rule 5), and a custody 'organism' ends at the accept. With `keep_organism: false` it moves out:
 *   it is unbound at the accept and its grants are revoked as for any move.
 * @structure offerTransfer · cancelTransfer · declineTransfer · acceptTransfer · listTransfers ·
 *   previewTransfer · moveApp · moveOvertaken · custodyAccountOf · placeInCustody
 * @usage const out = await offerTransfer({ storage, config }, { caller, appId, to: 'bob', choices });
 * @version-history
 *   2027-01-02 — The list of offers is its account's owner's and their agents': an app's own token, an
 *     ecosystem app and a visitor are refused 403.
 *   2026-12-28 — An app a moderator decided against is not given on by its owner: the offer and the accept
 *     answer 403 DECIDED_BY_MODERATOR. Where such an app may move, its reports and decisions move with it
 *     (security review portion 85, D-3).
 *   2026-12-26 — An app kept from strangers answers a caller with no relation to it as an id no app has; the
 *     person it is offered to has one.
 *   2026-12-26 — A decline, and an accept of a stale offer, remove the offer that was read, not one made to
 *     somebody else meanwhile (security review portion 77).
 *   2026-12-26 — An accept moves the app only while both accounts stand: 410 ACCOUNT_GONE when the recipient's
 *     was erased meanwhile, OFFER_STALE when the giver's was. What the accept changes beside the move is in the
 *     move's transaction. An app being deleted is answered OFFER_STALE (security review portion 60).
 *   2026-12-25 — An app the recipient stored while they accepted is answered FILENAME_TAKEN, with nothing
 *     moved and the offer kept; the custody account's likewise ends the hand-on (security review portion
 *     60, F-f324b0eba6).
 *   2026-12-24 — custodyAccountOf: the account apps.custody_account names must be an active operator
 *     (security review, item 45.2).
 *   2026-12-23 — The oldest operator who takes an app in custody, and the operators told of it, are active
 *     accounts (services/operators.ts).
 *   2026-12-23 — The notifications are written in the recipient's language (notices.ts).
 *   2026-12-22 — moveApp takes `formerErased` from the two moves an account's erasure makes.
 *   2026-12-22 — moveApp reads the served own domains again after the move (security review portion 30, F-bf85bf7c4b).
 *   2026-12-17 — An accept names the offer it read (`offered_at`); an offer the owner changed since is
 *     refused 409 OFFER_CHANGED, and an accept that names none is taken only while the offer was never
 *     changed (F-fdcc8dfd91). The same terms offered again change nothing and notify nobody (`repeated`),
 *     changed terms tell the recipient the offer changed (F-fec0967db1). FILENAME_TAKEN is answered at
 *     the offer only for a colliding app the offerer may see (visibility.ts mayViewApp); a private one is
 *     left to the accept, which tells the recipient (F-c6dc170c3b).
 *   2026-12-17 — The preview counts the app's grants with storage listAppGrantsForApp, compared as the
 *     revoke compares, instead of reading every grant of the node (security review portion 24, F-09ff51d90a).
 *   2026-12-16 — The caller test is organism-binding/gate.ts mayActOnAppHolding, the one the binding
 *     service asks; this file held a word-for-word copy (security review portion 23, remark 5).
 *   v1.1.2 — 2026-12-16 — custodyAccountOf asks oldestOperatorAccount (utils/operator-account.ts), the
 *     one rule for "the first operator", with the name as the tie-break.
 *   v1.1.1 — 2026-12-12 — The list of what moves names the app's feedback.
 *   v1.1.0 — 2026-12-08 — An organism's app: the organism's owners and admins offer it, it stays in the
 *     organism with its grants unless `keep_organism` is false; moveApp exported (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { FlagRecord, Storage, OwnerRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { decisionHoldRefusal, standingDecision } from '../../moderation/standing.js';
import { refreshWithheld } from '../../moderation/withheld.js';
import { isOperatorAccount } from '../../../utils/operator-account.js';
import { isAppId } from '../../../utils/app-id.js';
import { logger } from '../../../utils/logger.js';
import { accountsNow, AccountGoneError } from '../../account/late-write.js';
import { accountMark, isSameAccount } from '../../account/mark.js';
import { inSavepoint } from '../../record/tolerant-step.js';
import { activeOperators, chooseCustodyAccount } from '../../operators.js';
import { recordAppAudit } from '../../app-audit/audit.js';
import { changed as domainsChanged } from '../../app-domains/remove-all.js';
import { sendTransferNotice } from './internal/notices.js';
import { AppNameTakenError } from '../../../storage/types/app-moves.js';
import { AppGoneError, REPORTS_STEP, runTransferSteps } from './internal/steps.js';
import { custodySinceOf } from './sweeps.js';
import { appKnownToCaller } from '../../app-rights/stranger-gate.js';
import { isActiveMember, isPersonOrTheirAgent, managesOrganism, mayActOnAppHolding } from '../../app-rights/organism-gate.js';
import { removeSettings } from '../../app-record/organism-binding-records.js';
import { bindingRequestsForOwner } from '../organism-binding/service.js';
import { mayViewApp } from '../../app-access/visibility.js';
import {
  readOffer, writeOffer, removeOffer, removeOfferAsRead, listOffersTo, listOffersFrom, sameTerms,
  TRANSFER_DOMAIN_CHOICES, TRANSFER_OPENING_CHOICES, TRANSFER_FORMER_OWNER_CHOICES,
  type AppTransferChoices, type AppTransferOffer,
} from './internal/offers.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Moved = Awaited<ReturnType<typeof runTransferSteps>>;
export type TransferRefusal = { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): TransferRefusal => ({ ok: false, status, code, message });
const DEFAULT_CHOICES: AppTransferChoices = { domains: 'remove', opening: 'end', formerOwner: 'none' };
const NOTE_MAX = 500;

/** The app of an id, for a caller who may know of it: the refusals after this one name it. */
async function appOf(storage: Storage, caller: CallerContext, appId: string): Promise<AppIdentityRow | TransferRefusal> {
  if (!isAppId(appId)) return refuse(404, 'APP_NOT_FOUND', `"${String(appId).slice(0, 80)}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  const app = await storage.getAppIdentity(appId);
  if (app && (await appKnownToCaller(storage, caller, app) || (!caller.visitor && (await readOffer(storage, appId))?.to.ownerGhii === caller.ownerGhii))) return app;
  return refuse(404, 'APP_NOT_FOUND', `No app has the id ${appId} on this node.`);
}

/** A person, or their agent holding app:write; never an app's own token, a visitor or the anonymous caller. */
const mayAct = mayActOnAppHolding;

const actsAs = (caller: CallerContext, ownerGhii: string): boolean => mayAct(caller) && caller.ownerGhii === ownerGhii;

/** Whether the caller is an operator account acting for an app in operator custody. */
async function operatorFor(caller: CallerContext, app: AppIdentityRow): Promise<boolean> {
  return app.custody === 'operator' && !caller.anonymous && !caller.visitor && caller.kind !== 'app' && await caller.operator();
}

/**
 * For an organism's app: whether the caller is an owner or admin of its organism, and the organism.
 * Null for a personal app (or one whose organism is gone).
 */
async function organismSide(deps: Deps, caller: CallerContext, app: AppIdentityRow) {
  if (!app.organismId) return null;
  const organism = await deps.storage.getOrganism(app.organismId);
  if (!organism) return null;
  return { organism, manager: mayAct(caller) && await managesOrganism(deps.storage, organism, caller.principal, deps.config.nodeId) };
}

const organismAppOnly = (app: AppIdentityRow, name: string, act: string): TransferRefusal =>
  refuse(403, 'ORGANISM_APP', `${app.filename} belongs to the organism ${name}. Only its owners and admins ${act}.`);

/**
 * The moderator's decision that keeps a person's app from being given on, or null. An app in custody, an
 * organism's app and an operator's own may move: the decision moves with them (steps.ts, 'reports and decisions').
 */
async function decisionAgainst({ storage, config }: Deps, app: AppIdentityRow): Promise<FlagRecord | null> {
  if (app.custody || app.organismId) return null;
  const held = await standingDecision(storage, config, 'app', `${app.ownerName}/${app.filename}`);
  return held && !isOperatorAccount(await storage.getOwner(app.ownerName)) ? held : null;
}

/** A decision made while the accept ran: thrown inside the move, so nothing of it is stored. */
class DecidedMeanwhileError extends Error {
  constructor(readonly flagId: string) { super(`flag ${flagId} was decided while the app moved`); }
}

function readChoices(raw: unknown): AppTransferChoices | TransferRefusal {
  const r = raw && typeof raw === 'object' ? raw as Partial<Record<keyof AppTransferChoices, unknown>> : {};
  const pick = <T extends string>(field: keyof AppTransferChoices, list: readonly T[], fallback: T): T | null => {
    const v = r[field];
    if (v === undefined || v === null || v === '') return fallback;
    return (list as readonly unknown[]).includes(v) ? v as T : null;
  };
  const domains = pick('domains', TRANSFER_DOMAIN_CHOICES, DEFAULT_CHOICES.domains);
  const opening = pick('opening', TRANSFER_OPENING_CHOICES, DEFAULT_CHOICES.opening);
  const formerOwner = pick('formerOwner', TRANSFER_FORMER_OWNER_CHOICES, DEFAULT_CHOICES.formerOwner);
  if (!domains) return refuse(400, 'INVALID_INPUT', `choices.domains is one of ${TRANSFER_DOMAIN_CHOICES.join(', ')}.`);
  if (!opening) return refuse(400, 'INVALID_INPUT', `choices.opening is one of ${TRANSFER_OPENING_CHOICES.join(', ')}.`);
  if (!formerOwner) return refuse(400, 'INVALID_INPUT', `choices.formerOwner is one of ${TRANSFER_FORMER_OWNER_CHOICES.join(', ')}.`);
  return { domains, opening, formerOwner };
}

const offerView = (o: AppTransferOffer) => ({
  app_id: o.appId, filename: o.filename, from: o.from.ownerName, to: o.to.ownerName, choices: o.choices,
  ...(o.note ? { note: o.note } : {}), offered_at: o.offeredAt, expires_at: o.expiresAt, ...(o.fromCustody ? { from_custody: true } : {}),
  ...(o.keepOrganism ? { keep_organism: o.keepOrganism } : {}),
});

/**
 * The recipient as an account of this node, and whether they already hold an app of that file name
 * that the offerer may see. A colliding app the offerer may not see (unlisted, hidden, behind a code,
 * for an audience the offerer is not in) is not named to them: the offer is written, and the accept
 * refuses FILENAME_TAKEN to the recipient, who can rename theirs (F-c6dc170c3b).
 */
async function recipientOf(deps: Deps, caller: CallerContext, name: unknown, filename: string, currentOwnerGhii: string): Promise<{ owner: OwnerRecord; ghii: string } | TransferRefusal> {
  const account = typeof name === 'string' ? name.trim() : '';
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(account)) return refuse(400, 'INVALID_INPUT', 'to is the account name of the person the app goes to.');
  const owner = await deps.storage.getOwner(account);
  if (!owner) return refuse(404, 'RECIPIENT_NOT_FOUND', `No account ${account} on this node.`);
  const ghii = `${owner.name}@${deps.config.nodeId}`;
  if (ghii === currentOwnerGhii) return refuse(400, 'INVALID_INPUT', 'The app is already theirs.');
  const theirs = await deps.storage.getApp(ghii, filename);
  const viewer = { ownerName: caller.owner, member: !caller.anonymous && !caller.visitor };
  if (theirs && await mayViewApp(deps.storage, deps.config, viewer, theirs, 'transfer offer')) {
    return refuse(409, 'FILENAME_TAKEN', `${owner.name} already has an app named ${filename}. One of the two is renamed first.`);
  }
  return { owner, ghii };
}

export async function offerTransfer(deps: Deps, ask: { caller: CallerContext; appId: string; to: unknown; choices?: unknown; note?: unknown; keepOrganism?: unknown }) {
  const { storage, config } = deps;
  const app = await appOf(storage, ask.caller, ask.appId);
  if ('ok' in app) return app;
  const side = await organismSide(deps, ask.caller, app);
  const custody = await operatorFor(ask.caller, app);
  if (side && !side.manager) {
    if (ask.caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'Offering an app needs a sign-in.');
    return organismAppOnly(app, side.organism.name || side.organism.id, 'give it to another owner');
  }
  if (!side && !custody && !actsAs(ask.caller, app.ownerGhii)) {
    return refuse(ask.caller.anonymous ? 401 : 403, ask.caller.anonymous ? 'AUTH_REQUIRED' : 'FORBIDDEN',
      app.custody ? 'An app in operator custody is given on by an operator.' : 'Only the app\'s owner, in person or through an agent with app:write, offers it to another owner.');
  }
  const against = await decisionAgainst(deps, app);
  if (against) return decisionHoldRefusal(against);
  const choices = readChoices(ask.choices);
  if ('ok' in choices) return choices;
  const note = typeof ask.note === 'string' ? ask.note.trim().slice(0, NOTE_MAX) : '';
  const rcpt = await recipientOf(deps, ask.caller, ask.to, app.filename, app.ownerGhii);
  if ('ok' in rcpt) return rcpt;
  // An organism's app stays in the organism unless the offer says otherwise; then the recipient is a member (rule 4).
  const keepOrganism = side && ask.keepOrganism !== false ? side.organism.id : undefined;
  if (side && keepOrganism && !(await isActiveMember(storage, side.organism, rcpt.owner.name))) {
    return refuse(409, 'NOT_A_MEMBER', `${rcpt.owner.name} is not a member of ${side.organism.name || side.organism.id}. An organism's app goes to one of its members; to move it out of the organism, send keep_organism: false.`);
  }
  const now = new Date();
  const offer: AppTransferOffer = {
    appId: app.appId, filename: app.filename,
    from: { ownerGhii: app.ownerGhii, ownerName: app.ownerName }, to: { ownerGhii: rcpt.ghii, ownerName: rcpt.owner.name },
    choices, ...(note ? { note } : {}), offeredBy: ask.caller.principal, ...(custody ? { fromCustody: true } : {}),
    ...(keepOrganism ? { keepOrganism } : {}),
    offeredAt: now.toISOString(), expiresAt: new Date(now.getTime() + config.appTransferOfferDays * 86_400_000).toISOString(),
  };
  // The open offer, if any. The same terms again change nothing and tell nobody again (F-fec0967db1);
  // changed terms to the same recipient are a new revision, which an accept naming the offer it read
  // no longer matches, and the recipient is told the offer changed (F-fdcc8dfd91).
  const open = await readOffer(storage, app.appId);
  if (open && sameTerms(open, offer)) return { ok: true as const, offer: offerView(open), repeated: true };
  const changed = !!open && open.to.ownerGhii === offer.to.ownerGhii;
  if (changed) offer.revision = (open!.revision ?? 1) + 1;
  await writeOffer(storage, offer);
  await sendTransferNotice(storage, rcpt.ghii, changed ? 'offer_changed' : 'offered', { from: app.ownerName, app: app.filename, date: offer.expiresAt }, offer.offeredAt);
  return { ok: true as const, offer: offerView(offer) };
}

export async function cancelTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const app = await appOf(deps.storage, ask.caller, ask.appId);
  if ('ok' in app) return app;
  const side = await organismSide(deps, ask.caller, app);
  if (side && !side.manager) return organismAppOnly(app, side.organism.name || side.organism.id, 'withdraw its offer');
  if (!side && !actsAs(ask.caller, app.ownerGhii) && !(await operatorFor(ask.caller, app))) return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, or an operator for an app in custody, withdraws its offer.');
  const offer = await readOffer(deps.storage, app.appId);
  if (!offer) return refuse(404, 'NOT_FOUND', 'This app has no open offer.');
  await removeOffer(deps.storage, app.appId);
  return { ok: true as const, cancelled: true };
}

export async function declineTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const offer = await readOffer(deps.storage, ask.appId);
  if (!offer || !actsAs(ask.caller, offer.to.ownerGhii)) return refuse(404, 'NOT_FOUND', 'You have no open offer of this app.');
  await removeOfferAsRead(deps.storage, offer);
  await sendTransferNotice(deps.storage, offer.from.ownerGhii, 'declined', { to: offer.to.ownerName, app: offer.filename }, offer.offeredAt);
  return { ok: true as const, declined: true };
}

/**
 * True for the two ways a move ends because its people changed something meanwhile: the new owner has an
 * app of that name now, or the app is no longer where it was read. Nothing was moved then. Any other
 * failure of the first step is the node's own, and the callers let it through.
 */
export const moveOvertaken = (err: unknown): err is AppNameTakenError | AppGoneError => err instanceof AppNameTakenError || err instanceof AppGoneError;

/**
 * Run the move of one app to `to`: the steps and the audit entry. `keepGrants` moves the grants with
 * an organism's app that stays in the organism (steps.ts). Throws, with nothing moved, when the app
 * itself could not be moved; moveOvertaken tells the two answers a caller has for that. `within` runs the
 * move inside the caller's own work of the same transaction, such as a hold on the accounts, which is
 * taken before the app's locks. An account erasure holds its account already and passes none.
 */
export async function moveApp(
  deps: Deps, app: AppIdentityRow, to: { ownerGhii: string; ownerName: string }, choices: AppTransferChoices, by: string,
  opts: { keepGrants?: boolean; formerErased?: boolean; within?: (move: () => Promise<Moved>) => Promise<Moved> } = {},
): Promise<Moved> {
  const { storage, config } = deps;
  const listed = await storage.listApps({ ownerGaii: app.ownerGhii, viewerGhii: app.ownerGhii, limit: 1000 });
  const remaining = listed.apps.map(a => a.filename).filter(f => f !== app.filename);
  const from = { ownerGhii: app.ownerGhii, ownerName: app.ownerName };
  const move = async (): Promise<Moved> => {
    const moved = await runTransferSteps({
      storage, config, from, to, filename: app.filename, stableId: app.appId, choices, by, nodeId: config.nodeId,
      fromRef: `${from.ownerName}/${app.filename}`, toRef: `${to.ownerName}/${app.filename}`, remaining,
      ...(opts.keepGrants ? { keepGrants: true } : {}), ...(opts.formerErased ? { formerErased: true } : {}),
    });
    await auditInMove(storage, {
      ownerGhii: to.ownerGhii, filename: app.filename, by, action: 'app.transferred',
      detail: { app_id: app.appId, from: from.ownerName, to: to.ownerName, failed: moved.failed.join(',') || null },
    });
    return moved;
  };
  const result = await storage.transaction(() => (opts.within ? opts.within(move) : move()));
  // Its own domains were moved or removed: the served addresses are read again, here and in the node's
  // other processes, now that the move is committed (F-bf85bf7c4b).
  if (result.done['own domains']) await domainsChanged({ storage, config });
  // What is kept from the public is held in memory by name (services/moderation/withheld.ts): read it again now.
  if (result.done[REPORTS_STEP]) await refreshWithheld();
  return result;
}

/**
 * An audit entry in the move's own transaction, so none is written for a new owner whose account is erased
 * right after the move. In a savepoint: recordAppAudit swallows its failure, which would otherwise leave
 * the whole move marked failed on PostgreSQL. The move stands without the entry, as before.
 */
async function auditInMove(storage: Storage, entry: Parameters<typeof recordAppAudit>[1]): Promise<void> {
  await inSavepoint(storage, () => recordAppAudit(storage, entry))
    .catch((err: unknown) => logger.error('app transfer: an audit entry was not written; the move stands', { filename: entry.filename, action: entry.action, error: String(err) }));
}

/**
 * Accept the offer of one app. `offeredAt` names the offer the recipient read (its `offered_at`): when the
 * owner changed the offer since, the accept is refused OFFER_CHANGED and nothing moves (F-fdcc8dfd91).
 * Without it, the offer is taken only while it was never changed, as an accept was taken before.
 *
 * The app moves only while both accounts are the ones they were at the start (services/account/late-write.ts):
 * a recipient erased meanwhile is answered 410 ACCOUNT_GONE, by the throw, and a giver erased meanwhile
 * OFFER_STALE, because their erasure decided where the app goes.
 */
export async function acceptTransfer(deps: Deps, ask: { caller: CallerContext; appId: string; offeredAt?: unknown }) {
  const { storage } = deps;
  const offer = await readOffer(storage, ask.appId);
  if (!offer || !actsAs(ask.caller, offer.to.ownerGhii)) return refuse(404, 'NOT_FOUND', 'You have no open offer of this app.');
  const accounts = await accountsNow(storage, offer.to.ownerGhii, [offer.from.ownerGhii]);
  const recipient = await accountMark(storage, offer.to.ownerGhii);
  const named = typeof ask.offeredAt === 'string' && ask.offeredAt ? ask.offeredAt : undefined;
  if (named ? named !== offer.offeredAt : (offer.revision ?? 1) > 1) {
    return refuse(409, 'OFFER_CHANGED', `The owner changed this offer after ${named ? 'the one you read' : 'it was first made'}. Read it again (preview or list) and accept with its offered_at, ${offer.offeredAt}, if you still want it.`);
  }
  const app = await storage.getAppIdentity(offer.appId);
  if (!app || app.ownerGhii !== offer.from.ownerGhii) {
    await removeOfferAsRead(storage, offer);
    return refuse(409, 'OFFER_STALE', 'The app changed hands or went away after the offer, so the offer is withdrawn.');
  }
  const taken = () => refuse(409, 'FILENAME_TAKEN', `You already have an app named ${app.filename}. Rename one of the two, then accept.`);
  if (await storage.getAppIdentityByApp(offer.to.ownerGhii, app.filename)) return taken();
  // An organism's app that stays: still bound there, and the recipient still a member (rule 4).
  if (offer.keepOrganism) {
    const organism = app.organismId === offer.keepOrganism ? await storage.getOrganism(offer.keepOrganism) : null;
    if (!organism || !(await isActiveMember(storage, organism, offer.to.ownerName))) {
      await removeOfferAsRead(storage, offer);
      return refuse(409, 'OFFER_STALE', 'The app left the organism, or you are no longer its member, after the offer; so the offer is withdrawn.');
    }
  }
  // Decided against since the offer: the offer waits. The reason is the owner's to read, so it is left out here.
  const against = await decisionAgainst(deps, app);
  if (against) return decisionHoldRefusal({ id: against.id });
  // What the accept changes beside the move is in the same transaction: written after it, it could undo what
  // the new owner's erasure decided about the app, or name the erased account.
  const accepted = async (move: () => Promise<Moved>): Promise<Moved> => {
    const since = await decisionAgainst(deps, app);
    if (since) throw new DecidedMeanwhileError(since.id);
    const moved = await move();
    if (app.custody) await storage.setAppCustody(app.appId, null);
    // An organism's app given out of the organism is unbound; its grants were revoked by the move.
    if (app.organismId && !offer.keepOrganism) {
      await storage.setAppOrganism(app.appId, null);
      await removeSettings(storage, app.appId);
      await auditInMove(storage, {
        ownerGhii: offer.to.ownerGhii, filename: app.filename, by: ask.caller.principal, action: 'app.organism_unbound', detail: { organism: app.organismId, moved_out: true },
      });
    }
    await removeOffer(storage, app.appId);
    return moved;
  };
  let result: Moved;
  try {
    result = await moveApp(deps, app, offer.to, offer.choices, ask.caller.principal, {
      keepGrants: !!offer.keepOrganism, within: move => accounts.write(() => accepted(move)),
    });
  } catch (err) {
    if (err instanceof DecidedMeanwhileError) return decisionHoldRefusal({ id: err.flagId });
    const giverGone = err instanceof AccountGoneError && await isSameAccount(storage, offer.to.ownerGhii, recipient);
    if (!giverGone && !moveOvertaken(err)) throw err;
    // The name is taken and the app is still the offerer's: the offer waits. Otherwise another accept of the
    // same offer took the app, it was deleted or is being deleted, or its owner's account is gone.
    if (err instanceof AppNameTakenError && (await storage.getAppIdentity(app.appId))?.ownerGhii === offer.from.ownerGhii) return taken();
    return refuse(409, 'OFFER_STALE', 'The app changed hands or went away while you accepted, so this accept moved nothing.');
  }
  await sendTransferNotice(storage, offer.from.ownerGhii, 'accepted', { to: offer.to.ownerName, app: app.filename }, offer.offeredAt);
  return { ok: true as const, app_id: app.appId, app: `${offer.to.ownerName}/${app.filename}`, moved: result.done, failed: result.failed };
}

export async function listTransfers(deps: Deps, ask: { caller: CallerContext; limit?: number; after?: string }) {
  if (ask.caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'Offers are read signed in.');
  if (!isPersonOrTheirAgent(ask.caller)) return refuse(403, 'FORBIDDEN', 'The offers of an account are read by its owner and the owner\'s own agents.');
  const [incoming, outgoing] = await Promise.all([
    listOffersTo(deps.storage, ask.caller.ownerGhii), listOffersFrom(deps.storage, ask.caller.ownerGhii),
  ]);
  let custody: Array<{ app_id: string; app: string; since: string | null }> | undefined;
  // An operator also sees the apps in operator custody, which any operator gives on.
  if (await ask.caller.operator()) {
    const rows = await deps.storage.listAppsInCustody({ limit: ask.limit ?? 100, custody: 'operator', ...(ask.after ? { after: ask.after } : {}) });
    custody = [];
    for (const r of rows) custody.push({ app_id: r.appId, app: `${r.ownerName}/${r.filename}`, since: await custodySinceOf(deps.storage, r.appId) });
  }
  // The requests to bind one of the caller's apps to an organism wait for an answer here too.
  const organismRequests = await bindingRequestsForOwner(deps, ask.caller);
  return {
    ok: true as const, incoming: incoming.map(offerView), outgoing: outgoing.map(offerView), ...(custody ? { custody } : {}),
    organism_requests: organismRequests,
  };
}

/** What a move of this app would change, for the owner before the offer and the recipient before the accept. */
export async function previewTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.caller, ask.appId);
  if ('ok' in app) return app;
  const offer = await readOffer(storage, app.appId);
  const recipient = !!offer && actsAs(ask.caller, offer.to.ownerGhii);
  const manager = !!(await organismSide(deps, ask.caller, app))?.manager;
  if (!recipient && !manager && !actsAs(ask.caller, app.ownerGhii) && !(await operatorFor(ask.caller, app))) return refuse(404, 'NOT_FOUND', 'No such app among yours or your offers.');
  const ref = `${app.ownerName}/${app.filename}`;
  const grants = (await storage.listAppGrantsForApp(ref)).length;
  const stays = !!app.organismId && (offer ? !!offer.keepOrganism : true);
  return {
    ok: true as const, app_id: app.appId, app: ref, ...(offer ? { offer: offerView(offer) } : {}),
    moves: ['versions and draft', 'the app\'s own space', 'settings, tools, agent face, data map, audit log', 'design spec, roadmap, plan, feedback', 'roster and build levels', 'registered people', 'address and origin', 'icon and screenshots', 'compliance documents (marked for review)', 'reports about it and what was decided on them'],
    stays: ['the former owner\'s own memory, keys and agents', 'receipts and sales records (buyers keep what they bought)', 'the former owner\'s skills', 'the usage ledger'],
    ...(app.organismId ? { organism: { id: app.organismId, stays } } : {}),
    stops: [stays ? `${grants} grants people gave the app: they move with it, because the app stays in its organism` : `${grants} grants people gave the app: revoked, each person told and asked again`, 'push devices subscribed to it', 'open roster invitations', 'the former owner\'s market listing of its tools', 'new sales until the new owner connects their own payment account'],
    choices: { domains: TRANSFER_DOMAIN_CHOICES, opening: TRANSFER_OPENING_CHOICES, formerOwner: TRANSFER_FORMER_OWNER_CHOICES },
  };
}

/**
 * The operator account an app in custody goes to: the one `apps.custody_account` names while it is an
 * active operator account, else the oldest active operator account (ruling 2026-12-08, item 1;
 * services/operators.ts chooseCustodyAccount). Null when the node has no active operator. `erased` names the
 * account whose erasure asks: it is passed over, because its apps have to go to somebody else.
 */
export async function custodyAccountOf(deps: Deps, erased?: string): Promise<OwnerRecord | null> {
  const owners = (await deps.storage.listOwners()).filter(o => o.name !== erased);
  return chooseCustodyAccount(owners, deps.config.appCustodyAccount ?? '').holder;
}

/**
 * An erased account's app that has users goes to the custody account, marked as in custody; every
 * operator is told, so any of them may give it on. The domains are removed and an opening ended:
 * nobody chose to keep them. Null, with nothing moved, when the node has no operator account to hold it
 * or that account has an app of the name, also one stored while this ran.
 */
export async function placeInCustody(deps: Deps, app: AppIdentityRow, by: string) {
  const holder = await custodyAccountOf(deps, app.ownerName);
  if (!holder) return null;
  const to = { ownerGhii: `${holder.name}@${deps.config.nodeId}`, ownerName: holder.name };
  if (await deps.storage.getAppIdentityByApp(to.ownerGhii, app.filename)) return null;
  const result = await moveApp(deps, app, to, DEFAULT_CHOICES, by, { formerErased: true })
    .catch((err: unknown) => { if (moveOvertaken(err)) return null; throw err; });
  if (!result) return null;
  await deps.storage.setAppCustody(app.appId, 'operator');
  await recordAppAudit(deps.storage, { ownerGhii: to.ownerGhii, filename: app.filename, by, action: 'app.custody', detail: { app_id: app.appId, from: app.ownerName } });
  for (const o of activeOperators(await deps.storage.listOwners())) {
    await sendTransferNotice(deps.storage, `${o.name}@${deps.config.nodeId}`, 'operator_custody', { app: app.filename, from: app.ownerName, holder: holder.name });
  }
  return { holder: holder.name, failed: result.failed };
}
