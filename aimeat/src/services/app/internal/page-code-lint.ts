/**
 * @file src/services/app/internal/page-code-lint.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publish warnings for nine page-code traps that app builders met and the appdev KB
 *   carried as advice, each read from the bytes at publish (pitfall round 2026-11-21, A8):
 *
 *     html-comment-closes-early      a `-->` inside a comment closes it, and the rest shows as text
 *     offline-parts-other-origin     an offline app loads a script, sheet or font from another address
 *     leaflet-l-shadowed             a page that loads Leaflet declares its own `L`
 *     keyframe-hides-under-less-motion  a kit page's keyframe ends hidden and holds its last frame
 *     body-first-child-is-node-block the page finds its root by position among the body's children
 *     session-fetch-parsed           session.fetch's answer read with the json method
 *     webgl-renderer-throws-without-gpu  the WebGL renderer constructed with no try before it
 *     own-fixed-overlay-under-the-node-marks  a bottom-fixed element on a page that names no chrome reserve
 *     own-payment-check              a hard-coded checkout link of an outside payment provider
 *
 *   ALL WARN, NONE BLOCKS, for the reason the artifact lint gives: each one has a page where it is
 *   right, and a publish that fails is a publish that gets worked around. Every reader scans with
 *   indexOf or a bounded pattern, never an unbounded one over the uploaded bytes (CodeQL
 *   js/polynomial-redos, the reason utils/html-blocks.ts exists).
 * @structure pageCodeFindings(html) · commentCloseFindings · offlineOriginFindings · leafletFindings ·
 *   keyframeHideFindings · bodyPositionFindings · sessionFetchFindings · webglRendererFindings ·
 *   chromeReserveFindings · paymentLinkFindings
 * @usage warnings.push(...pageCodeFindings(html));
 * @version-history
 *   v1.1.0 — 2026-12-29 — Three more warnings, each a trap builders met again after the advice was written
 *     (pitfall registry round, G1): the WebGL renderer outside try, a bottom-fixed element under the
 *     node's marks, and an outside checkout link. onLogin alone gets none: the lint's silence case and
 *     the publish gate's correct app both register onLogin alone, and their tests hold that silence.
 *   v1.0.2 — 2026-12-29 — Each block of keyframes is read once (security review portion 90, E-1).
 *   v1.0.0 — 2026-11-21 — Initial.
 *   v1.0.1 — 2026-11-22 — keyframeHideFindings and sessionFetchFindings build no pattern from the
 *     page's own text: each collects the names it needs (the animation names held forwards, the names
 *     the json method is called on) into a set and looks the name up (CodeQL js/regex-injection and
 *     js/incomplete-sanitization, alerts 1833-1836). A keyframe named inside a longer name
 *     (`fade` in `fade-out`) no longer counts as held.
 */
import type { AppArtifactFinding } from '../../app-record/artifact-finding.js';
import { elementBodies, withoutBlockComments } from '../../../utils/html-blocks.js';

function finding(pitfall: string, message: string): AppArtifactFinding {
  return { pitfall, severity: 'warn', message, url: `/v1/appdev/pitfalls/${pitfall}` };
}

/** The page with every `<script>` and `<style>` body cut out, in one pass per tag. */
function withoutCodeBlocks(html: string): string {
  let out = html;
  for (const tag of ['script', 'style']) {
    const lower = out.toLowerCase();
    let kept = '';
    let at = 0;
    for (;;) {
      const open = lower.indexOf(`<${tag}`, at);
      if (open === -1) { kept += out.slice(at); break; }
      const gt = lower.indexOf('>', open);
      const close = gt === -1 ? -1 : lower.indexOf(`</${tag}`, gt + 1);
      if (close === -1) { kept += out.slice(at, open); break; }
      kept += out.slice(at, gt + 1);
      at = close;
    }
    out = kept;
  }
  return out;
}

/** The inline scripts' code, block comments blanked. */
function inlineCode(html: string): string {
  return withoutBlockComments(elementBodies(html, 'script', attrs => !/\bsrc\s*=/i.test(attrs)).join('\n'));
}

/**
 * A `-->` the page shows as text: what is left after every whole comment `<!-- … -->` is removed,
 * outside scripts and styles. A comment closes at its FIRST `-->`, so an arrow written inside one
 * ("draft-->review") ends it early and the rest of the comment reaches the page.
 */
export function commentCloseFindings(html: string): AppArtifactFinding[] {
  const text = withoutCodeBlocks(html);
  let rest = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<!--', at);
    if (open === -1) { rest += text.slice(at); break; }
    rest += text.slice(at, open);
    const close = text.indexOf('-->', open + 4);
    if (close === -1) break;
    at = close + 3;
  }
  const stray = rest.indexOf('-->');
  if (stray === -1) return [];
  const before = rest.slice(Math.max(0, stray - 60), stray).replace(/\s+/g, ' ').trim();
  return [finding('html-comment-closes-early',
    `An HTML comment closes early: the page has a stray \`-->\` after "${before}". A comment ends at its FIRST \`-->\`, so an arrow `
    + 'written inside one (a relation such as draft-->review) closes it there, and everything after it shows on the live page as text. '
    + 'Write the relation in words inside a comment, and open the app signed out to read its body text once.')];
}

/** True when the head declares `<meta name="aimeat-offline">`. */
function declaresOffline(html: string): boolean {
  return /<meta\b[^>]{0,200}name\s*=\s*["']aimeat-offline["']/i.test(html.slice(0, 64 * 1024));
}

/**
 * An app that opens with no connection keeps only the parts served from its own address. A script,
 * a stylesheet or a font from anywhere else is left to the browser and is missing offline.
 */
export function offlineOriginFindings(html: string): AppArtifactFinding[] {
  if (!declaresOffline(html)) return [];
  const hosts = new Set<string>();
  const absolute = /^(?:https?:)?\/\//i;
  const tagRe = /<(script|link)\b([^>]{0,1000})>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const attrs = m[2];
    const isLink = m[1].toLowerCase() === 'link';
    if (isLink && !/\brel\s*=\s*["']?(?:stylesheet|preload|modulepreload)/i.test(attrs)) continue;
    const url = (isLink ? /\bhref\s*=\s*["']([^"']{1,500})["']/i : /\bsrc\s*=\s*["']([^"']{1,500})["']/i).exec(attrs)?.[1];
    if (url && absolute.test(url)) hosts.add(hostOf(url));
  }
  const css = elementBodies(html, 'style').join('\n');
  const urlRe = /url\(\s*["']?((?:https?:)?\/\/[^"')\s]{1,500})/gi;
  while ((m = urlRe.exec(css)) !== null) hosts.add(hostOf(m[1]));
  if (!hosts.size) return [];
  return [finding('offline-parts-other-origin',
    `This app declares \`aimeat-offline\` and loads parts from another address (${[...hosts].slice(0, 5).join(', ')}). `
    + 'The offline worker keeps only what is served from the app\'s own address, so those parts are missing when the app opens with no '
    + 'connection. Load every library, stylesheet and font with a path on this node (/lib/…, /v1/libs/…), never a full address.')];
}

function hostOf(url: string): string {
  return URL.canParse(url, 'https://x.invalid') ? new URL(url, 'https://x.invalid').host : url.slice(0, 60);
}

/**
 * A page that loads Leaflet and declares `L` of its own replaces the library's global, and every
 * `L.map` after it fails. Also a popup built from a template string with values in it.
 */
export function leafletFindings(html: string): AppArtifactFinding[] {
  if (!/\/lib\/leaflet@?\d*\//i.test(html)) return [];
  const code = inlineCode(html);
  const out: string[] = [];
  if (/(?:^|[\s;{(,])(?:var|let|const)\s+L\s*(?:=|;|,)/.test(code) || /\bfunction\s+L\s*\(/.test(code)) {
    out.push('the page declares a variable or function named `L`, which replaces Leaflet\'s own `L`: name yours anything else');
  }
  if (/\.bindPopup\s*\(\s*`[^`]{0,2000}\$\{/.test(code)) {
    out.push('a popup is built from a template string with values in it: escape each value with AIMEAT.escapeHtml or pass a DOM element, because a popup renders HTML');
  }
  if (!out.length) return [];
  return [finding('leaflet-l-shadowed', `This page loads Leaflet and ${out.join('; and ')}.`)];
}

/**
 * Under reduced motion or the kit's Less-motion switch every kit animation runs in 1 ms and holds
 * its last frame. A keyframe whose last frame hides the element (opacity 0, visibility hidden),
 * used with fill forwards or both, keeps that element hidden for its whole life.
 */
export function keyframeHideFindings(html: string): AppArtifactFinding[] {
  if (!/\/v1\/libs\/aimeat-atelier(?:-2)?(?:\.js|\?)/.test(html)) return [];
  const css = elementBodies(html, 'style').join('\n');
  const hiding: string[] = [];
  const kfRe = /@keyframes\s+([\w-]{1,80})\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = kfRe.exec(css)) !== null) {
    const body = blockAt(css, m.index + m[0].length);
    // The next one is looked for behind this block: a browser reads no keyframes inside keyframes, and
    // a stylesheet of thousands that never end was read to its end from each of them.
    kfRe.lastIndex = m.index + m[0].length + body.length;
    const frame = lastFrame(body);
    if (/opacity\s*:\s*0(?:\.0+)?\s*(?:;|$|!)/.test(frame) || /visibility\s*:\s*hidden/.test(frame)) hiding.push(m[1]);
  }
  if (!hiding.length) return [];
  const heldNames = new Set<string>();
  for (const body of ruleBodies(css)) {
    if (!/\b(?:forwards|both)\b/.test(body)) continue;
    for (const decl of body.matchAll(/animation(?:-name)?\s*:([^;}]{0,300})/g)) {
      for (const word of decl[1].match(/[\w-]{1,80}/g) ?? []) heldNames.add(word);
    }
  }
  const held = hiding.filter(name => heldNames.has(name));
  if (!held.length) return [];
  return [finding('keyframe-hides-under-less-motion',
    `The keyframe${held.length > 1 ? 's' : ''} ${held.map(n => '`' + n + '`').join(', ')} end${held.length > 1 ? '' : 's'} hidden and `
    + 'hold their last frame (fill forwards or both). Under reduced motion, or the kit\'s Less-motion switch, the kit runs every animation in 1 ms, '
    + 'so the element is hidden at once and never seen. Keep the element visible in its own rule, let the keyframe only bring it in '
    + '(fill backwards), and take it away with a class and a transition. Check with reduced motion emulated and with '
    + 'document.documentElement.dataset.akMotion = "less".')];
}

/** The text of the block that starts at `from` (just after its `{`), braces balanced. */
function blockAt(css: string, from: number): string {
  let depth = 1;
  for (let i = from; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(from, i);
  }
  return css.slice(from);
}

/** The declarations of a keyframe's end state: the last frame whose selector names `to` or `100%`. */
function lastFrame(body: string): string {
  let found = '';
  let at = 0;
  for (;;) {
    const open = body.indexOf('{', at);
    if (open === -1) return found;
    const close = body.indexOf('}', open);
    if (close === -1) return found;
    const selectors = body.slice(at, open).split(',').map(s => s.trim().toLowerCase());
    if (selectors.includes('to') || selectors.includes('100%')) found = body.slice(open + 1, close);
    at = close + 1;
  }
}

/** Every innermost `{ … }` body of the stylesheet. */
function ruleBodies(css: string): string[] {
  const out: string[] = [];
  let open = -1;
  for (let i = 0; i < css.length; i++) {
    if (css[i] === '{') open = i;
    else if (css[i] === '}' && open !== -1) { out.push(css.slice(open + 1, i)); open = -1; }
  }
  return out;
}

/**
 * While a search-visible app's page loads, the node's name-and-description block is the body's
 * first child (utils/app-page-body.ts). Code that finds its root by position meets that block.
 */
export function bodyPositionFindings(html: string): AppArtifactFinding[] {
  const code = inlineCode(html);
  const css = elementBodies(html, 'style').join('\n');
  const byPosition = /document\.body\.(?:firstElementChild|firstChild|children\s*\[\s*0\s*\]|childNodes\s*\[\s*0\s*\])/.test(code)
    || /\bbody\s*>\s*(?:\*\s*)?:first-(?:child|of-type)/.test(css);
  if (!byPosition) return [];
  return [finding('body-first-child-is-node-block',
    'This page finds an element by its position among the body\'s children (document.body.firstElementChild, children[0] or '
    + 'body > :first-child). When the app\'s search visibility is on, the node opens the body with the app\'s name and description '
    + '(#aimeat-app-body) while the page loads, and removes it just before DOMContentLoaded: code that runs before then, and that CSS, '
    + 'meet the node\'s block. Find your root by id (document.getElementById("app")).')];
}

/**
 * session.fetch resolves to the node's parsed envelope ({ ok, data, error }), not a Response, so
 * the json method on it throws "json is not a function". Only a call to a node path on a variable other
 * than window counts: the browser's own fetch is a Response.
 */
export function sessionFetchFindings(html: string): AppArtifactFinding[] {
  const code = inlineCode(html);
  const hits = new Set<string>();
  const chained = /\b([A-Za-z_$][\w$]{0,40})\s*\.\s*fetch\s*\(\s*["'`]\/v1\/[^"'`\n]{0,200}["'`][^;]{0,300}?\.json\s*\(\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = chained.exec(code)) !== null) if (!GLOBAL_FETCH.has(m[1])) hits.add(m[1]);
  const assigned = /(?:const|let|var)\s+([A-Za-z_$][\w$]{0,40})\s*=\s*await\s+([A-Za-z_$][\w$]{0,40})\s*\.\s*fetch\s*\(\s*["'`]\/v1\//g;
  // Every name the page calls json on, read once, so no pattern is built from the page's own text.
  const jsonCalled = new Set<string>();
  for (const call of code.matchAll(/(?<![\w$])([A-Za-z_$][\w$]{0,40})\s*\.\s*json\s*\(/g)) jsonCalled.add(call[1]);
  while ((m = assigned.exec(code)) !== null) {
    if (GLOBAL_FETCH.has(m[2])) continue;
    if (jsonCalled.has(m[1])) hits.add(m[2]);
  }
  if (!hits.size) return [];
  return [finding('session-fetch-parsed',
    `The json method is called on what ${[...hits].map(h => '`' + h + '.fetch`').join(', ')} answered. session.fetch resolves to the node's `
    + 'parsed envelope { ok, data, error }, not a Response, so calling json on it throws "json is not a function". Use the value as it is: check '
    + 'res.ok, read res.data, and show res.error.message when ok is false; a refusal does not throw.')];
}

const GLOBAL_FETCH = new Set(['window', 'self', 'globalThis']);

/**
 * `new THREE.WebGLRenderer(...)` throws when the browser gives no WebGL context (no GPU, WebGL turned
 * off, a remote desktop). An inline script that constructs it with no `try` before it in the same
 * block stops there, and that visitor sees an empty page. Each script block is read on its own,
 * because a `try` in another block does not catch this one.
 */
export function webglRendererFindings(html: string): AppArtifactFinding[] {
  const ctor = /\bnew\s+(?:THREE\s*\.\s*)?WebGLRenderer\s*\(/;
  const bare = elementBodies(html, 'script', attrs => !/\bsrc\s*=/i.test(attrs))
    .map(withoutBlockComments)
    .some(code => {
      const at = code.search(ctor);
      return at !== -1 && !/\btry\s*\{/.test(code.slice(0, at));
    });
  if (!bare) return [];
  return [finding('webgl-renderer-throws-without-gpu',
    'This page constructs `new THREE.WebGLRenderer(...)` with no try before it. The constructor throws when the browser gives no WebGL '
    + 'context (no GPU, WebGL turned off, a remote desktop or a locked-down work machine), so the script stops there and that visitor '
    + 'sees an empty page. Construct the renderer inside try/catch, and in the catch show the person a message (or a still picture) '
    + 'in place of the canvas.')];
}

/**
 * The node draws its marks (the attribution badge, the AI label, the install chip) on one fixed row
 * at the bottom of every served app and publishes that row's height as `--aimeat-chrome-bottom`
 * (utils/app-chrome-reserve.ts); the kit's shell carries it as `--ak-chrome-bottom`. A page rule that
 * fixes an element to the bottom, on a page that names neither, puts it under the marks.
 */
export function chromeReserveFindings(html: string): AppArtifactFinding[] {
  if (html.includes('--aimeat-chrome-bottom') || html.includes('--ak-chrome-bottom')) return [];
  const css = elementBodies(html, 'style').join('\n');
  const pinned = ruleBodies(css).some(body => /position\s*:\s*fixed/i.test(body)
    && /(?<![\w-])bottom\s*:\s*(?!auto\b)[^;]{1,80}/i.test(body));
  if (!pinned) return [];
  return [finding('own-fixed-overlay-under-the-node-marks',
    'A style rule fixes an element to the bottom of the screen (position: fixed with a bottom offset), and the page names neither '
    + '--aimeat-chrome-bottom nor --ak-chrome-bottom. The node draws its marks (the attribution badge, the AI label, the install button) '
    + 'on one fixed row at the bottom of every served app, and they paint over yours. Offset the element by the row the node '
    + 'reserves: `bottom: calc(var(--aimeat-chrome-bottom, 46px) + 8px)`, and pad a scrolling container by the same.')];
}

/** Checkout and payment-link addresses of outside payment providers, read as lower-case text. */
const PAYMENT_LINKS = [
  'buy.stripe.com/', 'checkout.stripe.com/', 'donate.stripe.com/', 'paypal.me/', 'paypal.com/paypalme/',
  'paypal.com/cgi-bin/webscr', 'paypal.com/donate', 'lemonsqueezy.com/checkout', 'lemonsqueezy.com/buy/', 'gumroad.com/l/',
];

/**
 * A hard-coded checkout link of an outside payment provider. A link returns to one fixed address and
 * opens the paid thing only after a payment check of the app's own, which is where a paid thing
 * opens without a payment. The node sells through the app's products on the owner's own account.
 */
export function paymentLinkFindings(html: string): AppArtifactFinding[] {
  const lower = html.toLowerCase();
  const hits = PAYMENT_LINKS.filter(link => lower.includes(link));
  if (!hits.length) return [];
  return [finding('own-payment-check',
    `This page links an outside checkout (${hits.slice(0, 3).join(', ')}). A payment link returns to one fixed address and leaves the `
    + 'app a payment check of its own, and each such check is a place where the paid thing opens without a payment. Sell with the '
    + 'app\'s products: the owner declares them (aimeat_app_manage action products_set), the page calls AIMEAT.commerce.finishPurchase() '
    + 'on load, isPaid(product, ref) to decide what to show and AIMEAT.commerce.buyProduct(product, { ref }) to sell, on the owner\'s own '
    + 'Stripe account. Skill aimeat-app-payments has the whole flow.')];
}

/** Every warning of this module, in one call for the artifact lint. */
export function pageCodeFindings(html: string): AppArtifactFinding[] {
  return [
    ...commentCloseFindings(html),
    ...offlineOriginFindings(html),
    ...leafletFindings(html),
    ...keyframeHideFindings(html),
    ...bodyPositionFindings(html),
    ...sessionFetchFindings(html),
    ...webglRendererFindings(html),
    ...chromeReserveFindings(html),
    ...paymentLinkFindings(html),
  ];
}
