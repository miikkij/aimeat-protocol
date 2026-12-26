/**
 * @file test/unit/file-download-headers.test.ts
 * @description The allowlist that decides whether a stored file may be rendered, and the four
 *   headers every download path sends (August 2026 audit H-26). The case that matters: a file's
 *   Content-Type comes from whoever uploaded it, and GET /v1/pub serves a public file to anyone
 *   from the apex origin, so uploaded text/html or image/svg+xml must come back as an attachment.
 * @structure One describe per exported function.
 * @usage cd aimeat && pnpm exec vitest run test/unit/file-download-headers.test.ts
 * @version-history
 *   2026-12-26 — A name with half of a surrogate pair (security review portion 76).
 *   v1.2.0 — 2026-12-21 — nameWithTypeExtension, and a key with no extension saved with its type's.
 *   v1.1.0 — 2026-12-06 — attachmentDisposition and inlineDisposition with Š, an emoji, a quote and a
 *     line break, and a scan that no route builds filename="${…}" by hand.
 *   v1.0.0 — 2026-08-11 — Initial, with the H-26 hardening.
 */
import { describe, it, expect } from 'vitest';
import type { Response } from 'express';
import { validateHeaderValue } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInlineSafeFileType, setStoredFileHeaders, attachmentDisposition, inlineDisposition, nameWithTypeExtension } from '../../src/utils/file-download-headers.js';

/** Minimal stand-in for the bits of an Express response these headers touch. */
function fakeRes(): Response & { headers: Record<string, string> } {
    const headers: Record<string, string> = {};
    return {
        headers,
        setHeader(name: string, value: string | number) { headers[name] = String(value); },
    } as unknown as Response & { headers: Record<string, string> };
}

describe('isInlineSafeFileType', () => {
    it('renders the types a browser cannot run script from', () => {
        for (const t of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
            'text/plain', 'text/plain; charset=utf-8', 'audio/mpeg', 'video/mp4']) {
            expect(isInlineSafeFileType(t), t).toBe(true);
        }
    });

    it('refuses everything that can carry script, including an SVG calling itself an image', () => {
        for (const t of ['text/html', 'image/svg+xml', 'IMAGE/SVG+XML', 'application/xml', 'text/xml',
            'application/javascript', 'text/markdown', 'application/octet-stream', '', null, undefined]) {
            expect(isInlineSafeFileType(t), String(t)).toBe(false);
        }
    });
});

describe('setStoredFileHeaders', () => {
    it('marks an uploaded HTML page as an attachment and sandboxes it', () => {
        const res = fakeRes();
        setStoredFileHeaders(res, { key: 'notes/evil.html', mimeType: 'text/html', data: Buffer.from('<b>x</b>') });
        expect(res.headers['Content-Disposition']).toMatch(/^attachment; filename="evil\.html"/);
        expect(res.headers['X-Content-Type-Options']).toBe('nosniff');
        expect(res.headers['Content-Security-Policy']).toContain("default-src 'none'");
        expect(res.headers['Content-Security-Policy']).toContain('sandbox');
    });

    it('leaves an image inline, and keeps sandbox off so the image document still draws', () => {
        const res = fakeRes();
        setStoredFileHeaders(res, { key: 'pic.png', mimeType: 'image/png', data: Buffer.from([0x89, 0x50]) });
        expect(res.headers['Content-Disposition']).toMatch(/^inline; filename="pic\.png"/);
        expect(res.headers['Content-Type']).toBe('image/png');
        expect(res.headers['Content-Security-Policy']).not.toContain('sandbox');
        expect(res.headers['Content-Security-Policy']).toContain("img-src 'self'");
    });

    it('keeps the charset sniff that the text routes rely on', () => {
        const res = fakeRes();
        setStoredFileHeaders(res, { key: 'a.txt', mimeType: 'text/plain', data: Buffer.from('ääkköset', 'utf8') });
        expect(res.headers['Content-Type']).toBe('text/plain; charset=utf-8');
    });

    it('carries a Finnish filename without putting a non-ASCII byte in the header', () => {
        const res = fakeRes();
        setStoredFileHeaders(res, { key: 'muistio-ääni.html', mimeType: 'text/html', data: Buffer.from('x') });
        const cd = res.headers['Content-Disposition'];
        // Node throws ERR_INVALID_CHAR on a non-ASCII header value, so the plain form is sanitised
        // and the real name travels in the RFC 5987 form every current browser prefers.
        expect(cd).toContain('filename="muistio-__ni.html"');
        expect(cd).toContain("filename*=UTF-8''muistio-%C3%A4%C3%A4ni.html");
        // eslint-disable-next-line no-control-regex -- the point of the assertion is the byte range
        expect(/^[\x20-\x7E]*$/.test(cd)).toBe(true);
    });

    it('falls back to a bare disposition when the key has no last segment', () => {
        const res = fakeRes();
        setStoredFileHeaders(res, { key: '', mimeType: 'application/octet-stream', data: Buffer.from('x') });
        expect(res.headers['Content-Disposition']).toBe('attachment');
    });
});

describe('attachmentDisposition and inlineDisposition', () => {
    const NAMES = ['Tarjous T-0001 Šaunan remontti 🛁 Alice Oy.pdf', 'Sopimus "ehdot" ä.pdf', 'a\\b/c\r\nSet-Cookie: x.zip'];

    it('give a header value Node accepts for a name with Š, an emoji, a quote or a line break', () => {
        for (const name of NAMES) {
            for (const value of [attachmentDisposition(name), inlineDisposition(name)]) {
                expect(() => validateHeaderValue('Content-Disposition', value)).not.toThrow();
                expect(value).not.toMatch(/[\r\n]/);
            }
        }
        expect(attachmentDisposition(NAMES[0]!)).toContain("filename*=UTF-8''Tarjous%20T-0001%20%C5%A0aunan");
        expect(inlineDisposition('x.pdf').startsWith('inline;')).toBe(true);
    });

    it('answer for a name with half of a surrogate pair, also when the length limit cut the pair', () => {
        for (const make of [attachmentDisposition, inlineDisposition]) {
            const half = make('kuva \ud83d.png');
            expect(half).toContain('filename="kuva .png"');
            expect(half).toContain("filename*=UTF-8''kuva%20.png");
            expect(make(`${'a'.repeat(199)}🛁.png`)).toContain(`filename="${'a'.repeat(199)}"`);
            expect(() => validateHeaderValue('Content-Disposition', make('\udc00'))).not.toThrow();
        }
        expect(attachmentDisposition('kylpy 🛁.png')).toContain("filename*=UTF-8''kylpy%20%F0%9F%9B%81.png");
    });

    it('a name from a key gets the extension its type implies, and only when it has none', () => {
        expect(nameWithTypeExtension('cv.file.resume-pdf', 'application/pdf')).toBe('cv.file.resume-pdf.pdf');
        expect(nameWithTypeExtension('cv.file.resume-json', 'application/json; charset=utf-8')).toBe('cv.file.resume-json.json');
        expect(nameWithTypeExtension('report.txt', 'application/pdf')).toBe('report.txt');
        expect(nameWithTypeExtension('blob', 'application/octet-stream')).toBe('blob');
        expect(nameWithTypeExtension('', 'application/pdf')).toBe('');
        const set: Record<string, string> = {};
        const res = { setHeader: (k: string, v: string) => { set[k] = v; } } as unknown as Response;
        setStoredFileHeaders(res, { key: 'cv/cv.file.resume-pdf', mimeType: 'application/pdf' });
        expect(set['Content-Disposition']).toContain('filename="cv.file.resume-pdf.pdf"');
        setStoredFileHeaders(res, { key: 'cv/cv.file.resume-pdf', mimeType: 'application/pdf', downloadName: 'Ansioluettelo' });
        expect(set['Content-Disposition']).toContain('filename="Ansioluettelo"');
    });

    it('are the only way a route names a download: no route builds filename="${…}" by hand', () => {
        // A name built into the header by hand put a letter outside Latin-1 raw into it, and Node
        // refused the header with a 500 (a quote titled "Šauna", 2026-12-06).
        const routes = join(dirname(fileURLToPath(import.meta.url)), '../../src/routes');
        const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
            .flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []);
        const found = walk(routes).flatMap(f => readFileSync(f, 'utf8').split('\n')
            .map((line, i) => ({ f, i, line }))
            .filter(({ line }) => /filename="\$\{/.test(line) || /filename=\$\{/.test(line)))
            .map(({ f, i }) => `${f.slice(routes.length + 1)}:${i + 1}`);
        expect(found).toEqual([]);
    });
});
