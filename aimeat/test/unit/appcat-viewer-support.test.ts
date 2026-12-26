/**
 * @file test/unit/appcat-viewer-support.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The document the App Catalog's preview frame gets (public/views/appcat/viewer.js
 *   withSupport): every script of the previewed code carries the page's nonce, the frame shim stands
 *   after <head>, and the time it takes grows with the length of the code. The code can come from another
 *   account: a copied app's first checkpoint is that app's file.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 81).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('/views/appcat/store.js', () => ({ notice: () => {} }));
vi.mock('/views/appcat/i18n.js', () => ({ x: (k: string) => k }));
vi.mock('/views/appcat/dialogs/host.js', () => ({ anyDialogOpen: () => false }));
vi.mock('/components/Overlay.js', () => ({ Overlay: () => null }));
// @ts-expect-error a browser module the node serves as it is, with no declaration file
const { withSupport } = await import('../../public/views/appcat/viewer.js') as { withSupport: (code: string, shim: string | null, nonce: string) => string };

const TAG = '<script data-aimeat-frame-support nonce="n1">SHIM</script>';

describe('the preview document', () => {
  it.each([
    ['a plain script', '<head></head><script>a()</script>', `<head>${TAG}</head><script nonce="n1">a()</script>`],
    ['two scripts, one with a nonce of its own', '<head a="b"><script nonce="x">a()</script><SCRIPT src="/b.js"></SCRIPT>', `<head a="b">${TAG}<script nonce="x">a()</script><SCRIPT nonce="n1" src="/b.js"></SCRIPT>`],
    ['a word that only starts like a script tag', '<html lang="en"><scripted></scripted>', `<html lang="en">${TAG}<scripted></scripted>`],
    ['a doctype and no head', ' <!doctype html><p>nonce= </p><script defer>1</script>', ` <!doctype html>${TAG}<p>nonce= </p><script nonce="n1" defer>1</script>`],
    ['no document at all', '<p>x</p>', `${TAG}<p>x</p>`],
    ['a tag that never closes', '<p>x</p><script src="/a.js"', `${TAG}<p>x</p><script nonce="n1" src="/a.js"`],
    ['<head inside an open tag', '<head <head x>1', `<head <head x>${TAG}1`],
  ])('%s', (_name, code, wanted) => {
    expect(withSupport(code, 'SHIM', 'n1')).toBe(wanted);
  });

  it('with no nonce and no shim the code is unchanged', () => {
    expect(withSupport('<head></head><script>a()</script>', null, '')).toBe('<head></head><script>a()</script>');
  });

  it.each([['script'], ['head'], ['html']])('many open <%s tags take no longer than the length asks', (name) => {
    const code = `<${name} `.repeat(40000);
    const before = process.cpuUsage();
    withSupport(code, 'SHIM', 'n1');
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1000).toBeLessThan(1500);
  });
});
