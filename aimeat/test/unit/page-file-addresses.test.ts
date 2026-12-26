/**
 * @file test/unit/page-file-addresses.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A page asks for a file with the reader's session when the address stands in a text another
 *   person or an agent wrote: the pictures and file links of a workspace document, the pictures of a
 *   shared page, a picture an agent delivered, a stored picture. Each asks only for a file route of this
 *   node, decided on the address as the browser resolves it. An address with dots that ends at another
 *   route, and one on another site, are never asked for with the session; every ordinary file still is.
 *   And a source of a knowledge package is a link only when its address is one a page may link to.
 *
 *   The pages run on a small stand-in for preact/hooks, through the real services.
 * @structure the stand-in · the address itself · the document · the shared page · a picture · a source
 * @usage cd aimeat && pnpm exec vitest run test/unit/page-file-addresses.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => {
  let cells: any[] = [];
  let at = 0;
  let due: Array<() => void> = [];
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const cell = (make: () => any) => { const i = at++; return (cells[i] ??= make()); };
  const memo = (make: () => unknown, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.v = make(); c.deps = deps; } return c.v; };
  return {
    reset: () => { cells = []; due = []; },
    /** One render, and then the effects whose dependencies changed. */
    render: (component: () => unknown) => { at = 0; due = []; const out = component(); for (const run of due) run(); return out; },
    api: {
      useState: (init: unknown) => {
        const c = cell(() => ({ v: typeof init === 'function' ? (init as any)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as any)(c.v) : v; }];
      },
      useRef: (v: unknown) => cell(() => ({ current: v })),
      useCallback: (fn: unknown, deps?: unknown[]) => memo(() => fn, deps),
      useMemo: memo,
      useEffect: (fn: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; due.push(fn); } },
    },
  };
});
vi.mock('preact/hooks', () => hooks.api);
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k, getLocale: () => 'en' }));
vi.mock('/js/services/auth.js', () => ({
  authHeaders: () => ({ Authorization: 'Bearer reader-token' }), getSession: () => null, getJwt: () => null, getOwner: () => 'alice', getGhii: () => 'alice@node',
  getNodeUrl: () => 'https://node.test', onAuthChange: () => () => {}, showLoginModal: () => true,
}));

type Component = (props: Record<string, unknown>) => unknown;
const page = async (path: string) => await import(path) as Record<string, unknown>;
const { DocumentView } = await page('../../public/views/profile/organisms/document.js') as { DocumentView: Component };
const shared = await page('../../public/views/public-workspace-viewer.js') as { SharedMarkdown?: Component };
const { ImageView } = await page('../../public/components/ImageDeliverable.js') as { ImageView: Component };
const AuthImage = (await page('../../public/js/components/auth-image.js')).default as Component;
const images = await page('../../public/js/services/organisms.images.js') as Record<string, (address: string) => Promise<string>>;
const Library = (await page('../../public/views/public-knowledge-viewer.js')).default as Component;
const sources = await page('../../public/views/profile/knowledge/package.js') as { sourceRows?: (refs: unknown[]) => unknown };

const HERE = 'https://node.test/v1/profile?tab=organisms';
/** What was asked for, as the browser resolves it, and whether the session went with it. */
let asked: Array<{ url: string; session: boolean }> = [];
let answer: (url: URL) => Response;
/** The tabs the page opened. As in a browser, a tab opened with `noopener` gives the page no handle. */
interface Tab { address: string; opener: unknown; openerAtAddress: unknown; closed: boolean; close: () => void; location: { href: string } }
let tabs: Tab[] = [];
let blocked = false;
function openTab(address: string, _name?: string, features = ''): Tab | null {
  if (blocked && !features.includes('noopener')) return null;
  const cut = features.includes('noopener');
  const tab: Tab = {
    address, opener: cut ? null : 'the page', openerAtAddress: cut ? null : undefined, closed: false, close() { tab.closed = true; },
    location: { get href() { return tab.address; }, set href(to: string) { tab.openerAtAddress = tab.opener; tab.address = to; } },
  };
  tabs.push(tab);
  return cut ? null : tab;
}
beforeEach(() => {
  hooks.reset();
  asked = [];
  tabs = [];
  blocked = false;
  answer = () => new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 });
  const location = new URL(HERE);
  const none = () => {};
  vi.stubGlobal('location', location);
  vi.stubGlobal('window', { location, addEventListener: none, removeEventListener: none, open: openTab });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: none });
  vi.stubGlobal('fetch', vi.fn(async (address: string, init?: { headers?: Record<string, string> }) => {
    const url = new URL(address, HERE);
    asked.push({ url: url.href, session: !!init?.headers?.Authorization });
    return answer(url);
  }));
  let made = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:https://node.test/${++made}`);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Render until nothing more happens, and answer the last output. */
async function settle(component: () => unknown): Promise<unknown> {
  let out: unknown;
  for (let i = 0; i < 10; i++) { out = hooks.render(component); await new Promise((r) => setTimeout(r, 0)); }
  return out;
}
interface Drawn { type: unknown; props: Record<string, any> }
/** Every element in what a page answered, the ones given as a property too. */
function drawn(x: unknown, out: Drawn[] = []): Drawn[] {
  if (Array.isArray(x)) { x.forEach(v => drawn(v, out)); return out; }
  if (!x || typeof x !== 'object' || !('props' in x) || !(x as Drawn).props) return out;
  out.push(x as Drawn);
  for (const v of Object.values((x as Drawn).props)) if (typeof v === 'object') drawn(v, out);
  return out;
}
const one = (x: unknown, has: (d: Drawn) => boolean): Drawn => {
  const found = drawn(x).find(has);
  if (!found) throw new Error('nothing drawn matches');
  return found;
};

const ELSEWHERE = [
  '/v1/pub/a/../../auth/app-grant-silent?app=alice/notes.html&scope=memory:read',
  '/v1/storage/%2e%2e/auth/sessions', '/v1/storage/..\\..\\v1\\auth\\sessions', '/v1/memory/files/./../../auth/sessions',
];
const OUTSIDE = ['https://other.example/v1/storage/a.png', 'https://other.example/v1/pub/bob/report.pdf', '//other.example/v1/pub/bob/report.pdf', 'https://node.test@other.example/v1/pub/bob/a.png', 'http://node.test/v1/pub/bob/a.png'];
const FILES = ['/v1/storage/a%2Fb.png', '/v1/memory/files/notes.pdf', '/v1/pub/bob%40node/report.pdf?v=3', '/v1/pub/claude%23bob%40node/a/b.png'];

describe('the address a file is asked for at', () => {
  for (const name of ['fetchStorageObjectUrl', 'fetchStorageTabUrl']) {
    for (const address of [...ELSEWHERE, ...OUTSIDE]) {
      it(`${name} asks for nothing at ${address}`, async () => {
        await expect(images[name](address)).rejects.toThrow();
        expect(asked).toEqual([]);
      });
    }
    it(`${name} asks for each kind of file of this node with the session, written with or without the node's address`, async () => {
      for (const file of FILES) { await images[name](file); await images[name](`https://node.test${file}`); }
      expect(asked).toEqual(FILES.flatMap(f => [{ url: `https://node.test${f}`, session: true }, { url: `https://node.test${f}`, session: true }]));
    });
  }
});

describe('a workspace document', () => {
  const view = (markdown: string) => () => DocumentView({ page: { id: 'd', markdown }, onEdit() {}, onPublish() {} });
  /** Press a link of the document; answers whether the page took the press from the browser. */
  async function press(href: string): Promise<boolean> {
    const doc = one(await settle(view('text')), d => typeof d.props.onClick === 'function' && 'framed' in d.props);
    let taken = false;
    doc.props.onClick({ target: { closest: () => ({ getAttribute: () => href }) }, preventDefault: () => { taken = true; } });
    await new Promise((r) => setTimeout(r, 0));
    return taken;
  }
  it('a pressed file is shown in the one tab the press opened, which has no way back to the page', async () => {
    await press('/v1/pub/bob/report.pdf');
    expect(tabs.map(tab => ({ address: tab.address, opener: tab.opener, openerAtAddress: tab.openerAtAddress, closed: tab.closed })))
      .toEqual([{ address: 'blob:https://node.test/1', opener: null, openerAtAddress: null, closed: false }]);
  });
  it('a file that cannot be read leaves no empty tab', async () => {
    answer = () => new Response('x', { status: 404 });
    await press('/v1/pub/bob/gone.pdf');
    expect(tabs.map(tab => tab.closed)).toEqual([true]);
  });
  it('where the browser gives the press no tab, the file is opened when it is here', async () => {
    blocked = true;
    await press('/v1/pub/bob/report.pdf');
    expect(tabs.map(tab => ({ address: tab.address, opener: tab.opener }))).toEqual([{ address: 'blob:https://node.test/1', opener: null }]);
  });
  const shownText = (out: unknown): string => one(out, d => typeof d.props.text === 'string').props.text;

  it('opens without a request to another route or another site', async () => {
    await settle(view([...ELSEWHERE, ...OUTSIDE].map(a => `![x](${a})`).join('\n')));
    expect(asked).toEqual([]);
  });

  it('shows its own pictures, each asked for once; a link to the same file and a longer address keep theirs', async () => {
    const out = await settle(view('![a](/v1/pub/bob/a.png) [open](/v1/pub/bob/a.png) ![b](/v1/pub/bob/a.png2) ![a](/v1/pub/bob/a.png) ![s](/v1/storage/s.png)'));
    expect(asked).toEqual(['/v1/pub/bob/a.png', '/v1/pub/bob/a.png2', '/v1/storage/s.png'].map(p => ({ url: `https://node.test${p}`, session: true })));
    expect(shownText(out)).toBe('![a](blob:https://node.test/1) [open](/v1/pub/bob/a.png) ![b](blob:https://node.test/2) ![a](blob:https://node.test/1) ![s](blob:https://node.test/3)');
  });

  it('a picture that does not load keeps its address and the others are shown', async () => {
    answer = url => new Response('x', { status: url.pathname.includes('gone') ? 404 : 200 });
    expect(shownText(await settle(view('![a](/v1/pub/bob/gone.png) ![b](/v1/pub/bob/b.png)')))).toBe('![a](/v1/pub/bob/gone.png) ![b](blob:https://node.test/1)');
  });

  for (const href of [...ELSEWHERE, ...OUTSIDE, 'https://example.org/', '/v1/legal?next=/v1/pub/x/y', '#part', '']) {
    it(`a press on ${href || 'an empty address'} is the browser's own`, async () => {
      expect(await press(href)).toBe(false);
      expect(asked).toEqual([]);
    });
  }
  for (const href of [...FILES, 'https://node.test/v1/pub/bob/report.pdf']) {
    it(`a press on ${href} opens the file with the session`, async () => {
      expect(await press(href)).toBe(true);
      expect(asked).toEqual([{ url: new URL(href, HERE).href, session: true }]);
    });
  }
});

describe('a shared page', () => {
  const readHeaders = () => ({ Authorization: 'Bearer reader-token', 'X-Share-Token': 'share' });
  const view = (markdown: string) => {
    const doc = { type: 'docs', id: 'p 1', markdown };
    return () => shared.SharedMarkdown!({ org: 'o', ws: 'w', doc, readHeaders, onWikiLink() {} });
  };

  it('opens without a request to another route, another site or a file only its owner can read', async () => {
    expect(typeof shared.SharedMarkdown).toBe('function');
    await settle(view([...ELSEWHERE, ...OUTSIDE, '/v1/storage/a.png', '/v1/memory/files/a.png'].map(a => `![x](${a})`).join('\n')));
    expect(asked).toEqual([]);
  });

  it('shows its own pictures, asked for with the page they are in', async () => {
    const out = await settle(view('![a](/v1/pub/bob/a.png) ![b](/v1/pub/bob/b.png?v=2)')) as Drawn;
    const share = `share=${encodeURIComponent('o/w/docs/p%201')}`;
    expect(asked.map(a => a.url)).toEqual([`https://node.test/v1/pub/bob/a.png?${share}`, `https://node.test/v1/pub/bob/b.png?v=2&${share}`]);
    expect(out.props.text).toBe('![a](blob:https://node.test/1) ![b](blob:https://node.test/2)');
  });
});

describe('one picture', () => {
  const view = (url: string) => () => ImageView({ desc: { url, alt: 'a' } });
  const src = (out: unknown) => one(out, d => d.type === 'img').props.src as string;

  for (const url of [...OUTSIDE, '/v1/pub/bob/a.png', 'https://example.org/a.png', 'data:image/png;base64,AAAA']) {
    it(`${url.slice(0, 60)} is drawn from its own address, with no session`, async () => {
      expect(src(await settle(view(url)))).toBe(url);
      expect(asked).toEqual([]);
    });
  }
  it('an address that ends at another route is not asked for with the session', async () => {
    for (const url of ELSEWHERE) { hooks.reset(); await settle(view(url)); }
    expect(asked).toEqual([]);
  });
  for (const url of ['/v1/storage/a.png', '/v1/memory/files/a.png', 'https://node.test/v1/memory/alice/picture.png', '/v1/deliverables/a.png']) {
    it(`${url}, which only its owner reads, is asked for with the session`, async () => {
      expect(src(await settle(view(url)))).toBe('blob:https://node.test/1');
      expect(asked).toEqual([{ url: new URL(url, HERE).href, session: true }]);
    });
  }
  it('a stored picture (auth-image) sends the session only to a file of this node', async () => {
    for (const url of [...ELSEWHERE, ...OUTSIDE]) { hooks.reset(); expect(await settle(() => AuthImage({ src: url, alt: '' }))).toBe(null); }
    expect(asked).toEqual([]);
    hooks.reset();
    expect(src(await settle(() => AuthImage({ src: 'https://node.test/v1/memory/files/foo.png', alt: 'foo' })))).toBe('blob:https://node.test/1');
    expect(asked).toEqual([{ url: 'https://node.test/v1/memory/files/foo.png', session: true }]);
  });
});

describe('a source of a knowledge package', () => {
  const NO_LINK = ['javascript:alert(1)', ' java\tscript:alert(1)', 'data:text/html,x', 'vbscript:x', 'doi:10.1000/182'];
  const LINK = ['https://example.org/a', 'http://example.org/b', 'mailto:carol@example.org', '/v1/pub/bob/report.pdf'];
  const refs = [...NO_LINK, ...LINK].map((url, i) => ({ url, title: `Source ${i}`, accessed: '2026-12-26', verified: true }));
  const hrefs = (x: unknown) => drawn(x).map(d => d.props.href as string | undefined).filter(Boolean);
  const words = (x: unknown): string => (Array.isArray(x) ? x.map(words).join('') : x && typeof x === 'object' ? words((x as Drawn).props?.children) : String(x ?? ''));

  it('on the public page is a link only to an address a page may link to, and every source keeps its name', async () => {
    const manifest = { name: 'Pack', entries: [{ key: 'packages/p/one', title: 'One', visibility: 'public', references: refs }], references: refs };
    vi.stubGlobal('location', new URL('https://node.test/v1/publicknowledgeviewer?id=p'));
    (globalThis as any).window.location = (globalThis as any).location;
    answer = () => new Response(JSON.stringify({ ok: true, data: { manifest } }), { status: 200 });
    const room = one(await settle(() => Library({})), d => d.props.packageId === 'p');
    hooks.reset();
    const out = await settle(() => (room.type as Component)(room.props));
    expect(hrefs(out)).toEqual([...LINK, ...LINK]);
    for (const r of refs) expect(words(out).split(r.title).length - 1, r.url).toBe(2);
  });

  it('on the owner\'s page too', () => {
    expect(typeof sources.sourceRows).toBe('function');
    const out = sources.sourceRows!(refs);
    expect(hrefs(out)).toEqual(LINK);
    for (const r of refs) expect(words(out), r.url).toContain(r.title);
  });
});
