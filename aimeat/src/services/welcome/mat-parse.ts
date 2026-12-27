/**
 * @file src/services/welcome/mat-parse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading a welcome mat out of whatever the person pasted (aimeat_remake/
 *   03-welcome-mat.md). The paste comes from a chat window, so it arrives wrapped in whatever the
 *   model said around it — "Here's your welcome mat! Let me know if you want changes." The box
 *   therefore does NOT demand clean input: five attempts run in order and the first that hits wins.
 *
 *   The one thing it will not do is invent a page. A paste with no HTML in it at all is rejected,
 *   and the rejection names what was missing so the person knows what to fix. There is no skip:
 *   the mat is the condition of having a home, so "accept anything" would hand out homes to people
 *   whose AI produced nothing, which is the failure this gate exists to catch.
 * @structure
 *   - parseWelcomeMat(raw): the five levels → { ok, html, level, meta } or { ok:false, missing }
 *   - readWelcomeMatMeta(html): the four ai-* meta fields + title, all optional
 *   - takeProfileBlock(html): the private interview answers out, and the page without them
 *   - WELCOME_MAT_BEGIN / _END: the markers the prompt asks the model to emit
 *   - PROFILE_BLOCK_ID: the id of the private answers block
 * @usage
 *   import { parseWelcomeMat } from './mat-parse.js';
 *   const parsed = parseWelcomeMat(req.body.paste);
 * @version-history
 *   2026-12-26 — takeProfileBlock reads comments as a browser does: a comment that names the profile block
 *     ends at its own end, and the page after it stays.
 *   2026-12-26 — The private profile block ends at every end tag a browser accepts, and at the end of the
 *     page when nothing ends it: such a block stayed in the stored page (security review, unit 9).
 *   2026-12-23 — hasVisibleContent reads the page with the one-pass helpers of utils/html-blocks.ts, and
 *     takeProfileBlock finds the profile block in one pass: a pasted page of openers that nothing closes took quadratic time (security review portion 42, F-b495286978).
 *   2026-12-22 — fromCodeBlock reads the blocks with llm-strip.ts fencedBlocks: a fence followed by a
 *     long run of spaces took quadratic time.
 *   2026-11-16 — hasVisibleContent's script and style patterns end at `</script ...>` with any
 *     attributes or spaces before `>`, as a browser ends them (CodeQL bad tag filter).
 *   2026-10-31 — readWelcomeMatMeta reads the `<meta>` tags and the `<title>` in one linear pass
 *     (utils/html-tag-scan.ts), in place of two patterns per field that cost the square of the paste's
 *     size on a page full of `<meta` openers (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-1).
 *   v1.1.1 — 2026-10-05 — HTML is escaped with escapeHtml (utils/html-escape.ts), which escapes all five characters (secaudit 2026-10, C8).
 *   v1.1.0 — 2026-10-03 — The profile interview's answers travel in the page as one
 *     `<script type="application/json" id="aimeat-profile">` element. A successful parse returns
 *     them as `profile` and returns the page WITHOUT that element, because the page is published
 *     and the answers (challenges, repeated work, what is unclear) are private. A broken block is
 *     removed as well and yields no profile.
 *   v1.0.0 — 2026-08-07 — Initial (remake phase 2).
 */
import { escapeHtml } from '../../utils/html-escape.js';
import { fencedBlocks } from '../ai/llm-strip.js';
import { metaTags, metaContentOf, titleText, type MetaAttributes } from '../../utils/html-tag-scan.js';
import { stripTags, withoutComments, withoutElement } from '../../utils/html-blocks.js';

export const WELCOME_MAT_BEGIN = '<!-- AIMEAT WELCOME MAT BEGIN -->';
export const WELCOME_MAT_END = '<!-- AIMEAT WELCOME MAT END -->';

/**
 * The id of the element that carries the interview's answers:
 * `<script type="application/json" id="aimeat-profile">{ "work": "…", … }</script>`.
 *
 * A separate element and not a property of the page's schema.org Person JSON-LD, because the
 * JSON-LD is published with the card on purpose while these answers are private: the challenges,
 * the repeated work and what is unclear to the person stay off the public page. One element with a
 * fixed id can be removed exactly before the page is stored; properties mixed into the Person would
 * have to be picked out of JSON the person may want public. schema.org also has no property for
 * any of the five answers.
 */
export const PROFILE_BLOCK_ID = 'aimeat-profile';

/** What the page says about the AI that wrote it. Every field is optional by design. */
export interface WelcomeMatMeta {
    /** The model's own claim about itself. Models get this wrong; it is kept for what it is. */
    model: string | null;
    vendor: string | null;
    /** The deciding field: MCP is a property of the client app, not of the model. */
    client: string | null;
    /** The model's own guess at its app's capability. Advisory — the alias map decides. */
    canMcp: 'yes' | 'no' | 'unknown' | null;
    title: string | null;
    /** What the page says the person is called, if the model filled it in. */
    authorSays: string | null;
    /** Whether the page carries <meta name="aimeat-welcome-mat">, i.e. followed the prompt. */
    declared: boolean;
}

/** Which of the five attempts read the page. Recorded because it grades the prompt, not the person. */
export type WelcomeMatLevel = 1 | 2 | 3 | 4;

export type WelcomeMatParse =
    | {
        ok: true;
        /** A complete HTML document, ready to store as the portfolio. */
        html: string;
        level: WelcomeMatLevel;
        /** True when level 4 had to build the document shell around a fragment. */
        wrapped: boolean;
        meta: WelcomeMatMeta;
        /**
         * The interview's answers from the private profile block, as the AI wrote them (not yet
         * cleaned: services/situation/journey-state.ts does that). Null when the page carries no readable
         * block. The block itself is never in `html`.
         */
        profile: Record<string, unknown> | null;
    }
    | {
        ok: false;
        /**
         * `empty` — nothing was pasted. `no_html` — there was no page in it. `empty_page` — there
         * WAS a document but it has nothing in it, which is the shape a JSON blob mentioning
         * `<html></html>` takes, and which would otherwise hand someone a blank home.
         */
        reason: 'empty' | 'no_html' | 'empty_page';
        /**
         * What was looked for and not found, as machine keys the UI localizes. Naming the missing
         * thing is the difference between "try again" (which teaches nothing) and a person who
         * knows to ask their AI for a full HTML file.
         */
        missing: Array<'doctype' | 'html-tag' | 'body-tag' | 'content'>;
    };

/** Case-insensitive index of a needle, or -1. */
const idxOf = (hay: string, needle: string, from = 0): number =>
    hay.toLowerCase().indexOf(needle.toLowerCase(), from);

/**
 * Level 2: a fenced code block. Accepts ```html, ```HTML and a bare ``` — models label the fence
 * inconsistently, and a bare fence around a document is still a document.
 */
function fromCodeBlock(raw: string): string | null {
    // Non-greedy body, so the FIRST complete block wins rather than everything between the first
    // and last fence in a reply that contains two.
    for (const { head, body } of fencedBlocks(raw, (h) => /^[a-zA-Z0-9]*$/.test(h.trim()))) {
        const langTag = head.trim().toLowerCase();
        if (langTag && langTag !== 'html' && langTag !== 'htm') continue;   // a ```json block is not the page
        if (idxOf(body, '<html') >= 0 || idxOf(body, '<!doctype html') >= 0 || idxOf(body, '<body') >= 0) {
            return body.trim();
        }
    }
    return null;
}

/** Level 3: from the first doctype/`<html` to the last `</html>`. */
function fromDocumentTags(raw: string): string | null {
    const doctype = idxOf(raw, '<!doctype html');
    const htmlOpen = idxOf(raw, '<html');
    const starts = [doctype, htmlOpen].filter(i => i >= 0);
    if (starts.length === 0) return null;
    const start = Math.min(...starts);
    const closeIdx = raw.toLowerCase().lastIndexOf('</html>');
    if (closeIdx < start) return null;               // an opening tag with no close: let level 4 try
    return raw.slice(start, closeIdx + '</html>'.length).trim();
}

/**
 * Level 4: a body fragment with no document around it. Take from `<body` to the last `</body>`
 * (or to the end when the model forgot to close it) and build the shell. Slicing rather than
 * wrapping the whole paste is what keeps "Here you go!" out of the rendered page.
 */
function fromBodyFragment(raw: string): string | null {
    const start = idxOf(raw, '<body');
    if (start < 0) return null;
    const closeIdx = raw.toLowerCase().lastIndexOf('</body>');
    const end = closeIdx > start ? closeIdx + '</body>'.length : raw.length;
    return raw.slice(start, end).trim();
}

/**
 * Build a minimal document around a body fragment, carrying forward any ai-* metadata that was
 * sitting OUTSIDE the fragment. Dropping it would make the stored page unable to say which AI
 * wrote it, and that claim is the only thing the mat is read for besides being a page.
 */
function wrapFragment(fragment: string, meta: WelcomeMatMeta): string {
    const tags = [
        meta.declared ? '<meta name="aimeat-welcome-mat" content="1">' : '',
        meta.authorSays ? `<meta name="aimeat-author-says" content="${escapeHtml(meta.authorSays)}">` : '',
        meta.model ? `<meta name="ai-model" content="${escapeHtml(meta.model)}">` : '',
        meta.vendor ? `<meta name="ai-vendor" content="${escapeHtml(meta.vendor)}">` : '',
        meta.client ? `<meta name="ai-client" content="${escapeHtml(meta.client)}">` : '',
        meta.canMcp ? `<meta name="ai-can-mcp" content="${escapeHtml(meta.canMcp)}">` : '',
    ].filter(Boolean).map(t => `\n  ${t}`).join('');
    const title = escapeHtml(meta.title ?? 'Welcome');
    return `<!doctype html>\n<html>\n<head>\n  <meta charset="utf-8">\n  <title>${title}</title>${tags}\n</head>\n${fragment}\n</html>\n`;
}

/**
 * Does this document actually show anything? A document with no text and no visual element is not
 * a welcome mat — it is the shape `{"html": "<html></html>"}` takes after extraction, and letting
 * it through would give someone a home whose front page is blank.
 */
function hasVisibleContent(html: string): boolean {
    // Only a comment that closes is taken out here: one that does not leaves its text to be counted.
    const lastClose = html.lastIndexOf('-->');
    const uncommented = lastClose < 0 ? html : withoutComments(html.slice(0, lastClose + 3)) + html.slice(lastClose + 3);
    const stripped = stripTags(withoutElement(withoutElement(uncommented, 'script'), 'style'), ' ')
        .replaceAll('<>', ' ')
        .replace(/&[a-z#0-9]+;/gi, ' ')
        .trim();
    if (stripped.length > 0) return true;
    // A page can be entirely visual. Those count.
    return /<(img|svg|canvas|video|picture|iframe)\b/i.test(html);
}

/**
 * Read one `<meta name="X" content="Y">` value. Tolerates single quotes, attribute order and
 * arbitrary whitespace, because the page was written by a language model and not by a serializer.
 */
function metaContent(tags: MetaAttributes[], name: string): string | null {
    const v = metaContentOf(tags, ['name'], name);
    return v ? v.trim() : null;
}

/** The four ai-* fields plus the title. Everything is optional: a missing field costs one question. */
export function readWelcomeMatMeta(html: string): WelcomeMatMeta {
    // The tags are read once, in one linear pass (utils/html-tag-scan.ts).
    const tags = metaTags(html);
    const rawMcp = (metaContent(tags, 'ai-can-mcp') ?? '').toLowerCase();
    const canMcp: WelcomeMatMeta['canMcp'] =
        rawMcp === 'yes' || rawMcp === 'true' ? 'yes'
            : rawMcp === 'no' || rawMcp === 'false' ? 'no'
                : rawMcp ? 'unknown' : null;
    const titleMatch = titleText(html);
    return {
        model: metaContent(tags, 'ai-model'),
        vendor: metaContent(tags, 'ai-vendor'),
        client: metaContent(tags, 'ai-client'),
        canMcp,
        title: titleMatch !== null ? titleMatch.trim().slice(0, 200) || null : null,
        authorSays: metaContent(tags, 'aimeat-author-says'),
        declared: metaContent(tags, 'aimeat-welcome-mat') !== null,
    };
}

/** The attribute that makes a `<script>` the profile block, whatever the attribute order and quotes. */
const PROFILE_ID_RE = new RegExp(`\\bid\\s*=\\s*["']?${PROFILE_BLOCK_ID}["']?`, 'i');

/**
 * Every `<script … id="aimeat-profile" …>…</script>` put through `take` and removed, in one pass. An
 * opener that is not the profile's is passed by its own `>` only, so a block that stands after a
 * script nobody closed is still found. The block ends where a browser ends a script: at `</script`
 * followed by a space, a slash or `>`, up to the next `>`. A block with no such end takes the rest of the
 * page with it, because a browser reads that rest as the block and the answers must not be stored.
 *
 * Inside a comment nothing is a tag, and the comment ends where it ends. A block named or written there is
 * taken out no further than that, because the page's source is public too; without an end tag of its own it
 * is not read as the answers.
 */
function withoutProfileBlocks(html: string, take: (body: string) => void): string {
    const token = /<!--|<script\b/gi;
    const endTagAfter = scriptEndTags(html);
    let out = '';
    let at = 0;
    // The comment read last, and where the text of the script read last ends.
    let comment: Ends = { from: 0, to: 0 };
    let scriptText = 0;
    let m: RegExpExecArray | null;
    while ((m = token.exec(html))) {
        const start = m.index;
        const commented = start < comment.to;
        if (m[0] === '<!--') {
            if (!commented && start >= scriptText) comment = commentEnd(html, start);
            continue;
        }
        const gt = html.indexOf('>', token.lastIndex);
        if (gt < 0) break;
        const isProfile = PROFILE_ID_RE.test(html.slice(token.lastIndex, gt));
        const end = endTagAfter(gt + 1);
        token.lastIndex = commented ? Math.min(gt + 1, comment.to) : gt + 1;
        if (!isProfile) {
            if (!commented && end) scriptText = end.from;
            continue;
        }
        const whole = !commented || (end !== null && end.to <= comment.from);
        if (whole) take(html.slice(gt + 1, end ? end.from : html.length));
        out += html.slice(at, start);
        at = token.lastIndex = whole ? end?.to ?? html.length : comment.from;
    }
    return out + html.slice(at);
}

/** Where an end sign stands and where the text goes on after it. */
interface Ends { from: number; to: number }

/**
 * The first `</script …>` at or after a place, null when there is none. Asked with places that only grow, it
 * reads the page once. An end tag whose `>` never comes reaches to the end of the page.
 */
function scriptEndTags(html: string): (place: number) => Ends | null {
    const closer = /<\/script(?=[\s/>])/gi;
    let next: Ends | null = { from: -1, to: 0 };
    return (place) => {
        if (next && next.from < place) {
            closer.lastIndex = place;
            const found = closer.exec(html);
            const gt = found ? html.indexOf('>', closer.lastIndex) : -1;
            next = found && { from: found.index, to: gt < 0 ? html.length : gt + 1 };
        }
        return next;
    };
}

/** The end of the comment that starts at `start`, as a browser finds it: `-->` or `--!>`, and `<!-->` and `<!--->` end at once. */
function commentEnd(html: string, start: number): Ends {
    const end = /--!?>/g;
    end.lastIndex = start + 2;
    let m: RegExpExecArray | null;
    while ((m = end.exec(html))) {
        // The two dashes of the opening are no part of `--!>`.
        if (m[0] === '-->' || m.index >= start + 4) return { from: Math.max(m.index, start + 4), to: end.lastIndex };
        end.lastIndex = m.index + 1;
    }
    return { from: html.length, to: html.length };
}

/**
 * Take the private profile block out of a page. Returns the first block's JSON object (an array, a
 * string or broken JSON gives null) and the page with EVERY such block removed, readable or not:
 * whatever the AI put in it was meant to stay private.
 */
export function takeProfileBlock(html: string): { html: string; profile: Record<string, unknown> | null } {
    let profile: Record<string, unknown> | null = null;
    let seen = false;
    const stripped = withoutProfileBlocks(html, (body) => {
        if (seen) return;
        seen = true;
        try {
            const value: unknown = JSON.parse(body.trim());
            if (value && typeof value === 'object' && !Array.isArray(value)) profile = value as Record<string, unknown>;
        // eslint-disable-next-line aimeat/no-silent-catch -- a broken block is the AI's typo, not a fault: it yields no answers and the page is still a page; the caller sees profile: null
        } catch { /* nothing to read */ }
    });
    return { html: stripped, profile };
}

/**
 * The five attempts, in order, stopping at the first that hits (03-welcome-mat.md). Level 5 is the
 * rejection: there was no page in the paste. It names what was looked for, and the caller keeps the
 * person's text — a cleared box after a failed paste loses work the AI may not reproduce.
 */
export function parseWelcomeMat(raw: unknown): WelcomeMatParse {
    if (typeof raw !== 'string' || !raw.trim()) {
        return { ok: false, reason: 'empty', missing: ['doctype', 'html-tag', 'body-tag'] };
    }
    const text = raw.replace(/\r\n/g, '\n');

    // Level 1 — the markers the prompt asks for. Exact, and by far the cheapest to trust.
    const b = idxOf(text, WELCOME_MAT_BEGIN);
    const e = idxOf(text, WELCOME_MAT_END);
    if (b >= 0 && e > b) {
        const inner = text.slice(b + WELCOME_MAT_BEGIN.length, e).trim();
        if (inner) return complete(inner, 1, false);
    }

    // Level 2 — a fenced code block containing a page.
    const block = fromCodeBlock(text);
    if (block) return complete(block, 2, false);

    // Level 3 — a document sitting in the middle of prose.
    const doc = fromDocumentTags(text);
    if (doc) return complete(doc, 3, false);

    // Level 4 — a body fragment with no document around it. Metadata may sit outside it, so the
    // whole paste is what gets read for meta, and the shell carries it forward.
    const fragment = fromBodyFragment(text);
    if (fragment) {
        const meta = readWelcomeMatMeta(text);
        // The profile block, like the metadata, may sit outside the fragment: read it from the
        // whole paste, and take it out of the fragment that becomes the page.
        const { profile } = takeProfileBlock(text);
        const wrapped = wrapFragment(takeProfileBlock(fragment).html, meta);
        if (!hasVisibleContent(wrapped)) return { ok: false, reason: 'empty_page', missing: ['content'] };
        return { ok: true, html: wrapped, level: 4, wrapped: true, meta, profile };
    }

    // Level 5 — no page here. Say which of the three things was absent.
    const missing: Array<'doctype' | 'html-tag' | 'body-tag'> = [];
    if (idxOf(text, '<!doctype html') < 0) missing.push('doctype');
    if (idxOf(text, '<html') < 0) missing.push('html-tag');
    if (idxOf(text, '<body') < 0) missing.push('body-tag');
    return { ok: false, reason: 'no_html', missing };
}

/** Shared tail for levels 1–3: the extracted text is already a document. */
function complete(extracted: string, level: WelcomeMatLevel, wrapped: boolean): WelcomeMatParse {
    const { html, profile } = takeProfileBlock(extracted);
    if (!hasVisibleContent(html)) return { ok: false, reason: 'empty_page', missing: ['content'] };
    return { ok: true, html, level, wrapped, meta: readWelcomeMatMeta(html), profile };
}
