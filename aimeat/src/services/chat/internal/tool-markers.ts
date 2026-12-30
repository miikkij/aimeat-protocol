/**
 * @file src/services/chat/internal/tool-markers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Takes the pieces of a tool call that a model wrote as text out of its answer:
 *   `="id" string="true">genre-receipt`, `name="filename" string="…`. A piece is a word that ends in a
 *   quote (`word="…"` or `word"`), white space, then `string="`, and it goes with the rest of its line.
 *
 *   The pattern this replaces tried a piece from every character, so an answer with a long run and no
 *   space cost the square of its length: 4 s for 64,000 characters (security review portion 98, V6-12).
 *   Here each `string="` is found once and the text before it is read back once.
 * @structure withoutToolParameters(text)
 * @usage withoutToolParameters('ok name="f" string="x"\nnext') // 'ok \nnext'
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */

const MARK = 'string="';
const SPACE = /\s/;

/** Where the word that ends in the quote at `quote` begins, read back to `floor`, or -1 when there is none. */
function pieceStart(text: string, quote: number, floor: number): number {
    const wordStart = (end: number): number => {
        let i = end;
        while (i > floor && text[i - 1] !== '"' && !SPACE.test(text[i - 1])) i--;
        return i;
    };
    // `word="…"`: the quote before this one, on the same line, with `=` in front of it.
    let open = quote - 1;
    while (open >= floor && text[open] !== '"' && text[open] !== '\n') open--;
    if (open > floor && text[open] === '"' && text[open - 1] === '=') return wordStart(open - 1);
    // `word"`: at least one character before the quote.
    const start = wordStart(quote);
    return start < quote ? start : -1;
}

/** The text without the tool parameters a model wrote into it, each with the rest of its line. */
export function withoutToolParameters(text: string): string {
    let out = '';
    let kept = 0;
    for (let at = text.indexOf(MARK); at !== -1; at = text.indexOf(MARK, at)) {
        let quote = at - 1;
        while (quote >= kept && SPACE.test(text[quote])) quote--;
        const start = quote >= kept && quote < at - 1 && text[quote] === '"' ? pieceStart(text, quote, kept) : -1;
        if (start === -1) { at += MARK.length; continue; }
        out += text.slice(kept, start);
        const lineEnd = text.indexOf('\n', at);
        kept = lineEnd === -1 ? text.length : lineEnd;
        at = kept;
    }
    return out + text.slice(kept);
}
