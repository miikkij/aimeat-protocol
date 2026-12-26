/**
 * @file html-inject.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared "inject a snippet before the closing </body>" transform used by every
 *   serve-time HTML injector (app badge, copy-protection domainLock/watermark). The one rule
 *   that matters: target the LAST </body> occurrence, never the first. App JavaScript routinely
 *   contains the literal string '</body>' (apps that build/export HTML in template strings), and
 *   a first-match replace lands the snippet inside that JS string — a SyntaxError that silently
 *   kills the whole app (the fatalii drum-slicer incident, 2026-07-16). The real closing tag is
 *   the last occurrence in any well-formed document, since scripts live inside <body>.
 * @structure injectBeforeClosingTag(text, snippet) — pure string transform; last </body>,
 *   fallback last </html>, else append.
 *   injectBeforeHeadClose(text, snippet) — first </head> outside raw text, or null.
 *   injectIntoHead(text, snippet) — before </head>, else after <body …>, else prepend.
 *   headCloseEnd(text) — one past the head's own </head>, or -1.
 *   findPageTag(text, name) — the page's own opening tag, never one written as text.
 *   findOpenTag(text, name) — the first opening tag anywhere, also in a script, by index scan.
 * @usage import { injectBeforeClosingTag } from './html-inject.js';
 * @version-history
 *   v1.4.1 — 2026-12-26 — The places are read with scanPage (utils/html-tag-scan.ts): a tag name in an
 *     attribute value opens nothing, and findPageTag finds `<body>` the same way. A page whose
 *     description named an `<iframe>` got no head tags (security review portion 77).
 *   v1.4.0 — 2026-12-26 — The raw-text elements are the shared list and `<noscript>`: a `</body>` inside
 *     an iframe, noframes, noembed, xmp or noscript took the marks where no reader sees them. The text
 *     is lowered with asciiLower, so `İ` moves no place (security review portion 77, F-106a1581b3,
 *     F-beee2ca2a7).
 *   v1.3.0 — 2026-12-16 — injectBeforeHeadClose() and injectIntoHead(): the head end gets the same
 *     scan as the body end, the first `</head>` outside raw text and comments. The app subdomain's
 *     sign-in shim, the standalone portfolio and the head metadata had each matched the first
 *     `</head>` anywhere, inside a head script's string too (pitfall review 2026-12-16).
 *   v1.2.0 — 2026-11-21 — The last `</body>` is the last one OUTSIDE a script, a style, a textarea,
 *     a title and a comment. A page with a script after its `</body>` whose code held the string
 *     '</body>' got the snippet inside that string, a SyntaxError that stopped the script.
 *   v1.1.0 — 2026-08-31 — findOpenTag(): locating `<body …>` or `<html …>` in an uploaded document
 *     is an index scan now, not `/<body[^>]*>/`. That regex restarts its `[^>]*` at every `<body`
 *     in the text, so a document written to contain a hundred thousand of them costs quadratic time
 *     on a serving thread (CodeQL js/polynomial-redos, alerts 1579/1580/1584).
 *   v1.0.0 — 2026-07-16 — Initial: last-match injection extracted from app-badge/app-protect
 *     first-match replaces that broke apps whose JS contains '</body>'.
 */
import { asciiLower, RAW_TEXT_ELEMENTS } from './html-blocks.js';
import { scanPage } from './html-tag-scan.js';

/**
 * The elements whose content is raw text: a `</body>` inside one is a string, never the tag. A browser
 * that runs scripts reads the content of `<noscript>` as text too.
 */
const RAW_TEXT = [...RAW_TEXT_ELEMENTS, 'noscript'] as const;

/** Where a tag starts, and one past its `>`. */
interface TagPlace { start: number; end: number }

/**
 * The first or the last closing tag of `name` outside raw text, comments and attribute values.
 *
 * The last-match rule alone failed for a page that puts a script AFTER its `</body>` (browsers accept
 * it): a `'</body>'` string in that script was the last match, and the snippet landed inside the
 * script's string, which is a SyntaxError.
 */
function closingTag(text: string, name: string, which: 'first' | 'last'): TagPlace | null {
    let found: TagPlace | null = null;
    scanPage(text, RAW_TEXT, (part) => {
        if (part.kind !== 'tag' || !part.closing || part.name !== name) return false;
        found = { start: part.start, end: part.end };
        return which === 'first';
    });
    return found;
}

/**
 * The page's own first `<name …>` opening tag: outside raw text, comments and attribute values, and
 * read to its own `>` over its quoted values. Null when the page has none.
 */
export function findPageTag(text: string, name: string): TagPlace | null {
    let found: TagPlace | null = null;
    scanPage(text, RAW_TEXT, (part) => {
        if (part.kind !== 'tag' || part.closing || part.name !== name) return false;
        found = { start: part.start, end: part.end };
        return true;
    });
    return found;
}

/**
 * Insert `snippet` immediately before the LAST `</body>` tag (fallback: last `</html>`,
 * else append to the end). Tolerates whitespace before `>` and any tag case. A `</body>` inside a
 * script, a style, a textarea, a title or a comment is text and never the tag, wherever it stands.
 * Pure — returns a new string, the original closing tag is kept intact.
 */
export function injectBeforeClosingTag(text: string, snippet: string): string {
    const at = (closingTag(text, 'body', 'last') ?? closingTag(text, 'html', 'last'))?.start ?? text.length;
    return text.slice(0, at) + snippet + text.slice(at);
}

/**
 * Insert `snippet` immediately before the FIRST `</head>` outside a script, a style, a textarea, a
 * title and a comment, or null when the document has none. The first, not the last: a head ends
 * once, and a later `</head>` can only be text (a page that builds HTML in a string). A string
 * replace on `/<\/head>/i` took the first match anywhere, so a head script that held the string
 * '</head>' got the snippet inside that string, the `</body>` defect of 2026-11-21 at the other end
 * of the page. Built with slices, so a `$` in the snippet is never read as a replacement pattern.
 */
export function injectBeforeHeadClose(text: string, snippet: string): string | null {
    const head = closingTag(text, 'head', 'first');
    return head && text.slice(0, head.start) + snippet + text.slice(head.start);
}

/** One past the `>` of the head's own `</head>` (the first outside raw text and comments), or -1. */
export function headCloseEnd(text: string): number {
    return closingTag(text, 'head', 'first')?.end ?? -1;
}

/**
 * Insert `snippet` into the document head: before its `</head>` (injectBeforeHeadClose), else just
 * after the `<body …>` opening tag, else at the start. The shape every serve-time head injector had
 * written for itself with first-match regexes.
 */
export function injectIntoHead(text: string, snippet: string): string {
    const headed = injectBeforeHeadClose(text, snippet);
    if (headed !== null) return headed;
    const body = findPageTag(text, 'body');
    if (body) return text.slice(0, body.end) + snippet + text.slice(body.end);
    return snippet + text;
}

/**
 * Where the first `<name …>` opening tag starts, and where it ends (one past its `>`). Null when
 * the document has no such tag, or when the tag never closes. A tag a script holds as text counts
 * too: an app that writes its `<h1>` from its script has one. For the page's own tag: findPageTag.
 *
 * An index scan rather than `/<name[^>]*>/i`, and the difference is not style. That regex has no
 * anchor, so the engine retries it at every position, and at each `<name` it finds it scans forward
 * with `[^>]*` looking for a `>` — quadratic on a document built out of `<body<body<body…`. Every
 * document these injectors touch is a file somebody uploaded, and a serving thread is the wrong
 * place to spend that.
 *
 * The name must end where a tag name ends: whitespace, `/` or `>`. `<bodyguard>` is not a body.
 */
export function findOpenTag(text: string, name: string): { start: number; end: number } | null {
    const lower = asciiLower(text);
    const needle = `<${name.toLowerCase()}`;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
        const after = lower[at + needle.length];
        if (after === undefined || (after !== '>' && after !== '/' && !/\s/.test(after))) continue;
        const gt = lower.indexOf('>', at);
        if (gt < 0) return null;
        return { start: at, end: gt + 1 };
    }
    return null;
}
