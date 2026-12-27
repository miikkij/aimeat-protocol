/**
 * @file test/unit/site-board-tag-in-script.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A board tag in a front page template (services/site/site.ts validateTemplate, security review
 *   portion 64, F-f81b17a8a5): refused inside a script, where the page's escaping is not the script's,
 *   and accepted in the page. A template stored before is served.
 * @usage cd aimeat && pnpm exec vitest run test/unit/site-board-tag-in-script.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SiteService } from '../../src/services/site/site.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-site-board';
let storage: Storage & { close(): void | Promise<void> };
let site: SiteService;
beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  setThisNodeId(NODE);
  site = new SiteService({ ...loadConfig({}).config, nodeId: NODE, siteEnabled: true } as AimeatConfig, storage);
});
afterAll(async () => { await storage.close(); setThisNodeId(null); });

const page = (body: string) => `<!DOCTYPE html><html lang="en"><body>${body}</body></html>`;
const stored = async () => (await site.getTemplate())!.template;

describe('a board tag in the front page template', () => {
  const good = page('<div id="news">{{board:news}}</div><script>show(document.getElementById("news").textContent)</script>');

  it('in the page is stored, and a script of the page may read it from there', async () => {
    const r = await site.uploadTemplate(good, 'carol');
    expect(r.tagsFound).toEqual(['board:news']);
    expect(await stored()).toBe(good);
  });

  it('inside a script is refused, closed or not, and in a script\'s attributes', async () => {
    const before = await stored();
    for (const body of ['<script>const n = `{{board:news}}`;</script>', '<script>const n = "{{board:news}}";', '<script data-n="{{board:news}}"></script>', '<SCRIPT type="module">`{{board:a{b}}`</SCRIPT>']) {
      await expect(site.uploadTemplate(page(body), 'carol'), body).rejects.toMatchObject({ code: 'TEMPLATE_INVALID', httpStatus: 422, message: expect.stringMatching(/\{\{board:\*\}\}.*inside <script>/) });
      await expect(site.importBundle({ template: page(body) }, 'carol'), body).rejects.toMatchObject({ code: 'TEMPLATE_INVALID' });
    }
    await expect(site.uploadTemplate(page('<script>`{{board:news}}`</script>'), 'carol', 'en')).rejects.toMatchObject({ code: 'TEMPLATE_INVALID' });
    expect(await stored()).toBe(before);
  });

  it('the other tags in a script are answered as before', async () => {
    await expect(site.uploadTemplate(page('<script>var a = "{{memory:about}}";</script>'), 'carol')).rejects.toMatchObject({ code: 'TEMPLATE_INVALID', message: expect.stringMatching(/\{\{memory:\*\}\}/) });
    await expect(site.uploadTemplate(page('<script>var a = "{{config:nodeId}}";</script>'), 'carol')).resolves.toMatchObject({ tagsFound: ['config:nodeId'] });
  });

  it('a stored template that has one is served and read', async () => {
    // Stored through the service's own write, as before the rule.
    await (site as unknown as { storeTemplate(t: string, lang?: string): Promise<number> }).storeTemplate(page('<p>Kept</p><script>const n = `{{board:news}}`;</script>'));
    site.invalidateCache();
    expect(await stored()).toContain('{{board:news}}');
    expect(await site.getPortalHtml(undefined, undefined, undefined)).toContain('<p>Kept</p>');
  });
});
