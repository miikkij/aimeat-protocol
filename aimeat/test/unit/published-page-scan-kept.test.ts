/**
 * @file test/unit/published-page-scan-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers of a published page that were made linear (secaudit 2026-12, portion 23;
 *   the time half is test/unit/published-page-scan-linear.test.ts) give the answers they gave before
 *   on ordinary pages: the shells, every Design Book genre, and a set of pages written for each
 *   declaration, meta order, quote and case a builder uses.
 *
 *   Each old reading is copied here as it stood at 3ee74839f (`OLD`), and each reader is compared
 *   with it on every page. The copies run only on these small pages, where their cost is nothing.
 *   Where the reader is a whole lint, the page is written to trigger or quiet one finding, and the
 *   expectation is what the old code answered.
 * @usage cd aimeat && pnpm exec vitest run test/unit/published-page-scan-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (secaudit 2026-12, portion 23).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { GENRE_BODIES } from '../../src/data/app-templates/genres.js';
import { SHELL_ATELIER } from '../../src/data/app-templates/shells.js';
import { SHELL_PHASER_GAME } from '../../src/data/app-templates/game-shell.js';
import { lintAppAiCapabilityUse } from '../../src/services/app/internal/ai-capability-hints.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { declaredNeedsOf } from '../../src/services/app/internal/declared-needs.js';
import { parseFormatMdMeta } from '../../src/services/app/format-md.js';
import { parseDeclaredIntakeForms } from '../../src/services/internet-opening/intake-forms.js';
import { gameFrameFindings } from '../../src/services/app/internal/game-frame.js';
import { handRolledFindings } from '../../src/services/app/hand-rolled.js';
import { fingerprint } from '../../src/services/app/similarity.js';
import { parseAppScopes } from '../../src/services/subdomain/protected-resource.js';
import { parseAiPosture } from '../../src/services/app/ai-posture.js';
import { lintAppHtmlForMobile } from '../../src/utils/app-mobile-lint.js';
import { declaredLevel } from '../../src/services/app/internal/build-level-meta.js';
import { bookPartsDeclared } from '../../src/services/app/internal/book-parts.js';
import { genreForkFindings, genreKeptShare, GENRE_KEPT_MIN } from '../../src/services/app/internal/genre-fork.js';
import { oneLanguageFindings } from '../../src/services/app/internal/language-default.js';
import { wantsWebmcpBridge } from '../../src/utils/app-agent-discovery.js';
import { assetsScriptAt } from '../../src/services/app-space/adopt.js';
import { elementBodies, withoutComments } from '../../src/utils/html-blocks.js';
import { metaMatchAfterName, replaceTags, tagAttributes } from '../../src/utils/html-tag-scan.js';

const config = { baseUrl: 'https://aimeat.example', port: 40050, appAssetProbe: false } as unknown as AimeatConfig;

const doc = (head: string, body = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

/** One page per declaration and spelling a builder uses, then one page with all of them. */
const HEADS = [
  '<meta name="aimeat-track" content="atelier">', "<META NAME='aimeat-track' CONTENT='Classic'>", '<meta content="atelier" name="aimeat-track">',
  '<meta name="aimeat-register" content="genre-nightfloor">', '<meta name="aimeat-register" content="REPLACE-ME: name the look">',
  '<meta name="aimeat-register" content="custom:">', '<meta name="aimeat-register" content=" custom:bakery ">',
  '<meta name="aimeat-level" content=" proto ">', '<meta name="aimeat-level" content="plain">',
  '<meta name="aimeat-locales" content="fi">', '<meta name="aimeat-locales" content="en fi">', '<meta name="aimeat-light" content="fixed">',
  '<meta name="aimeat-app" content="REPLACE.html">', '<meta name="aimeat-app" content="bakery.html">',
  '<meta name="aimeat-scopes" content="ai:use memory:read">', '<meta name="aimeat-scopes" content="">', '<meta name="aimeat-scopes" content="storage:delete">',
  '<meta name="aimeat-format-md" content="/v1/ext/weather/md">', '<meta name="aimeat-format-md" content="ext:alice%2Fweather:render">',
  '<meta name="aimeat-format-md" content="not an action">', '<!-- <meta name="aimeat-format-md" content="x"> -->',
  '<meta name="aimeat-intake" content="org1/ws1/form1 bad-token">', '<meta name="aimeat-intake" content="org1/ws1/form1"><meta name="aimeat-intake" content="org2/ws2/form2,org1/ws1/form1">',
  '<meta name="aimeat-book-parts" content="part-a, part-b x">', '<meta name="aimeat-webmcp" content="off">', '<meta name="aimeat-webmcp" content="on">',
  '<meta name="aimeat-ai" content="generates=text,image; discloses=yes; models=openrouter:a/b">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">', '<meta name="viewport" content="initial-scale=1">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'">', '<link rel="stylesheet" href="/lib/daisyui@5.css">',
];
const BODIES = [
  '<script src="/v1/libs/aimeat-phaser.js"></script><script>AIMEAT.atelier.app({ frame: "stage" })</script>',
  "<script defer src='/lib/phaser@4.min.js'></script>", '<script src="/v1/libs/aimeat-assets.js"></script>',
  '<script src="/v1/libs/aimeat-assets.js?v=2" defer>  </script>', '<script src="/v1/libs/aimeat-assets.js">init()</script>',
  '<div class="btn card"></div><style media="screen">.card { color: red }</style><STYLE>.btn{}</STYLE>',
  '<script>AIMEAT.ai.complete({ prompt: p, files: [f] })</script>', "<script>ai.complete({ prompt: '}', files: x })</script>",
  "<script>AIMEAT.ai.completeJson({ model: 'openrouter:a/b' })</script>", '<script>ai.stream({ model: m }); ai.image({ prompt })</script>',
  '<script>AIMEAT.ai.capabilities(); ai.embed(x); AIMEAT.data.set("k", v)</script>',
  "<script>AIMEAT.atelier.requires({ el, needs: ['session', 'ai'] })</script>", '<script>requires({ needs: ["member:edit", "nope"] }); requires({needs:[online]})</script>',
  '<script src="/v1/libs/aimeat-atelier.js"></script><script>document.createElementNS("http://www.w3.org/2000/svg", "rect")</script>',
  '<script src="/v1/libs/aimeat-atelier.js"></script><script>c.getContext("2d")</script>',
  '<!-- a note --> <p>text</p> /* not code */ <script>/* c */ var a = 1; // line\n</script>',
];
const PAGES: string[] = [
  SHELL_ATELIER, SHELL_PHASER_GAME, ...Object.values(GENRE_BODIES as Record<string, string>),
  ...HEADS.map(h => doc(h)), ...BODIES.map(b => doc('', b)),
  ...HEADS.flatMap(h => BODIES.map(b => doc(`<meta name="aimeat-track" content="atelier">${h}`, b))),
  doc(HEADS.join('\n'), BODIES.join('\n')),
];

/** The readings as they stood at 3ee74839f. */
const OLD = {
  capabilityHints(html: string, models: string[]): boolean[] {
    const cap = /\bai\s*\.\s*(image|speak|transcribe|embed)\s*\(|\bai\s*\.\s*complete(?:Json)?\s*\(\s*\{[^}]*\bfiles\s*:/;
    const check = /\bai\s*\.\s*(capabilities|isAvailable)\s*\(/;
    const model = /\bai\s*\.\s*(complete|completeJson|stream|image|speak|transcribe|embed)\s*\(\s*\{[^}]*\bmodel\s*:/;
    return [cap.test(html) && !check.test(html), model.test(html) && !models.length,
      /\bai\s*\.\s*embed\s*\(/.test(html) && /\bdata\s*\.\s*set\s*\(/.test(html)];
  },
  needs(html: string): string[] {
    const found: string[] = [];
    const call = /\brequires\s*\(\s*\{[\s\S]{0,2000}?\bneeds\s*:\s*\[([^\]]{0,400})\]/g;
    for (let m = call.exec(html); m; m = call.exec(html)) {
      for (const item of m[1].split(',')) {
        const word = item.trim().replace(/^['"`]|['"`]$/g, '');
        const ok = ['session', 'ai', 'online'].includes(word) || /^member:[A-Za-z0-9_.-]{1,40}$/.test(word);
        if (ok && !found.includes(word)) found.push(word);
      }
    }
    return found;
  },
  withoutComments(text: string): string {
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
  },
  formatMdTag(html: string): string | null {
    return /<meta\b[^>]*name\s*=\s*["']aimeat-format-md["'][^>]*>/i.exec(OLD.withoutComments(html.slice(0, 65536)))?.[0] ?? null;
  },
  intakeContents(html: string): string[] {
    return (html.slice(0, 65536).match(/<meta\b[^>]*name\s*=\s*["']aimeat-intake["'][^>]*>/gi) ?? [])
      .map(tag => /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? '');
  },
  gameFrame(html: string): string[] {
    const base = /<script\b[^>]*\bsrc\s*=\s*["'][^"']*\/v1\/libs\/aimeat-phaser\.js/i.test(html);
    const engine = !base && /<script\b[^>]*\bsrc\s*=\s*["'][^"']*\/lib\/phaser@\d+(?:\.min)?\.js/i.test(html);
    if (!base && !engine) return [];
    const reg = /<meta\b[^>]*name\s*=\s*["']aimeat-register["'][^>]*content\s*=\s*["']([^"']*)["']/i.exec(html.slice(0, 8192))?.[1];
    if (/^genre-/.test(reg?.trim() ?? '')) return [];
    return [...(engine ? ['game-without-phaser-base'] : []), ...(/\bframe\s*:\s*["']stage["']/.test(html) ? [] : ['game-in-a-page'])];
  },
  fingerprint(html: string): number[] {
    const norm = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n\r]*/g, ' ')
      .replace(/\s+/g, ' ').toLowerCase().trim();
    const fnv = (s: string) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };
    const fp = new Set<number>();
    if (norm.length < 30) { if (norm) fp.add(fnv(norm)); return [...fp]; }
    const hashes: number[] = [];
    for (let i = 0; i + 30 <= norm.length; i++) hashes.push(fnv(norm.slice(i, i + 30)));
    if (hashes.length <= 12) { hashes.forEach(h => fp.add(h)); return [...fp]; }
    for (let i = 0; i + 12 <= hashes.length; i++) fp.add(Math.min(...hashes.slice(i, i + 12)));
    return [...fp];
  },
  scopes(html: string): string[] {
    for (const tag of html.slice(0, 64 * 1024).match(/<meta\b[^>]*>/gi) ?? []) {
      if (!/name\s*=\s*["']aimeat-scopes["']/i.test(tag)) continue;
      const m = /content\s*=\s*["']([^"']*)["']/i.exec(tag);
      if (!m) continue;
      return m[1].split(/\s+/).map(s => s.trim()).filter(Boolean);
    }
    return [];
  },
  viewport(html: string): string | undefined {
    return (html.toLowerCase().match(/<meta\b[^>]*>/g) ?? []).find(tag => /\bname\s*=\s*["']viewport["']/.test(tag));
  },
  afterName(head: string, name: string, content: RegExp): RegExpExecArray | null {
    return new RegExp(`<meta\\b[^>]*name\\s*=\\s*["']${name}["'][^>]*${content.source}`, 'i').exec(head);
  },
};

/** The meta reads the fixed readers make, with the content pattern each one tests. */
const META_READS: Array<[string, RegExp]> = [
  ['aimeat-track', /content\s*=\s*["'](classic|atelier)["']/i], ['aimeat-register', /content\s*=\s*["']([^"']*)["']/i],
  ['aimeat-register', /content\s*=\s*["']genre-([a-z0-9-]+)["']/i], ['aimeat-light', /content\s*=\s*["'](fixed|follows)["']/i],
  ['aimeat-app', /content\s*=\s*["']\s*REPLACE/i], ['aimeat-level', /content\s*=\s*["']\s*([a-z]+)\s*["']/i],
  ['aimeat-locales', /content\s*=\s*["']([^"']*)["']/i], ['aimeat-book-parts', /content\s*=\s*["']([^"']*)["']/i],
  ['aimeat-webmcp', /content\s*=\s*["']off["']/i], ['aimeat-scopes', /(?:)/], ['aimeat-locales', /(?:)/],
];

describe('every fixed reader answers an ordinary page as before', () => {
  it('the AI capability hints', () => {
    for (const html of PAGES) for (const models of [[], ['openrouter:a/b']]) {
      const hints = lintAppAiCapabilityUse(html, { models });
      const [cap, model, embed] = OLD.capabilityHints(html, models);
      expect([hints.some(h => h.startsWith('Check the capability first')), hints.some(h => h.startsWith('This app names a model')),
        hints.some(h => h.startsWith('This app makes embeddings'))]).toEqual([cap, model, embed]);
    }
  });

  it('the declared needs', () => {
    for (const html of PAGES) expect(declaredNeedsOf(html)).toEqual(OLD.needs(html));
    expect(declaredNeedsOf(doc('', BODIES[11] + BODIES[12]))).toEqual(['session', 'ai', 'member:edit', 'online']);
  });

  it('the ?format=md declaration and the intake forms', () => {
    for (const html of PAGES) {
      const tag = OLD.formatMdTag(html);
      const now = parseFormatMdMeta(html);
      expect(now === null).toBe(tag === null);
      const forms = parseDeclaredIntakeForms(html);
      const tokens = OLD.intakeContents(html).flatMap(c => c.split(/[\s,]+/).filter(Boolean));
      expect([...forms.forms.map(f => `${f.org}/${f.ws}/${f.formId}`), ...forms.invalid].sort()).toEqual(
        [...new Set(tokens.filter(t => /^[^/]+\/[^/]+\/[^/]+$/.test(t)))].concat(tokens.filter(t => !/^[^/]+\/[^/]+\/[^/]+$/.test(t))).sort());
    }
    expect(parseFormatMdMeta(doc(HEADS[17]))).toEqual({ extension: 'weather', action: 'md' });
    expect(parseFormatMdMeta(doc(HEADS[18]))).toEqual({ extension: 'alice/weather', action: 'render' });
    expect(parseFormatMdMeta(doc(HEADS[19]))).toHaveProperty('error');
    expect(parseFormatMdMeta(doc(HEADS[20]))).toBeNull();
  });

  it('the game frame findings', () => {
    for (const html of PAGES) expect(gameFrameFindings(html).map(f => f.pitfall)).toEqual(OLD.gameFrame(html));
  });

  it('the copy scan fingerprint', () => {
    for (const html of PAGES) expect([...fingerprint(html)].sort()).toEqual(OLD.fingerprint(html).sort());
  });

  it('the app scopes, the AI posture and the mobile viewport hint', () => {
    for (const html of PAGES) {
      expect(parseAppScopes(html)).toEqual(OLD.scopes(html));
      const vp = OLD.viewport(html);
      const hint = lintAppHtmlForMobile(html).find(h => /viewport/i.test(h));
      expect(hint === undefined).toBe(!!vp && /width\s*=\s*device-width/.test(vp));
    }
    expect(parseAiPosture(doc(HEADS[26]))?.generates).toEqual(['text', 'image']);
  });

  it('the head reads of the 8 kB readers: level, book parts, genre fork, one language, WebMCP opt-out', () => {
    for (const html of PAGES) {
      const head = html.slice(0, 8192);
      const level = OLD.afterName(head, 'aimeat-level', META_READS[5][1])?.[1]?.toLowerCase();
      expect(declaredLevel(html)).toBe(level === 'proto' || level === 'plain' || level === 'fine' ? level : undefined);
      const parts = OLD.afterName(head, 'aimeat-book-parts', META_READS[7][1])?.[1] ?? '';
      expect(bookPartsDeclared(html)).toEqual([...new Set(parts.split(/[\s,]+/).map(s => s.trim()).filter(s => /^[a-z0-9][a-z0-9-]{1,79}$/.test(s)))].slice(0, 12));
      const genre = OLD.afterName(head, 'aimeat-register', META_READS[2][1])?.[1];
      const share = genre ? genreKeptShare(html, genre) : null;
      expect(genreForkFindings(html).length).toBe(genre && share !== null && share < GENRE_KEPT_MIN ? 1 : 0);
      const langs = OLD.afterName(head, 'aimeat-locales', META_READS[6][1])?.[1];
      expect(oneLanguageFindings({ isUpdate: false, html }).length).toBe(langs !== undefined && langs.trim().split(/\s+/).filter(Boolean).length === 1 ? 1 : 0);
      const optOut = OLD.afterName(html.slice(0, 65536), 'aimeat-webmcp', META_READS[8][1]);
      expect(wantsWebmcpBridge(html)).toBe(!/aimeat-webmcp\.js/i.test(html) && !optOut);
    }
  });

  it('the hand-rolled chart rule', () => {
    const chart = (h: string) => handRolledFindings(h).some(f => f.message.includes('a chart drawn in code'));
    expect(chart(doc('', BODIES[13]))).toBe(true);
    expect(chart(doc('', BODIES[14]))).toBe(true);
    // A fork of a genre that draws in SVG or canvas itself is left alone.
    expect(chart(doc('<meta name="aimeat-register" content="genre-nightfloor">', BODIES[13]))).toBe(
      !/<svg|createElementNS|getContext\(/.test((GENRE_BODIES as Record<string, string>)['nightfloor'] ?? ''));
    // A call with no `)` anywhere after it is not a drawing, as the pattern read it.
    expect(chart(doc('', '<script src="/v1/libs/aimeat-atelier.js"></script><script>x.createElementNS("a", "rect"</script>'))).toBe(false);
  });

  it('the artifact lint: register, track, daisyUI, locales, the app placeholder and the light', async () => {
    const pitfalls = async (html: string) => (await lintAppArtifact(html, config)).blocking.concat((await lintAppArtifact(html, config)).warnings)
      .map(f => `${f.pitfall}:${f.severity}:${f.message.slice(0, 40)}`);
    const kit = '<script src="/v1/libs/aimeat-atelier.js"></script><link rel="stylesheet" href="/lib/aimeat-atelier.css">';
    const register = async (head: string) => (await pitfalls(doc(head, kit))).filter(p => p.startsWith('atelier-register'));
    expect(await register('<meta name="aimeat-track" content="atelier"><meta name="aimeat-register" content="genre-nightfloor">')).toEqual([]);
    expect(await register('<meta name="aimeat-track" content="atelier"><meta name="aimeat-register" content="REPLACE-ME x">')).toHaveLength(1);
    expect(await register('<meta name="aimeat-track" content="atelier"><meta name="aimeat-register" content="custom:">')).toHaveLength(1);
    expect(await register('<meta name="aimeat-track" content="atelier">')).toHaveLength(1);
    expect(await register('<meta name="aimeat-track" content="classic">')).toEqual([]);
    expect(await register('<meta name="aimeat-level" content="proto">')).toEqual([]);
    const daisy = async (body: string) => (await pitfalls(doc('<meta name="aimeat-track" content="atelier"><meta name="aimeat-register" content="custom:x">', kit + body)))
      .filter(p => p.includes('This Atelier app contains daisyUI'));
    expect(await daisy('<div class="btn"></div>')).toHaveLength(1);
    expect(await daisy('<div class="btn"></div><style>.btn{color:red}</style>')).toEqual([]);
    expect(await daisy('<div class="btn"></div><STYLE media="x">.btn{}</STYLE>')).toEqual([]);
    const unused = async (head: string, body = '') => (await pitfalls(doc(head, body))).filter(p => p.startsWith('app-declared-unused'));
    expect(await unused('<link rel="stylesheet" href="/lib/daisyui@5.css">')).toHaveLength(1);
    expect(await unused('<link rel="stylesheet" href="/lib/daisyui@5.css">', '<div class="btn"></div>')).toEqual([]);
    expect(await unused('<link rel="stylesheet" href="/lib/daisy-ui.css">')).toEqual([]);
    expect(await unused('<meta name="aimeat-locales" content="en fi">')).toHaveLength(1);
    const metas = async (head: string) => (await pitfalls(doc(head))).filter(p => p.startsWith('app-meta-declarations'));
    expect(await metas('<meta name="aimeat-app" content="a.html"><meta name="aimeat-scopes" content="memory:read"><meta name="aimeat-locales" content="en">')).toEqual([]);
    expect(await metas('<meta name="aimeat-app" content="REPLACE.html"><meta name="aimeat-scopes" content="memory:read"><meta name="aimeat-locales" content="en">')).toHaveLength(1);
    expect(await metas('<meta name="aimeat-scopes" content="storage:delete">')).toEqual(expect.arrayContaining([expect.stringMatching(/^app-meta-declarations:critical/)]));
    const theme = async (head: string) => (await pitfalls(doc(head, '<style>a{color:#fff} b{color:#000} c{color:#111} d{color:#222} e{color:#333} f{color:#444}</style>')))
      .filter(p => p.startsWith('hardcoded-theme-colors'));
    expect(await theme('<meta name="aimeat-track" content="atelier"><meta name="aimeat-light" content="fixed">')).toEqual([]);
    expect(await theme('<meta name="aimeat-track" content="atelier">')).toHaveLength(1);
  });
});

describe('the linear helpers read what the patterns they replace read', () => {
  it('metaMatchAfterName gives the match of `<meta\\b[^>]*name…[^>]*<content>`', () => {
    for (const html of PAGES) for (const [name, content] of META_READS) {
      const head = html.slice(0, 65536);
      expect(metaMatchAfterName(head, name, content)?.[1], `${name} ${content.source}`).toBe(OLD.afterName(head, name, content)?.[1]);
      expect(!!metaMatchAfterName(head, name, content)).toBe(!!OLD.afterName(head, name, content));
    }
  });

  it('tagAttributes(…, "meta") and replaceTags read the tags `/<meta\\b[^>]*>/gi` reads', () => {
    for (const html of PAGES) {
      expect(tagAttributes(html, 'meta')).toEqual((html.match(/<meta\b[^>]*>/gi) ?? []).map(t => t.slice(5, -1)));
      const mark = (t: string) => `[${t.length}]${t.toUpperCase()}`;
      expect(replaceTags(html, 'meta', mark)).toBe(html.replace(/<meta\b[^>]*>/gi, mark));
    }
  });

  it('the style bodies, the comment strip and the assets script', () => {
    for (const html of PAGES) {
      expect(elementBodies(html, 'style')).toEqual([...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]));
      expect(withoutComments(html)).toBe(OLD.withoutComments(html));
      expect(assetsScriptAt(html)).toBe(/<script\b[^>]*\bsrc=["'][^"']*\/v1\/libs\/aimeat-assets\.js[^"']*["'][^>]*>\s*<\/script>/i.exec(html)?.index ?? -1);
    }
  });
});
