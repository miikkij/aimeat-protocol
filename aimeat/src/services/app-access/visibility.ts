/**
 * @file src/services/app-access/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may see one app's detail: the rule a surface that describes an app (not one that
 *   serves its bytes behind a code) applies before it answers.
 *
 *   A listed app is everyone's. An app listed to the community is also every signed-in member's of
 *   this node (not the anonymous credential, not a session from another node). Either one opened to
 *   signed-in people or to one organism (its own audience, or the node's signed-in content access) is
 *   also only the readers' the app read's sign-in gate admits. An app an operator hid, an app behind
 *   an access code and an unlisted app are the owner's account's and an operator's; the operator's
 *   read of another person's app writes the operator trail, as the app read route does
 *   (routes/apps/read.ts). Everyone else is answered as if the app did not exist. readProgramMap asks
 *   this function for an app's data map (services/compliance/data-map-access.ts).
 * @structure AppViewer · mayViewApp()
 * @usage
 *   if (!(await mayViewApp(storage, config, viewer, app, 'detail'))) return notFound();
 * @version-history
 *   2026-12-28 — The members of the organism an app is opened to see it while its owner's account is closed
 *     (security review portion 85, C-4).
 *   2026-12-16 — The app's audience is asked (read-gate.ts signInGateOf), and readProgramMap calls this
 *     in place of its copy (security review portion 23, C3).
 *   2026-10-16 — Initial: aimeat_app_get answered a hidden, access-coded, unlisted or
 *     community-listed app to any caller (QA audit W15, coordinator addition).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appListingOf, type AppRecord } from '../../storage/types/apps.js';
import { operatorOverride, type OperatorAuth } from '../operator/override.js';
import { accountAppReader, signInGateOf } from './read-gate.js';
import { keptByOrganism } from '../app-record/access-facts.js';

/** The caller asking, in the terms the rule needs. */
export interface AppViewer {
    /** The account the caller acts in. Compared with the app's owner only when `member` is true. */
    ownerName: string;
    /** A signed-in person of this node or a principal acting for one; false for anonymous and visitors. */
    member: boolean;
    /** The session for the operator question (operator-override.ts). Absent: never an operator. */
    auth?: OperatorAuth;
}

/** Whether `viewer` may see `app`. `what` names the read in the operator trail. */
export async function mayViewApp(
    storage: Storage, config: AimeatConfig, viewer: AppViewer | null, app: AppRecord, what: string,
): Promise<boolean> {
    if (viewer?.member && viewer.ownerName === app.ownerName) return true;
    const listing = appListingOf(app);
    // An app of a closed account stays described to the members of the organism it is opened to: the audience below says who.
    const open = (!app.operatorHidden || keptByOrganism(app)) && !app.accessCode;
    const shown = open && (listing === 'listed' || (listing === 'community' && viewer?.member === true));
    // The app's audience, as the app read asks it (read-gate.ts signInGateOf): an app opened to one
    // organism or to signed-in people is described to the readers it admits (security review portion 23, C3).
    if (shown && !(await signInGateOf(storage, config, app, app, accountAppReader(viewer?.auth, viewer?.ownerName ?? '')))) return true;
    return operatorOverride(storage, config, viewer?.auth ?? null, {
        ownerOf: app.ownerName, area: 'app', action: 'read', subject: `${app.filename} ${what}`,
    });
}
