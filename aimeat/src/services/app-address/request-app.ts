/**
 * @file src/services/app-address/request-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The published app a request's page is, read from its Origin or Referer. The header is the
 *   client's word: it says whose name a plain component name is (services/component-address/app-name-context.ts)
 *   and which app a library request is for (services/cortex/holder-change.ts), and it allows nothing.
 * @structure appRefOfRequest(config, storage, headers)
 * @usage const app = await appRefOfRequest(config, storage, { origin: req.headers.origin, referer: req.headers.referer });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved out of services/cortex/holder-change.ts, which the component names also
 *     needed. A page address with a malformed escape names no app; it threw. The app of a POST from a page
 *     on the node's own address is read from its Referer; its Origin has no path.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { resolveAppOriginTarget } from './origin-target.js';

/** The app (`owner/filename`) whose page asks, from its Origin or Referer, or null. */
export async function appRefOfRequest(
    config: AimeatConfig, storage: Storage, headers: { origin?: string; referer?: string },
): Promise<string | null> {
    const from = headers.origin && headers.origin !== 'null' ? headers.origin : headers.referer;
    if (!from) return null;
    let url = URL.canParse(from) ? new URL(from) : null;
    if (!url) return null;
    // An Origin has no path. Where the path names the app, a page's POST carries the app in its Referer,
    // read only when it is of the same origin.
    if (from === headers.origin && headers.referer && URL.canParse(headers.referer) && new URL(headers.referer).origin === url.origin) {
        url = new URL(headers.referer);
    }
    const page = url;
    const host = page.hostname.toLowerCase();
    // No parsable apex: only the app origins match.
    const apex = URL.canParse(config.baseUrl) ? new URL(config.baseUrl).hostname.toLowerCase() : '';
    const pathRef = (re: RegExp): string | null => {
        const m = re.exec(page.pathname);
        if (!m) return null;
        try {
            return `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`;
        } catch (err) {
            // A malformed escape in the client's own header names no app; the request goes on without one.
            logger.debug('app of a request: malformed page address', { path: page.pathname, error: String(err) });
            return null;
        }
    };
    // The app on the node's own address (no app subdomains), and the path form on the bare app host.
    if (apex && host === apex) return pathRef(/^\/v1\/apps\/([^/]+)\/([^/?#]+)/);
    if (config.appHost && host === config.appHost.toLowerCase()) return pathRef(/^\/([^/]+)\/([^/?#]+)/);
    const target = await resolveAppOriginTarget(config, storage, page.origin);
    return target.ok && target.family === 'app' ? target.target : null;
}
