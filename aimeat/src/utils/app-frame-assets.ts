/**
 * @file src/utils/app-frame-assets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three files of the isolated frame (audit A7-1), read off disk once: the page that
 *   holds an app on a node several people share (src/static/app-frame.html), its script
 *   (src/static/app-frame.js), and the script the node puts in front of the app's own markup
 *   (src/static/app-frame-shim.js). They are real files rather than strings in this module so an
 *   editor, a linter and `node --check` can read them, the same reason app-sw-source.ts gives.
 * @structure appFrameHostHtml() · appFrameHostScript() · appFrameCoreScript() · appFrameShimSource() — each the file's text,
 *   or null when the static tree was not shipped with this node. Cached after the first read.
 *   FRAME_SUPPORT_MARK · withFrameShim(body) — the support script put in front of an app's markup,
 *   under the attribute services/app/serve-marks-strip.ts recognises it by.
 *   pageFrameShimSource() · withPageFrameShim(html) — the same for an HTML page in the page frame
 *   (src/static/page-frame-shim.js, routes/page-host.ts); pageFrameHolderHtml() · pageFrameHolderScript()
 *   — the holder the viewer frames, which frames the page (src/static/page-frame-holder.*).
 * @usage
 *   import { appFrameHostHtml } from '../utils/app-frame-assets.js';
 *   const html = appFrameHostHtml(); if (html) res.send(html);
 * @version-history
 *   v1.3.1 — 2026-12-26 — insertFirst finds its tag in one pass (security review portion 77, F-10e2b93e44),
 *     and never one written in a comment, a script or an attribute value.
 *   v1.3.0 — 2026-12-22 — withFrameShim takes `standalone`, for an app on the shared app host.
 *   v1.2.1 — 2026-11-22 — Comment only: appcat's viewer.js imports app-frame-core.js; the old
 *     catalogue's bundle is removed.
 *   v1.2.0 — 2026-10-16 — The page frame's support script (src/static/page-frame-shim.js), put in
 *     front of an HTML page the same way: pageFrameShimSource() · withPageFrameShim(html). The two
 *     share one insertion rule (insertFirst). The page frame's holder and its script.
 *   v1.1.0 — 2026-09-26 — appFrameCoreScript(): the grant and consent module app-frame.js imports.
 *   v1.0.0 — 2026-09-25 — Initial (audit A7-1: apps on shared nodes without an app origin).
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAssetDir } from '../server-bootstrap/asset-dirs.js';
import { findPageTag } from './html-inject.js';

/** Each file once read. `undefined` means "not looked for yet"; `null` means "not there". */
const cache = new Map<string, string | null>();

/**
 * One file of the static tree, or null. resolveAssetDir carries the four layouts the node runs in;
 * src/static is the tree whose name changes in the package (src/static → dist/static), so the path
 * is never built by hand here.
 */
function staticFile(name: string): string | null {
  if (cache.has(name)) return cache.get(name)!;
  const dir = resolveAssetDir('static', dirname(fileURLToPath(import.meta.url)), process.cwd());
  let text: string | null = null;
  if (dir) {
    try {
      text = readFileSync(join(dir, name), 'utf-8');
    } catch (err) {
      // The tree exists and the file does not: a packaging fault. Said once; the callers fall back
      // to serving the app sandboxed without the page around it.
      console.warn(`[app-frame] src/static/${name} is not readable: ${(err as Error).message}`);
    }
  }
  cache.set(name, text);
  return text;
}

/** The page that holds an app in the isolated frame. */
export function appFrameHostHtml(): string | null {
  return staticFile('app-frame.html');
}

/** That page's script, served at /app-frame.js. */
export function appFrameHostScript(): string | null {
  return staticFile('app-frame.js');
}

/** The grant and consent module that script imports, served at /app-frame-core.js (appcat's viewer.js imports it too). */
export function appFrameCoreScript(): string | null {
  return staticFile('app-frame-core.js');
}

/**
 * The script put in front of an app in the isolated frame, without its leading comment block: it
 * goes into every app the frame serves, and the header is for the people reading the file.
 */
export function appFrameShimSource(): string | null {
  return withoutFileHeader(staticFile('app-frame-shim.js'));
}

/** The file's text after its leading comment block and the blank lines around it; null stays null. */
function withoutFileHeader(text: string | null): string | null {
  const code = text?.trimStart() ?? '';
  const end = code.startsWith('/*') ? code.indexOf('*/', 2) : -1;
  return end === -1 ? text : code.slice(end + 2).trimStart();
}

/**
 * The attribute the support script's tag carries. It is a serve mark like the badge: a copy of the
 * app as the frame received it, published again, has the script taken out before it is stored
 * (services/app/serve-marks-strip.ts), and every serve puts the current one in once.
 */
export const FRAME_SUPPORT_MARK = 'data-aimeat-frame-support';

/**
 * Put the frame support script in front of everything the app wrote: right after `<head>`, else after
 * `<html>`, else after the doctype, else at the very start. It has to run before the app's first line,
 * because that line may be the localStorage read the browser refuses in an opaque origin.
 * `standalone`: no page of the node's holds this document (an app on the shared app host,
 * routes/subdomains.ts), so the script never waits for one.
 */
export function withFrameShim(body: Buffer | Uint8Array | string, opts: { standalone?: boolean } = {}): Buffer {
  const raw = typeof body === 'string' ? body : Buffer.from(body).toString('utf-8');
  const source = appFrameShimSource();
  if (!source) return Buffer.from(raw, 'utf-8');
  const flag = opts.standalone ? 'window.__AIMEAT_NO_FRAME_PAGE__=true;' : '';
  return Buffer.from(insertFirst(raw, `<script ${FRAME_SUPPORT_MARK}>${flag}${source}</script>`), 'utf-8');
}

/**
 * `tag` in front of everything the document wrote: after `<head>`, else `<html>`, else the doctype, else at the start.
 * The page's own tags are found in one pass (findPageTag): a pattern read to the end of the page from
 * every `<head` of a page that closes none, on the serve of a page a person wrote.
 */
function insertFirst(raw: string, tag: string): string {
  const cut = (findPageTag(raw, 'head') ?? findPageTag(raw, 'html'))?.end ?? doctypeEnd(raw);
  return raw.slice(0, cut) + tag + raw.slice(cut);
}

/** One past the doctype's `>` when the document opens with one, else 0. */
function doctypeEnd(raw: string): number {
  const open = /^\s*<!doctype/i.exec(raw);
  return open ? raw.indexOf('>', open[0].length) + 1 : 0;
}

/** The page frame's holder: the document the viewer frames, which frames the page (src/static/page-frame-holder.html). */
export function pageFrameHolderHtml(): string | null {
  return staticFile('page-frame-holder.html');
}

/** The holder's script, served at /p/_/holder.js, without its leading comment block. */
export function pageFrameHolderScript(): string | null {
  return withoutFileHeader(staticFile('page-frame-holder.js'));
}

/** The script put in front of an HTML page in the page frame, without its leading comment block. */
export function pageFrameShimSource(): string | null {
  return withoutFileHeader(staticFile('page-frame-shim.js'));
}

/**
 * Put the page frame's support script in front of everything an HTML page wrote, for the same reason
 * as withFrameShim: the page's first line may be the localStorage read the opaque origin refuses.
 * Without the script on disk the page is served as it is; the sandbox does not depend on it.
 */
export function withPageFrameShim(html: string): Buffer {
  const source = pageFrameShimSource();
  return Buffer.from(source ? insertFirst(html, `<script data-aimeat-page-support>${source}</script>`) : html, 'utf-8');
}
