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
 *   the offer and again at the accept, naming the name.
 * @structure offerTransfer · cancelTransfer · declineTransfer · acceptTransfer · listTransfers ·
 *   previewTransfer · custodyAccountOf · placeInCustody
 * @usage const out = await offerTransfer({ storage, config }, { caller, appId, to: 'bob', choices });
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, OwnerRecord } from '../../../storage/interface.js';
import type { AppIdentityRow } from '../../../storage/types/app-identity.js';
import type { CallerContext } from '../../caller-context.js';
import { isAppId } from '../../../utils/app-id.js';
import { isOperatorAccount } from '../../../utils/operator-account.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { recordAppAudit } from '../audit.js';
import { runTransferSteps } from './steps.js';
import { custodySinceOf } from './sweeps.js';
import {
  readOffer, writeOffer, removeOffer, listOffersTo, listOffersFrom,
  TRANSFER_DOMAIN_CHOICES, TRANSFER_OPENING_CHOICES, TRANSFER_FORMER_OWNER_CHOICES,
  type AppTransferChoices, type AppTransferOffer,
} from './offers.js';

type Deps = { storage: Storage; config: AimeatConfig };
export type TransferRefusal = { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): TransferRefusal => ({ ok: false, status, code, message });
const DEFAULT_CHOICES: AppTransferChoices = { domains: 'remove', opening: 'end', formerOwner: 'none' };
const NOTE_MAX = 500;

async function appOf(storage: Storage, appId: string): Promise<AppIdentityRow | TransferRefusal> {
  if (!isAppId(appId)) return refuse(404, 'APP_NOT_FOUND', `"${String(appId).slice(0, 80)}" is not an app id. An app id is app_ followed by a UUIDv7, as aimeat_app_get answers it in stable_id.`);
  return (await storage.getAppIdentity(appId)) ?? refuse(404, 'APP_NOT_FOUND', `No app has the id ${appId} on this node.`);
}

/** A person, or their agent holding app:write; never an app's own token, a visitor or the anonymous caller. */
function actsAs(caller: CallerContext, ownerGhii: string): boolean {
  if (caller.anonymous || caller.visitor || caller.kind === 'app' || caller.kind === 'ecosystem') return false;
  if (caller.ownerGhii !== ownerGhii) return false;
  return caller.inPerson || caller.has('app:write');
}

/** Whether the caller is an operator account acting for an app in custody. */
async function operatorFor(caller: CallerContext, app: AppIdentityRow): Promise<boolean> {
  return !!app.custody && !caller.anonymous && !caller.visitor && caller.kind !== 'app' && await caller.operator();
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
});

/** The recipient as an account of this node, and whether they already hold an app of that file name. */
async function recipientOf(deps: Deps, name: unknown, filename: string, currentOwnerGhii: string): Promise<{ owner: OwnerRecord; ghii: string } | TransferRefusal> {
  const account = typeof name === 'string' ? name.trim() : '';
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(account)) return refuse(400, 'INVALID_INPUT', 'to is the account name of the person the app goes to.');
  const owner = await deps.storage.getOwner(account);
  if (!owner) return refuse(404, 'RECIPIENT_NOT_FOUND', `No account ${account} on this node.`);
  const ghii = `${owner.name}@${deps.config.nodeId}`;
  if (ghii === currentOwnerGhii) return refuse(400, 'INVALID_INPUT', 'The app is already theirs.');
  if (await deps.storage.getAppIdentityByApp(ghii, filename)) {
    return refuse(409, 'FILENAME_TAKEN', `${owner.name} already has an app named ${filename}. One of the two is renamed first.`);
  }
  return { owner, ghii };
}

export async function offerTransfer(deps: Deps, ask: { caller: CallerContext; appId: string; to: unknown; choices?: unknown; note?: unknown }) {
  const { storage, config } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  const custody = await operatorFor(ask.caller, app);
  if (!custody && !actsAs(ask.caller, app.ownerGhii)) {
    return refuse(ask.caller.anonymous ? 401 : 403, ask.caller.anonymous ? 'AUTH_REQUIRED' : 'FORBIDDEN',
      app.custody ? 'An app in operator custody is given on by an operator.' : 'Only the app\'s owner, in person or through an agent with app:write, offers it to another owner.');
  }
  const choices = readChoices(ask.choices);
  if ('ok' in choices) return choices;
  const note = typeof ask.note === 'string' ? ask.note.trim().slice(0, NOTE_MAX) : '';
  const rcpt = await recipientOf(deps, ask.to, app.filename, app.ownerGhii);
  if ('ok' in rcpt) return rcpt;
  const now = new Date();
  const offer: AppTransferOffer = {
    appId: app.appId, filename: app.filename,
    from: { ownerGhii: app.ownerGhii, ownerName: app.ownerName }, to: { ownerGhii: rcpt.ghii, ownerName: rcpt.owner.name },
    choices, ...(note ? { note } : {}), offeredBy: ask.caller.principal, ...(custody ? { fromCustody: true } : {}),
    offeredAt: now.toISOString(), expiresAt: new Date(now.getTime() + config.appTransferOfferDays * 86_400_000).toISOString(),
  };
  await writeOffer(storage, offer);
  await notify(storage, rcpt.ghii, {
    type: 'app_transfer_offer', title: `${app.ownerName} offers you the app ${app.filename}`,
    body: `Read what moves with it and accept or decline before ${offer.expiresAt.slice(0, 10)}. Nothing moves until you accept.`,
  }).catch((err: unknown) => logger.warn('app transfer: the recipient was not told of the offer', { appId: app.appId, error: String(err) }));
  return { ok: true as const, offer: offerView(offer) };
}

export async function cancelTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const app = await appOf(deps.storage, ask.appId);
  if ('ok' in app) return app;
  if (!actsAs(ask.caller, app.ownerGhii) && !(await operatorFor(ask.caller, app))) return refuse(403, 'FORBIDDEN', 'Only the app\'s owner, or an operator for an app in custody, withdraws its offer.');
  const offer = await readOffer(deps.storage, app.appId);
  if (!offer) return refuse(404, 'NOT_FOUND', 'This app has no open offer.');
  await removeOffer(deps.storage, app.appId);
  return { ok: true as const, cancelled: true };
}

export async function declineTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const offer = await readOffer(deps.storage, ask.appId);
  if (!offer || !actsAs(ask.caller, offer.to.ownerGhii)) return refuse(404, 'NOT_FOUND', 'You have no open offer of this app.');
  await removeOffer(deps.storage, offer.appId);
  await notify(deps.storage, offer.from.ownerGhii, {
    type: 'app_transfer_declined', title: `${offer.to.ownerName} declined the app ${offer.filename}`,
    body: 'The app stays yours, as it was.',
  }).catch((err: unknown) => logger.warn('app transfer: the owner was not told of the decline', { appId: offer.appId, error: String(err) }));
  return { ok: true as const, declined: true };
}

/** Run the move of one app to `to`: the steps, the custody mark, the audit entries. */
async function moveApp(deps: Deps, app: AppIdentityRow, to: { ownerGhii: string; ownerName: string }, choices: AppTransferChoices, by: string) {
  const { storage, config } = deps;
  const listed = await storage.listApps({ ownerGaii: app.ownerGhii, viewerGhii: app.ownerGhii, limit: 1000 });
  const remaining = listed.apps.map(a => a.filename).filter(f => f !== app.filename);
  const from = { ownerGhii: app.ownerGhii, ownerName: app.ownerName };
  const result = await storage.transaction(() => runTransferSteps({
    storage, config, from, to, filename: app.filename, stableId: app.appId, choices, by, nodeId: config.nodeId,
    fromRef: `${from.ownerName}/${app.filename}`, toRef: `${to.ownerName}/${app.filename}`, remaining,
  }));
  await recordAppAudit(storage, {
    ownerGhii: to.ownerGhii, filename: app.filename, by, action: 'app.transferred',
    detail: { app_id: app.appId, from: from.ownerName, to: to.ownerName, failed: result.failed.join(',') || null },
  });
  return result;
}

export async function acceptTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const offer = await readOffer(storage, ask.appId);
  if (!offer || !actsAs(ask.caller, offer.to.ownerGhii)) return refuse(404, 'NOT_FOUND', 'You have no open offer of this app.');
  const app = await storage.getAppIdentity(offer.appId);
  if (!app || app.ownerGhii !== offer.from.ownerGhii) {
    await removeOffer(storage, offer.appId);
    return refuse(409, 'OFFER_STALE', 'The app changed hands or went away after the offer, so the offer is withdrawn.');
  }
  if (await storage.getAppIdentityByApp(offer.to.ownerGhii, app.filename)) {
    return refuse(409, 'FILENAME_TAKEN', `You already have an app named ${app.filename}. Rename one of the two, then accept.`);
  }
  const result = await moveApp(deps, app, offer.to, offer.choices, ask.caller.principal);
  if (app.custody) await storage.setAppCustody(app.appId, null);
  await removeOffer(storage, app.appId);
  await notify(storage, offer.from.ownerGhii, {
    type: 'app_transferred', title: `${offer.to.ownerName} accepted the app ${app.filename}`,
    body: 'The app, its versions and its own space are theirs now.',
  }).catch((err: unknown) => logger.warn('app transfer: the former owner was not told', { appId: app.appId, error: String(err) }));
  return { ok: true as const, app_id: app.appId, app: `${offer.to.ownerName}/${app.filename}`, moved: result.done, failed: result.failed };
}

export async function listTransfers(deps: Deps, ask: { caller: CallerContext; limit?: number; after?: string }) {
  if (ask.caller.anonymous) return refuse(401, 'AUTH_REQUIRED', 'Offers are read signed in.');
  const [incoming, outgoing] = await Promise.all([
    listOffersTo(deps.storage, ask.caller.ownerGhii), listOffersFrom(deps.storage, ask.caller.ownerGhii),
  ]);
  let custody: Array<{ app_id: string; app: string; since: string | null }> | undefined;
  // An operator also sees the apps in operator custody, which any operator gives on.
  if (await ask.caller.operator()) {
    const rows = await deps.storage.listAppsInCustody({ limit: ask.limit ?? 100, ...(ask.after ? { after: ask.after } : {}) });
    custody = [];
    for (const r of rows) custody.push({ app_id: r.appId, app: `${r.ownerName}/${r.filename}`, since: await custodySinceOf(deps.storage, r.appId) });
  }
  return { ok: true as const, incoming: incoming.map(offerView), outgoing: outgoing.map(offerView), ...(custody ? { custody } : {}) };
}

/** What a move of this app would change, for the owner before the offer and the recipient before the accept. */
export async function previewTransfer(deps: Deps, ask: { caller: CallerContext; appId: string }) {
  const { storage } = deps;
  const app = await appOf(storage, ask.appId);
  if ('ok' in app) return app;
  const offer = await readOffer(storage, app.appId);
  const recipient = !!offer && actsAs(ask.caller, offer.to.ownerGhii);
  if (!recipient && !actsAs(ask.caller, app.ownerGhii) && !(await operatorFor(ask.caller, app))) return refuse(404, 'NOT_FOUND', 'No such app among yours or your offers.');
  const ref = `${app.ownerName}/${app.filename}`;
  const grants = (await storage.listAppGrants()).filter(g => !g.revoked && g.app.toLowerCase() === ref.toLowerCase()).length;
  return {
    ok: true as const, app_id: app.appId, app: ref, ...(offer ? { offer: offerView(offer) } : {}),
    moves: ['versions and draft', 'the app\'s own space', 'settings, tools, agent face, data map, audit log', 'design spec, roadmap, plan', 'roster and build levels', 'registered people', 'address and origin', 'icon and screenshots', 'compliance documents (marked for review)'],
    stays: ['the former owner\'s own memory, keys and agents', 'receipts and sales records (buyers keep what they bought)', 'the former owner\'s skills', 'the usage ledger'],
    stops: [`${grants} grants people gave the app: revoked, each person told and asked again`, 'push devices subscribed to it', 'open roster invitations', 'the former owner\'s market listing of its tools', 'new sales until the new owner connects their own payment account'],
    choices: { domains: TRANSFER_DOMAIN_CHOICES, opening: TRANSFER_OPENING_CHOICES, formerOwner: TRANSFER_FORMER_OWNER_CHOICES },
  };
}

/**
 * The operator account an app in custody goes to: the one `apps.custody_account` names when it is an
 * operator account, else the oldest operator account (ruling 2026-12-08, item 1). Null when the node
 * has no operator account.
 */
export async function custodyAccountOf(deps: Deps): Promise<OwnerRecord | null> {
  const operators = (await deps.storage.listOwners()).filter(isOperatorAccount);
  const named = deps.config.appCustodyAccount ? operators.find(o => o.name === deps.config.appCustodyAccount) : undefined;
  if (named) return named;
  return operators.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0] ?? null;
}

/**
 * An erased account's app that has users goes to the custody account, marked as in custody; every
 * operator is told, so any of them may give it on. The domains are removed and an opening ended:
 * nobody chose to keep them. Null when the node has no operator account to hold it.
 */
export async function placeInCustody(deps: Deps, app: AppIdentityRow, by: string) {
  const holder = await custodyAccountOf(deps);
  if (!holder) return null;
  const to = { ownerGhii: `${holder.name}@${deps.config.nodeId}`, ownerName: holder.name };
  if (await deps.storage.getAppIdentityByApp(to.ownerGhii, app.filename)) return null;
  const result = await moveApp(deps, app, to, DEFAULT_CHOICES, by);
  await deps.storage.setAppCustody(app.appId, 'operator');
  await recordAppAudit(deps.storage, { ownerGhii: to.ownerGhii, filename: app.filename, by, action: 'app.custody', detail: { app_id: app.appId, from: app.ownerName } });
  for (const o of (await deps.storage.listOwners()).filter(isOperatorAccount)) {
    await notify(deps.storage, `${o.name}@${deps.config.nodeId}`, {
      type: 'app_custody', title: `The app ${app.filename} is in operator custody`,
      body: `${app.ownerName} deleted their account and the app has users, so it is held by ${holder.name} until an operator gives it to someone. Its paid calls, sales and AI use stop until then.`,
    }).catch((err: unknown) => logger.warn('app transfer: an operator was not told of a custody app', { appId: app.appId, error: String(err) }));
  }
  return { holder: holder.name, failed: result.failed };
}
