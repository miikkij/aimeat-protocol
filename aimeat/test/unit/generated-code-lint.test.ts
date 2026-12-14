/**
 * @file test/unit/generated-code-lint.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two publish checks for the faults of generated code
 *   (src/services/app/generated-code-lint.ts): a key in the page refuses, and values written into
 *   HTML with nothing escaped warns when the page reads outside data. Each is shown firing on the
 *   shape it is for and silent on the pages that are right.
 * @version-history
 *   v1.0.2 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.1 — 2026-11-28 — The same findings as before on real-looking pages and small pages in the slow
 *     shapes, and a 4 MB page in each slow shape read in under 1.5 s (secaudit2026nov26).
 *   v1.0.0 — 2026-11-26 — Initial (wish-publish-lint-checks-for-the-faults-of-generated-code).
 */
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { htmlSinkFindings, secretFindings } from '../../src/services/app/generated-code-lint.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const page = (script: string, body = '') => `<!DOCTYPE html><html><head><meta name="aimeat-app" content="x.html"></head><body>${body}<script>${script}</script></body></html>`;

/**
 * Each fixture key is put together at run time from a prefix and a made-up body, so the source never
 * holds a whole key: GitHub's push protection refused this file when it did (2026-11-26).
 */
const k = (prefix: string, body: string) => prefix + body;

describe('a key in the page source', () => {
  const KEYS: Record<string, string> = {
    'an OpenAI project key': k('sk-proj-', '4fQ9xT2LmZ7bW1cV8nR3kJ6h'),
    'an Anthropic key': k('sk-ant-', 'api03-Zq8vB2nM4xK7pL1wR9tY6uE3'),
    'an AWS access key id': k('AKIA', 'Z3Q7XK2LM9PVB4TW'),
    'a GitHub token': k('ghp_', '7Hk2Lm9Pq4Rs8Tv1Wx3Yz6Ab5Cd0EfGhJkLm'),
    'a Slack bot token': k('xoxb-', '2847361-9F2kLmQpRs7Tv'),
    'a Stripe secret key': k('sk_' + 'live_', '51Hq2Lm9Pq4Rs8Tv1Wx3Yz6Ab'),
    'a Stripe restricted key': k('rk_' + 'test_', '51Hq2Lm9Pq4Rs8Tv1Wx3Yz6'),
  };

  for (const [what, key] of Object.entries(KEYS)) {
    it(`refuses ${what}`, () => {
      const out = secretFindings(page(`const KEY = "${key}";`));
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ pitfall: 'key-in-page-source', severity: 'critical', url: '/v1/appdev/pitfalls/key-in-page-source' });
      expect(out[0].message).toContain(key.slice(0, 8));
      expect(out[0].message).not.toContain(key);
    });
  }

  it('refuses a PEM private key in the markup, and names its line', () => {
    const out = secretFindings('<html>\n<body>\n<pre>-----BEGIN RSA PRIVATE KEY-----\nMIIE…</pre></body></html>');
    expect(out).toHaveLength(1);
    expect(out[0].message).toContain('line 3');
  });

  it('passes a placeholder, a publishable key and a page with none', () => {
    expect(secretFindings(page('const KEY = "sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxx";'))).toEqual([]);
    expect(secretFindings(page(`const KEY = "${k('sk_' + 'live_', 'XXXXXXXXXXXXXXXXXXXXXXXX')}";`))).toEqual([]);
    expect(secretFindings(page(`Stripe("${k('pk_' + 'live_', '51Hq2Lm9Pq4Rs8Tv1Wx3Yz6Ab')}");`))).toEqual([]);
    expect(secretFindings(page('const a = "task-list-for-the-weekend-sprint";'))).toEqual([]);
  });

  it('refuses the publish: the artifact lint puts it in blocking', async () => {
    const config = { baseUrl: 'https://aimeat.io', port: 40050, appAssetProbe: false } as unknown as AimeatConfig;
    const r = await lintAppArtifact(page(`const KEY = "${k('sk-proj-', '4fQ9xT2LmZ7bW1cV8nR3kJ6h')}";`), config);
    expect(r.blocking.map(f => f.pitfall)).toContain('key-in-page-source');
  });
});

describe('values written into HTML with nothing escaped', () => {
  it('warns on a template literal from stored data into innerHTML', () => {
    const out = htmlSinkFindings(page('AIMEAT.data.get("n").then(n => { list.innerHTML = `<li>${n.title}</li>`; });'));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ pitfall: 'html-built-from-values', severity: 'warn' });
    expect(out[0].message).toContain('innerHTML');
  });

  it('warns on concatenation, insertAdjacentHTML, += and document.write, each read from outside', () => {
    expect(htmlSinkFindings(page('const q = new URLSearchParams(location.search); el.innerHTML = "<b>" + q.get("name") + "</b>";'))).toHaveLength(1);
    expect(htmlSinkFindings(page('fetch("/v1/x").then(r => r.json()).then(d => el.insertAdjacentHTML("beforeend", d.html));'))).toHaveLength(1);
    expect(htmlSinkFindings(page('out.innerHTML += `<p>${input.value}</p>`;'))).toHaveLength(1);
    expect(htmlSinkFindings(page('fetch("/v1/x").then(r => r.json()).then(d => document.write(d.body));'))).toHaveLength(1);
  });

  it('counts a replace over < or & as the page escaping, and skips a constant table in capitals', () => {
    const own = 'function h(s){ return String(s).replace(/[&<>"]/g, c => "&#" + c.charCodeAt(0) + ";"); }';
    expect(htmlSinkFindings(page(`${own} AIMEAT.data.get("n").then(n => { list.innerHTML = "<li>" + h(n.title) + "</li>"; });`))).toEqual([]);
    expect(htmlSinkFindings(page('AIMEAT.data.get("n").then(() => { help.innerHTML = SECTIONS.map(s => "<h2>" + s + "</h2>").join(""); });'))).toEqual([]);
  });

  it('stays silent on a field a library drew (out.svg), and warns on a field that came from a fetch (d.html)', () => {
    expect(htmlSinkFindings(page('fetch("/v1/x").then(() => mermaid.render("g", src)).then(out => { box.innerHTML = out.svg; });'))).toEqual([]);
    expect(htmlSinkFindings(page('fetch("/v1/x").then(r => r.json()).then(d => { box.innerHTML = d.html; });'))).toHaveLength(1);
  });

  it('reads a template literal that spans lines', () => {
    const out = htmlSinkFindings(page('AIMEAT.data.get("n").then(n => {\n  card.innerHTML = `\n    <h2>${n.title}</h2>\n  `;\n});'));
    expect(out).toHaveLength(1);
  });

  it('stays silent when the page escapes, writes fixed text, only reads the sink, or reads nothing outside', () => {
    expect(htmlSinkFindings(page('AIMEAT.data.get("n").then(n => { list.innerHTML = `<li>${AIMEAT.escapeHtml(n.title)}</li>`; });'))).toEqual([]);
    expect(htmlSinkFindings(page('const esc = s => s; AIMEAT.data.get("n").then(n => { list.innerHTML = `<li>${esc(n.title)}</li>`; });'))).toEqual([]);
    expect(htmlSinkFindings(page('AIMEAT.data.get("n").then(n => { list.innerHTML = ""; list.textContent = n.title; });'))).toEqual([]);
    expect(htmlSinkFindings(page('AIMEAT.data.get("n").then(n => { list.innerHTML = "<li>Empty</li>"; });'))).toEqual([]);
    expect(htmlSinkFindings(page('AIMEAT.data.get("n").then(() => { const old = list.innerHTML; if (list.innerHTML === "") return; });'))).toEqual([]);
    expect(htmlSinkFindings(page('const n = 3 * 4; out.innerHTML = `<b>${n}</b>`;'))).toEqual([]);
  });

  it('reads only inline scripts, not a script loaded from an address', () => {
    const html = '<html><body><script src="/v1/libs/x.js">el.innerHTML = `${input.value}`</script></body></html>';
    expect(htmlSinkFindings(html)).toEqual([]);
  });
});

/** The values a finding lists, cut out of its message: '' when the page gives no finding. */
const listed = (html: string): string => {
  const out = htmlSinkFindings(html);
  if (!out.length) return '';
  const m = out[0].message;
  return m.slice(m.indexOf('HTML (') + 6, m.indexOf(') and escapes nothing'));
};

/** Pages of about `size` bytes in the shapes that made the check slow before secaudit2026nov26. */
const repeat = (unit: string, size: number) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));
const SLOW_SHAPES = {
  /** `.insertAdjacentHTML(` again and again with no comma after it: the comma search ran to the end each time. */
  noComma: (size: number) => page(`fetch('/x');\n// ${repeat('.insertAdjacentHTML(', size)}\n`),
  /** A `${` that never closes, a thousand times per written value: each was read to the end of the value. */
  unclosed: (size: number) => page(`fetch('/x');\n${repeat('// document.write(`' + '${1 '.repeat(1000) + '\n', size)}`),
  /** A thousand nested `${` per written value: each nested part was read again. */
  nested: (size: number) => page(`fetch('/x');\n${repeat('// document.write(`' + '${'.repeat(1000) + '}'.repeat(1000) + '\n', size)}`),
  /** One long `${…}` of length reads: the safe-field test ran over the rest of the part per read. */
  safeFields: (size: number) => page(`fetch('/x');\n${repeat('// document.write(`${' + 'a.length '.repeat(440) + 'z.length}\n', size)}`),
};

describe('values written into HTML: the same findings in linear time (secaudit2026nov26)', () => {
  const cells = Array.from({ length: 70 }, (_, i) => `<td>\${c${i}}</td>`).join('');
  // Each page's listed values as the check gave them before the rewrite (cc9d588f4). The board page
  // lists nothing because the safe-field test reads its map up to the first `)`, which ends in `.length`.
  const SAME: Array<[string, string, string]> = [
    ['a board page', 'AIMEAT.data.get("board.posts").then(posts => {\n  list.innerHTML = posts.map(p => `<li><b>${p.author}</b> ${p.title} <small>${p.replies.length}</small></li>`).join("");\n});', ''],
    ['counts and icons only', 'fetch("/v1/x").then(r => r.json()).then(d => { badge.innerHTML = `${d.items.length} ${d.icon} ${d.total.toFixed(2)}`; });', ''],
    ['a method call on a field', 'fetch("/v1/x").then(r => r.json()).then(p => { h.innerHTML = `<h1>${p.title.toUpperCase()}</h1>`; });',
      'innerHTML ← ``<h1>${p.title.toUpperCase()}</h1>``'],
    ['a sum ends the field read', 'fetch("/v1/x").then(r => r.json()).then(n => { a.innerHTML = `${n.count + " items"}`; b.innerHTML = `${n.total.toFixed(2) + n.unit}`; });',
      'innerHTML ← ``${n.total.toFixed(2) + n.unit}``'],
    ['seventy cells, the field read last', `fetch("/v1/rows").then(r => r.json()).then(r => { row.innerHTML = \`${cells}<td>\${r.html}</td>\`; });`,
      'innerHTML ← ``<td>${c0}</td><td>${c1}</td><td>${c2}</td><td>${c3}</td><td`'],
    ['insertAdjacentHTML, the comma 80 characters on', `fetch("/x").then(r => r.json()).then(d => el.insertAdjacentHTML('${'b'.repeat(78)}', d.html));`,
      'insertAdjacentHTML ← `d.html))`'],
    ['insertAdjacentHTML, the comma 81 characters on', `fetch("/x").then(r => r.json()).then(d => el.insertAdjacentHTML('${'b'.repeat(79)}', d.html));`, ''],
    ['a template inside a map', 'fetch("/x").then(r => r.json()).then(d => { ul.innerHTML = `<ul>${d.items.map(i => `<li>${i.name}</li>`).join("")}</ul>`; });',
      'innerHTML ← ``<ul>${d.items.map(i => ``'],
    ['a template past the 4000-character cut', `location.hash; out.innerHTML = \`${'<p>x</p>'.repeat(600)}\${q.text}\`;`, ''],
    ['a page that escapes', 'fetch("/x").then(r => r.json()).then(d => { ul.innerHTML = `<li>${AIMEAT.escapeHtml(d.name)}</li>`; });', ''],
  ];
  for (const [name, script, expected] of SAME) {
    it(`${name}: the same values listed`, () => {
      expect(listed(page(script))).toBe(expected);
    });
  }
  // A slow shape alone lists nothing; with two real writes after it, the shape's last value reaches them.
  const TAIL = "\nfetch('/x').then(r => r.json()).then(d => { el.insertAdjacentHTML('beforeend', d.html); out.innerHTML = `<b>${d.title}</b>`; });";
  const withTail = (html: string) => html.replace('</script>', `${TAIL}</script>`);
  const TWO = 'innerHTML ← ``<b>${d.title}</b>``; insertAdjacentHTML ← `d.html)`';
  // noComma lists the insertAdjacentHTML twice: its last token is within 80 characters of the tail's comma.
  const SLOW_SAME: Record<string, string> = { noComma: `${TWO}; insertAdjacentHTML ← \`d.html)\``, unclosed: TWO, nested: TWO, safeFields: TWO };
  for (const [name, build] of Object.entries(SLOW_SHAPES)) {
    it(`a small page in the slow shape ${name}: the same values listed`, () => {
      expect([listed(build(2_000)), listed(build(20_000))]).toEqual(['', '']);
      expect([listed(withTail(build(2_000))), listed(withTail(build(20_000)))]).toEqual([SLOW_SAME[name], SLOW_SAME[name]]);
    });
  }

  // Each page is 4 MB, under the 5 MB publish limit. The old code took the time named on 2026-11-28;
  // the new code takes under a tenth of a second on the same machine, so 1.5 s leaves room for a loaded runner.
  const BOUNDED: Array<[string, (size: number) => string, string]> = [
    ['noComma', SLOW_SHAPES.noComma, '13.3 s'],
    ['unclosed', SLOW_SHAPES.unclosed, '19.8 s'],
    ['nested', SLOW_SHAPES.nested, '17.8 s'],
    ['safeFields', SLOW_SHAPES.safeFields, '4.6 s'],
  ];
  for (const [name, build, before] of BOUNDED) {
    it(`a 4 MB page in the shape ${name} is read in under 1.5 s (before: ${before})`, { timeout: 30_000 }, () => {
      const html = build(4 * 1024 * 1024);
      expect(cpuMs(() => htmlSinkFindings(html))).toBeLessThan(1500);
    });
  }
});
