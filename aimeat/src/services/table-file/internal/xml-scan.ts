/**
 * @file src/services/table-file/internal/xml-scan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a large XML part piece by piece: tags and text in document order, from chunks that
 *   may end in the middle of either. A worksheet of 50 000 rows is hundreds of megabytes of XML, more
 *   than one JavaScript string holds, so it is never put together.
 *
 *   Names come without their namespace prefix (`x:row` is `row`): some programs write one, and a sheet
 *   from such a program used to read as empty. CDATA is text; comments and declarations are skipped.
 *   file-text/xml.ts reads the small parts, which fit in one string.
 * @structure XmlHandler · XmlScan (push, end) · tagAttr(raw, name)
 * @usage const scan = new XmlScan({ open, close, text }); for await (const c of chunks) scan.push(c); scan.end();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { decodeXmlText } from '../../file-text/xml.js';

export interface XmlHandler {
    /** `raw` is the whole tag, for tagAttr(). A self-closing tag is followed by its close(). */
    open(name: string, raw: string): void;
    close(name: string): void;
    /** Asked before text is decoded: most text in a sheet is not wanted. */
    wantsText(): boolean;
    text(value: string): void;
}

const LT = 60, SLASH = 47, BANG = 33, QUESTION = 63, COLON = 58, GT = 62;

export class XmlScan {
    private rest = '';

    constructor(private readonly to: XmlHandler) {}

    push(chunk: string): void {
        const xml = this.rest ? this.rest + chunk : chunk;
        let i = 0;
        for (;;) {
            const lt = xml.indexOf('<', i);
            if (lt < 0) break;
            if (lt > i) { this.emitText(xml.slice(i, lt)); i = lt; }
            const next = xml.charCodeAt(lt + 1);
            if (next === BANG || next === QUESTION) {
                const past = this.special(xml, lt);
                if (past < 0) break;
                i = past;
                continue;
            }
            const gt = xml.indexOf('>', lt);
            if (gt < 0) break;
            this.tag(xml, lt, gt, next === SLASH);
            i = gt + 1;
        }
        this.rest = xml.slice(i);
    }

    end(): void {
        if (this.rest && this.rest.charCodeAt(0) !== LT) this.emitText(this.rest);
        this.rest = '';
    }

    private emitText(raw: string): void {
        if (this.to.wantsText()) this.to.text(raw.includes('&') ? decodeXmlText(raw) : raw);
    }

    /** A comment, CDATA or declaration. Answers the index after it, or -1 when the chunk ends inside it. */
    private special(xml: string, lt: number): number {
        // '<![CDATA[' is the longest opening; a shorter rest may still become one.
        if (xml.length - lt < 9) return -1;
        if (xml.startsWith('<!--', lt)) return after(xml, '-->', lt + 4);
        if (xml.startsWith('<![CDATA[', lt)) {
            const end = xml.indexOf(']]>', lt + 9);
            if (end < 0) return -1;
            if (this.to.wantsText()) this.to.text(xml.slice(lt + 9, end));
            return end + 3;
        }
        return after(xml, '>', lt);
    }

    private tag(xml: string, lt: number, gt: number, closing: boolean): void {
        let from = lt + (closing ? 2 : 1);
        let to = from;
        for (; to < gt; to++) {
            const c = xml.charCodeAt(to);
            if (c === COLON) from = to + 1;
            else if (c <= 32 || c === SLASH || c === GT) break;
        }
        const name = xml.slice(from, to);
        if (closing) { this.to.close(name); return; }
        this.to.open(name, xml.slice(lt, gt + 1));
        if (xml.charCodeAt(gt - 1) === SLASH) this.to.close(name);
    }
}

function after(xml: string, terminator: string, from: number): number {
    const end = xml.indexOf(terminator, from);
    return end < 0 ? -1 : end + terminator.length;
}

/** One attribute of a raw tag, in either kind of quotes. */
export function tagAttr(raw: string, name: string): string | undefined {
    for (let at = raw.indexOf(name); at > 0; at = raw.indexOf(name, at + 1)) {
        if (raw.charCodeAt(at - 1) > 32) continue;
        let i = at + name.length;
        while (raw.charCodeAt(i) <= 32) i++;
        if (raw[i] !== '=') continue;
        i++;
        while (raw.charCodeAt(i) <= 32) i++;
        const quote = raw[i];
        if (quote !== '"' && quote !== "'") continue;
        const end = raw.indexOf(quote, i + 1);
        if (end < 0) return undefined;
        const value = raw.slice(i + 1, end);
        return value.includes('&') ? decodeXmlText(value) : value;
    }
    return undefined;
}
