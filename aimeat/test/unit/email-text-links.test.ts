/**
 * @file test/unit/email-text-links.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A plain-text notification body (ctx.email) gets a button for a `[Label](https://…)`
 *   line and a link for a bare https line, and every other shape stays escaped text
 *   (services/email/internal/text-links.ts through textNotificationEmailHtml). The operator's group
 *   mail goes the other way: its HTML body gets a plain-text part without tags.
 * @version-history
 *   v1.1.0 — 2026-12-30 — The plain-text part of notificationEmailHtml; it repeated the tags before.
 *   v1.0.0 — 2026-11-01 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { notificationEmailHtml, textNotificationEmailHtml } from '../../src/services/email/templates.js';

const SIGN_IN = 'https://store.example.com/v1/auth/magic?token=abc&lang=fi';

describe('textNotificationEmailHtml links', () => {
  it('draws a [Label](https://…) line as a button with the host under it, and the text part as Label: URL', () => {
    const { html, text } = textNotificationEmailHtml('Valmis', `Paikkasi on valmis.\n[Kirjaudu sisään](${SIGN_IN})\nTervetuloa.`, 'fi');
    expect(html).toContain('<a href="https://store.example.com/v1/auth/magic?token=abc&amp;lang=fi" class="btn">Kirjaudu sisään</a>');
    expect(html).toContain('>store.example.com</span>');
    expect(html).toContain('<p>Paikkasi on valmis.</p>');
    expect(text).toContain(`Kirjaudu sisään: ${SIGN_IN}`);
    expect(text).not.toContain('](');
  });

  it('links a bare https address alone on a line', () => {
    const { html } = textNotificationEmailHtml('S', `Open:\n${SIGN_IN}`, 'en');
    expect(html).toContain(`<a href="https://store.example.com/v1/auth/magic?token=abc&amp;lang=fi" style="word-break: break-all;">`);
  });

  it('keeps every other shape as escaped text', () => {
    const cases = [
      '[Go](http://example.com/plain)',            // not https
      '[Go](javascript:alert(1))',                 // not a web address
      '[Go](https://example.com/a"onmouseover=x)', // a quote in the address
      '[Go](https://example.com/a b)',             // a space in the address
      'See [Go](https://example.com/) here',       // not alone on its line
      '<b>[Go](https://example.com/)</b>',         // markup around it
      'http://example.com/bare',                   // bare, not https
    ];
    for (const line of cases) {
      const { html } = textNotificationEmailHtml('S', line, 'en');
      expect(html, line).not.toContain('class="btn"');
      expect(html, line).not.toMatch(/<a href="(?!https:\/\/aimeat)/);
      expect(html, line).not.toContain('<b>');
    }
  });

  it('escapes the label', () => {
    const { html } = textNotificationEmailHtml('S', '[<img src=x onerror=1>](https://example.com/)', 'en');
    expect(html).toContain('&lt;img src=x onerror=1&gt;</a>');
    expect(html).not.toContain('<img');
  });
});

describe('notificationEmailHtml plain-text part', () => {
  const plain = (body: string) => notificationEmailHtml('Huolto', body).text.split('\n').slice(2, -2).join('\n');

  it('holds the words and the addresses of an HTML body, and none of its tags', () => {
    const body = 'Hei,<br><br>huolto on <b>tiistaina</b>.</p><p>Lue <a href="https://status.example/?a=1&amp;b=2">tilannesivu</a>.'
      + '</p><ul><li>Yksi</li><li>Kaksi</li></ul><p>Kysy: <a href="mailto:tuki@example.test">tuki@example.test</a>';
    const { html } = notificationEmailHtml('Huolto', body);
    expect(html).toContain(body);
    expect(plain(body)).toBe('Hei,\n\nhuolto on tiistaina.\n\nLue tilannesivu: https://status.example/?a=1&b=2.\n\n'
      + '- Yksi\n- Kaksi\n\nKysy: tuki@example.test');
  });

  it('shows an address once when it is its own label, and leaves out an address that is not for the web', () => {
    expect(plain('<a href=\'https://a.example/\'>https://a.example/</a>')).toBe('https://a.example/');
    expect(plain('<a class="btn" href="#top">Ylös</a>')).toBe('Ylös');
  });

  it('decodes an entity once', () => {
    expect(plain('A &amp;lt; B &amp; C')).toBe('A &lt; B & C');
  });

  it('returns a body without markup as it was written', () => {
    const body = 'Rivi 1\n\n\n  Rivi 2: 3 < 5 ja 7 > 6, R&D <3';
    expect(plain(body)).toBe(body);
  });

  it('keeps a `<` that opens no tag in a body that has tags', () => {
    expect(plain('<b>3 < 5</b> ja 7 > 6')).toBe('3 < 5 ja 7 > 6');
  });
});
