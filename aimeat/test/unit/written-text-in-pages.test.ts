/**
 * @file test/unit/written-text-in-pages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Text a person wrote, in the pages and records the node makes from it (security review
 *   portion 77): a dollar sign is a dollar sign and never a replacement pattern (F-812141b198), and an
 *   app's legal page is rendered in a time that grows with its text (F-461886feef). Ordinary text gives
 *   the same page as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/written-text-in-pages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { PublicPage } from '../../src/data/public-pages.js';
import { contactInviteEmail, inviteEmailHtml, inviteEmailSubject } from '../../src/services/email/templates.js';
import { substitutePlaceholders } from '../../src/services/notifications/templates.js';
import { ownerAnalyticsNotice } from '../../src/services/visibility/privacy-notice.js';
import { renderMarkdownLite } from '../../src/utils/markdown-lite.js';
import { injectPageBody } from '../../src/utils/page-body.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const DOLLARS = "$& and $' and $` and $1 and $$";
const DOLLARS_HTML = '$&amp; and $&#39; and $` and $1 and $$';
const config = { baseUrl: 'https://node.example', nodeId: 'node-example-001' } as AimeatConfig;
const shell = `<html><head><title>AIMEAT</title></head><body>${'<!-- shell -->'.repeat(1000)}<div id="app"></div></body></html>`;
const page = (title: string): PublicPage => ({ path: '/v1/dataset/alice/prices', title, description: 'd', changefreq: 'weekly', priority: '0.5', crawlerBody: 'Prices of the week.' }) as PublicPage;

describe('a dollar sign a person wrote', () => {
  it('in the title of a public page (F-812141b198)', () => {
    const out = injectPageBody(shell, page(DOLLARS), config, { isShell: true });
    expect(out).toContain(`<h1>${DOLLARS_HTML}</h1>`);
    const long = injectPageBody(shell, page('$`'.repeat(200)), config, { isShell: true });
    expect(long.length).toBeLessThan(shell.length + 1000);
  });

  it('kept: the page of an ordinary title, byte for byte', () => {
    expect(injectPageBody(shell, page('Prices'), config, { isShell: true })).toBe(shell.replace('<div id="app"></div>',
      '<div id="app"></div>\n  <div id="crawler-body" class="md-body"><h1>Prices</h1><p>Prices of the week.</p></div>'));
  });

  it('in the names of an invitation and a notification', () => {
    expect(inviteEmailSubject(DOLLARS, 'en')).toContain(DOLLARS);
    const args = { inviterName: DOLLARS, orgName: DOLLARS, acceptUrl: 'https://node.example/i/1', workspaces: [] };
    const mail = inviteEmailHtml(args as never, 'en');
    expect(mail.html.split(DOLLARS_HTML)).toHaveLength(3);
    expect(mail.text.split(DOLLARS)).toHaveLength(3);
    const contact = contactInviteEmail(args as never, 'en');
    expect(contact.subject).toContain(DOLLARS);
    expect(contact.html).toContain(DOLLARS_HTML);
    expect(contact.text).toContain(DOLLARS);
    expect(substitutePlaceholders('{type} from {nodeId}', { type: DOLLARS, nodeId: 'n' })).toBe(`${DOLLARS} from n`);
  });

  it('in the name of the node on its privacy page', () => {
    expect(ownerAnalyticsNotice('en', DOLLARS, { clarity: true, ga4: false })).toContain(DOLLARS_HTML);
  });
});

/** Ordinary legal text with every construct the renderer knows, and what it gave before the change. */
const LEGAL = [
  '# Terms of use  ', '', 'Alice runs **Bakery**. See [the shop](https://shop.example/a?b=1&c=2) or [write](mailto:alice@shop.example).   ',
  'A second line with *weight* and `code [x](https://no.example)`.', '', '## Prices [1]', '- bread [list](https://shop.example/l)', '* rye \t', '1. first', '2) second', '> quoted [text', '> more', '---',
  '```', 'raw   ', '[x](https://no.example)', '```', '[a [b](https://shop.example/b) and [c] (no) and [](https://shop.example/)', '[bad](javascript:x) 2 * 3 * 4',
].join('\r\n');
const LEGAL_HTML = [
  '<h1>Terms of use</h1>',
  '<p>Alice runs <strong>Bakery</strong>. See <a href="https://shop.example/a?b=1&amp;c=2" rel="noopener">the shop</a> or <a href="mailto:alice@shop.example" rel="noopener">write</a>. A second line with <em>weight</em> and <code>code [x](https://no.example)</code>.</p>',
  '<h2>Prices [1]</h2>', '<ul>', '<li>bread <a href="https://shop.example/l" rel="noopener">list</a></li>', '<li>rye</li>', '</ul>', '<ol>', '<li>first</li>', '<li>second</li>', '</ol>',
  '<blockquote><p>quoted [text more</p></blockquote>', '<hr>', '<pre><code>raw\n[x](https://no.example)</code></pre>',
].join('\n');

describe('an app\'s legal page (F-461886feef)', () => {
  it('kept: ordinary text renders as before', () => {
    const out = renderMarkdownLite(LEGAL);
    expect(out.startsWith(`${LEGAL_HTML}\n<p>`)).toBe(true);
    expect(out).toContain('<a href="https://shop.example/b" rel="noopener">');
    expect(out).toContain('and [c] (no) and [](https://shop.example/)');
    expect(out).toContain('[bad](javascript:x) 2 <em> 3 </em> 4');
  });

  it('kept: a long label and a long address stay a link', () => {
    const label = 'word '.repeat(200).trim();
    const href = `https://shop.example/?q=${'a'.repeat(1800)}`;
    expect(renderMarkdownLite(`[${label}](${href})`)).toBe(`<p><a href="${href}" rel="noopener">${label}</a></p>`);
  });

  it('one long line takes a time that grows with its length', () => {
    const lines = {
      brackets: '['.repeat(100_000),
      links: '[x](https://'.repeat(16_000),
      spaces: `x${' '.repeat(100_000)}y`,
      heading: `# ${' '.repeat(100_000)}a\u2028b`,
      bullet: `- ${' '.repeat(100_000)}a\u2028b`,
      numbered: `1. ${' '.repeat(100_000)}a\u2028b`,
    };
    for (const [name, line] of Object.entries(lines)) expect(cpuMs(() => renderMarkdownLite(line)), name).toBeLessThan(700);
  });

  it('a short text cannot repeat one long code span', () => {
    const code = 'a'.repeat(50_000);
    const out = renderMarkdownLite(`\`${code}\` ${'\uE0000\uE000'.repeat(500)}`);
    expect(out.length).toBeLessThan(200_000);
    expect(out).toContain(`<code>${code}</code>`);
  });
});
