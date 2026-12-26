/**
 * @file test/unit/page-tag-names-in-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app page may name a tag where it is text: in an attribute value, in a comment, in a
 *   script. What the node writes into the page it serves still goes to the page's own `<head>`,
 *   `</head>` and `</body>` (security review portion 77). The scan (utils/html-tag-scan.ts scanPage)
 *   takes a time that grows with the page, also when a quote never closes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-tag-names-in-text.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A served copy of such a page, published again, comes back as its source.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import { applyServeMarks, type ServeMarksSpec } from '../../src/services/app/serve-marks.js';
import { stripServedMarks } from '../../src/services/app/serve-marks-strip.js';
import { FRAME_SUPPORT_MARK, withFrameShim } from '../../src/utils/app-frame-assets.js';
import { applyAppHeadMeta, type AppHeadSpec } from '../../src/utils/app-head-meta.js';
import { findDocumentElement } from '../../src/utils/html-document-element.js';
import { headCloseEnd, injectBeforeClosingTag, injectBeforeHeadClose, injectIntoHead } from '../../src/utils/html-inject.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const SNIP = '<i id="mark"></i>';
const HEAD: AppHeadSpec = {
  owner: 'alice', filename: 'embed.html', appName: 'Embed maker', description: 'Makes embeds.',
  origin: 'https://embed.apps.node.example', baseUrl: 'https://node.example',
};
const DISCOVERY: ServeMarksSpec['discovery'] = {
  owner: 'alice', filename: 'embed.html', appName: 'Embed maker', description: 'Makes embeds.', baseUrl: 'https://node.example', toolNames: [], webmcp: false,
};
const serve = (html: string, spec: ServeMarksSpec): string => applyServeMarks(html, { isDocument: true, ...spec }).toString('utf-8');

/** The page with `head` in its head and `body` in its body. The snippet's places are known, so each test names the whole result. */
const doc = (head: string, body: string): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body><p>x</p>${body}</body></html>`;

const NAMES = ['iframe', 'noscript', 'noframes', 'noembed', 'xmp', 'script', 'style', 'title', 'textarea'];

describe.each(NAMES)('a page that names <%s> in an attribute value', (name) => {
  const values = [
    `<meta name="description" content="Turns a link into an <${name}> you can paste.">`,
    `<meta name='description' content='Turns a link into an <${name} src="x"> you can paste.'>`,
    `<meta content = "a > b, an <${name}>, </head> and </body>" name=description>`,
  ];

  it('in its head: the snippets stand before its own </head> and </body>', () => {
    for (const value of values) {
      expect(injectBeforeHeadClose(doc(value, ''), SNIP)).toBe(doc(value + SNIP, ''));
      expect(injectBeforeClosingTag(doc(value, ''), SNIP)).toBe(doc(value, SNIP));
    }
  });

  it('in its body: the same', () => {
    const field = `<input placeholder="<${name} src=…>" title='</body>'>`;
    expect(injectBeforeClosingTag(doc('<title>t</title>', field), SNIP)).toBe(doc('<title>t</title>', field + SNIP));
  });

  it('gets the head tags, the reviewer and the badge', () => {
    const page = doc(`${values[0]}<title>Embed maker</title>`, '');
    const head = applyAppHeadMeta(page, HEAD);
    expect(head.slice(0, headCloseEnd(head))).toContain('<meta name="robots" content="noindex, nofollow">');
    const served = serve(page, { reviewedBy: 'Alice Baker', badge: true, discovery: DISCOVERY });
    expect(served).toContain('content="Alice Baker"></head><body>');
    expect(served.indexOf('id="aimeat-app-badge"')).toBeGreaterThan(served.indexOf('<p>x</p>'));  });
});

describe('a served copy that is published again', () => {
  const marks: ServeMarksSpec = { reviewedBy: 'Alice Baker', badge: true, discovery: DISCOVERY, appBody: { name: 'Embed maker', description: 'Makes embeds.', lang: 'en' } };
  const back = (page: string): string => stripServedMarks(Buffer.from(serve(page, marks), 'utf-8')).data.toString('utf-8');

  it('is stored without the marks, whatever tag a value of the page names', () => {
    for (const name of NAMES) {
      const field = `<input placeholder="<${name} src=…>" title='</body>'>`;
      for (const page of [doc(`<meta name="description" content="Turns a link into an <${name}>.">`, ''), doc('<title>t</title>', field)]) {
        expect(serve(page, marks)).toContain('id="aimeat-app-badge"');
        expect([name, back(page)]).toEqual([name, page]);
      }
    }
  });

  it('and with a comment that a browser closes early', () => {
    for (const comment of ['<!-->', '<!--->', '<!-- a --!>']) expect([comment, back(doc(comment, comment))]).toEqual([comment, doc(comment, comment)]);
  });

  it('kept: a marker the page writes in a script, a comment or a textarea stays', () => {
    const text = '<div id="aimeat-app-badge">x</div>';
    for (const own of [`<script>var a='${text}'</script>`, `<!-- ${text} -->`, `<textarea>${text}</textarea>`]) {
      const page = doc('<title>t</title>', own);
      expect(stripServedMarks(Buffer.from(page)).removed).toEqual([]);
      expect(back(page)).toBe(page);
    }
  });
});

describe('the script of a page with no </body> of its own', () => {
  it('stays as written, whatever tag a value before it names', () => {
    const script = "const full=(u)=>'<html><body><iframe src=\"'+u+'\"></iframe></body></html>';";
    for (const name of NAMES) {
      const page = `<!doctype html><title>t</title><input placeholder="<${name} src=…>"><script>${script}</script>`;
      expect(injectBeforeClosingTag(page, SNIP)).toBe(page + SNIP);
    }
  });
});

describe('the opening tags', () => {
  it('a <body> in a value or a comment is not the page\'s own', () => {
    for (const text of ['<meta content="the <body> of a page">', '<!-- <body> -->', '<script>var b="<body>"</script>']) {
      expect(injectIntoHead(`${text}<body class="a"><p>x</p>`, SNIP)).toBe(`${text}<body class="a">${SNIP}<p>x</p>`);
    }
  });

  it('a > in a value does not end the tag', () => {
    const page = '<html x-data="{ f: () => 1 }"><head data-x="a>b"><title>t</title></head><body x-data="{ open: () => 1 }"><p>x</p></body></html>';
    const served = serve(page, { discovery: DISCOVERY, appBody: { name: 'Embed maker', description: 'Makes embeds.', lang: 'en' } });
    expect(served).toMatch(/^<html x-data="{ f: \(\) => 1 }"><head data-x="a>b"><script[^>]*id="aimeat-app-ref"/);
    expect(served).toMatch(/<\/head><body x-data="{ open: \(\) => 1 }"><[^>]*id="aimeat-app-body"/);
    expect(findDocumentElement(page)!.attrs).toBe(' x-data="{ f: () => 1 }"');
    expect(applyAppHeadMeta(page, HEAD)).toMatch(/^<html lang="en" x-data="{ f: \(\) => 1 }"><head /);
  });

  it('the frame support script goes into the page\'s own head', () => {
    const page = '<!-- v2: the <head> is short --><!doctype html><html><head data-x="a>b"><title>t</title></head><body></body></html>';
    const out = withFrameShim(page).toString('utf-8');
    expect(out.startsWith(`<!-- v2: the <head> is short --><!doctype html><html><head data-x="a>b"><script ${FRAME_SUPPORT_MARK}>`)).toBe(true);
  });
});

describe('a page whose only </head> is text', () => {
  it('gets the head tags as a page without a head does', () => {
    const page = '<title>t</title><script>const tpl = "<head></head>";</script><p>x</p></body>';
    const out = applyAppHeadMeta(page, HEAD);
    expect(out).toMatch(/^<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta name="robots" content="noindex, nofollow">/);
    expect(out.endsWith(`\n${page}`)).toBe(true);
  });
});

describe('comments', () => {
  it('a tag named in a comment opens nothing and closes nothing', () => {
    for (const comment of ['<!-- an <iframe> and </head> -->', '<!-- "<script> -->', '<!-- it\'s <title> -->', '<!---->', '<!-->', '<!--->', '<!-- a </head> --!>', '<!--[if IE]><script><![endif]-->']) {
      expect([comment, injectBeforeHeadClose(doc(comment, comment), SNIP)]).toEqual([comment, doc(comment + SNIP, comment)]);
      expect([comment, injectBeforeClosingTag(doc(comment, comment), SNIP)]).toEqual([comment, doc(comment, comment + SNIP)]);
    }
  });

  it('a comment named in a value opens nothing', () => {
    const value = '<meta name="description" content="Writes <!-- notes">';
    expect(injectBeforeHeadClose(doc(value, ''), SNIP)).toBe(doc(value + SNIP, ''));
  });

  it('a value in a script or a style is not read as a value of the page', () => {
    const code = '<script>var a = "</head>; it\'s"; if (a < b) go("<!--")</script><style>a::after{content:"</body>"}</style>';
    expect(injectBeforeHeadClose(doc(code, code), SNIP)).toBe(doc(code + SNIP, code));
    expect(injectBeforeClosingTag(doc(code, code), SNIP)).toBe(doc(code, code + SNIP));
  });
});

describe('a quote that never closes', () => {
  it('does not take the rest of the page with it', () => {
    for (const open of ['<a href="x>link</a>', "<a href='x>link</a>", '<img alt="a <p>b</p>']) {
      const page = `<!doctype html><html><head><title>t</title></head><body>${open}</body></html>`;
      expect(injectBeforeHeadClose(page, SNIP)).toBe(page.replace('</head>', `${SNIP}</head>`));
      expect(injectBeforeClosingTag(page, SNIP)).toBe(page.replace('</body>', `${SNIP}</body>`));
      expect(findDocumentElement(`<html lang="en>${open.replaceAll('"', '')}`)!.start).toBe(0);
    }
  });

  it('kept: a quote that closes later is one value, as a browser reads it', () => {
    const page = '<html><head></head><body><p title="it\'s > 1">x</p><a title=it\'s>y</a><b "c>d</b></body></html>';
    expect(injectBeforeClosingTag(page, SNIP)).toBe(page.replace('</body>', `${SNIP}</body>`));
  });
});

describe('the scan takes a time that grows with the page', () => {
  const LIMIT_MS = 700;
  const parts = ['<a b="', "<a b='\"", '<a b=" ', '<a ', '<a', '</a', '<a b=', '<!', '<?', '</', '<!--', '<!-- --!', '<!-- -->', '<iframe ', '<iframe>', '<script></scriptx',
    '</body', '</body ', '<body', '<p title="<iframe>">', '<b/', '< '];
  it.each(parts)('%s, many times', (part) => {
    const many = part.repeat(Math.ceil(300_000 / part.length));
    // Alone, and after a tag whose quote never closes.
    for (const page of [many, `<html><head></head><body><a b="${many.replaceAll('"', '')}`]) {
      expect(cpuMs(() => injectBeforeClosingTag(page, SNIP))).toBeLessThan(LIMIT_MS);
      expect(cpuMs(() => injectIntoHead(page, SNIP))).toBeLessThan(LIMIT_MS);    }
  });
});
