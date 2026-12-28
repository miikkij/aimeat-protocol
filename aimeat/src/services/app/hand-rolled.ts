/**
 * @file src/services/app/hand-rolled.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publish says when an app does by hand what a library of this node does.
 *
 *   The artifact lint names a library that is LOADED and never used. The opposite went unnamed,
 *   and it is the one that costs: a builder that never learned the node has a voice library
 *   writes its own recognition loop, one that never learned about aimeat-data posts to /v1/memory
 *   itself, and both work on the day they ship. The developer asked on 2026-09-19 whether builders
 *   use the libraries or write everything themselves; two live apps checked that day did use
 *   them, and nothing on the node would have said so if they had not.
 *
 *   HOW IT STAYS QUIET. A rule fires only when the app touches the browser API AND loads none of
 *   the libraries that would have done it; loading the library silences the rule, because the
 *   library's own page code may need the same API. Three rules of hand-rolled-more.ts are the
 *   exception, and say why there: the library is loaded and its own call is not used. Comments and string literals are taken out
 *   before anything is matched, so the word in a label or a note is not a use. Storage in the
 *   browser fires only from the third key on: a draft and a preference are not a store.
 *
 *   ONE hint that lists what it found, never one per rule, and always a WARNING: every one of
 *   these has a legitimate use somewhere, and the builder is told which library to look at, not
 *   that it may not publish.
 * @structure HAND_ROLLED_RULES · handRolledFindings(html) · handRolledLibraries(html)
 * @usage const hints = handRolledFindings(html);
 * @version-history
 *   2026-12-20 — Seven more rules from services/app/internal/hand-rolled-more.ts: a file export or import of
 *     its own, a record read and saved back with no version check, dates by hand, a word list of its own, a toast of its own
 *     beside the kit, code or fonts from an outside address the node serves, and a feedback field of
 *     its own. The first three of the second set fire beside the library when its call is not used. A
 *     page with no inline script is read too, for its markup.
 *   2026-12-19 — The clipboard hint names AIMEAT.copyText, which every library now puts on the page
 *     (_core/namespace.js).
 *   2026-12-19 — handRolledLibraries: the libraries whose job a page does by hand, for the dependency
 *     map (toKind hand) and the count beside a library on the Libraries page.
 *   2026-12-17 — withoutStrings's reader moved to utils/quoted-runs.ts blankQuotedRuns by extraction,
 *     shared with services/extension/internal/email.ts and services/provenance-embed/internal/pdf.ts (portion 24).
 *   2026-12-17 — withoutStrings blanks the string literals in one pass; the pattern it replaces was
 *     quadratic on a script of unclosed escaped literals (secaudit 2026-12, portion 24, F-943ecf5717).
 *     Same output, exported for its unit test.
 *   2026-12-16 — The chart rule's `createElementNS(` test and the register read are linear
 *     (drawsInCode, metaMatchAfterName): both patterns were quadratic on a page an uploader chose
 *     (secaudit 2026-12, portion 23, C1). Same answers.
 *   v1.2.1 — 2026-12-08 — The audio rule also matches a constructor taken through `window`
 *     (`var AC = window.AudioContext || window.webkitAudioContext; new AC()`), which a published
 *     game used while the rule stayed quiet (appdev pitfall games/phaser-game-without-aimeat-phaser).
 *   v1.2.0 — 2026-11-21 — Pan and zoom pointer code of its own (setPointerCapture, a wheel listener)
 *     with no camera or gesture pack loaded; a cortex pack counts as loaded from /v1/cortex/<pack>/
 *     (appdev pitfall mobile/canvas-pointer-capture-eats-child-clicks).
 *   v1.1.2 — 2026-10-17 — The chart hint names chart's radar kind; the kit has no atelier.radar() (pitfall-list round).
 *   v1.1.1 — 2026-09-20 — The inline scripts and their block comments are read by utils/html-blocks
 *     in one pass. Both patterns it replaces scanned to the end of the file from every `<script`
 *     and every `/*`, which is quadratic on a page that closes neither (CodeQL js/polynomial-redos,
 *     alert 1641). An unterminated comment now takes the rest of the file, as a parser does.
 *   2026-12-19 — Six more things done by hand: printing (window.print), a markdown renderer, a
 *     clipboard write, a service worker or a cache, a hand-written check of a Finnish identifier or
 *     an IBAN, and a timer that asks the node again (pollsOnATimer). Measured on 283 public apps
 *     that day; none had a rule. Two rules that name one thing are said once.
 *   v1.1.0 — 2026-09-19 — A chart drawn in code on a page that loads the Atelier kit. NOT a genre's
 *     own drawing: the first reading of three measured builds called their bar strip hand-drawn, and
 *     it was the almanac genre's own `.bars`, kept as a fork should keep it. So the rule is quiet for
 *     bars made of plain elements and for any genre that draws in SVG or canvas itself.
 *   v1.0.0 — 2026-09-19 — Initial.
 */
import type { AppArtifactFinding } from '../app-record/artifact-finding.js';
import { isAtelier2 } from '../app-record/atelier-version.js';
import { GENRE_BODIES } from '../../data/app-templates/genres.js';
import { elementBodies, withoutBlockComments } from '../../utils/html-blocks.js';
import { metaMatchAfterName } from '../../utils/html-tag-scan.js';
import { blankQuotedRuns } from '../../utils/quoted-runs.js';
import { moreFindings } from './internal/hand-rolled-more.js';

const PITFALL = 'hand-rolled';

interface Rule {
  /** What the app is doing, as a builder would say it. */
  what: string;
  test: RegExp;
  /** Loading any of these silences the rule. */
  libs: string[];
  /** The rule looks for an ADDRESS, so it has to see the string literals the other rules must not. */
  address?: boolean;
  /** What to say instead of "`<lib>` does this", when the answer is not a library to load. */
  instead?: string;
}

export const HAND_ROLLED_RULES: Rule[] = [
  { what: 'speech recognition or speech synthesis through the browser\'s own API', test: /\b(?:webkit)?SpeechRecognition\b|\bspeechSynthesis\b/, libs: ['aimeat-voice', 'aimeat-speech'] },
  { what: 'recording through `MediaRecorder`', test: /\bnew\s+MediaRecorder\s*\(/, libs: ['aimeat-voice', 'aimeat-speech'] },
  // The constructor is often taken into a variable first (`var AC = window.AudioContext ||
  // window.webkitAudioContext; new AC()`), so a reference through window counts as a use too.
  { what: 'an audio graph through `AudioContext`', test: /\bnew\s+(?:window\.)?(?:webkit)?AudioContext\s*\(|\bwindow\.(?:webkit)?AudioContext\b|\bwebkitAudioContext\b/, libs: ['aimeat-audio', 'aimeat-voice', 'aimeat-speech', 'aimeat-phaser', 'aimeat-game'] },
  { what: 'memory read or written with `fetch` to `/v1/memory`', test: /fetch\s*\([^)]{0,120}\/v1\/memory\b/, address: true, libs: ['aimeat-data', 'aimeat-atelier', 'aimeat-living'] },
  { what: 'a model called with `fetch` to `/v1/ai/`', test: /fetch\s*\([^)]{0,120}\/v1\/ai\//, address: true, libs: ['aimeat-ai', 'aimeat-voice', 'aimeat-decide'] },
  { what: 'files sent with `fetch` to `/v1/storage`', test: /fetch\s*\([^)]{0,120}\/v1\/storage\b/, address: true, libs: ['aimeat-storage', 'aimeat-assets'] },
  { what: 'a live stream opened with `EventSource` or `WebSocket` to this node', test: /\bnew\s+(?:EventSource|WebSocket)\s*\([^)]{0,120}\/v1\//, address: true, libs: ['aimeat-live', 'aimeat-agents', 'aimeat-tunnel'] },
  { what: 'a notification through `new Notification(`', test: /\bnew\s+Notification\s*\(/, libs: ['aimeat-push'] },
  {
    // Pointer capture on a surface takes every later event, clicks on its children included, and
    // a wheel zoom differs per device: the camera and gesture packs already handle both.
    what: 'pan and zoom pointer code of its own (`setPointerCapture`, or a `wheel` listener)',
    test: /\.setPointerCapture\s*\(|addEventListener\s*\(\s*["']wheel["']|\bonwheel\s*=/, address: true,
    libs: ['aimeat-viewport', 'aimeat-input', 'aimeat-dag', 'aimeat-flow', 'aimeat-canvas', 'aimeat-phaser', 'aimeat-game'],
    instead: 'the cortex packs `aimeat-viewport` (pan, zoom, pinch, with taps on children kept) and `aimeat-input` (drags and gestures) do this the same way on a finger, a mouse and a trackpad',
  },
  {
    // `auth.setLang`, which moves the PLATFORM's language, and not `i18n.setLang`, which a page
    // calls at start to bring the kit into step with it: a live app does exactly that
    // (`A.i18n.setLang(AIMEAT.auth.getLang())`) and the first version of this rule flagged it.
    what: 'a language control of its own (`auth.setLang(` called from the page)', test: /\bauth\s*\.\s*setLang\s*\(/i, libs: [],
    instead: 'the sign-in bar has the language switch (`AIMEAT.auth.mountLoginButton`, or the Atelier shell): declare `aimeat-locales` with two languages and repaint on the change',
  },
  // The six below were measured on 283 public apps on 2026-12-19, among the apps made after each
  // library existed: 9 of 10 that print called window.print(), 8 of 12 rendered markdown themselves,
  // 70 of 76 wrote the clipboard themselves, 3 of 3 registered a worker of their own.
  {
    what: 'printing through `window.print()`', test: /\bwindow\s*\.\s*print\s*\(/, libs: ['aimeat-print'],
    instead: '`aimeat-print` prints HTML, Markdown, tables and cards as measured pages with repeated headers, footers, page numbers and a preview',
  },
  {
    what: 'a markdown renderer of its own',
    test: /\bmarked\s*\.\s*parse\s*\(|\bmarked\s*\(|\bmarkdownit\s*\(|\bshowdown\s*\.\s*Converter\b|\bfunction\s+(?:renderMarkdown|renderMd|mdToHtml|markdownToHtml|parseMarkdown)\s*\(/,
    libs: ['aimeat-markdown', 'aimeat-editor'],
    instead: '`aimeat-markdown` renders it sanitized (`AIMEAT.md.render(text, target)`), with tables, task lists, code highlighting and diagrams in `renderRich`',
  },
  {
    // The kit has its own (atelier/copy.js), so a page that loads the kit is told as well: what
    // silences this rule is the library whose page code is the clipboard write.
    what: 'a clipboard write of its own', test: /\bnavigator\s*\.\s*clipboard\s*\.\s*writeText\s*\(/, libs: ['aimeat-agentface'],
    instead: '`AIMEAT.copyText(text)` copies with a fallback for a browser that refuses and answers whether it worked; every AIMEAT library puts it on the page, and `AIMEAT.atelier.copy(text)` on the kit is the same call',
  },
  {
    what: 'a clipboard write of its own', test: /\bexecCommand\s*\(\s*["']copy["']/, address: true, libs: ['aimeat-agentface'],
    instead: '`AIMEAT.copyText(text)` copies with a fallback for a browser that refuses and answers whether it worked; every AIMEAT library puts it on the page, and `AIMEAT.atelier.copy(text)` on the kit is the same call',
  },
  {
    // aimeat-push registers the app origin's worker itself, so its page code names the same call.
    what: 'a service worker or a cache of its own (`serviceWorker.register`, `caches.open`)',
    test: /\bnavigator\s*\.\s*serviceWorker\s*\.\s*register\s*\(|\bcaches\s*\.\s*open\s*\(/, libs: ['aimeat-offline', 'aimeat-push'],
    instead: '`aimeat-offline` keeps the page and a copy of the person\'s data on the device and sends the waiting changes in order when the node answers again',
  },
  {
    what: 'a check of a Finnish identifier or an IBAN written by hand',
    test: /\b(?:isValid|validate|check)(?:Ytunnus|YTunnus|BusinessId|Hetu|PersonalId|Iban|IBAN)\w*\s*\(/, libs: ['aimeat-validate'],
    instead: 'the Atelier form checks these from the schema (`format: "fi-business-id"`, `"fi-personal-id"`, `"iban"`) with the check digit and a message per field, and `aimeat-validate` does the same without the kit',
  },
];

/** What a timer's own work names when it asks the node again. */
const ASKS_AGAIN = /\b(?:fetch|poll\w*|refresh\w*|reload\w*|load(?:Data|Items|List|All|Rows|Records|Feed|Messages|State)?)\s*[(,]/;
/** Where a `setInterval(` call ends: its interval argument. */
const INTERVAL_END = /,\s*\d[\d_]*\s*\)/;
/** How far a timer's callback is read when no interval argument closes it. */
const TIMER_REACH = 400;

/**
 * A `setInterval` whose own work asks the node again: a fetch, or a call named for loading,
 * refreshing, reloading or polling. Each timer is read up to its interval argument, so a fetch in
 * the next statement is not the timer's. One pass over the timers, each read at most TIMER_REACH
 * characters.
 */
function pollsOnATimer(bare: string): boolean {
  for (const m of bare.matchAll(/\bsetInterval\s*\(/g)) {
    const start = (m.index ?? 0) + m[0].length;
    const reach = bare.slice(start, start + TIMER_REACH);
    const end = INTERVAL_END.exec(reach);
    if (ASKS_AGAIN.test(end ? reach.slice(0, end.index + 1) : reach)) return true;
  }
  return false;
}

/** The page's inline scripts, with comments and string literals blanked, so only CODE is matched. */
function codeOf(html: string): string {
  const scripts = elementBodies(html, 'script', attrs => !/\bsrc\s*=/i.test(attrs)).join('\n');
  return withoutBlockComments(scripts)
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, '$1 ');
}

/**
 * `fetch("/v1/memory")` needs its string, `"Uses AudioContext"` must lose its own: strings go only
 * for the word rules. Each string literal becomes `""`, exactly as
 * `code.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')` did, in one pass.
 *
 * WHY. That pattern tried every quote, and from a quote whose literal never closes it read to the
 * end of the line (a template literal: of the code) before trying the next quote, so a script of
 * backtick-backslash pairs cost the square of its size: 128 kB took 4 to 6 s and 1 MB 160 s, on
 * every HTML publish (secaudit 2026-12, portion 24, F-943ecf5717). The one-pass reader is
 * utils/quoted-runs.ts, which two other code paths of the same shape share.
 */
export function withoutStrings(code: string): string {
  return blankQuotedRuns(code, { '"': true, "'": true, '`': false });
}

/**
 * The code calls `createElementNS(` with a `)` somewhere after it, or `.getContext(`: the answer
 * `/createElementNS\s*\([^)]*\)|\.getContext\s*\(/` gave. That pattern ran `[^)]*` from every
 * `createElementNS(` to the end of code that closed none of them, which 1 MB of them took 16 s to
 * answer (secaudit 2026-12, portion 23, C1). The first call decides: when no `)` follows it, none
 * follows a later one either.
 */
function drawsInCode(bare: string): boolean {
  const call = /createElementNS\s*\(/.exec(bare);
  if (call && bare.indexOf(')', call.index + call[0].length) !== -1) return true;
  return /\.getContext\s*\(/.test(bare);
}

const loaded = (html: string, lib: string): boolean => (lib === 'aimeat-atelier' && isAtelier2(html)) || html.includes(`/v1/libs/${lib}.js`) || html.includes(`/v1/libs/${lib}?`)
  // A cortex pack loads from its own address.
  || html.includes(`/v1/cortex/${lib}/`);

/**
 * The findings of one page. `byHand`, when given, collects the library that does each thing the
 * page does by hand (the first of the rule's libraries), which the dependency map records so the
 * Libraries page can count the apps that did not find a library.
 */
export function handRolledFindings(html: string, byHand?: Set<string>): AppArtifactFinding[] {
  // A page with no inline script still names outside addresses and fields in its markup, so the
  // rules run on an empty script too; the ones that read code find nothing in it.
  const code = codeOf(html);
  const bare = withoutStrings(code);
  const found: string[] = [];
  for (const rule of HAND_ROLLED_RULES) {
    if (rule.libs.some(l => loaded(html, l))) continue;
    const hay = rule.address ? code : bare;
    if (!rule.test.test(hay)) continue;
    const said = `${rule.what}: ${rule.instead ?? rule.libs.slice(0, 2).map(l => '`' + l + '`').join(' or ') + ' does this'}`;
    // Two rules may name one thing (the clipboard through its API and through execCommand).
    if (!found.includes(said)) found.push(said);
    if (rule.libs[0]) byHand?.add(rule.libs[0]);
  }
  // A timer that asks the node again. Live data arrives as an event over the node's one stream,
  // which a tab shares and which costs nothing while nothing changes.
  if (!['aimeat-live', 'aimeat-agents'].some(l => loaded(html, l)) && pollsOnATimer(bare)) {
    byHand?.add('aimeat-live');
    found.push('a timer that asks the node again (`setInterval` with a fetch or a reload in it): `aimeat-live` tells the page when something changed (`AIMEAT.live.subscribe([...], reload)`), so it reads again only then');
  }
  // A chart built in code, on a page that loads the kit and never calls its chart or its gauge.
  // Quiet when the forked genre draws in SVG or canvas itself: keeping the genre's own figures
  // is the point of a fork.
  if (loaded(html, 'aimeat-atelier') && drawsInCode(bare)
    && /createElementNS\s*\([^)]{0,80}["'](?:rect|polyline|path|circle|line)["']|getContext\s*\(\s*["']2d["']/.test(code)
    && !/\.(?:chart|gauge|radar)\s*\(/.test(bare)) {
    const genre = metaMatchAfterName(html.slice(0, 8192), 'aimeat-register', /content\s*=\s*["']genre-([a-z0-9-]+)["']/i)?.[1];
    const genreDraws = genre ? /<svg|createElementNS|getContext\(/.test((GENRE_BODIES as Record<string, string>)[genre] ?? '') : false;
    if (!genreDraws) {
      found.push('a chart drawn in code (SVG shapes or a 2d canvas) while the kit is loaded: `AIMEAT.atelier.chart` draws bars, lines, areas, donuts, scatter and sparklines in the page\'s own tokens and follows the theme (`kind: "radar"` draws a radar), and `AIMEAT.atelier.gauge` is beside it');
    }
  }
  // A draft and a preference are not a store; a third key is.
  const keys = new Set([...code.matchAll(/\blocalStorage\.setItem\s*\(\s*(["'`])([^"'`]+)\1/g)].map(m => m[2]));
  if (keys.size >= 3 && !loaded(html, 'aimeat-data')) {
    byHand?.add('aimeat-data');
    found.push(`${keys.size} different keys kept in \`localStorage\`, which stays on one device and is lost with it: \`aimeat-data\` keeps a person's data on their node, one record per thing`);
  }
  // Seven more, three of which fire beside the library when its own call is not used.
  for (const said of moreFindings({ html, code, bare, loaded: lib => loaded(html, lib), byHand })) {
    if (!found.includes(said)) found.push(said);
  }
  if (!found.length) return [];
  return [{
    pitfall: PITFALL,
    severity: 'warn',
    message: 'This app does by hand what a library of this node already does: ' + found.join('; ') + '. '
      + 'A library follows the platform when it changes, and your own copy does not. `GET /v1/libs` (or part `libraries` of the build '
      + 'specification) lists every library with what it is for; read that list before you write a mechanism. If the hand-written one '
      + 'is deliberate, say why to the owner.',
    url: `/v1/appdev/pitfalls/${PITFALL}`,
  }];
}

/** The libraries whose job this page does by hand: what handRolledFindings names, as pack ids. */
export function handRolledLibraries(html: string): string[] {
  const byHand = new Set<string>();
  handRolledFindings(html, byHand);
  return [...byHand];
}
