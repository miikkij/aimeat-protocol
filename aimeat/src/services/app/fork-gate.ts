/**
 * @file src/services/app/fork-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a caller may fork one app, and the source read. POST
 *   /v1/apps/:owner/:filename/fork and the MCP tool aimeat_app_fork each read the source and asked
 *   their own three gates before forkApp (services/app/lifecycle.ts) copied it. The route admitted the
 *   source's owner to an app the operator hid and asked operatorOverride wherever a gate would refuse;
 *   the tool refused a hidden source to everybody, its owner included, and held that "agents are never
 *   operators here", so the operator's agent holding operator:admin was refused on a source the route
 *   let it fork (structure programme 2026-11, unit 2b, B9). The operator ruling of 2026-10-05
 *   (services/operator/override.ts) asks one operator question on both surfaces.
 *
 *   THE GATES, in order. A source the operator hid is not found for anyone but its owner and the
 *   operator; its owner is refused with the reason when moderation.hide_closed_content is on. A source whose audience does not admit the caller (signInGateOf, the read gate's own
 *   question: an app opened to one organism, to signed-in people, or a node with signed-in content
 *   access) refuses everyone but its owner, the operator and the people it admits. A source not open for forking refuses everyone but its owner and the operator. A source
 *   behind an access code needs that code from everyone but its owner and the operator. A paced
 *   source needs a licence on the caller's owner GHII (the coordinate the purchase receipt stored),
 *   for the version copied, from everyone but its owner and the operator. The operator is asked only
 *   where a gate would refuse a caller who is not the owner, so the trail is written only for a fork
 *   that needed the pass. The refusal names the gate; each surface words it.
 * @structure ForkGate · forkSourceFor(storage, config, caller, src)
 * @usage
 *   const gate = await forkSourceFor(storage, config, { owner, gaii, auth: req.auth }, { owner: srcOwner, filename, version });
 *   if (!gate.ok) return refuse(gate.refusal);
 * @version-history
 *   2026-12-30 — A version that is no whole number of a version is a missing app; it failed in the database
 *     (security review portion 98).
 *   2026-12-27 — With moderation.hide_closed_content the owner of a hidden app does not fork it: the copy was
 *     not hidden (consumer accounts phase 5).
 *   2026-12-26 — An app only its owner opens is a missing one to another account (stranger-gate.ts).
 *   2026-12-25 — An unlisted app behind a code, not open for forking, is a missing one to a stranger
 *     (consumer accounts phase 1, row 7).
 *   2026-12-16 — A wrong access code is counted per caller and per app (services/app-access/access-code.ts);
 *     past ten in fifteen minutes the gate is `too-many-tries`. The operator is asked for the code only
 *     after a code that does not match (security review portion 22, F-b23b94a075).
 *   v1.2.1 — 2026-12-08 — A licence is read under the app's former names too, when it moved to another owner.
 *   v1.2.0 — 2026-11-19 — Gate `audience`: a forkable app opened only to one organism gave its whole
 *     source to any signed-in account of the node, while the read gate refused them the page. The fork
 *     gate now asks signInGateOf() (services/app-access/read-gate.ts), the read gate's one decision; owner,
 *     operator and the people the app admits fork as before (feature audit 2026-11-19, 1.1).
 *   v1.1.0 — 2026-11-15 — Gate `access-code`: a source behind an access code needs the code
 *     (caller.accessCode equal to the latest row's accessCode, the read gate's rule) from everyone but
 *     its owner and the operator. A fork copied the protected bytes with no code (E2E audit M093).
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, phase B, B9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { wholeValue } from '../../utils/stored-value.js';
import { closedContentHidden } from '../../storage/withheld-state.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';
import { appIsPaced, appToll } from '../app-record/pacing.js';
import { currentAppRow } from './served-protection.js';
import { signInGateOf, accountAppReader } from '../app-access/read-gate.js';
import { keptFromStranger } from '../app-rights/stranger-gate.js';
import { appCodeMatches } from '../app-access/access-code.js';
import { hasLicenseUnderAnyName } from '../app-rights/former-names.js';

export type ForkRefusal =
    | { gate: 'missing' }
    | { gate: 'hidden' }
    /** An operator hid the app, and the caller is its owner: 403 with FORK_OF_HIDDEN_REFUSED. */
    | { gate: 'hidden-from-owner' }
    /** The read gate refuses this caller the app: `account` is whether it is an account of this node (403) or not (401). */
    | { gate: 'audience'; account: boolean }
    | { gate: 'not-forkable' }
    | { gate: 'access-code' }
    /** The caller sent too many wrong access codes in the window (services/app-access/access-code.ts): 429. */
    | { gate: 'too-many-tries' }
    | { gate: 'purchase-required'; toll: number };

/** What the owner of a hidden app hears, on REST and MCP. */
export const FORK_OF_HIDDEN_REFUSED = 'An operator of this AIMEAT has hidden this app, so it cannot be forked, by its owner either: the copy would open to everyone what the operator closed. Ask the operator to show the app again, or appeal the decision.';

export type ForkGate = { ok: true; source: AppRecord } | { ok: false; refusal: ForkRefusal };

/**
 * The source app when `caller` may fork it. `caller.owner` is the caller's account name, `gaii` its
 * identity (the licence is asked of ownerGhiiOf(gaii)), `auth` the session for the operator's pass,
 * `accessCode` the code the caller sent for an app behind one, `address` the request's address (a
 * wrong code is counted against it, or against the caller's account when there is none).
 */
export async function forkSourceFor(
    storage: Storage, config: AimeatConfig,
    caller: { owner: string; gaii: string; auth: OperatorAuth | null | undefined; accessCode?: string | undefined; address?: string | undefined },
    src: { owner: string; filename: string; version?: number | undefined },
): Promise<ForkGate> {
    const asked = src.version === undefined || wholeValue(src.version, 1, 2_147_483_647) !== undefined;
    const source = asked ? await storage.getAppByOwnerName(src.owner, src.filename, src.version) : null;
    if (!source) return { ok: false, refusal: { gate: 'missing' } };

    const sameOwner = caller.owner === source.ownerName;
    // The pacing amount is the latest version's, also when an older version is forked: a publish
    // writes it on its new row only (QA audit F10a-01).
    const current = await currentAppRow(storage, source, src.version);
    const paced = appIsPaced(config, current.manifest);
    // Who may open the app (its `access` setting, or the node's signed-in content access) is the read
    // gate's own question, asked here with no operator pass: the operator is asked once, below.
    const audience = sameOwner ? null
        : await signInGateOf(storage, config, source, current, accountAppReader(caller.auth, caller.owner));
    let operatorAsked: boolean | undefined;
    const operatorPass = async (): Promise<boolean> => (operatorAsked ??= await operatorOverride(storage, config, caller.auth, {
        ownerOf: source.ownerName, area: 'app', action: 'fork', subject: src.filename,
    }));
    const hidden = !!source.operatorHidden || !!current.operatorHidden;
    let isOperator = !sameOwner && (hidden || !source.forkable || paced || !!audience) && await operatorPass();

    // Mirrors the read gate's 404, so moderation status is not leaked through a fork. The owner knows of the
    // hide, and is refused in words on a node that hides closed content everywhere: the copy would be the same app under another name, open to everyone.
    if (hidden && !isOperator && !sameOwner) return { ok: false, refusal: { gate: 'hidden' } };
    if (hidden && sameOwner && closedContentHidden() && !(await operatorPass())) return { ok: false, refusal: { gate: 'hidden-from-owner' } };
    // A fork copies the page the app's audience keeps from everybody else, so a caller the read gate
    // refuses (an app opened to one organism, and the caller not in it) is refused here as well.
    // An app only its owner opens is a missing one to an account that does not know it.
    if (audience && !isOperator) {
        const unknown = audience.ownerOnly && audience.account
            && await keptFromStranger(storage, source, current, accountAppReader(caller.auth, caller.owner));
        return { ok: false, refusal: unknown ? { gate: 'missing' } : { gate: 'audience', account: audience.account } };
    }
    // An unlisted app behind a code that is not open for forking is a missing one to a caller who does
    // not know it (stranger-gate.ts keptFromStranger). One its owner opened for forking asks its code below.
    if (!isOperator && !sameOwner && !source.forkable) {
        const unknown = await keptFromStranger(storage, source, current, accountAppReader(caller.auth, caller.owner));
        return { ok: false, refusal: { gate: unknown ? 'missing' : 'not-forkable' } };
    }
    // A fork copies the bytes the access code keeps from other people, so it asks the code the read
    // gate asks; the owner and the operator fork without it, as they open the app without it. The
    // code is the latest version's, as the read gate takes it (a publish writes it on its new row
    // only), and a wrong one is counted per caller and per app (services/app-access/access-code.ts): the
    // request's address, or the caller's account on MCP.
    if (current.accessCode && !isOperator && !sameOwner) {
        const answer = await appCodeMatches(current, caller.accessCode, { address: caller.address, account: ownerGhiiOf(caller.gaii) });
        if (answer !== 'match') {
            isOperator = await operatorPass();
            if (!isOperator) return { ok: false, refusal: { gate: answer === 'too-many' ? 'too-many-tries' : 'access-code' } };
        }
    }
    if (paced && !sameOwner && !isOperator) {
        // The version copied: a single licence covers the version bought (feature-list audit #110).
        const licensed = await hasLicenseUnderAnyName(storage, ownerGhiiOf(caller.gaii), source.ownerGaii, src.filename, undefined, source.versionNumber);
        if (!licensed) return { ok: false, refusal: { gate: 'purchase-required', toll: appToll(current.manifest) } };
    }
    return { ok: true, source };
}
