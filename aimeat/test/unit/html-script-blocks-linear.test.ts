/**
 * @file test/unit/html-script-blocks-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers of `<script>` blocks in a page somebody uploaded, held to linear time
 *   (utils/html-blocks.ts scriptElements; secaudit2026nov23 round 1, services/app/tour.ts:TOUR_BLO).
 *   Each of them used a lazy `<script…>([\s\S]*?)<\/script>` expression, which restarts at every
 *   opening tag and scans to the end of the page when no closing tag follows: a 352 kB page of
 *   unclosed tags took about 4 seconds per reader at publish, and 8 seconds in the Design Book's
 *   serve path, with every other request waiting on the event loop.
 *
 *   - Every reader answers a hostile page in under 500 ms.
 *   - Every reader still finds its block in an ordinary page: the declared tour, config, workspaces,
 *     crews, layout and build notes; the inline scripts the CSP hash step compares; the blocks the
 *     obfuscator rewrites; and the site template's refusal of a memory tag inside a script, including
 *     a script that is never closed (the browser runs it to the end of the page).
 * @usage cd aimeat && pnpm exec vitest run test/unit/html-script-blocks-linear.test.ts
 * @version-history
 *   2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not the wall
 *     clock: under the parallel unit run the wall clock counted waiting for a core.
 *   2026-12-11 — A script full of `{{memory:` with no closing brace (CodeQL js/polynomial-redos,
 *     alerts 1873 and 1874), and the site template's memory tag read as before.
 *   2026-12-11 — The obfuscator's ceiling is 1500 ms: its own capped obfuscations crossed 500 ms on a
 *     loaded machine (CEILING_MS).
 *   2026-12-11 — Initial (secaudit2026nov23 round 1, node load).
 */
import { describe, it, expect } from 'vitest';
import { parseAppTour } from '../../src/services/app/tour.js';
import { parseAppConfigSchema } from '../../src/services/app/config.js';
import { parseAppWorkspaces } from '../../src/services/app/workspaces.js';
import { parseBundledCrews, decideBundledCrews } from '../../src/services/app/bundled-crews.js';
import { layoutDeclared } from '../../src/services/app/internal/book-parts.js';
import { buildNotesDeclared } from '../../src/services/design-book-record/build-notes.js';
import { addedScriptHashes } from '../../src/utils/csp-nonce.js';
import { obfuscateInlineScripts, MAX_OBFUSCATED_BLOCKS } from '../../src/utils/app-obfuscate.js';
import { SiteService } from '../../src/services/site/site.js';
import { loadConfig } from '../../src/config.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const HOSTILE: Record<string, string> = {
  'open tags with no >': '<script x'.repeat(40_000),
  'open tags with no closing tag': '<script>x'.repeat(40_000),
  'typed blocks with no closing tag': '<script type="application/json" id="x">x'.repeat(15_000),
  'closing tags with no >': '<script>x</script x'.repeat(20_000),
  // CodeQL js/polynomial-redos, alerts 1873 and 1874: /\{\{memory:[^}]+\}\}/ restarted at every
  // `{{memory:` and scanned to the end of the script when no `}` followed.
  'memory tags with no closing brace': `<script>${'{{memory:'.repeat(20_000)}</script>`,
};

const site = new SiteService({ ...loadConfig().config, siteMaxTemplateSizeKb: 4096 } as never, {} as never);
const validateTemplate = (t: string) => (site as unknown as { validateTemplate(t: string): void }).validateTemplate(t);

const READERS: Array<[string, (html: string) => unknown]> = [
  ['parseAppTour', parseAppTour],
  ['parseAppConfigSchema', parseAppConfigSchema],
  ['parseAppWorkspaces', parseAppWorkspaces],
  ['parseBundledCrews', parseBundledCrews],
  ['decideBundledCrews', (html) => decideBundledCrews({ html, crews: null } as never)],
  ['layoutDeclared', layoutDeclared],
  ['buildNotesDeclared', buildNotesDeclared],
  ['addedScriptHashes', (html) => addedScriptHashes(html, `${html}<script>added()</script>`)],
  ['obfuscateInlineScripts', obfuscateInlineScripts],
  ['site validateTemplate', (html) => { try { validateTemplate(`<!DOCTYPE html>${html}`); } catch { /* a refusal is an answer */ } }],
];

/**
 * The obfuscator also runs its MAX_OBFUSCATED_BLOCKS obfuscations on the page of closed tags, about
 * 200 ms on an idle machine, and it crossed 500 ms beside a parallel check run. Its own ceiling still
 * sits far under the 4 to 8 s the quadratic reading took.
 */
const CEILING_MS: Record<string, number> = { obfuscateInlineScripts: 1500 };

describe('script block readers run in linear time on a hostile page (secaudit2026nov23 round 1)', () => {
  for (const [name, read] of READERS) {
    const ceiling = CEILING_MS[name] ?? 500;
    it(`${name} answers every hostile page in under ${ceiling} ms`, () => {
      for (const [shape, html] of Object.entries(HOSTILE)) {
        const start = threadCpuMs();
        try { read(html); } catch { /* the time is what this measures */ }
        const ms = threadCpuMs() - start;
        expect(ms, `${name} on ${shape}`).toBeLessThan(ceiling);
      }
    });
  }
});

describe('script block readers still read an ordinary page', () => {
  const json = (id: string, body: unknown) => `<script type="application/json" id="${id}">${JSON.stringify(body)}</script>`;
  const page = (...blocks: string[]) => `<!DOCTYPE html><html><head><script>var a = 1;</script></head><body>${blocks.join('')}<script src="/x.js"></script></body></html>`;

  it('finds the declared config, workspaces and tour blocks after other scripts', () => {
    const config = parseAppConfigSchema(page(json('aimeat-config', { type: 'object', properties: { title: { type: 'string' } } })));
    expect(config && 'schema' in config).toBe(true);
    expect(parseAppConfigSchema(page('<p>none</p>'))).toBeNull();
    expect(parseAppWorkspaces(page('<p>none</p>'))).toBeNull();
    expect(parseAppWorkspaces(page(json('aimeat-workspace', { workspaces: 'not a list' })))).toEqual({ error: expect.stringContaining('"workspaces"') });
    expect(parseAppTour(page('<p>no tour</p>'))).toBeNull();
    expect(parseAppTour(page(json('aimeat-tour', { steps: 'not a list' })))).not.toBeNull();
  });

  it('reads the crews, layout and build notes blocks, with or without a type', () => {
    expect(parseBundledCrews(page('<p>none</p>'))).toBeNull();
    expect(parseBundledCrews(page(`<script id="aimeat-crews" type="application/json">${JSON.stringify([{ name: 'helper' }])}</script >`))).toEqual([{ name: 'helper' }]);
    expect(layoutDeclared(page('<p>none</p>'))).toBeNull();
    expect(layoutDeclared(page(json('aimeat-layout', { rows: [] })))).toEqual({ layout: { rows: [] } });
    expect(buildNotesDeclared(page('<p>none</p>'))).toBeNull();
    expect(buildNotesDeclared(page(json('aimeat-build-notes', { decisions: ['one'] })))).not.toBeNull();
  });

  it('a block whose closing tag never comes is not read, as a browser does not end it either', () => {
    expect(parseAppConfigSchema('<script type="application/json" id="aimeat-config">{"properties":{"a":{"type":"string"}}}')).toBeNull();
    expect(parseBundledCrews('<script id="aimeat-crews">[{"name":"a"}]')).toBeNull();
  });

  it('the CSP hash step names only the inline script the serve step added', () => {
    const before = page();
    const after = before.replace('</body>', '<script>added()</script></body>');
    expect(addedScriptHashes(before, after)).toHaveLength(1);
    expect(addedScriptHashes(before, before)).toHaveLength(0);
    // A closing tag with a space or attributes still ends the script, and `</scripts>` does not.
    expect(addedScriptHashes(before, `${before}<script>one()</script ><script>two()</SCRIPT foo>`)).toHaveLength(2);
  });

  it('the obfuscator rewrites plain inline scripts and leaves src, module and data blocks alone', () => {
    const html = `<script src="/x.js"></script><script type="module">import a from "b";</script>${json('aimeat-config', {})}<script>function hello(){return 42}</script><p>end</p>`;
    const out = obfuscateInlineScripts(html);
    expect(out.startsWith('<script src="/x.js"></script><script type="module">import a from "b";</script><script type="application/json" id="aimeat-config">{}</script><script>')).toBe(true);
    expect(out).not.toContain('function hello(){return 42}');
    expect(out.endsWith('</script><p>end</p>')).toBe(true);
  });

  it('the obfuscator rewrites at most MAX_OBFUSCATED_BLOCKS blocks and serves the rest as written', () => {
    const blocks = Array.from({ length: MAX_OBFUSCATED_BLOCKS + 5 }, (_, i) => `<script>function f${i}(){return ${i}}</script>`);
    const out = obfuscateInlineScripts(blocks.join('\n'));
    expect(out).not.toContain(`function f0(){return 0}`);
    expect(out).not.toContain(blocks[MAX_OBFUSCATED_BLOCKS - 1]);
    for (let i = MAX_OBFUSCATED_BLOCKS; i < MAX_OBFUSCATED_BLOCKS + 5; i++) expect(out).toContain(blocks[i]);
  }, 30_000);

  it('the site template refuses a memory tag inside a script, closed or not, and accepts one outside', () => {
    const shell = (body: string) => `<!DOCTYPE html><html><body>${body}</body></html>`;
    expect(() => validateTemplate(shell('<p>{{memory:about}}</p><script>var a = 1;</script>'))).not.toThrow();
    expect(() => validateTemplate(shell('<script>var a = "{{memory:about}}";</script>'))).toThrow(/inside <script>/);
    expect(() => validateTemplate(shell('<script>var a = "{{memory:about}}";'))).toThrow(/inside <script>/);
    // The tag is `{{memory:`, one or more characters that are not `}`, then `}}`, as before.
    expect(() => validateTemplate(shell('<script>"{{memory:a{b}}"</script>'))).toThrow(/inside <script>/);
    expect(() => validateTemplate(shell('<script>"{{memory:{{memory:x}}"</script>'))).toThrow(/inside <script>/);
    expect(() => validateTemplate(shell('<script x="{{memory:about}}"></script>'))).toThrow(/inside <script>/);
    expect(() => validateTemplate(shell('<script>"{{memory:}}"</script>'))).not.toThrow();
    expect(() => validateTemplate(shell('<script>"{{memory:a}x}}"</script>'))).not.toThrow();
    expect(() => validateTemplate(shell('<script>"{{memory:abc"</script>'))).not.toThrow();
  });
});
