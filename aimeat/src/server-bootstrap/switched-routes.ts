/**
 * @file src/server-bootstrap/switched-routes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The addresses of each switched feature that has routes of its own, and the ones that go on
 *   answering while the operator has the feature off (server-bootstrap/flagged-mount.ts serves both).
 *
 *   WHAT STAYS OPEN. What a person needs to end, finish or read something they already have. A switch stops
 *   new work. It does not stop what goes on by itself: a kept card is charged for the update service a buyer
 *   bought, an installed copy runs, an installed library is served, work for the agents of an anchored node is
 *   queued and its owner notified. Each of those has its way to end here. A route that can also start
 *   something is open only when its service asks the switch for that part (turning automatic renewal on,
 *   buying from another node).
 *
 *   The prefixes cover every route of the feature's routers, so that each refusal names the setting; an
 *   address outside them answers a bare 404 while the feature is off (test/unit/feature-switch-routes.test.ts).
 * @structure SWITCHED_ROUTES (paths, alsoWhenOff per feature) · OPEN_WHILE_OFF · FeatureRoutes
 * @usage flagged.mountSwitch('packages', SWITCHED_ROUTES.packages, () => packagesRouter(config, storage));
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial: the path lists of routes-loader.ts and the two predicates of
 *     flagged-mount.ts, with what a buyer, a seller and the holder of an installed copy need while the
 *     feature is off (security review portion U8, F-869a10c7e8 and F-1effbe60ec).
 */
import type { Request } from 'express';
import { isShippedName } from '../services/feature-switch/shipped.js';

export interface FeatureRoutes {
  /** The path prefixes of the feature's routers, answered with 503 while it is off. */
  paths: string[];
  /** The requests its routers still answer while it is off. */
  alsoWhenOff?: (req: Request) => boolean;
}

/** `METHOD /path` as the router names it; `:name` stands for one segment. */
export const OPEN_WHILE_OFF = {
  packages: [
    // The buyer of an update service: what they hold, and its end or its next period.
    'GET /v1/package-sales/subscriptions', 'PUT /v1/package-sales/subscriptions/auto-renew', 'GET /v1/package-sales/offer',
    // A buyer on another node, who has no other way than these. The offers name what the node holds here.
    'POST /v1/federation/package-place/offers', 'POST /v1/federation/package-place/purchases',
    'POST /v1/federation/package-place/purchases/:id/complete', 'POST /v1/federation/package-place/auto-renew',
    // The same purchases from the buying node's side.
    'GET /v1/package-catalogue', 'POST /v1/package-catalogue/buy/complete', 'POST /v1/package-catalogue/auto-renew',
    // A code that is paid for is redeemed.
    'POST /v1/package-claims', 'POST /v1/federation/package-claims/:groupId',
    // What an account bought or sold, and money given back.
    'GET /v1/package-purchases', 'GET /v1/packages/:groupId/sales', 'POST /v1/packages/:groupId/sales/:order/refund',
    // A sale or a grant ends.
    'DELETE /v1/federation/package-sales/:groupId/orders/:order', 'DELETE /v1/federation/package-sales/:groupId/entitlements/:nodeId',
    'DELETE /v1/package-sales/entitlements', 'GET /v1/packages/:groupId/entitlements', 'DELETE /v1/packages/:groupId/entitlements/:nodeId',
    'POST /v1/packages/:groupId/versions/:version/withdraw',
    // An installed copy goes on running: it is seen and removed.
    'GET /v1/instances', 'GET /v1/instances/:id', 'GET /v1/instances/:id/status', 'DELETE /v1/instances/:id', 'DELETE /v1/set-installs/:setId',
  ],
  cortex: [
    // What an active library serves to the apps that load it.
    'GET /v1/cortex/:name/libs/:libFile', 'GET /v1/cortex/:owner/:name/libs/:libFile',
    'GET /v1/cortex/:name/prompts', 'GET /v1/cortex/:name/prompts/:promptName', 'GET /v1/cortex/:name/ontology',
    // It is served, so it can be turned off and removed.
    'POST /v1/cortex/:name/deactivate', 'DELETE /v1/cortex/:name',
  ],
  personalNodes: [
    // Work for the agents of an anchored node is queued and its owner notified: both can be ended.
    'GET /v1/personal/push/subscriptions/:nodeId', 'DELETE /v1/personal/push/subscribe/:id', 'DELETE /v1/personal/anchor/:nodeId',
  ],
} as const;

/** The segments of a path as sent. The names asked for here need no encoding. */
const segments = (path: string): string[] => path.split('/').filter(Boolean);

/** Whether a request is one of `routes`. A HEAD request is a GET, as Express answers it. */
function isOneOf(routes: readonly string[]): (req: Request) => boolean {
  const rows = routes.map((r) => { const [method, path] = r.split(' ') as [string, string]; return { method, path: segments(path) }; });
  return (req) => {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const asked = segments(req.path);
    return rows.some((r) => r.method === method && r.path.length === asked.length && r.path.every((s, i) => s.startsWith(':') || s === asked[i]));
  };
}

/**
 * A request to an extension the node ships, by name with or without a pinned version. The service that
 * runs it asks who holds the record too (services/feature-switch/shipped.ts extensionOff).
 */
function shippedExtensionRequest(req: Request): boolean {
  const [, base, name] = segments(req.path);
  return (base === 'ext' || base === 'extensions') && isShippedName((name ?? '').split(/@|%40/)[0]!);
}

export const SWITCHED_ROUTES = {
  portfolio: { paths: ['/v1/portfolio'] },
  extensions: { paths: ['/v1/extensions', '/v1/ext', '/v1/ext-hash'], alsoWhenOff: shippedExtensionRequest },
  cortex: { paths: ['/v1/cortex'], alsoWhenOff: isOneOf(OPEN_WHILE_OFF.cortex) },
  packages: {
    paths: ['/v1/packages', '/v1/instances', '/v1/install-sets', '/v1/set-installs', '/v1/package-install-requests',
      '/v1/package-catalogue', '/v1/package-distribution', '/v1/package-sales', '/v1/package-purchases', '/v1/package-sellers',
      '/v1/package-claims', '/v1/package-entitlements', '/v1/federation/packages', '/v1/federation/package-sales',
      '/v1/federation/package-claims', '/v1/federation/package-place'],
    alsoWhenOff: isOneOf(OPEN_WHILE_OFF.packages),
  },
  personalNodes: { paths: ['/v1/personal'], alsoWhenOff: isOneOf(OPEN_WHILE_OFF.personalNodes) },
  connectTunnel: { paths: ['/v1/connect/tunnel'] },
} satisfies Record<string, FeatureRoutes>;
