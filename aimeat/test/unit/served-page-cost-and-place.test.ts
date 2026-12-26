/**
 * @file test/unit/served-page-cost-and-place.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node writes into a page it serves (security review portion 77): the search for
 *   the place takes a time that grows with the page and no faster, the place is the right one, and an
 *   ordinary page is written byte for byte as before.
 *   - F-10e2b93e44: the frame support script and the `<head>` tag (utils/app-frame-assets.ts).
 *   - F-aeec5abd20, F-613ea08f37: the legal links and the origin in the head (utils/app-head-meta.ts).
 *   - F-106a1581b3, F-beee2ca2a7: `</body>` and `</head>` in text, and a letter whose lower case is
 *     longer than itself (utils/html-inject.ts, html-blocks.ts, html-document-element.ts).
 *   - F-5c63f09534: a long User-Agent (utils/old-webkit.ts).
 *   The searches as they stood before the change are copied here (`OLD`) and compared on ordinary pages.
 * @usage cd aimeat && pnpm exec vitest run test/unit/served-page-cost-and-place.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import { GENRE_BODIES } from '../../src/data/app-templates/genres.js';
import { SHELL_PHASER_GAME } from '../../src/data/app-templates/game-shell.js';
import { SHELL_ATELIER } from '../../src/data/app-templates/shells.js';
import { relaxAppCspMeta } from '../../src/routes/subdomain-app-html.js';
import { applyServeMarks } from '../../src/services/app/serve-marks.js';
import { authorDisclosure } from '../../src/services/ai/internal/disclosure-author.js';
import { appFrameShimSource, FRAME_SUPPORT_MARK, pageFrameShimSource, withFrameShim, withPageFrameShim } from '../../src/utils/app-frame-assets.js';
import { applyAppHeadMeta, type AppHeadSpec } from '../../src/utils/app-head-meta.js';
import { elementBodies, scriptElements } from '../../src/utils/html-blocks.js';
import { findDocumentElement } from '../../src/utils/html-document-element.js';
import { findOpenTag, injectBeforeClosingTag, injectBeforeHeadClose } from '../../src/utils/html-inject.js';
import { lacksImportMaps } from '../../src/utils/old-webkit.js';
import { cpuMs } from '../helpers/thread-cpu.js';

/** Far above what the linear readers need (a few ms) and far below what the old ones took (seconds). */
const LIMIT_MS = 700;
const SIZE = 150_000;
const fill = (part: string, size = SIZE): string => part.repeat(Math.ceil(size / part.length));

const SPEC: AppHeadSpec = {
  owner: 'alice', filename: 'bakery.html', appName: 'Bakery', description: 'Bread for the week.',
  origin: 'https://bakery.apps.node.example', baseUrl: 'https://node.example',
  legal: [
    { rel: 'terms-of-service', href: 'https://bakery.apps.node.example/terms', title: 'Terms' },
    { rel: 'privacy-policy', href: 'https://bakery.apps.node.example/privacy', title: 'Privacy' },
  ],
};

/** Pages people write: the shells, every Design Book genre, and the small shapes a single file has. */
const PAGES: string[] = [
  SHELL_ATELIER, SHELL_PHASER_GAME, ...Object.values(GENRE_BODIES),
  '<!DOCTYPE html>\n<html lang="fi">\n<head>\n<meta charset="utf-8">\n<title>Leipomo</title>\n<link rel="icon" href="/x.png">\n</head>\n<body><h1>Leipomo</h1><script>go("</div>")</script></body>\n</html>\n',
  '<!doctype html><HTML><HEAD data-x="1"><TITLE>t</TITLE></HEAD><BODY class="a">x</BODY></HTML>',
  '<html><header>no head tag</header><body>x</body></html>',
  '<!doctype html><p>x</p>',
  '  \n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN"><body>x</body>',
  '<meta charset="utf-8"><title>t</title><p>fragment</p></body>',
  '<html><head><link rel="terms-of-service" href="/own-terms"><LINK title="p" REL="privacy-policy" HREF="/own"></head><body></body></html>',
  '<html><head><title>Émile, façade, 日本, 😀</title></head><body>ÅÄÖ<style>.a{}</style></body></html>',
  'just text',
];

/** The places as the code before this change found them. */
const OLD = {
  insertFirst(raw: string, tag: string): string {
    const at = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /^\s*<!doctype[^>]*>/i].map(re => re.exec(raw)).find((m): m is RegExpExecArray => m !== null);
    const cut = at ? at.index + at[0].length : 0;
    return raw.slice(0, cut) + tag + raw.slice(cut);
  },
  /** The legal links the head pass added: one for each relation the page does not declare. */
  legalAdded(text: string): string[] {
    return SPEC.legal!.filter(l => !new RegExp(`<link[^>]+rel="${l.rel}"`, 'i').test(text)).map(l => l.rel!);
  },
  closing(text: string, name: string): number[] {
    const RAW_TEXT = ['script', 'style', 'textarea', 'title'];
    const lower = text.toLowerCase();
    const found: number[] = [];
    let at = lower.indexOf('<');
    while (at >= 0) {
      if (lower.startsWith('<!--', at)) {
        const end = lower.indexOf('-->', at + 4);
        if (end < 0) break;
        at = lower.indexOf('<', end + 3);
        continue;
      }
      const raw = RAW_TEXT.find(tag => lower.startsWith(`<${tag}`, at) && /[\s/>]/.test(lower[at + tag.length + 1] ?? ''));
      if (raw) {
        const end = lower.indexOf(`</${raw}`, at + raw.length + 1);
        if (end < 0) break;
        at = lower.indexOf('<', end + raw.length + 2);
        continue;
      }
      if (lower.startsWith(`</${name}`, at) && /^\s*>/.test(lower.slice(at + name.length + 2, at + name.length + 66))) found.push(at);
      at = lower.indexOf('<', at + 1);
    }
    return found;
  },
};

describe('an ordinary page is written byte for byte as before', () => {
  it('the frame support script and the page support script', () => {
    for (const page of PAGES) {
      const app = `<script ${FRAME_SUPPORT_MARK}>${appFrameShimSource()}</script>`;
      expect(withFrameShim(page).toString('utf-8')).toBe(OLD.insertFirst(page, app));
      expect(withPageFrameShim(page).toString('utf-8')).toBe(OLD.insertFirst(page, `<script data-aimeat-page-support>${pageFrameShimSource()}</script>`));
    }
  });

  it('the support scripts are the files without their leading comment', () => {
    for (const source of [appFrameShimSource(), pageFrameShimSource()]) {
      expect(source).toBeTruthy();
      expect(source).toBe(source!.trimStart());
      expect(source!.startsWith('/*')).toBe(false);
    }
  });

  it('the legal links: added where the page declares none, and an own one is kept', () => {
    for (const page of PAGES) {
      const out = applyAppHeadMeta(page, SPEC);
      if (out === page) continue;
      const added = SPEC.legal!.filter(l => out.includes(`<link rel="${l.rel}" href="${l.href}" title="${l.title}">`)).map(l => l.rel!);
      expect(added).toEqual(OLD.legalAdded(page));
    }
    const own = applyAppHeadMeta(PAGES.at(-3)!, SPEC);
    expect(own).toContain('<link rel="terms-of-service" href="/own-terms">');
    expect(own).not.toContain('apps.node.example/terms');
    expect(own).not.toContain('apps.node.example/privacy');
  });

  it('the head tags of an app with an ordinary origin', () => {
    const out = applyAppHeadMeta('<html lang="en"><head><title>t</title></head><body></body></html>', { ...SPEC, legal: undefined, updatedAt: '2026-12-01T00:00:00Z' });
    expect(out).toBe('<html lang="en"><head><title>t</title><meta name="robots" content="noindex, nofollow">\n'
      + '<meta name="description" content="Bread for the week.">\n<meta property="og:title" content="Bakery">\n'
      + '<meta property="og:description" content="Bread for the week.">\n<meta property="og:url" content="https://bakery.apps.node.example/">\n'
      + '<meta property="og:type" content="website">\n<link rel="canonical" href="https://bakery.apps.node.example/">\n'
      + '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">\n<meta name="theme-color" content="#FAFAF8">\n'
      + '<link rel="apple-touch-icon" href="https://node.example/icons/apple-touch-icon.png">\n<script src="/js/install-chip.js" defer></script>\n'
      + '<link rel="alternate" type="text/markdown" href="https://bakery.apps.node.example/?format=md">\n'
      + '<script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication","name":"Bakery","description":"Bread for the week.",'
      + '"url":"https://bakery.apps.node.example/","applicationCategory":"WebApplication","operatingSystem":"Any","author":{"@type":"Person","name":"alice"},'
      + '"isPartOf":{"@type":"WebSite","name":"AIMEAT","url":"https://node.example/"},"dateModified":"2026-12-01"}</script>\n</head><body></body></html>');
  });

  it('the place before </body> and </head>', () => {
    for (const page of PAGES) {
      const bodies = OLD.closing(page, 'body');
      const htmls = OLD.closing(page, 'html');
      const at = bodies.at(-1) ?? htmls.at(-1) ?? page.length;
      expect(injectBeforeClosingTag(page, '<i></i>')).toBe(page.slice(0, at) + '<i></i>' + page.slice(at));
      const head = OLD.closing(page, 'head')[0];
      expect(injectBeforeHeadClose(page, '<i></i>')).toBe(head === undefined ? null : page.slice(0, head) + '<i></i>' + page.slice(head));
    }
  });
});

describe('the search for a place takes a time that grows with the page', () => {
  it('head tags with no end (F-10e2b93e44)', () => {
    for (const part of ['<head', '<html', '<head ']) {
      const page = fill(part);
      expect(cpuMs(() => withFrameShim(page))).toBeLessThan(LIMIT_MS);
      expect(cpuMs(() => withPageFrameShim(page))).toBeLessThan(LIMIT_MS);
    }
  });

  it('link tags with no end, in an app with legal pages (F-aeec5abd20)', () => {
    const page = `<html><head><title>t</title></head><body><script>/*${fill('<link')}*/</script></body></html>`;
    expect(cpuMs(() => applyAppHeadMeta(page, SPEC))).toBeLessThan(LIMIT_MS);
    const spaced = `<html><head><title>t</title></head><body><script>/*${fill('<link ')}*/</script></body></html>`;
    expect(cpuMs(() => applyAppHeadMeta(spaced, SPEC))).toBeLessThan(LIMIT_MS);
  });

  it('a long User-Agent (F-5c63f09534)', () => {
    for (const ua of [fill('iPhone ', 16_000), fill('Version/1.1 ', 16_000), fill('iPhone OS 1', 16_000)]) {
      expect(cpuMs(() => { for (let i = 0; i < 200; i++) lacksImportMaps(ua); })).toBeLessThan(LIMIT_MS);
    }
  });

  it('a User-Agent with a long in-app part is still read', () => {
    const app = ` Instagram 300.0.0.0 (${'iPhone14,5; '.repeat(40)})`;
    expect(lacksImportMaps(`Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148${app}`)).toBe(true);
    expect(lacksImportMaps(`Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148${app}`)).toBe(false);
  });
});

describe('a closing tag inside an element whose content is text is text (F-106a1581b3)', () => {
  for (const name of ['noframes', 'iframe', 'noembed', 'xmp', 'noscript']) {
    it(`<${name}>`, () => {
      const page = `<html><head><title>t</title></head><body><p>x</p></body><${name}></body></${name}></html>`;
      expect(injectBeforeClosingTag(page, '<i id="mark"></i>')).toBe(page.replace('</p></body>', '</p><i id="mark"></i></body>'));
      const served = applyServeMarks(page, { isDocument: true, badge: true }).toString('utf-8');
      expect(served).toContain(`</body><${name}></body></${name}></html>`);
    });
  }

  it('an ordinary embedded frame changes nothing', () => {
    const page = '<html><body><iframe src="https://video.example/1" title="v"></iframe><noscript><p>Turn on JavaScript</p></noscript></body></html>';
    expect(injectBeforeClosingTag(page, '<i></i>')).toBe(page.replace('</body>', '<i></i></body>'));
  });
});

describe('a letter whose lower case is longer moves no place (F-beee2ca2a7)', () => {
  const TITLE = '\u0130stanbul\u2019da \u0130yi F\u0131r\u0131n';
  const page = `<html><head><title>${TITLE}</title></head><body><p>${TITLE}</p><script>go(1)</script></body><!-- after --></html>`;

  it('</head> and </body> stay whole and the snippet stands before them', () => {
    expect(injectBeforeHeadClose(page, '<i></i>')).toBe(page.replace('</head>', '<i></i></head>'));
    expect(injectBeforeClosingTag(page, '<i></i>')).toBe(page.replace('</body>', '<i></i></body>'));
  });

  it('opening tags, script and style bodies, the document element and the author\'s declaration', () => {
    const at = findOpenTag(`${TITLE}<body class="a">x`, 'body')!;
    expect(at).toEqual({ start: TITLE.length, end: TITLE.length + '<body class="a">'.length });
    expect(elementBodies(`${TITLE}<style>.a{}</style>`, 'style')).toEqual(['.a{}']);
    expect(scriptElements(page).map(s => s.body)).toEqual(['go(1)']);
    const el = findDocumentElement(`<!-- ${TITLE} --><html lang="tr"><head></head>`)!;
    expect(el.attrs).toBe(' lang="tr"');
    expect(authorDisclosure(`<html><head><title>${TITLE}</title><meta name="ai-disclosure" content="none"></head></html>`).meta).toBe('none');
  });

  it('the head tags of a page in Turkish, with the owner\'s own search title', () => {
    const out = applyAppHeadMeta(`<html lang="tr"><head><meta name="x" content="${TITLE}"><title>${TITLE}</title><meta name="robots" content="index"></head><body></body></html>`, { ...SPEC, seoTitle: 'Bakery' });
    expect(out).toContain(`content="${TITLE}"><title>Bakery</title><meta name="robots" content="noindex, nofollow">`);
    expect(out).toContain('</script>\n</head><body></body></html>');
  });
});

describe('what a person wrote is written as it is', () => {
  it('the origin is escaped in every tag and in the structured data (F-613ea08f37)', () => {
    const out = applyAppHeadMeta('<html><head></head><body></body></html>', { ...SPEC, legal: undefined, hasIconImage: true, origin: 'https://a.example:"><script>x()</script>' });
    expect(out).not.toContain('<script>x()');
    expect(out).toContain('<link rel="canonical" href="https://a.example:&quot;&gt;&lt;script&gt;x()&lt;/script&gt;/">');
  });

  it('a name with an end tag in it stays inside the structured data', () => {
    const out = applyAppHeadMeta('<html><head></head><body></body></html>', { ...SPEC, appName: 'A </script><b>' });
    const ld = scriptElements(out).find(s => s.attrs.includes('ld+json'))!;
    expect((JSON.parse(ld.body) as { name: string }).name).toBe('A </script><b>');
  });

  it('a dollar sign in the owner\'s search description is a dollar sign', () => {
    const page = '<html><head><meta name="description" content="old"></head><body></body></html>';
    const out = applyAppHeadMeta(page, { ...SPEC, seoDescription: "Bread $& for $1 and $' and $`" });
    expect(out).toContain(`<meta name="description" content="Bread $&amp; for $1 and $&#39; and $\``);
  });

  it('a dollar sign in the page\'s own policy is a dollar sign', () => {
    const csp = "default-src 'self'; script-src 'self' https://x.example/$&/$1";
    const page = `<html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body></body></html>`;
    const out = relaxAppCspMeta(page, 'https://node.example').toString('utf-8');
    expect(out).toContain('script-src \'self\' https://x.example/$&/$1; frame-src \'self\' https://node.example; connect-src \'self\' https://node.example">');
    const many = `<meta http-equiv="content-security-policy" content="img-src ${'$&'.repeat(3000)}">`;
    expect(relaxAppCspMeta(many, 'https://node.example').length).toBeLessThan(many.length + 500);
  });
});
