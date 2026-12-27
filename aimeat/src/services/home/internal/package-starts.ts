/**
 * @file src/services/home/internal/package-starts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where each package the person had installed for them starts: the app the package's
 *   seller named as its start, with its name and address, for the owner's home.
 *
 *   THE SIGNAL IS THE INSTALL'S OWN RECORD. An install set names its `landing`, a package of the set
 *   and its app (the seller's choice: Family's setup steps, Corp's setup, Open's onboarding), and the
 *   apply keeps where that app opens on this AIMEAT in the record's `landing_path`
 *   (services/install/set-apply.ts, set-grants.ts landingPath). This reads the record, so no package
 *   or app name is written in this code. An install with no landing (a set the person installed on
 *   their own from Get apps names none) has no start here.
 *
 *   ONLY WHAT STILL EXISTS. The app is read by its name: an app removed since the install, or one
 *   that is no longer the person's, is left out.
 * @structure PackageStart · packageStartsFor(storage, config, owner)
 * @usage const starts = await packageStartsFor(storage, config, owner);
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (wish-omistajan-kotin-kym-paketin-paikalla-paketin-aloitus-ensin-e).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { NS_INSTALL_SETS } from '../../install-set/set-trust.js';
import { RECORD_SPEC } from '../../install-set/set-record-key.js';
import { appDisplayName } from '../../app/agent-surfaces.js';
import { resolveAppUrls } from '../../app-address/urls.js';
import { logger } from '../../../utils/logger.js';

export interface PackageStart {
    /** The installed package's name, as its install record keeps it ("Family & Friends"). */
    package: string;
    /** The start app's file name on this AIMEAT. */
    app: string;
    /** The start app's shown name. */
    name: string;
    /** Where the app opens: its own address. */
    url: string;
}

/** The path the apply records: `/v1/apps/<owner>/<file>?mode=inline`, both parts URI-encoded. */
const LANDING = /^\/v1\/apps\/([^/?#]+)\/([^/?#]+)\?mode=inline$/;

function decoded(part: string): string | null {
    try {
        return decodeURIComponent(part);
    } catch (err) {
        logger.warn('package-starts: a landing path that does not decode', { error: String(err) });
        return null;
    }
}

/** The start of every set install of this owner that names one, newest install first. */
export async function packageStartsFor(storage: Storage, config: AimeatConfig, owner: string): Promise<PackageStart[]> {
    const rows = await storage.listMemory(NS_INSTALL_SETS, { prefix: `install-sets.${owner}.` });
    const seen = new Set<string>();
    const found: Array<{ at: string; package: string; filename: string }> = [];
    for (const r of rows) {
        const v = r.value as { spec?: unknown; owner?: unknown; landing_path?: unknown; bundle?: { name?: unknown }; applied_at?: unknown } | null;
        // The key's prefix ends at the owner's dot, and the record names its owner: both must agree.
        if (!v || v.spec !== RECORD_SPEC || v.owner !== owner || typeof v.landing_path !== 'string') continue;
        const m = LANDING.exec(v.landing_path);
        const appOwner = m ? decoded(m[1]) : null;
        const filename = m ? decoded(m[2]) : null;
        if (!appOwner || !filename || appOwner !== owner || seen.has(filename)) continue;
        seen.add(filename);
        found.push({ at: typeof v.applied_at === 'string' ? v.applied_at : '', package: typeof v.bundle?.name === 'string' ? v.bundle.name : '', filename });
    }
    if (!found.length) return [];
    found.sort((a, b) => b.at.localeCompare(a.at));
    const urls = await resolveAppUrls(config, storage, found.map(f => ({ owner, filename: f.filename })));
    const out: PackageStart[] = [];
    for (const f of found) {
        const app = await storage.getAppByOwnerName(owner, f.filename);
        if (!app) continue;
        const name = appDisplayName(app);
        const url = urls[`${owner}/${f.filename}`];
        if (url) out.push({ package: f.package || name, app: f.filename, name, url });
    }
    return out;
}
