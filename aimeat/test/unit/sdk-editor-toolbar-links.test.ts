/**
 * @file test/unit/sdk-editor-toolbar-links.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Page links in aimeat-markdown (markdown/wiki-links.js, the wikiLinks option of
 *   render, renderToString and renderRich) and the toolbar of aimeat-editor (editor/toolbar-words.js,
 *   editor/toolbar-pickers.js): the words in English, Finnish and Spanish, the page-link button and
 *   the live-data button that asks the app for a key. Every app that wrote [[page]] links ran its own
 *   pre-pass in front of the renderer and kept its own toolbar; these cases hold the shared ones to
 *   what those pre-passes did, and to what they did wrong (a javascript: href, a link inside code).
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-editor-toolbar-links.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-markdown-and-aimeat-editor-serve-their-libraries-from).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

// The libraries are plain JavaScript with no declaration files, so their modules are loaded by a
// path the compiler does not resolve.
const LIB = '../../src/static/sdk-libs/';

const BT = String.fromCharCode(96);
const FENCE = BT + BT + BT;

let restore: any;
let doc: any;
let WL: any;
let TW: any;
let TP: any;

const pages: Record<string, string> = { Home: '#/home', 'Road map': '#/road map', Evil: 'javascript:alert(1)' };
const resolve = (t: string): string | null => pages[t] ?? null;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  WL = await import(LIB + 'markdown/wiki-links.js');
  TW = await import(LIB + 'editor/toolbar-words.js');
  TP = await import(LIB + 'editor/toolbar-pickers.js');
  await import(LIB + 'markdown/index.js');
  await import(LIB + 'editor/index.js');
});

afterAll(() => { if (typeof restore === 'function') restore(); });

describe('wikiLinks', () => {
  it('writes [[Page]] and [[Page|Label]] as links with the resolver href', () => {
    expect(WL.wikiLinks('See [[Home]] now.', { resolve })).toBe('See [Home](#/home) now.');
    expect(WL.wikiLinks('See [[Home|the front page]].', { resolve })).toBe('See [the front page](#/home).');
    expect(WL.wikiLinks('[[Home]]', resolve)).toBe('[Home](#/home)');
  });

  it('escapes a space and parentheses in the href so the link syntax holds', () => {
    expect(WL.wikiLinks('[[Road map]]', { resolve })).toBe('[Road map](#/road%20map)');
  });

  it('leaves the label as text when the resolver answers null, throws or answers a Promise', () => {
    expect(WL.wikiLinks('A [[Nope]] B', { resolve })).toBe('A Nope B');
    expect(WL.wikiLinks('A [[Nope|label]] B', { resolve })).toBe('A label B');
    expect(WL.wikiLinks('[[x]]', { resolve: () => { throw new Error('no'); } })).toBe('x');
    expect(WL.wikiLinks('[[x]]', { resolve: () => Promise.resolve('#/x') })).toBe('x');
    expect(WL.wikiLinks('[[x]]', { resolve: () => null, mark: (t: string) => '*' + t + '*' })).toBe('*x*');
  });

  it('does not link a javascript: href', () => {
    expect(WL.wikiLinks('[[Evil]]', { resolve })).toBe('Evil');
    expect(WL.wikiLinks('[[Evil|click]]', { resolve: () => 'java\tscript:alert(1)' })).toBe('click');
  });

  it('leaves code spans and code fences as they are', () => {
    const span = 'a ' + BT + '[[Home]]' + BT + ' b [[Home]]';
    expect(WL.wikiLinks(span, { resolve })).toBe('a ' + BT + '[[Home]]' + BT + ' b [Home](#/home)');
    const double = BT + BT + ' x ' + BT + ' [[Home]] ' + BT + BT + ' [[Home]]';
    expect(WL.wikiLinks(double, { resolve })).toBe(BT + BT + ' x ' + BT + ' [[Home]] ' + BT + BT + ' [Home](#/home)');
    const fenced = '[[Home]]\n' + FENCE + 'js\nconst a = [[Home]];\n' + FENCE + '\n[[Home]]\n~~~\n[[Home]]\n~~~\n';
    expect(WL.wikiLinks(fenced, { resolve })).toBe(
      '[Home](#/home)\n' + FENCE + 'js\nconst a = [[Home]];\n' + FENCE + '\n[Home](#/home)\n~~~\n[[Home]]\n~~~\n');
    // An unclosed backtick is literal, so the link after it is still read.
    expect(WL.wikiLinks('a ' + BT + ' [[Home]]', { resolve })).toBe('a ' + BT + ' [Home](#/home)');
    // A fence left open runs to the end.
    expect(WL.wikiLinks(FENCE + '\n[[Home]]', { resolve })).toBe(FENCE + '\n[[Home]]');
  });

  it('leaves a target over 200 characters, an embed and an empty target as they are', () => {
    const long = '[[' + 'a'.repeat(201) + ']]';
    expect(WL.wikiLinks(long, { resolve: () => '#/x' })).toBe(long);
    expect(WL.wikiLinks('[[' + 'a'.repeat(200) + ']]', { resolve: () => '#/x' })).toBe('[' + 'a'.repeat(200) + '](#/x)');
    expect(WL.wikiLinks('![[Home]]', { resolve })).toBe('![[Home]]');
    expect(WL.wikiLinks('[[ ]]', { resolve })).toBe('[[ ]]');
    expect(WL.wikiLinks('[[[Home]]', { resolve })).toBe('[[Home](#/home)');
  });

  it('answers a megabyte of brackets and backticks (no backtracking; the runner timeout is the guard)', () => {
    const mb = '[['.repeat(512 * 1024);
    expect(WL.wikiLinks(mb, { resolve })).toBe(mb);
    let runs = '';
    for (let n = 1; runs.length < 1024 * 1024; n++) runs += BT.repeat(n % 1400 + 1) + ' [[x ';
    expect(WL.wikiLinks(runs, { resolve }).length).toBe(runs.length);
    const near = ('[[' + 'b'.repeat(199) + ' ').repeat(5000);
    expect(WL.wikiLinks(near, { resolve })).toBe(near);
  });

  it('reaches renderToString through the wikiLinks option, and changes nothing without it', () => {
    const md = window.AIMEAT.md;
    const withLinks = md.renderToString('Go [[Home]] or [[Evil]].', { wikiLinks: resolve });
    expect(withLinks).toContain('href="#/home"');
    expect(withLinks).not.toContain('javascript');
    expect(md.renderToString('Go [[Home]].')).not.toContain('href');
    expect(md.wikiLinks('[[Home]]', resolve)).toBe('[Home](#/home)');
  });
});

describe('toolbar words', () => {
  it('carries en, fi and es, and the override wins', () => {
    expect(TW.toolbarWords('en').bold.title).toBe('Bold');
    expect(TW.toolbarWords('fi').bold.title).toBe('Lihavointi');
    expect(TW.toolbarWords('es').bold.title).toBe('Negrita');
    expect(TW.toolbarWords('fi').pageLink.title).toBe('Linkki sivulle');
    expect(TW.toolbarWords('es').liveDataPick.title).toBe('Datos en vivo: elige una clave');
    expect(TW.toolbarLang('de')).toBe(TW.toolbarLang());
    for (const l of ['en', 'fi', 'es']) {
      expect(Object.keys(TW.TITLES[l]).sort()).toEqual(Object.keys(TW.TITLES.en).sort());
    }
  });

  it('takes the page language when none is named', () => {
    const meta = doc.createElement('meta');
    meta.setAttribute('name', 'aimeat-page-lang');
    meta.setAttribute('content', 'fi');
    meta.content = 'fi'; // lang.js reads the property, which the stub element does not reflect
    doc.head.appendChild(meta);
    try {
      expect(TW.toolbarLang()).toBe('fi');
      expect(TW.toolbarWords().italic.title).toBe('Kursiivi');
      expect(TW.toolbarWords('es').italic.title).toBe('Cursiva');
    } finally { meta.remove(); }
  });
});

describe('toolbar pickers', () => {
  it('writes the page link with and without a label', () => {
    expect(TP.pageLinkText({ target: 'Home' })).toBe('[[Home]]');
    expect(TP.pageLinkText({ target: 'Home', label: 'Front' })).toBe('[[Home|Front]]');
    expect(TP.pageLinkText({ target: 'Home', label: 'Home' })).toBe('[[Home]]');
    expect(TP.pageLinkText('Home')).toBe('[[Home]]');
    expect(TP.pageLinkText({ target: 'a]]b' })).toBeNull();
    expect(TP.pageLinkText({ target: '' })).toBeNull();
  });

  it('writes the live-data block for a key', () => {
    expect(TP.liveDataBlock('livedata.tasks')).toBe('\n' + FENCE + 'aimeat-memory\nkey: livedata.tasks\n' + FENCE + '\n');
    expect(TP.liveDataBlock('a\nb')).toBeNull();
  });

  it('inserts nothing for a null answer, a throwing picker or a rejecting one', async () => {
    const got: string[] = [];
    const ins = (t: string) => { got.push(t); };
    expect(await TP.runPicker(async () => null, TP.pageLinkText, ins)).toBe(false);
    expect(await TP.runPicker(() => { throw new Error('x'); }, TP.pageLinkText, ins)).toBe(false);
    expect(await TP.runPicker(() => Promise.reject(new Error('x')), TP.liveDataBlock, ins)).toBe(false);
    expect(await TP.runPicker(undefined, TP.liveDataBlock, ins)).toBe(false);
    expect(got).toEqual([]);
    expect(await TP.runPicker(async () => ({ target: 'Home', label: 'Front' }), TP.pageLinkText, ins)).toBe(true);
    expect(got).toEqual(['[[Home|Front]]']);
  });

  it('mounts in the toolbar: the page-link button with pickPage, the key picker with pickKey', async () => {
    const inserted: string[] = [];
    const wrapped: string[] = [];
    const A = { insert: (t: string) => { inserted.push(t); }, wrap: (b: string) => { wrapped.push(b); }, prefixLine: () => {} };
    const plain = window.AIMEAT.editor.toolbar(A, { lang: 'en' });
    const plainButtons = plain.querySelectorAll('button');
    expect(plainButtons.length).toBe(15);
    expect(plainButtons.map((b: any) => b.title)).toEqual(['Bold', 'Italic', 'Strikethrough', 'Heading 1', 'Heading 2',
      'Heading 3', 'Bullet list', 'Numbered list', 'Todo', 'Quote', 'Code block', 'Mermaid diagram',
      'Live data (aimeat-memory block)', 'Link', 'Divider']);
    expect(plain.querySelectorAll('.aimeat-ed-sep').length).toBe(3);
    expect(plainButtons.map((b: any) => b.title)).not.toContain('Link to a page');
    const live = plainButtons.find((b: any) => b.title === 'Live data (aimeat-memory block)');
    live.click();
    expect(wrapped[0]).toContain('aimeat-memory');
    expect(inserted).toEqual([]);

    const bar = window.AIMEAT.editor.toolbar(A, {
      lang: 'fi',
      pickPage: async () => ({ target: 'Home' }),
      pickKey: async () => 'livedata.tasks',
    });
    const buttons = bar.querySelectorAll('button');
    expect(buttons.length).toBe(16);
    for (const b of buttons) {
      expect(b.type).toBe('button');
      expect(b.getAttribute('aria-label')).toBe(b.title);
    }
    const page = buttons.find((b: any) => b.title === 'Linkki sivulle');
    const key = buttons.find((b: any) => b.title === 'Ajantasainen tieto: valitse avain');
    page.click();
    await new Promise((r) => setTimeout(r, 0));
    key.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(inserted).toEqual(['[[Home]]', '\n' + FENCE + 'aimeat-memory\nkey: livedata.tasks\n' + FENCE + '\n']);
    expect(wrapped.length).toBe(1);
  });
});
