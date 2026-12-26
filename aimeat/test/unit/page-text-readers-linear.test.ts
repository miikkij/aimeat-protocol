/**
 * @file test/unit/page-text-readers-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers of the node's own pages that go through a text another person wrote: the
 *   images of a document (js/services/organisms.images.js, views/profile/organisms/document.js,
 *   views/public-workspace-viewer.js), the read-aloud (js/services/speech-reader.js), a message's body
 *   and quote (views/profile/inbox-tab/helpers.js) and the addresses in a text (components/LinkPreview.js,
 *   components/ImageDeliverable.js). Each costs time in proportion to the text's size, and answers what
 *   the patterns it replaced answered. js/services/markdown-links.js finds what src/utils/markdown-link.ts
 *   finds, on the same texts.
 * @structure the time · the answers · the two readers agree · an address that cannot be decoded
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-text-readers-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */
import { describe, expect, it, vi } from 'vitest';
import { cpuMs } from '../helpers/thread-cpu.js';

vi.mock('/js/api.js', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPatch: vi.fn() }));
vi.mock('/js/services/auth.js', () => ({ authHeaders: () => ({}) }));
vi.mock('/js/i18n.js', () => ({ t: (key: string) => key }));

type Fn<R> = (...args: unknown[]) => R;
// The browser modules under public/ have no declaration file.
// @ts-expect-error a browser module
const images = await import('../../public/js/services/organisms.images.js') as unknown as {
  extractStorageImages: Fn<Array<{ key: string; alt: string }>>; applyImageVisibilityUrls: Fn<string>;
};
// @ts-expect-error a browser module
const speech = await import('../../public/js/services/speech-reader.js') as unknown as { textToParagraphs: Fn<string[]> };
// @ts-expect-error a browser module
const inbox = await import('../../public/views/profile/inbox-tab/helpers.js') as unknown as { prepareBody: Fn<string>; quoteSnippet: Fn<string> };
// @ts-expect-error a browser module
const preview = await import('../../public/components/LinkPreview.js') as unknown as { extractUrls: Fn<string[]> };
// @ts-expect-error a browser module
const deliverable = await import('../../public/components/ImageDeliverable.js') as unknown as { findImageUrls: Fn<string[]> };

// ── The patterns as they were, the reference for the answers ─────────────────
// One thing differs on purpose: a query or a fragment is no part of the key ("a query in an image address" below).
const OLD_STORAGE = /!\[([^\]]*)\]\(\/v1\/(?:storage|pub\/[^/)]+)\/([^\s)?#][^\s)]*)\)/g;
const bare = (raw: string): string => decodeURIComponent(raw.split(/[?#]/)[0]);
function extractBefore(markdown: string): Array<{ key: string; alt: string }> {
  const out: Array<{ key: string; alt: string }> = [];
  for (const m of markdown.matchAll(OLD_STORAGE)) {
    const key = bare(m[2]);
    if (!out.some(o => o.key === key)) out.push({ key, alt: m[1] || key.split('.').pop()! });
  }
  return out;
}
const applyBefore = (markdown: string, vis: Record<string, string>, ghii: string): string => markdown.replace(OLD_STORAGE, (_all, alt: string, raw: string) => {
  const key = bare(raw);
  return `![${alt}](${vis[key] === 'public' && ghii ? `/v1/pub/${encodeURIComponent(ghii)}/${encodeURIComponent(key)}` : `/v1/storage/${encodeURIComponent(key)}`})`;
});
function paragraphsBefore(markdown: string): string[] {
  let s = markdown;
  s = s.replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/<[^>]+>/g, ' ').replace(/\bhttps?:\/\/\S+/gi, ' ');
  s = s.replace(/^[ \t]{0,3}\|.*\|[ \t]*$/gm, ' ').replace(/^[ \t]{0,3}[-*_]{3,}[ \t]*$/gm, ' ').replace(/^[ \t]{0,3}#{1,6}[ \t]*(.+)$/gm, '\n$1\n');
  s = s.replace(/^[ \t]{0,3}>[ \t]?/gm, '').replace(/^[ \t]{0,3}[-*+][ \t]+/gm, '\n').replace(/^[ \t]{0,3}\d+[.)][ \t]+/gm, '\n').replace(/[*_`~]/g, '');
  return s.split(/\n[ \t]*\n+/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
}
function bodyBefore(body: string, urlMap: Record<string, string>, expired: Set<string>): string {
  return body.replace(/!\[([^\]]*)\]\(cid:([a-zA-Z0-9_-]+)\)/g, (_m, alt: string, id: string) => {
    if (expired.has(id)) return `*[${alt ? alt + ' — ' : ''}inbox.attachmentExpired]*`;
    return urlMap[id] ? `![${alt}](${urlMap[id]})` : `*[${alt || 'inbox.attachmentPending'}]*`;
  }).replace(/!\[([^\]]*)\]\((https?:[^)]+)\)/g, (_m, alt: string) => (alt ? `\`${alt}\`` : ''));
}
function snippetBefore(body: string): string {
  const s = body.replace(/!\[[^\]]*\]\([^)]*\)/g, '[inbox.quoteImage]').replace(/```[\s\S]*?```/g, ' ').replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim();
  return s.length > 140 ? `${s.slice(0, 139)}…` : s;
}
function urlsBefore(text: string): string[] {
  const urls: string[] = [];
  for (const m of text.matchAll(/(?:^|[\s(<[])(https?:\/\/[^\s<>()[\]]+)/gi)) {
    if (urls.length >= 3) break;
    const u = m[1].replace(/[.,;:!?'"]+$/, '');
    if (u && !urls.includes(u)) urls.push(u);
  }
  return urls;
}
const pictureUrlsBefore = (text: string): string[] => [...new Set([...text.matchAll(/(?:https?:\/\/[^\s)<>"'`\]]+|\/v1\/[^\s)<>"'`\]]+)/gi)]
  .filter(m => text.slice(Math.max(0, m.index - 2), m.index) !== '](')
  .map(m => m[0].replace(/[.,;:!?]+$/, '')).filter(u => /\.(jpe?g|png|webp|gif)$/i.test(u.split(/[?#]/)[0])))];

const VIS = { 'x.png': 'public', 'a/b c.png': 'public' };
const MAP = { one: 'https://node.example/v1/download/1' };
const GONE = new Set(['two']);
const READERS: Array<{ name: string; now: (s: string) => unknown; before: (s: string) => unknown }> = [
  { name: 'the images of a document', now: s => images.extractStorageImages(s), before: extractBefore },
  { name: 'the image addresses at a save', now: s => images.applyImageVisibilityUrls(s, VIS, 'alice@node'), before: s => applyBefore(s, VIS, 'alice@node') },
  { name: 'the words read aloud', now: s => speech.textToParagraphs(s), before: paragraphsBefore },
  { name: 'a message body', now: s => inbox.prepareBody(s, MAP, GONE), before: s => bodyBefore(s, MAP, GONE) },
  { name: 'a quoted message', now: s => inbox.quoteSnippet(s), before: snippetBefore },
  { name: 'the addresses in a message', now: s => preview.extractUrls(s), before: urlsBefore },
  { name: 'the picture addresses in a result', now: s => deliverable.findImageUrls(s), before: pictureUrlsBefore },
];

describe('the time it takes grows with the text, not with its square', () => {
  const N = 200_000;
  const fill = (part: string) => part.repeat(Math.ceil(N / part.length));
  const texts: Record<string, string> = {
    'image marks that never close': fill('!['),
    'link marks that never close': fill('['),
    'storage addresses that never close': fill('![](/v1/storage/a'),
    'public addresses that never close': fill('![](/v1/pub/o/a'),
    'attachment addresses that never close': fill('![](cid:a'),
    'web addresses that never close': fill('![](https://a'),
    'other addresses before one close': `${fill('![](/v1/x')})`,
    'tag marks that never close': fill('<a'),
    'a long run of points inside an address': `https://a${'.'.repeat(N)}x`,
    'a long run of points inside a file address': `/v1/pub/a${'.'.repeat(N)}x.png`,
  };
  for (const r of READERS) for (const [name, text] of Object.entries(texts)) {
    it(`${r.name}: ${name}`, () => { expect(cpuMs(() => r.now(text))).toBeLessThan(250); });
  }
});

describe('the answers are the ones the patterns gave', () => {
  const ordinary = [
    '![a](/v1/storage/x.png)', '![](/v1/storage/a%2Fb%20c.png)', '![a](/v1/pub/bob%40node/x.png) and ![b](/v1/storage/y.jpg), again ![a](/v1/storage/x.png)',
    '![![inner](/v1/storage/x.png)', '![a [b](/v1/storage/x.png)', '![a] (/v1/storage/x.png)', '[a](/v1/storage/x.png)', '![a](/v1/storage/)', '![a](/v1/storage/x y.png)',
    '![a](/v1/storage/x.png "title")', '![a\nb](/v1/storage/x.png)', '![a](/v1/storage/x.png', '!![a](/v1/storage/x(1).png)', '![a](https://example.com/v1/storage/x)',
    'Look: ![photo](cid:one) ![late](cid:two) ![](cid:three) ![shot](https://tracker.example/p.png) ![](http://t.example/x)',
    '# Title\n\nSome **bold** [text](https://example.org/a) and <b>html</b>, see https://example.org.\n\n- one\n- two\n\n| a | b |\n|---|---|\n\n```\ncode\n```\n> quoted',
    '1 < 2 and 3 > 2, <> <a <b>c', 'Read https://example.org/a, https://example.org/b. (https://example.org/c) https://example.org/d!', '"https://example.org/x?" <https://example.org/y>',
    'Image generated: https://example.org/p.png. And /v1/pub/bob/q.webp?v=2, ![m](/v1/pub/bob/r.png)', '', ' ', '![', '](', '<', '>', 'https://', '...',
  ];
  const PARTS = ['![', '![', '![x](/v1/storage/x.png)', '![y](/v1/pub/bob/k.png)', '[', ']', '](', '](/v1/storage/a', '](/v1/pub/', '](cid:one', '](https://x', ')', ')', 'bob/', 'x.png', 'a', 'b c', ' ', '\n', '\n\n', '!', '/', '<', '>', '<b>', 'https://a.b', '/v1/pub/c', '.png', '.', '..', ',', '?', '"', '\'', '# ', '- ', '```', '*'];
  let seed = 81;
  const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const random = Array.from({ length: 20_000 }, () => Array.from({ length: 1 + next(14) }, () => PARTS[next(PARTS.length)]).join(''));
  for (const r of READERS) {
    it(`${r.name}: ordinary texts`, () => { for (const text of ordinary) expect(r.now(text), JSON.stringify(text)).toEqual(r.before(text)); });
    it(`${r.name}: 20,000 texts made of the parts that decide`, () => {
      let found = 0;
      for (const text of random) {
        const now = JSON.stringify(r.now(text));
        const before = JSON.stringify(r.before(text));
        if (now !== before) expect(now, JSON.stringify(text)).toBe(before);
        if (before !== '[]' && before !== JSON.stringify(text)) found++;
      }
      expect(found, 'texts the reader had something to do with').toBeGreaterThan(100);
    });
  }
});

describe('an image address with a bad percent sign', () => {
  const broken = '![x](/v1/storage/%E0.png) ![y](/v1/storage/good.png)';
  it('is listed by the key as it stands, and the other image is listed too', () => {
    expect(images.extractStorageImages(broken)).toEqual([{ key: '%E0.png', alt: 'x' }, { key: 'good.png', alt: 'y' }]);
  });
  it('does not stop the save, and a second save changes nothing more', () => {
    const once = images.applyImageVisibilityUrls(broken, { 'good.png': 'public' }, 'alice@node');
    expect(once).toContain('![y](/v1/pub/alice%40node/good.png)');
    expect(images.applyImageVisibilityUrls(once, { 'good.png': 'public' }, 'alice@node')).toBe(once);
  });
  it('a file whose name holds a percent sign gets an address the node can read', () => {
    expect(images.applyImageVisibilityUrls('![p](/v1/storage/100%.png)', {}, 'alice@node')).toBe('![p](/v1/storage/100%25.png)');
  });
});

describe('a query in an image address', () => {
  it('is no part of the key, so the image keeps its file and its visibility at a save', () => {
    const text = '![a](/v1/storage/a.png?v=3) ![b](/v1/pub/alice%40node/dir%2Fb.png?v=4#top)';
    expect(images.extractStorageImages(text)).toEqual([{ key: 'a.png', alt: 'a' }, { key: 'dir/b.png', alt: 'b' }]);
    expect(images.applyImageVisibilityUrls(text, { 'dir/b.png': 'public' }, 'alice@node')).toBe('![a](/v1/storage/a.png) ![b](/v1/pub/alice%40node/dir%2Fb.png)');
  });
  it('the same file with and without a query is listed once', () => {
    expect(images.extractStorageImages('![a](/v1/storage/a.png?v=3) ![a](/v1/storage/a.png)')).toEqual([{ key: 'a.png', alt: 'a' }]);
  });
  it('a file whose name holds an encoded question mark or number sign keeps it', () => {
    const text = '![q](/v1/storage/what%3F%231.png)';
    expect(images.extractStorageImages(text)).toEqual([{ key: 'what?#1.png', alt: 'q' }]);
    expect(images.applyImageVisibilityUrls(text, {}, 'alice@node')).toBe(text);
  });
  it('an address with a query and no key names no file and stays as it is', () => {
    expect(images.extractStorageImages('![x](/v1/storage/?v=3)')).toEqual([]);
    expect(images.applyImageVisibilityUrls('![x](/v1/storage/?v=3)', {}, 'alice@node')).toBe('![x](/v1/storage/?v=3)');
  });
});
