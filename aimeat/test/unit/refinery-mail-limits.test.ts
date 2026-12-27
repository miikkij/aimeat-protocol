/**
 * @file test/unit/refinery-mail-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The readers a mail's own text goes through before a model sees it
 *   (services/refinery-record/message.ts stripHtml and redact), and the two other places that turned HTML
 *   into text with the same pattern (connections/internal/replies.ts, welcome/mat-parse.ts): each reads a text
 *   of openers that nothing closes in one pass, and each answers an ordinary text as it did before.
 *   The old patterns are kept here as the reference the answers are compared with.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refinery-mail-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42, LB: F-b495286978).
 */
import { describe, it, expect } from 'vitest';
import { parseMessage, redact, stripHtml } from '../../src/services/refinery-record/message.js';
import { htmlToText } from '../../src/services/connections/internal/replies.js';
import { parseWelcomeMat, takeProfileBlock } from '../../src/services/welcome/mat-parse.js';

/** Generous: the old code takes many seconds on these texts, the new one some milliseconds. */
const BOUND_MS = 1500;
function timed<T>(work: () => T): { out: T; ms: number } {
  // Processor time of this thread: other runs on the machine do not add to it.
  const before = process.threadCpuUsage();
  const out = work();
  const used = process.threadCpuUsage(before);
  return { out, ms: (used.user + used.system) / 1000 };
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
const oldStripHtml = (html: string): string => html
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/h\d>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(nbsp|amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name])
  .replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const oldRedact = (s: string): { text: string; n: number } => {
  let n = 0;
  return { text: s.replace(/[A-Z0-9._%+-]+@([A-Z0-9.-]+\.[A-Z]{2,})/gi, (_m, dom: string) => { n++; return `[email]@${dom}`; }), n };
};

const b64url = (s: string): string => Buffer.from(s).toString('base64url');
const gmail = (html: string, subject = 'Hei', from = 'Shop <a@shop.example>') => ({
  id: 'm1', payload: { mimeType: 'text/html', headers: [{ name: 'Subject', value: subject }, { name: 'From', value: from }], body: { data: b64url(html) } },
});

describe('a mail whose HTML closes nothing', () => {
  it('stripHtml reads 180 kB of unclosed tags in one pass', () => {
    const { ms } = timed(() => stripHtml('<a '.repeat(60_000)));
    expect(ms).toBeLessThan(BOUND_MS);
  });

  it('stripHtml reads 420 kB of unclosed style openers in one pass', () => {
    const { ms } = timed(() => stripHtml('<style>'.repeat(60_000)));
    expect(ms).toBeLessThan(BOUND_MS);
  });

  // The old code would work on this one for about an hour, so it is left out of a run on the old code.
  it('parseMessage reads a 4 MB mail of openers, and still gives its text', () => {
    const { out, ms } = timed(() => parseMessage('google-mail', gmail('<p>Lasku 42</p>' + '<b '.repeat(1_300_000))));
    expect(ms).toBeLessThan(BOUND_MS * 2);
    expect(out.text.startsWith('Lasku 42')).toBe(true);
    expect(out.text.length).toBeLessThanOrEqual(20_000);
  });

  it('a reply and a pasted page with the same openers take one pass as well', () => {
    expect(timed(() => htmlToText('<a '.repeat(60_000))).ms).toBeLessThan(BOUND_MS);
    const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
    for (const opener of ['<!-- ', '<script ', '<style ']) {
      const { out, ms } = timed(() => parseWelcomeMat(page(`Hei ${opener.repeat(40_000)}`)));
      expect(ms, opener).toBeLessThan(BOUND_MS);
      expect(out.ok, opener).toBe(true);
    }
  });
});

describe('a mail header or text that is one long word', () => {
  it('redact reads 80 kB of address characters with no address in one pass', () => {
    const long = 'a'.repeat(80_000);
    const { out, ms } = timed(() => redact(long));
    expect(ms).toBeLessThan(BOUND_MS);
    expect(out).toEqual({ text: long, n: 0 });
    expect(timed(() => redact('a.'.repeat(100_000) + '@' + 'b.'.repeat(100_000))).ms).toBeLessThan(BOUND_MS);
  });

  it('a subject and a sender longer than any real one are cut when the message is read', () => {
    const m = parseMessage('google-mail', gmail('<p>x</p>', 'S'.repeat(50_000), 'F'.repeat(50_000)));
    expect(m.subject.length).toBe(2000);
    expect(m.from.length).toBe(2000);
    const g = parseMessage('microsoft-mail', { id: 'o', subject: 'S'.repeat(50_000), from: { emailAddress: { name: 'N'.repeat(50_000), address: 'a@shop.example' } }, body: {} });
    expect(g.subject.length).toBe(2000);
    // The address is what a rule matches on, so the name is what gives way.
    expect(g.from.endsWith('<a@shop.example>')).toBe(true);
    expect(g.from.length).toBeLessThanOrEqual(2000);
  });
});

describe('an ordinary text is answered as before', () => {
  const HTML = [
    '<p>a</p><p>b</p>', '<style>x{}</style><p>Total&nbsp;12 &amp; VAT</p>', '<SCRIPT src="x">a<b</SCRIPT>after', '<script>open and never closed <b>x</b>',
    '<div class="a">Rivi 1<br/>Rivi 2<BR >Rivi 3</div>\n\n\n\n<h1>O</h1><table><tr><td>1</td><td>2</td></tr></table>',
    'a < b and c > d', '1 <> 2 <x>', 'hintasi on < 5 €', '<a href="x">link</a> &lt;b&gt; &amp;lt; &quot;q&quot; &#39;e&#39; &copy;', '<<b>x>', '', '   ', 'pelkkä teksti\t\tja   välit',
    '<style>a</style><style>b</style>c<script>d</script>', '<p>Ä ö İ ẞ <b>Å</b></p><style>İ{}</style>z',
  ];
  it('stripHtml', () => { for (const h of HTML) expect(stripHtml(h), h).toBe(oldStripHtml(h)); });

  const TEXTS = [
    'Write to anna.virtanen@esimerkki.fi or billing@shop.example.', 'a@b', 'a@b.c', 'a@b.co', 'a@b.co@c.org x@y.fi', 'a@b@c.org', '@x.fi', '%+-@x.example.fi,',
    'ÄÖanna@x.fi', 'a@x.1.fi.2', 'a@x.fi.', 'a@-.fi', 'one@x.fi two@y.fi three@', '', 'no address', 'A.B+C@EXAMPLE.COM', 'a@x..fi', 'a@x.f1', 'a@x.fi1', 'a@x.abc1.de',
    'mail a@x.fi;b@y.fi>c@z.fi', '@@@', 'a@@b.fi',
  ];
  it('redact', () => { for (const t of TEXTS) expect(redact(t), t).toEqual(oldRedact(t)); });

  it('htmlToText still takes out an empty tag and keeps a lone sign', () => {
    expect(htmlToText('a<>b <i>c</i> 1 < 2')).toBe('ab c 1 < 2');
    expect(htmlToText('<p>x</p> <p>y</p>')).toBe('x\n\ny');
  });

  it('the private profile block is still read and taken out, also after a script nobody closed', () => {
    const block = '<script type="application/json" id="aimeat-profile">{"work":"x"}</script >';
    for (const page of [`<p>a</p>${block}<p>b</p>`, `<script src="a.js"></script>a${block}`, `<script <script>a ${block} b`, `${block}<p>c</p>${block.replace('id="', "ID = '").replace('profile"', "profile'")}`]) {
      const { html, profile } = takeProfileBlock(page);
      expect(profile, page).toEqual({ work: 'x' });
      expect(html, page).not.toContain('"work"');
    }
    expect(takeProfileBlock('<script id="other">{"a":1}</script>')).toEqual({ html: '<script id="other">{"a":1}</script>', profile: null });
  });

  it('a pasted page with nothing on it is still refused, and one with words is still taken', () => {
    const page = (body: string) => `<!doctype html><html><head><style>a{}</style ></head><body>${body}</body></html>`;
    expect(parseWelcomeMat(page('<!-- vain kommentti --><script>x()</script foo="1">&nbsp;')).ok).toBe(false);
    expect(parseWelcomeMat(page('<h1>Hei</h1>')).ok).toBe(true);
    expect(parseWelcomeMat(page('<img src="x">')).ok).toBe(true);
  });
});
