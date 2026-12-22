/**
 * @file src/routes/apps/inline-frame.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The isolated frame on the app download route (audit A7-1). On a node that several
 *   people share and that has no app origin (services/app/isolation.ts), a runnable app request on
 *   the node's own address gets one of two answers, and neither puts the app's bytes in the node's
 *   origin:
 *     - a browser opening the app gets the page that holds the frame (src/static/app-frame.html). It
 *       carries none of the app's bytes; its script builds an opaque-origin iframe back to
 *       `?mode=frame` and gets the app its own grant;
 *     - everything else (that iframe, `?mode=frame` itself, an API client) gets the bytes with the
 *       CSP `sandbox` directive, and with the frame support script (src/static/app-frame-shim.js,
 *       put in place by utils/app-frame-assets.ts withFrameShim) as the document's first script.
 *   `?mode=frame` is sandboxed on every node, so the address means the same thing wherever it is
 *   used. The apex of a node with an app origin never reaches this file (it redirects); the shared app
 *   host serves the same page for an app that has no address of its own (routes/subdomains.ts). A node
 *   one person uses answers 'plain' for `?mode=inline` for that person's own apps, and the frame for an
 *   app a package installed.
 * @structure RunnableAnswer · runnableAnswer(config, storage, req, mode, app) · sendFrameHost(res) ·
 *   opensSharedFrame(req) · sendSharedFrameHost(res, app, nodeOrigin, holder) · sandboxedCsp(config) ·
 *   withFrameShim(body) · FRAME_HOST_CSP
 * @usage
 *   const answer = await runnableAnswer(config, storage, req, 'inline');
 *   if (answer === 'host') { sendFrameHost(res); return; }
 * @version-history
 *   v1.2.0 — 2026-12-22 — opensSharedFrame and sendSharedFrameHost: an app on the shared app host opens in
 *     the frame page, which can sign a person in (security review portion 30).
 *   v1.1.0 — 2026-10-04 — runnableAnswer takes the app: on a node one person uses, an app a package
 *     installed takes the isolated frame too. Fleet places ran without app origins and served bought
 *     apps with the owner's whole session, operator rights included.
 *   v1.0.0 — 2026-09-25 — Initial (audit A7-1: apps on shared nodes without an app origin).
 */
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appIsolationMode } from '../../services/app/isolation.js';
import { isPackageApp } from '../../services/packages/install/package-approvals.js';
import { appCsp } from '../../utils/app-csp.js';
import { escapeHtml } from '../../utils/html-escape.js';
import { markFramePage } from '../../middleware/shared-app-host.js';
import { appFrameHostHtml, withFrameShim } from '../../utils/app-frame-assets.js';

/** host: the page that holds the frame · sandboxed: the bytes in an opaque origin · plain: as before. */
export type RunnableAnswer = 'host' | 'sandboxed' | 'plain';

/**
 * The page that holds the frame runs one script of the node's own and nothing inline, frames only the
 * node, and is framed only by the node: an app in its frame cannot put the page inside itself.
 */
export const FRAME_HOST_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/**
 * A browser loading a document: a person opening the link, or a page of the node framing it.
 * `Sec-Fetch-Dest` is a header a script cannot set, and a wrong answer here costs nothing either way:
 * the bytes are sandboxed whichever answer is given, and the page only adds the way to sign in.
 */
function isDocumentLoad(req: Request): boolean {
  const dest = String(req.headers['sec-fetch-dest'] ?? '').toLowerCase();
  return dest === 'document' || dest === 'iframe' || dest === 'frame';
}

/** Which answer a runnable request on the node's own address gets. */
export async function runnableAnswer(
  config: AimeatConfig, storage: Storage, req: Request, mode: 'inline' | 'frame',
  app?: { owner: string; filename: string },
): Promise<RunnableAnswer> {
  if (mode === 'frame') return 'sandboxed';
  const isolation = await appIsolationMode(config, storage);
  // On a node one person uses, an app a package installed is somebody else's code under that person's
  // name, and that person is usually the operator too (a sold place). It takes the isolated frame, so
  // it holds only its grant, never the session (Jouni, 2026-10-04). The person's own apps stay plain.
  const framed = isolation === 'isolated-frame'
    || (isolation === 'shared-origin' && !!app && await isPackageApp(storage, app.owner, `${app.owner}/${app.filename}`));
  if (!framed) return 'plain';
  // Without the static tree the page cannot be served; the bytes still go out sandboxed, only without
  // a page to sign in through.
  return isDocumentLoad(req) && appFrameHostHtml() ? 'host' : 'sandboxed';
}

/** Send the page that holds the frame. The same page for every app and every person. */
export function sendFrameHost(res: Response): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', FRAME_HOST_CSP);
  // Revalidated, so a node version with a newer page reaches the next open.
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send(appFrameHostHtml());
}

/**
 * A browser opening an app on the shared app host (`apps.<apex>/<owner>/<file>`), which gets the page
 * that holds the frame; `?mode=frame` is that page's own request for the bytes. A browser sends no
 * Sec-Fetch headers to a plain-http address that is not localhost, and there Upgrade-Insecure-Requests
 * is the header only a navigation carries.
 */
export function opensSharedFrame(req: Request): boolean {
  if (req.query.mode === 'frame' || !appFrameHostHtml()) return false;
  return isDocumentLoad(req) || (req.headers['sec-fetch-dest'] === undefined && req.headers['upgrade-insecure-requests'] === '1');
}

/**
 * The same page on the shared app host. It carries the app's name and the node's own origin, because the
 * consent window opens there; that origin may frame the page, as it may frame the app's bytes. `holder`
 * names the account (routes/origin-owner-cookie.ts ownerMark) and goes into the key the page keeps the
 * app's storage under, so a later account with the same name does not read what an earlier one's app left.
 */
export function sendSharedFrameHost(res: Response, app: string, nodeOrigin: string, holder: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Security-Policy', FRAME_HOST_CSP.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${nodeOrigin}`));
  markFramePage(res);
  // One address answers with this page or with the bytes, by who asks.
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).send((appFrameHostHtml() ?? '').replace('<body>', () => `<body data-aimeat-app="${escapeHtml(app)}" data-aimeat-node="${escapeHtml(nodeOrigin)}" data-aimeat-holder="${escapeHtml(holder)}">`));
}

/** The CSP for the bytes in the frame: the app's usual policy with the `sandbox` directive in front. */
export function sandboxedCsp(config: AimeatConfig): string {
  let nodeOrigin = '';
  // eslint-disable-next-line aimeat/no-silent-catch -- an unparseable baseUrl has no origin to name; 'self' still stands
  try { nodeOrigin = new URL(config.baseUrl).origin; } catch { /* 'self' only */ }
  return appCsp(nodeOrigin, '', { sandboxed: true });
}

/** The support script in front of the app's markup lives with the file it reads (utils/app-frame-assets.ts). */
export { withFrameShim };
