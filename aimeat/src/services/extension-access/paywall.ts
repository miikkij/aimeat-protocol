/**
 * @file src/services/extension-access/paywall.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Per-call paywall for raw extension invokes (design: dev-organism notes doc-r6tyr3o,
 *   roadmap rm-commercial-raw-calls). Enforced by the NODE (not the sandbox) before the action runs,
 *   because only the node sees both wallets + the PSP handlers. Governing invariants:
 *     M1 — morsels are pacing, never a price: `tollMorsels` and a legacy `commercial.payMorsels` are
 *          one pacing charge per use, of which the burn rate's share burns and the rest is credited
 *          to the owner (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *          ctx.wallet.consume is a burn.
 *     Owner-free — the ext owner (caller.owner === ext.installedBy) always calls free, no toll.
 *     No-mint — every debit/credit is a positive finite integer; atomic ops; refund on script throw.
 *   Money (`commercial.payMoney`): the caller settles a checkout (kind 'ext-call'), receives a
 *   one-time token, and retries with `x-aimeat-pay-token`; the paywall verifies + consumes it (D1/D3).
 * @structure enforcePaywall · PaywallOutcome
 * @version-history
 *   2026-12-25 — The binding an internal pass names is read for its app (component-address/app-name-context.ts), and a
 *     capability that names its registrant's own `<owner>/<name>` plainly covers the call: the caller had paid
 *     for the tool and was charged for the action too.
 *   2026-12-17 — 3.04: a money-priced action that declares `commercial.trial` runs free for a caller with no pay
 *     token while its trial lasts, counted per calling identity (services/extension-access/trial.ts, federation
 *     phase A.6). A trial call is not paced and moves no money. The 402 after it says the trial is used.
 *   2026-12-16 — A call settled on an app-tool contract at 3.5 answers the product's `lockedInput`,
 *     which the invoke handler lays over the caller's input; of the held products, one whose fixed
 *     fields the input already matches is settled first. The raw route ran the caller's input
 *     whatever the settled product fixed (pitfall review 2026-12-16, group A item 2).
 *   2026-11-20 — The gated app's carry plan is read through resolveGatedAppRef (services/extension-access/members-only.ts),
 *     and the x-aimeat-app-tool header takes the app named without `.html`.
 *   2026-11-04 — Moved unchanged from routes/extensions/ with the five modules it reads, so the MCP
 *     tool and the services take the paywall from a service (codebase analysis 2026-11-03, item D-f).
 *   2026-10-31 — Step 3.5 runs before the uncontracted pacing at 3.1: a bad product name
 *     (INVALID_APP_TOOL, APP_TOOL_MISMATCH) and the 402 for an action a money-priced app-tool sells are
 *     answered with nothing charged, and a call settled on the caller's app-tool contract is paced once,
 *     by the contract at the metered chokepoint, and not again at 3.1. They ran after 3.1, so a refused
 *     call kept its pacing and a contracted one was paced twice (secaudit 2026-10-31,
 *     f-secaudit2026oct31-extra-paywall-pacing-return).
 *   2026-10-31 — Step 3.05 also asks, without charging, whether the caller covers the pacing before it
 *     asks for the pay token (refusePacingShortfall in pacing.ts), so a caller short of morsels gets
 *     INSUFFICIENT_MORSELS first and does not pay money for a call the pacing refuses (secaudit
 *     2026-10-31 inv-08, capability-loss review).
 *   2026-10-31 — Step 3.05: a money-priced action asks the hosted-app spend permission and checks the
 *     pay token before the pacing is charged at 3.1; they were asked after it, and the reversal of a
 *     refused call gives back only what the owner still holds of its credit (secaudit 2026-10-31
 *     inv-08). The token is still spent at step 4, after the pacing.
 *   2026-10-25 — A bare tool binding in the owner's manifest names their own namespaced extension when
 *     a pass is checked (findBackingCapability; owner namespaces wish, secaudit2026oct22).
 *   v2.2.0 — 2026-10-18 — Step 4: a spent pay token whose sale carries the seller's net (a dynamic
 *     split) answers with `accrue`, so the payees the call's result names are paid out of it; they
 *     were dropped on this path (Comicland v3 A-6).
 *   v2.1.0 — 2026-10-17 — Step 3.6: with no contract held, an action that only free app-tools sell (a
 *     pacing amount, no money price) is paced at the highest of their amounts and runs; only a money
 *     price answers 402. A contract the caller holds is still settled first. Every offered tool answered
 *     402 since v2.0.0, so a person could not use a free app's tools (Kehitysputki, 2026-10-17).
 *   v2.0.0 — 2026-10-11 — The morsel payment channel is gone: `commercial.payMorsels` joins the toll as
 *     pacing (step 3.1), so an action with only a morsel price is not commercial any more. The pacing
 *     is given back when the call is refused later for money or for the app's spend permission, and
 *     when the script throws.
 *   v1.9.1 — 2026-10-09 — The SETTLEMENT_FAILED sentence ("you were not charged") passes the 500 text
 *     filter through keepErrorMessage (middleware/internal-error-text.ts; secrets audit d4).
 *   v1.9.0 — 2026-10-01 — The members-only question is services/extension-access/members-only.ts, asked by every route
 *     that charges before it charges, and asked here again on a call settled upstream: the internal
 *     pass used to return before step 1.5, so a non-member who paid through the checkout or an
 *     app-tool was charged and served. A refusal there throws in invokeCapability and the settling
 *     route refunds.
 *   v1.8.2 — 2026-10-01 — The members-only refusal points at POST .../members/requests, the route
 *     that exists; it named .../members/request, which answered 404.
 *   v1.8.1 — 2026-09-26 — The caller's owner comes from localAccountName (utils/gaii.ts), which keeps
 *     an identity of another node whole, so a visitor never calls free as the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.8.0 — 2026-08-11 — The internal pass is checked against the call it is being spent on
 *     (August 2026 audit H-17). It carried `coordExt`/`coordAction` from the day it was written and
 *     this file read neither, so a pass minted for one product stood the paywall down on any other.
 *   v1.7.0 — 2026-08-10 — The carry plan is looked up only for an app the extension's installer
 *     owns. It read config.app straight through, so a manifest could put its callers on somebody
 *     else's carry plan.
 *   v1.6.0 — 2026-08-10 — Takes a PaywallResponder rather than an Express Response, so a door with
 *                         no HTTP response can call the same gate. It was Express-shaped, the MCP
 *                         tool could not call it, and so called none of it.
 *   v1.5.0 — 2026-07-28 — The sequence moved to services/metered-access.ts; this door's job is to name
 *     the product. A right that exists but is exhausted is still resolved, so the caller is told their
 *     budget is spent rather than told to take a contract they already hold.
 *   v1.4.0 — 2026-07-27 — The raw route stops GUESSING which product a shared action is. It settles
 *     only an unambiguous binding (one priced tool); several means several products, and it says so
 *     instead of billing whichever contract the caller happens to hold.
 *   v1.3.0 — 2026-07-27 — An action that BACKS a priced app-tool is no longer free through the raw
 *     route: it settles on that app-tool's coordinate, so the product has one price and no bypass.
 *   v1.2.0 — 2026-07-20 — EXCHANGE G2: consult a durable metered entitlement (budget + rake) before the token/morsel channels (TARGET-045)
 *   v1.1.0 — 2026-07-17 — Money channel: consume the one-time ext-pay token (D1/D3) instead of 402-stub
 *   v1.0.0 — 2026-07-17 — Initial (Phase 2: owner-free + toll + morsel payment; money → 402)
 */
import { isDeepStrictEqual } from 'node:util';
import type { PaywallResponder } from './metered-response.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ExtensionRecord } from '../../storage/interface.js';
import { error } from '../../middleware/envelope.js';
import { paymentChallenge } from '../../commerce/x402.js';
import { checkExtPayToken, consumeExtPayToken, accrueTokenShare } from './ext-pay-token.js';
import type { DynamicDesignation } from '../../commerce/beneficiary-split.js';
import { settleViaEntitlement, settleMeteredCoordinate } from './internal/entitlement-gate.js';
import { getCarryPlan } from '../app-members/members.js';
import { pricedAppToolsFor, type PricedBinding } from './priced-binding.js';
import { readEntitlementForCall, computeCharge, type MeteredEntitlement } from '../metered/entitlements.js';
import type { BeneficiaryAccrual } from '../metered/settlement.js';
import { consumeInternalPass, type InternalPass } from './internal-pass.js';
import { AppToolsDocSchema, appToolsKey } from '../../models/app-tool-schemas.js';
import { listInterfaceVersions } from '../app-record/tool-interfaces.js';
import { appSpendRefusal } from '../metered/access.js';
import { respondMeteredRefusal } from './metered-response.js';
import { burnPacingToll, refusePacingShortfall, resolvePacingToll } from './pacing.js';
import { resolveGatedAppRef } from './members-only.js';
import { appFilenameCandidates } from '../app-record/app-ref.js';
import { membersOnlyRefusal, MEMBERS_ONLY_MESSAGE } from './members-only.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { findBackingCapability, findExtension } from '../component-address/address.js';
import { appNameContext } from '../component-address/app-name-context.js';
import { writtenInCapability } from '../component-address/name-context.js';
import { takeTrialCall } from './trial.js';

type ExtAction = ExtensionRecord['actions'][number];

/**
 * Result of the paywall. `ok:false` means a response has already been sent (402/500) — the caller
 * must `return`. `refund` (when present) reverses a collected payment; the invoke handler calls it
 * if the sandbox script throws AFTER payment (M1/no-mint: money never leaves without delivery).
 * `accrue` is its mirror image on the success side: the invoke handler calls it once the script has
 * delivered, so anyone the provider owes a share of this call is booked out of the provider's own cut.
 */
export interface PaywallOutcome {
  ok: boolean;
  refund?: () => Promise<void>;
  accrue?: BeneficiaryAccrual;
  /**
   * This call is an INTERNAL HOP: an upstream door already ruled on it and is invoking the
   * capability over the node's own HTTP surface. The hop's "caller" is the node, not a buyer, so
   * the door must pass the provider's `_revenue` designation THROUGH untouched instead of stripping
   * it — the upstream door is the one holding the settlement and is the only one that can accrue it.
   *
   * Stripping here is what silently broke every app-tool sale: the outer door settled, the inner hop
   * removed the designation before the outer door could read it, and the share went to nobody while
   * the response still said `metered: true`.
   */
  upstream?: boolean;
  /**
   * The input the settled product fixes (an app-tool manifest's `lockedInput`), set when this call
   * was settled on an app-tool contract at 3.5. The invoke handler lays it over the caller's input
   * before the action runs, as the app-tool route does (models/app-tool-schemas.ts applyLockedInput):
   * a contract on the cheap tool is not a way to run the dear tool's input through the raw route.
   */
  lockedInput?: Record<string, unknown>;
}

/** Whether the caller's input already holds every field a tool fixes, with the same value. */
function fitsLockedInput(input: Record<string, unknown>, locked: Record<string, unknown> | undefined): boolean {
  return !locked || Object.entries(locked).every(([k, v]) => isDeepStrictEqual(input[k], v));
}

const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && Number.isFinite(v);

/**
 * How a caller names WHICH product a shared capability is being called as. A header rather than a body
 * field: the body of a raw invoke is the extension's own input, governed by the action's input schema,
 * and a routing hint has no business inside data the provider validates.
 */
export const APP_TOOL_HEADER = 'x-aimeat-app-tool';

/** Split `{app_id}/{tool}`. Anything else is a malformed request, not a silent fallback to guessing. */
function parseNamedTool(raw: string | undefined | null): Pick<PricedBinding, 'appId' | 'tool'> | null {
  const v = (raw ?? '').trim();
  if (!v) return null;
  const slash = v.lastIndexOf('/');
  if (slash < 1 || slash === v.length - 1) return null;
  return { appId: v.slice(0, slash), tool: v.slice(slash + 1) };
}

/**
 * Of the products that sell this action, the CHEAPEST one the caller already holds a live right to —
 * or null when they hold none.
 *
 * "Cheapest" is compared inside a rail and never across one: morsels and money micro-units are
 * different things, and `1` of one is not less than `10000` of the other. A right that costs nothing
 * this call wins outright (a provider's grant, or a bundle with quota left) — being charged while
 * holding free access to the same capability is the surprise this whole ordering exists to prevent.
 * Below that, a morsel right beats a money one: morsels are the node's own throttle unit and settle no
 * real currency, so charging EUR while a morsel contract sits unused is the more expensive mistake.
 *
 * A right that exists but is not usable — exhausted, paused, revoked — is still returned when nothing
 * active is held, so the chokepoint can say WHICH of those it is. Skipping it entirely made this door
 * tell a caller whose budget was spent to "take a contract on EXCHANGE", while the app-tool and MCP
 * doors told the same caller their budget was spent. One decision has to produce one answer.
 */
async function cheapestHeld(
  storage: Storage, sold: PricedBinding[], ownerName: string, callerGaii: string,
): Promise<PricedBinding | null> {
  const rank = (e: MeteredEntitlement): [number, number] => {
    const charge = computeCharge(e, Date.now()).chargeUnits;
    if (charge <= 0) return [0, 0];
    return [e.unit === 'morsels' ? 1 : 2, charge];
  };
  let best: { binding: PricedBinding; key: [number, number] } | null = null;
  let unusable: PricedBinding | null = null;
  for (const s of sold) {
    const ent = await readEntitlementForCall(storage, callerGaii, `apptool:${ownerName}/${s.appId}`, s.tool);
    if (!ent) continue;
    if (ent.state !== 'active') { unusable ??= s; continue; }
    const key = rank(ent);
    if (!best || key[0] < best.key[0] || (key[0] === best.key[0] && key[1] < best.key[1])) {
      best = { binding: s, key };
    }
  }
  return best?.binding ?? unusable;
}

/** `apptool:{ownerName}/{appId}` — the only coordinate shape an internal pass is ever minted on. */
const APPTOOL_COORD = /^apptool:([^/]+)\/(.+)$/;

/**
 * The pass, IF it is about the call that is about to run. Null when it is about something else, and
 * then the normal rules apply exactly as if no pass had been presented.
 *
 * A pass cannot be forged, which is not the same as being about this call. Every mint site takes the
 * coordinate from an app-tool manifest and then invokes whatever that manifest's `action_id` names —
 * and a manifest is written by its own owner, who may name a capability belonging to somebody else.
 * So a door can legitimately mint `apptool:mallory/free.html · look`, invoke `ext:alice-signals:search`
 * with it, and have Alice's paywall stand down on a product Mallory never sold.
 *
 * Two things have to hold. First, the product belongs to the OWNER of this extension: checked
 * without touching storage, so it holds whatever else fails, and it is what keeps a stranger's pass
 * out. Second, that owner's app-tool really does bind THIS action, which within one owner is the
 * difference between the cheap tool a caller came through and the expensive one they did not.
 *
 * Three answers satisfy the second, and all three are tried before a pass is turned away, because
 * turning one away charges a caller who has already paid upstream:
 *
 *   · the tool's CURRENT binding, the answer nearly every call gets, at one row read;
 *   · a PINNED interface version, because a contract is frozen at the binding it was signed at and a
 *     consumer on v1 keeps hitting v1 while the manifest moves on;
 *   · a binding that names a capability whose `source.ref` is this action. `action_id` is a
 *     capability id, and a capability may be registered under any id rather than under its own ref,
 *     so the two are not always the same string.
 *
 * Read uncached on purpose. The reads are single-row, and a stale answer here charges a caller who
 * has already paid upstream, which is the one failure this whole mechanism exists to prevent.
 */
async function coveringPass(
  storage: Storage, nodeId: string, ext: ExtensionRecord, action: ExtAction, pass: InternalPass,
): Promise<InternalPass | null> {
  const target = `ext:${ext.name}:${action.id}`;
  const refuse = (why: string): null => {
    // A pass is single-use and travels one loopback hop, so a mismatch is a bug or an attack and
    // never ordinary traffic. Both coordinates are logged because either half can be the wrong one.
    logger.warn('paywall: internal pass does not cover this call, charging normally', {
      why, presented: `${pass.coordExt} · ${pass.coordAction}`, running: target, kind: pass.kind,
    });
    return null;
  };

  const parts = APPTOOL_COORD.exec(pass.coordExt);
  if (!parts) return refuse('coordinate is not an app-tool');
  const coordOwner = parts[1];
  const appId = parts[2];
  if (coordOwner !== ext.installedBy) return refuse('the product belongs to another owner');

  const app = appNameContext({ storage, config: { nodeId } }, `${coordOwner}/${appId}`, null);
  /** Does a binding string name this action, either as the ref itself or through a capability id? */
  const namesThisAction = async (binding: string | null | undefined): Promise<boolean> => {
    if (!binding) return false;
    if (binding === target) return true;
    // A bare binding means what it means in the app, and a bare name in a capability's ref what it means
    // to its registrant, as the call that minted the pass read both.
    const cap = await findBackingCapability(storage, binding, coordOwner, app);
    if (!cap || cap.source.ref === target) return !!cap;
    const plain = /^ext:([^:/@]+):([^:]+)$/.exec(cap.source.ref ?? '');
    return plain?.[2] === action.id && (await findExtension(storage, plain[1], writtenInCapability(cap)))?.name === ext.name;
  };

  const providerGhii = `${coordOwner}@${nodeId}`;
  try {
    const rec = await storage.getMemory(providerGhii, appToolsKey(appId));
    const parsed = rec ? AppToolsDocSchema.safeParse(rec.value) : null;
    const tool = parsed?.success ? parsed.data.tools.find(t => t.name === pass.coordAction) : undefined;
    if (await namesThisAction(tool?.action_id)) return pass;

    // Only reached when the current binding is not this action, which is rare — so the scan for
    // frozen versions stays off the path a normal call takes.
    const frozen = await listInterfaceVersions(storage, providerGhii, appId, pass.coordAction);
    for (const version of frozen) {
      if (await namesThisAction(version.binding)) return pass;
    }
    return refuse('that app-tool does not bind this action');
  } catch (err) {
    // The manifest could not be read. The owner check above already held, so the cross-owner door is
    // shut; what is unproven is which of that owner's own tools this is. Standing down loses them the
    // difference between two of their own prices; refusing charges a caller who has already paid.
    // The second is the worse answer, so this leans the same way priced-binding.ts does on the same
    // failure — and says so loudly, because a storage hiccup must read as a hiccup.
    logger.warn('paywall: could not verify the internal pass binding; honouring it on the owner check alone', {
      presented: `${pass.coordExt} · ${pass.coordAction}`, running: target, error: String(err),
    });
    return pass;
  }
}

/**
 * The members-only refusal with the route the caller asks through. One body for both places the
 * paywall answers it, so the sentence and the link cannot drift apart.
 */
function respondMembersOnly(config: AimeatConfig, res: PaywallResponder, appId: string): void {
  const [appOwner, file] = appId.split('/');
  res.status(403).json({
    ...error(config.nodeId, 'MEMBERS_ONLY', MEMBERS_ONLY_MESSAGE),
    hints: {
      next_actions: [{
        description: 'Ask the owner for access',
        method: 'POST',
        url: `/v1/apps/${encodeURIComponent(appOwner ?? '')}/${encodeURIComponent(file ?? '')}/members/requests`,
      }],
    },
  });
}

/**
 * Gate a raw extension invoke. Order: owner-free → anti-abuse toll (burn) → free (no commercial) →
 * money token (Phase 3; currently 402) → morsel payment (atomic debit-caller + credit-owner).
 */
export async function enforcePaywall(args: {
  config: AimeatConfig;
  storage: Storage;
  ext: ExtensionRecord;
  action: ExtAction;
  callerGaii: string;
  res: PaywallResponder;
  /** `x-aimeat-pay-token` header — a one-time token minted by a settled ext-call checkout (D1). */
  payToken?: string;
  /** `x-aimeat-internal-pass` header — this call was already settled by the app-tool route. */
  internalPass?: string;
  /** `x-aimeat-app-tool` header — which product a caller holding several means. Validated, never trusted. */
  namedAppTool?: string;
  /** The session behind the request — a hosted app needs an explicit permission to spend. */
  session?: { roles: string[]; scopes: string[]; appGrantId?: string | null } | null;
  /** The caller's input, so a held product whose fixed fields it already matches is settled first (3.5). */
  input?: Record<string, unknown>;
}): Promise<PaywallOutcome> {
  const { config, storage, ext, action, callerGaii, res, payToken, internalPass, namedAppTool, session } = args;
  const ownerName = ext.installedBy;
  // The owner behind any principal form (owner@node, agent#owner@node, or a bare name) comes from
  // localAccountName, which keeps a visitor from another node whole.
  const callerOwner = localAccountName(callerGaii);

  // 0. A door that KNOWS which product was asked for has already ruled on this call. The app-tool
  //    routes, the commerce checkout and the MCP twin all invoke the capability over this node's own
  //    HTTP surface, which lands right back here — so without a pass one call would be ruled on
  //    twice, and the second ruling would be made by the one place that cannot know the product.
  //    The pass is minted in-process, single use, and unknown to any caller, so an absent or bogus
  //    one means "apply the normal rules" — and so does one that turns out to be about a different
  //    product, which is what `coveringPass` decides.
  //
  //    `settled` — the contract was charged upstream; there is nothing left to take, pacing included.
  //    `unpriced` — the manifest puts no price on the tool the caller came through. That answers the
  //    app-tool question (step 3.5) and nothing else: an action with its own `commercial` terms is
  //    still owed them, because a provider publishing a free tool is declining to charge for THEIR
  //    tool, not waiving someone else's price.
  const presented = consumeInternalPass(internalPass);
  const upstream = presented ? await coveringPass(storage, config.nodeId, ext, action, presented) : null;
  if (upstream?.kind === 'settled') {
    // The route that settled is meant to have asked the members-only question before it charged
    // (services/extension-access/members-only.ts). Asked again here as the second line: a refusal now throws inside
    // invokeCapability, and every route that settles refunds on a throw, so a route that forgot to
    // ask still cannot keep the money of somebody the app does not serve.
    const shut = await membersOnlyRefusal(storage, ext, callerGaii);
    if (shut) {
      respondMembersOnly(config, res, shut.appId);
      return { ok: false };
    }
    logger.debug('paywall skipped: settled upstream', { ext: ext.name, action: action.id, ...upstream });
    return { ok: true, upstream: true };
  }
  const soldFreeUpstream = upstream?.kind === 'unpriced';

  // 1. Owner (and their own principals) always free — no toll, no payment.
  if (callerOwner === ownerName) return { ok: true };

  // 1.5 The app's own stance on who its customers are, taken BEFORE the till opens.
  //
  //     An app whose plan says `members-only` refuses everybody but its members, money or no money.
  //     That is a real product position — a registry that is not for sale to just anybody — and it
  //     used to be expressed inside the app's own action scripts, where the paywall had already
  //     settled by the time the refusal ran. Somebody who took a contract and paid was then told they
  //     were not on the list, and because a refusal is a normal return rather than a throw, nothing
  //     gave the money back. A stance about who you sell to has to be taken before you charge.
  //
  //     `open` (the default) leaves this alone: anybody may call, a member is carried and pays
  //     nothing, everybody else pays. Membership is the free tier, not the door.
  const gatedApp = await resolveGatedAppRef(storage, ext);
  const appPlan = gatedApp ? await getCarryPlan(storage, gatedApp) : null;
  const shut = await membersOnlyRefusal(storage, ext, callerGaii);
  if (shut) {
    respondMembersOnly(config, res, shut.appId);
    return { ok: false };
  }

  // 2. Declared toll bounds this action's call rate. Validated here (it is extension config); the burn
  //    itself happens once, either inside the entitlement chokepoint below or on the uncontracted path.
  const toll = action.tollMorsels ?? 0;
  if (toll > 0) {
    if (!isPosInt(toll)) {
      res.status(500).json(error(config.nodeId, 'EXTENSION_CONFIG', `The price on "${action.id}" is not a usable number. Set a whole number of morsels.`));
      return { ok: false };
    }
    if (toll > config.extensionMaxDebitPerCall) {
      res.status(500).json(error(config.nodeId, 'EXTENSION_CONFIG',
        `tollMorsels (${toll}) exceeds the per-call cap (${config.extensionMaxDebitPerCall})`));
      return { ok: false };
    }
  }

  // 2.5 The app is free to everybody. No money moves for anyone — member or not, contract or not.
  //
  //     BEFORE the entitlement gate, not after. The gate settles a contract at its agreed price, so
  //     checking further down would have charged the one group most likely to be holding one: a
  //     customer who contracted while the app was priced would keep paying after the owner made it
  //     free, and nobody would see it happen. Turning the price off has to reach them first.
  //
  //     Pacing still runs, because that is abuse protection rather than revenue: free means nothing
  //     is charged, not that nothing is counted, and a free service still has to survive one caller
  //     hammering it.
  if (appPlan?.access === 'free') {
    const pacedFree = await burnPacingToll({
      config, storage, callerGaii, providerOwner: ownerName,
      label: `ext:${ext.name}:${action.id}`, toll: resolvePacingToll(config, toll), res,
    });
    if (!pacedFree.ok) return { ok: false };
    return { ok: true };
  }

  // 3. EXCHANGE metered-call gateway (G2, TARGET-045): when the caller holds a durable entitlement for
  //    this exact (ext, action), it takes over BOTH the pacing burn and the commercial settlement —
  //    budget cap + platform rake — so a negotiated contract flows without a per-call checkout.
  //    Consulted before the pacing burn below so the toll is never charged twice for one call.
  const viaEntitlement = await settleViaEntitlement({ config, storage, ext, action, callerGaii, res, session });
  if (viaEntitlement) return viaEntitlement;

  // 3.05 A money-priced action's own refusals, BEFORE the pacing below is charged. The pacing is
  //      credited to the owner as it is charged, and a reversal gives back only what the owner still
  //      holds, so a call refused after it could cost the caller (secaudit 2026-10-31 inv-08). The
  //      entitlement chokepoint checks the hosted-app spend permission when it settles a contract;
  //      this uncontracted channel settles on its own, so it asks the same question, and only here: a
  //      free action is answered below and must not need a money permission at all. The pay token is
  //      only checked here; it is spent at step 4, after the pacing, so a caller short of morsels keeps
  //      the call they paid for. A caller short of the pacing is told so before the pay token is asked
  //      for, so they do not pay money for a call the pacing then refuses.
  const payMoney = action.commercial?.payMoney;
  const pacingToll = resolvePacingToll(config, toll, action.commercial?.payMorsels);
  let trialNote = '';
  const paymentRequired = (m: NonNullable<typeof payMoney>, reason?: string) => {
    res.status(402).json({ ...error(config.nodeId, 'PAYMENT_REQUIRED',
      `${trialNote}This call costs ${m.amount / 1_000_000} ${m.currency}. Settle it with a checkout `
      + `{ kind:'ext-call', app:'${ext.name}', tool:'${action.id}', currency:'${m.currency}' }, then retry `
      + `this call with header 'x-aimeat-pay-token: <token>'.${payToken && reason ? ` (token ${reason})` : ''}`),
      ...paymentChallenge(config) });
  };
  const tokenFor = { buyerOwner: callerOwner, ext: ext.name, action: action.id };
  if (payMoney) {
    // 3.04 The provider's free trial (federation phase A.6): a caller with no pay token runs the call free
    //      while its trial calls and the day's trial calls last. Nothing is paced and no money moves.
    const trial = action.commercial?.trial;
    if (trial && !payToken) {
      const t = await takeTrialCall(storage, `${ownerName}@${config.nodeId}`, ext.name, action.id, trial, callerGaii);
      if (t.ok) {
        logger.debug('paywall: free trial call', { ext: ext.name, action: action.id, left: t.left });
        return { ok: true };
      }
      trialNote = t.reason === 'used' ? `Your ${trial.calls} free trial calls are used. `
        : 'The free trial calls of this action are used for today. ';
    }
    const spendRefusal = await appSpendRefusal(storage, session);
    if (spendRefusal) {
      respondMeteredRefusal(config, res, spendRefusal, `${ext.name}/${action.id}`);
      return { ok: false };
    }
    const covered = await refusePacingShortfall({ config, storage, callerGaii, providerOwner: ownerName, toll: pacingToll, res });
    if (!covered.ok) return { ok: false };
    const usable = await checkExtPayToken(storage, payToken, tokenFor);
    if (!usable.ok) {
      paymentRequired(payMoney, usable.reason);
      return { ok: false };
    }
  }

  // 3.5 Not commercial in its OWN right — but it may be what a priced app-tool sells. An app-tool
  //     binds an extension action and puts a price on it; the raw route is the same capability
  //     through a different door, and it was free. Every priced app on the node had a bypass beside
  //     its own front door, and only the buyer who contracted actually paid.
  //
  //     Charged on the APP-TOOL's coordinate, not this action's, because that is the coordinate the
  //     product is sold under: a contract holder settles once at the price they agreed, whichever
  //     door they came through, and anyone else is told which listing to contract.
  //
  //     Decided BEFORE the uncontracted pacing at 3.1 (secaudit 2026-10-31,
  //     f-secaudit2026oct31-extra-paywall-pacing-return). A bad product name and the 402 for a money
  //     price write nothing, so a call they refuse is refused with nothing charged. A contract the
  //     caller holds is settled at the metered chokepoint, which paces the call at the contract's own
  //     pacing amount (pacing.ts v1.4.0), so a contracted call returns here and is not paced again at
  //     3.1. All three came after 3.1: a refused call kept its pacing, a contracted one paid it twice.
  // A morsel price alone is pacing (charged at 3.1), so only a money price makes an action commercial.
  let sold: PricedBinding[] = [];
  if (!payMoney && !soldFreeUpstream) {
    sold = await pricedAppToolsFor(storage, `${ownerName}@${config.nodeId}`, ext.name, action.id);
  }
  if (sold.length) {
    // WHICH product is this? The route sees an action; a price belongs to a product, and one action
    // can be sold as several. Resolved in the order a buyer would expect to be treated:
    //
    //   1. What the caller NAMED (`x-aimeat-app-tool: {app_id}/{tool}`), validated twice over — it
    //      must be one of the tools that actually sell this action, and the caller must hold a live
    //      right to it. A name is a request, never an instruction: nobody talks their way onto a
    //      product they did not contract, and nobody is billed for one either.
    //   2. Otherwise the CHEAPEST right they hold. Silence used to be resolved alphabetically, which
    //      settled a 0.05 EUR product for a caller who also held the 0.01 EUR one — a 5× difference
    //      decided by spelling. Ambiguity should cost the least it could have meant.
    //
    // Only rights the caller already holds are ever considered, so this can charge them for a
    // product they never bought in neither branch. Holding none is the honest 402 below.
    const named = parseNamedTool(namedAppTool);
    if (namedAppTool && !named) {
      res.status(400).json(error(config.nodeId, 'INVALID_APP_TOOL',
        `Name the product as "{app}/{tool}" in the ${APP_TOOL_HEADER} header, e.g. "notes/search".`));
      return { ok: false };
    }
    // `notes/search` names the tool sold as `notes.html · search`: the name as given first, then with
    // `.html` (services/app-record/app-ref.ts appFilenameCandidates).
    if (named) {
      const soldAs = appFilenameCandidates(named.appId).find(c => sold.some(s => s.appId === c && s.tool === named.tool));
      if (soldAs) named.appId = soldAs;
    }
    if (named && !sold.some(s => s.appId === named.appId && s.tool === named.tool)) {
      res.status(400).json(error(config.nodeId, 'APP_TOOL_MISMATCH',
        `"${named.appId}/${named.tool}" does not sell ${ext.name}/${action.id}. This capability is sold as `
        + sold.map(s => `"${s.appId} · ${s.tool}"`).join(', ') + '.'));
      return { ok: false };
    }

    const candidates = named ? sold.filter(s => s.appId === named.appId && s.tool === named.tool) : sold;
    // A product may fix part of the input (lockedInput), and that is what makes two tools on one
    // action two products. A held product whose fixed fields the caller's input already matches is
    // settled first, so a caller who holds the right one gets what they asked for; otherwise the
    // cheapest held, and its fixed fields are laid over the input before the action runs (invoke.ts).
    // Until 2026-12-16 the raw route ran the caller's input whatever the settled product fixed, so a
    // contract on the cheapest tool bought the dearest tool's input (reproduced on a sandbox,
    // appdev pitfall paid-action-needs-its-own-price).
    const fitting = args.input ? candidates.filter(s => fitsLockedInput(args.input!, s.lockedInput)) : candidates;
    const chosen = (await cheapestHeld(storage, fitting, `${ownerName}`, callerGaii))
      ?? (fitting.length < candidates.length ? await cheapestHeld(storage, candidates, `${ownerName}`, callerGaii) : null);
    if (chosen) {
      const viaTool = await settleMeteredCoordinate({
        config, storage, coordExt: `apptool:${ownerName}/${chosen.appId}`, coordAction: chosen.tool,
        label: `${chosen.appId}/${chosen.tool}`, callerGaii, res, session,
      });
      // contracted → settled and paced once, right here, and run with the product's fixed fields
      if (viaTool) return viaTool.ok && chosen.lockedInput ? { ...viaTool, lockedInput: chosen.lockedInput } : viaTool;
    }

    // No contract held, and a tool that sells it carries a money price: the caller is told which
    // listing to contract. A call to an action that only free tools sell goes on to 3.6.
    const moneySold = sold.filter(s => s.money);
    if (moneySold.length) {
      const first = moneySold[0]!;
      res.status(402).json({
        ...error(config.nodeId, 'PAYMENT_REQUIRED',
          `This capability is sold as ${moneySold.length === 1 ? 'the app-tool' : 'the app-tools'} `
          + moneySold.map(s => `"${ownerName}/${s.appId} · ${s.tool}"`).join(', ') + '. '
          + 'Take a contract on EXCHANGE (POST /v1/exchange/entitlements with the offering id) and '
          + 'call it again — this route and the app-tool endpoint settle the same contract.'
          + (moneySold.length > 1
            ? ` They are separate products at separate prices; hold more than one and this route settles the `
              + `cheapest unless you name it with "${APP_TOOL_HEADER}: {app_id}/{tool}".`
            : '')),
        ...paymentChallenge(config),
        app_tool: { owner: ownerName, app_id: first.appId, tool: first.tool, coordinate: `apptool:${ownerName}/${first.appId}` },
        app_tools: moneySold.map(s => ({
          owner: ownerName, app_id: s.appId, tool: s.tool,
          invoke: `/v1/apps/${ownerName}/${s.appId}/webmcp/tools/${s.tool}`,
        })),
      });
      return { ok: false };
    }
  }

  // 3.1 Uncontracted call: pace it here. A legacy morsel price (`commercial.payMorsels`) is pacing
  //     now and joins the toll in this one charge: part burns, the rest is credited to the owner (M1).
  const paced = await burnPacingToll({
    config, storage, callerGaii, providerOwner: ownerName,
    label: `ext:${ext.name}:${action.id}`, toll: pacingToll, res,
  });
  if (!paced.ok) return { ok: false };

  if (!payMoney) {
    // When the script throws, the pacing comes back: a failed use costs nothing.
    const giveBack = paced.charge ? { refund: paced.charge.reverse } : {};
    if (soldFreeUpstream) return { ok: true, upstream: true, ...giveBack };  // the door the caller used prices it at nothing
    if (!sold.length) return { ok: true, ...giveBack };     // free: nothing sells it, only the pacing was charged

    // 3.6 No contract held, and every tool that sells it is FREE (a pacing amount, no money price):
    //     nothing is asked for. The call is paced at the highest of those tools' amounts, less what
    //     3.1 already charged, and runs, as aimeat_app_tool_invoke runs a tool with no money price.
    //     Until 2026-10-17 such a call answered 402 "take a contract", so a person could not use a
    //     free app's own tools (Kehitysputki). A contract a caller does hold is settled at 3.5.
    //     The second charge has its own atomic debit, which is the decision, so a caller who covers
    //     3.1 and not this is refused after 3.1 and given the 3.1 pacing back.
    const extra = Math.min(Math.max(0, ...sold.map(s => s.tollMorsels)) - pacingToll, config.extensionMaxDebitPerCall);
    if (extra <= 0) return { ok: true, ...giveBack };
    const more = await burnPacingToll({
      config, storage, callerGaii, providerOwner: ownerName, label: `ext:${ext.name}:${action.id}`, toll: extra, res,
    });
    if (!more.ok) {
      await paced.charge?.reverse();
      return { ok: false };
    }
    const both = async () => { await paced.charge?.reverse(); await more.charge?.reverse(); };
    return { ok: true, refund: both };
  }

  // 3.9 The spend permission and the token were asked at 3.05, before the pacing.
  // 4. Money channel (D1/D3): spend the one-time token minted by a settled ext-call checkout. It was
  //    checked at 3.05; a refusal here is a replay racing this call for the same token, and the
  //    pacing charged at 3.1 is given back.
  const consumed = await consumeExtPayToken(storage, payToken, tokenFor);
  if (!consumed.ok) {
    await paced.charge?.reverse();
    paymentRequired(payMoney, consumed.reason);
    return { ok: false };
  }
  // Token valid and consumed: money settled. When the script throws, the pacing comes back. A sale
  // whose split names its payees per call is split now, by the payees this call's result names.
  const grant = consumed.grant;
  const tokenUsed = payToken ?? '';
  return {
    ok: true, ...(paced.charge ? { refund: paced.charge.reverse } : {}),
    ...(grant?.share ? { accrue: (designations?: DynamicDesignation[]) => accrueTokenShare(storage, grant, tokenUsed, designations) } : {}),
  };
}
