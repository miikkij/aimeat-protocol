/**
 * @file test/unit/atelier-form-picture.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Atelier form's picture field on the stub browser: the preview of a chosen file is a
 *   picture and nothing else. `accept="image/*"` is a hint the browser may ignore, and the address of an
 *   HTML file, opened in a tab of its own, would run on the app's origin (code scanning 1952).
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-form-picture.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

type AnyEl = any;

let restore: any;
let form: (spec: any) => any;
let doc: AnyEl;

beforeAll(async () => {
  // The browser goes in FIRST: the kit's import chain reads document, location and window.
  restore = installGlobals({ motion: 'auto' });
  doc = restore.document;
  ({ form } = await import(new URL('../../src/static/sdk-libs/atelier/form.js', import.meta.url).href));
});
afterAll(() => { if (restore) restore(); });
afterEach(() => { vi.restoreAllMocks(); });

/** Choose `file` in a picture field; answers the blob the preview was made of and what was uploaded. */
async function choose(file: File) {
  const previews: Blob[] = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { previews.push(b as Blob); return `blob:app/${previews.length}`; });
  const upload = vi.fn(async () => 'stored/1');
  const target = doc.createElement('div');
  doc.body.appendChild(target);
  form({ target, submit: false, fields: [{ name: 'photo', label: 'Photo', type: 'picture', upload }] });
  const input = target.querySelector('[data-ak-part="input"]');
  input.files = [file];
  input.dispatchEvent({ type: 'change', bubbles: true });
  await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  const view = target.querySelector('img');
  return { previews, upload, view, src: view.src as string };
}

describe('the preview of a chosen file', () => {
  it('an HTML file gets no address a browser would open as a page', async () => {
    const { previews } = await choose(new File(['<script>1</script>'], 'x.html', { type: 'text/html' }));
    expect(previews.map(b => b.type)).toEqual(['application/octet-stream']);
  });

  it('an SVG, which may hold a script, is shown from an address that has no origin', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>';
    const { previews, view } = await choose(new File([svg], 'x.svg', { type: 'image/svg+xml' }));
    await vi.waitFor(() => expect(view.src).toBe(`data:image/svg+xml,${encodeURIComponent(svg)}`));
    expect(previews).toEqual([]);
  });

  it('a picture is shown as the picture it is, and the file itself is what goes up', async () => {
    const file = new File(['png-bytes'], 'x.png', { type: 'image/png' });
    const { previews, upload, src } = await choose(file);
    expect(previews.map(b => b.type)).toEqual(['image/png']);
    expect(await previews[0].text()).toBe('png-bytes');
    expect(src).toBe('blob:app/1');
    expect(upload).toHaveBeenCalledWith(file);
  });
});
