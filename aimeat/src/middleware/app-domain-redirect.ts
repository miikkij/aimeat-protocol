/**
 * @file src/middleware/app-domain-redirect.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's other own addresses send the visitor to its primary one, when the owner chose
 *   so (services/app-domains/, `others: 'redirect'`, the recommended setting): one origin is one
 *   sign-in and one browser storage, and search engines see one site. A GET or HEAD gets 301 and any
 *   other method 308, which keeps the method and the body. The path and the query go along.
 *
 *   Runs right after subdomainMiddleware, which sets `req.appDomain`. A request on the app host, the
 *   apex or the primary itself passes untouched.
 * @structure appDomainRedirect()
 * @usage app.use(appDomainRedirect()); // after subdomainMiddleware
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import type { Request, Response, NextFunction } from 'express';

export function appDomainRedirect() {
  return (req: Request, res: Response, next: NextFunction) => {
    const own = req.appDomain;
    if (!own || own.others !== 'redirect' || !own.primaryDomain || own.primaryDomain === own.domain) return next();
    const status = req.method === 'GET' || req.method === 'HEAD' ? 301 : 308;
    res.redirect(status, `https://${own.primaryDomain}${req.originalUrl.startsWith('/') ? req.originalUrl : '/'}`);
  };
}
