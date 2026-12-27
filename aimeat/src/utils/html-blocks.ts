/**
 * @file src/utils/html-blocks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading the `<style>` and `<script>` bodies out of a single-file app, in one pass.
 *
 *   WHY NOT THE ONE-LINE REGULAR EXPRESSION. `<style[^>]*>([\s\S]*?)<\/style>` is the obvious way
 *   to write this and it is quadratic on the bytes a stranger uploaded: the engine restarts at
 *   every `<style` in the file, and each start scans forward for a closing tag that a hostile page
 *   simply never writes. CodeQL reports it as js/polynomial-redos (alerts 1641 and 1642 on
 *   2026-09-20, in the publish-time checks that read every app at publish). Scanning with indexOf
 *   gives the same bodies in one pass, whatever the page contains.
 *
 *   AN UNCLOSED BLOCK ENDS THE READING, which is what the regular expression did too: with no
 *   closing tag it matched nothing from there on. It is also what a browser does, so a page cannot
 *   hide code from these checks by leaving a tag open.
 * @structure
 *   - RAW_TEXT_ELEMENTS — the elements whose content a browser reads as text
 *   - asciiLower(text) — the text lowered for a search, with every place where it was
 *   - elementBodies(html, tag, keep?) — the bodies of one element, in document order
 *   - scriptElements(html, { unclosed? }) — every `<script>` with its attributes, body and position
 *   - scriptBlockById(html, id, { json? }) — the body of an app's declaration block
 *   - withoutComments(text) — HTML with its `<!-- … -->` comments blanked
 *   - replaceElements(html, names, fn) — each `<name …>body</name>` replaced, left to right
 *   - withoutElement(html, name) — each closed element of one name replaced by a space, however its closing tag is written
 *   - stripTags(text, by) — every tag replaced by `by`
 *   - withoutBlockComments(code) — JavaScript with its `/* … *\/` comments blanked
 * @usage
 *   import { elementBodies } from '../utils/html-blocks.js';
 *   const css = elementBodies(html, 'style').join('\n');
 *   const js = elementBodies(html, 'script', attrs => !/\bsrc\s*=/i.test(attrs)).join('\n');
 * @version-history
 *   v1.5.0 — 2026-12-26 — asciiLower is exported and used by every scan here that returns a place, and
 *     RAW_TEXT_ELEMENTS is one list (security review portion 77, F-beee2ca2a7, F-106a1581b3).
 *   v1.4.0 — 2026-12-23 — withoutElement, for the welcome mat's check of a pasted page; stripTags is now
 *     also the refinery's and the replies reader's (security review portion 42, F-b495286978).
 *   v1.3.0 — 2026-12-17 — replaceElements and stripTags, for services/node-docs/markdown-negotiation.ts
 *     htmlToMarkdown, which converts an app's whole page for an agent and whose patterns were
 *     quadratic on a page of unclosed tags (security review portion 24, check:page-scan-patterns).
 *   v1.2.0 — 2026-12-16 — withoutComments moved here from services/app/format-md.ts, for the operator's
 *     copy scan (services/app/similarity.ts), whose regex strips were quadratic on a page of unclosed
 *     comments (secaudit 2026-12, portion 23, C1).
 *   v1.1.0 — 2026-12-11 — scriptElements and scriptBlockById, shared by the eight `<script>` readers
 *     that were quadratic on a page of unclosed tags (secaudit2026nov23 round 1).
 *   v1.0.0 — 2026-09-20 — Initial. Three copies of the same quadratic pattern in two services,
 *     replaced by one scan they share.
 */

/** The elements whose content a browser reads as text: a tag written inside one is not a tag. */
export const RAW_TEXT_ELEMENTS = ['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'] as const;

/**
 * The text lowered for a search of ASCII names, so that an index into it is an index into the text.
 * `toLowerCase()` makes `İ` (U+0130) two characters long, which moves every place after it, and turns
 * the Kelvin sign (U+212A) into a `k`, which no tag name holds; neither is an ASCII letter, so both
 * are taken out of the way first.
 */
export function asciiLower(text: string): string {
    return text.replace(/[\u0130\u212A]/g, '\uFFFD').toLowerCase();
}

/**
 * The bodies of every `<tag>…</tag>` in the page, in document order.
 *
 * `keep` is asked about the raw attribute text of each opening tag, which is how a caller skips the
 * blocks it must not read: a `<script src=…>` has no body of its own, and parsing one as this
 * page's code would be a claim about somebody else's file.
 */
export function elementBodies(html: string, tag: string, keep?: (attrs: string) => boolean): string[] {
    const out: string[] = [];
    const lower = asciiLower(html);
    const open = `<${tag.toLowerCase()}`;
    const close = `</${tag.toLowerCase()}`;

    let at = lower.indexOf(open);
    while (at !== -1) {
        const gt = html.indexOf('>', at + open.length);
        if (gt === -1) break;
        // `<styles>` is not `<style>`: the name has to end where the name ends.
        const nameEnd = html[at + open.length] ?? '>';
        const isTag = nameEnd === '>' || nameEnd === '/' || /\s/.test(nameEnd);
        const end = lower.indexOf(close, gt + 1);
        if (end === -1) break;
        if (isTag && (!keep || keep(html.slice(at + open.length, gt)))) out.push(html.slice(gt + 1, end));
        at = lower.indexOf(open, end + close.length);
    }
    return out;
}

/** One `<script>` element of a page: where it starts and ends, its raw attribute text and its body. */
export interface ScriptElement {
    /** Index of `<script`. */
    start: number;
    /** Index just past the closing tag's `>`, or the page's length when the element is never closed. */
    end: number;
    /** The raw text between `<script` and the `>` that ends the opening tag. */
    attrs: string;
    body: string;
    /** False for the last element when no closing tag follows it; the browser runs it to the end of the page. */
    closed: boolean;
}

/** Whether the character after a tag name ends the name, as the regular expression `\b` decided. */
const endsName = (ch: string | undefined) => ch === undefined || !/[A-Za-z0-9_]/.test(ch);

/**
 * Every `<script>` element of the page, in document order, in one pass.
 *
 * A script ends where a browser ends it: at `</script` followed by `>`, a space or `/`, up to the
 * next `>` (`</script >`, `</SCRIPT foo>`), never at `</scripts>`. Reading stops at the first
 * opening tag with no `>` or no closing tag after it, because the browser reads the rest of the page
 * as that script; with `unclosed: true` that last element is returned too, with `closed: false`.
 *
 * WHY (secaudit2026nov23 round 1, services/app/tour.ts:TOUR_BLO). Eight readers used the lazy
 * expression `<script…>([\s\S]*?)<\/script>`, which restarts at every opening tag and scans to the
 * end of the page when no closing tag follows: a 352 kB page of unclosed tags took about 4 seconds
 * per reader at publish, on the event loop.
 */
export function scriptElements(html: string, opts: { unclosed?: boolean } = {}): ScriptElement[] {
    const out: ScriptElement[] = [];
    const lower = asciiLower(html);
    let from = 0;
    for (;;) {
        let at = lower.indexOf('<script', from);
        while (at !== -1 && !endsName(html[at + 7])) at = lower.indexOf('<script', at + 7);
        if (at === -1) break;
        const gt = html.indexOf('>', at + 7);
        if (gt === -1) {
            if (opts.unclosed) out.push({ start: at, end: html.length, attrs: html.slice(at + 7), body: '', closed: false });
            break;
        }
        let close = lower.indexOf('</script', gt + 1);
        while (close !== -1 && !/[\s/>]/.test(html[close + 8] ?? '')) close = lower.indexOf('</script', close + 8);
        const closeEnd = close === -1 ? -1 : html.indexOf('>', close + 8);
        if (closeEnd === -1) {
            if (opts.unclosed) out.push({ start: at, end: html.length, attrs: html.slice(at + 7, gt), body: html.slice(gt + 1), closed: false });
            break;
        }
        out.push({ start: at, end: closeEnd + 1, attrs: html.slice(at + 7, gt), body: html.slice(gt + 1, close), closed: true });
        from = closeEnd + 1;
    }
    return out;
}

/**
 * The body of the first closed `<script>` whose opening tag carries `id="<id>"`, and with
 * `json: true` also `type="application/json"`; undefined when the page has none. This is how an app
 * declares its tour, config, workspaces, crews, layout and build notes.
 */
export function scriptBlockById(html: string, id: string, opts: { json?: boolean } = {}): string | undefined {
    const idRe = new RegExp(`\\bid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'i');
    for (const el of scriptElements(html)) {
        if (!idRe.test(el.attrs)) continue;
        if (opts.json && !/\btype\s*=\s*["']application\/json["']/i.test(el.attrs)) continue;
        return el.body;
    }
    return undefined;
}

/**
 * The text with its HTML comments taken out, read the way a browser reads them: a comment runs from
 * `<!--` to the next `-->`, and one that never closes runs to the end. A regex strip
 * (`/<!--[\s\S]*?-->/g`) left a `<!--` behind in two ways (CodeQL alert 1696): a comment that never
 * closes stayed whole, and removing one joined the text around it, `<!` and `--`, into a new one.
 * It was also quadratic on a page of `<!--` with no `-->`. A space stands where each comment was, so
 * nothing joins. Moved here from services/app/format-md.ts (2026-12-16).
 */
export function withoutComments(text: string): string {
    let out = '';
    let at = 0;
    for (;;) {
        const open = text.indexOf('<!--', at);
        if (open === -1) return out + text.slice(at);
        out += text.slice(at, open) + ' ';
        const close = text.indexOf('-->', open + 4);
        if (close === -1) return out;
        at = close + 3;
    }
}

/** True when `ch` would continue a tag name (the `\b` of a pattern: a letter, a digit or `_`). */
const isNameChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

/**
 * Each `<name …>body</name>` of the given names replaced by what `fn` answers, left to right, as
 * `html.replace(/<(n1|n2)\b[^>]*>([\s\S]*?)<\/\1>/gi, …)` replaces them, in one pass: the opening
 * tag ends at its first `>`, the body at the next `</name>` (any case), and an element with no
 * closing tag is left as it is. `fn` answers null to leave one element as it is.
 *
 * WHY. That pattern tries every `<` and, from an opener with no closer, reads to the end of the
 * text, so a page of openers costs the square of its size (security review portion 24: one
 * second for 128 kB of `<!--`, on the markdown an agent is served for an app with no description
 * for AIs). Here the next `>` and the next closer of each name are found once and reused, because
 * every later opener asks from a later position.
 */
export function replaceElements(
    html: string, names: readonly string[], fn: (name: string, attrs: string, body: string) => string | null,
): string {
    const lower = asciiLower(html);
    const wanted = names.map((n) => n.toLowerCase());
    let gt = -2;
    const nextGt = (from: number): number => {
        if (gt !== -1 && gt < from) gt = html.indexOf('>', from);
        return gt;
    };
    const closers = new Map<string, number>();
    const nextClose = (name: string, from: number): number => {
        let at = closers.get(name) ?? -2;
        if (at !== -1 && at < from) { at = lower.indexOf(`</${name}>`, from); closers.set(name, at); }
        return at;
    };
    let out = '';
    let at = 0;
    for (let i = html.indexOf('<', at); i !== -1; i = html.indexOf('<', i + 1)) {
        if (i < at) continue;
        const name = wanted.find((n) => lower.startsWith(n, i + 1) && !isNameChar(html[i + 1 + n.length]));
        if (!name) continue;
        const end = nextGt(i + 1 + name.length);
        // No `>` after this opener means none after any later one either.
        if (end === -1) break;
        const close = nextClose(name, end + 1);
        if (close === -1) continue;
        const replaced = fn(name, html.slice(i + 1 + name.length, end), html.slice(end + 1, close));
        if (replaced === null) continue;
        out += html.slice(at, i) + replaced;
        at = close + name.length + 3;
        i = at - 1;
    }
    return out + html.slice(at);
}

/**
 * Each `<name …>…</name …>` replaced by one space, as `/<name\b[\s\S]*?<\/name\b[^>]*>/gi` replaces it,
 * in one pass. The closing tag may carry spaces or attributes before its `>`, as a browser accepts it;
 * replaceElements asks for the plain `</name>`. An element with no closing tag stays as it is.
 */
export function withoutElement(html: string, name: 'script' | 'style'): string {
    const opener = name === 'script' ? /<script\b/gi : /<style\b/gi;
    const closer = name === 'script' ? /<\/script\b/gi : /<\/style\b/gi;
    let out = '';
    let at = 0;
    while (opener.exec(html)) {
        closer.lastIndex = opener.lastIndex;
        const end = closer.exec(html) ? html.indexOf('>', closer.lastIndex) : -1;
        // Nothing closes this element, so nothing closes a later one either.
        if (end === -1) break;
        out += html.slice(at, opener.lastIndex - name.length - 1) + ' ';
        at = end + 1;
        opener.lastIndex = at;
    }
    return out + html.slice(at);
}

/**
 * Each tag (`<` up to the next `>`, at least one character between) replaced by `by`, as
 * `text.replace(/<[^>]+>/g, by)` does, in one pass: that pattern read from every `<` of a text that
 * closed none to its end. (utils/html-tag-scan.ts replaceTags rewrites the tags of one name.)
 */
export function stripTags(text: string, by: string): string {
    let out = '';
    let at = 0;
    let gt = -2;
    for (let i = text.indexOf('<'); i !== -1; i = text.indexOf('<', i + 1)) {
        if (i < at) continue;
        if (gt !== -1 && gt <= i) gt = text.indexOf('>', i + 1);
        if (gt === -1) break;
        if (gt === i + 1) continue;
        out += text.slice(at, i) + by;
        at = gt + 1;
        i = gt;
    }
    return out + text.slice(at);
}

/**
 * The same code with every `/* … *\/` comment replaced by one space.
 *
 * A comment that is never closed takes the rest of the file with it, which is what a JavaScript
 * parser does with it as well. The regular expression this replaces left such a comment in place
 * and cost quadratic time to decide that.
 */
export function withoutBlockComments(code: string): string {
    let out = '';
    let at = 0;
    for (;;) {
        const start = code.indexOf('/*', at);
        if (start === -1) return out + code.slice(at);
        out += code.slice(at, start) + ' ';
        const end = code.indexOf('*/', start + 2);
        if (end === -1) return out;
        at = end + 2;
    }
}
