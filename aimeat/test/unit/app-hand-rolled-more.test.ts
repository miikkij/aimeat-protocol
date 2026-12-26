/**
 * @file test/unit/app-hand-rolled-more.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seven publish-check rules of services/app/internal/hand-rolled-more.ts, each with the
 *   quiet case beside it: a file export or import of its own, a save with no version check, dates by
 *   hand, a word list of its own, a toast of its own beside the kit, code or fonts from an outside
 *   address the node serves, and a feedback field of its own. Each page below is the shape the
 *   measurement of 2026-12-19 found in published apps. The Libraries page counts what each rule
 *   names (handRolledLibraries), and no pattern may cost more than a linear read of a page someone
 *   uploaded.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-hand-rolled-more.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-20 — Dates point to AIMEAT.fmt on every page and count nothing; a Math.random id
 *     points to AIMEAT.id().
 *   v1.0.0 — 2026-12-20 — Initial (wish-julkaisutarkistukseen-kuusi-s-nt-versioton-tallennus-p-iv-m-).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { handRolledFindings, handRolledLibraries } from '../../src/services/app/hand-rolled.js';
import { OUTSIDE_PACKAGES, wordListPair } from '../../src/services/app/internal/hand-rolled-more.js';
import { getLibraryPacks } from '../../src/data/library-packs.js';

const page = (libs: string[], script: string, body = '') => `<!DOCTYPE html><html><head></head><body>${body}
${libs.map(l => `<script src="/v1/libs/${l}.js"></` + 'script>').join('\n')}
<script>${script}</` + 'script></body></html>';
const said = (html: string) => handRolledFindings(html).map(f => f.message).join('\n');

describe('a file export or import of its own', () => {
  const exportCsv = 'var b = new Blob([csv], { type: "text/csv" }); var a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "kulut.csv"; a.click();';
  const importJson = 'input.onchange = function () { var r = new FileReader(); r.onload = function () { state = JSON.parse(r.result); }; r.readAsText(input.files[0]); };';
  it('a CSV download built from a Blob names aimeat-datafile', () => {
    expect(said(page(['aimeat-auth'], exportCsv))).toContain('`aimeat-datafile`');
    expect(handRolledLibraries(page([], exportCsv))).toContain('aimeat-datafile');
  });
  it('a JSON backup read with FileReader names it too', () => expect(said(page([], importJson))).toContain('`aimeat-datafile`'));
  it('quiet when the page loads aimeat-datafile', () => expect(said(page(['aimeat-datafile'], exportCsv + importJson))).not.toContain('aimeat-datafile'));
  it('quiet for a picture download, which is not a data file', () => {
    expect(said(page([], 'a.href = URL.createObjectURL(pngBlob); a.download = name; a.click();'))).not.toContain('aimeat-datafile');
  });
});

describe('a record read and saved back with no version check', () => {
  const rewrite = 'var list = await AIMEAT.data.get("todo.list") || []; list.push(item); await AIMEAT.data.set("todo.list", list);';
  it('names the key, expectedVersion and patch', () => {
    const s = said(page(['aimeat-auth', 'aimeat-data'], rewrite));
    expect(s).toContain('(`todo.list`)');
    expect(s).toContain('`set(key, value, { expectedVersion: entry.version })`');
    expect(handRolledLibraries(page(['aimeat-data'], rewrite))).toContain('aimeat-data');
  });
  it('a key built in code counts by its written part', () => {
    expect(said(page(['aimeat-data'], 'var e = await AIMEAT.data.getEntry("todo.item." + id); e.value.done = true; await AIMEAT.data.set("todo.item." + id, e.value);'))).toContain('(`todo.item.`)');
  });
  it('quiet for a blind save, which is the last writer winning', () => {
    expect(said(page(['aimeat-data'], 'const { items } = await AIMEAT.data.list({ prefix: "gate." }); await AIMEAT.data.set("gate.seen", items.length);'))).not.toContain('version check');
  });
  it('quiet for a setting written fresh to a key the page also reads, and named for a spread of what was read', () => {
    const fresh = 'var m = await AIMEAT.data.get("app.lang"); AIMEAT.data.set("app.lang", { lang: next });';
    expect(said(page(['aimeat-data'], fresh))).not.toContain('version check');
    const spread = 'var m = await AIMEAT.data.get("app.prefs"); AIMEAT.data.set("app.prefs", { ...m, theme: "dark" });';
    expect(said(page(['aimeat-data'], spread))).toContain('(`app.prefs`)');
  });
  it('quiet when a save passes expectedVersion, or the page patches with ifVersion', () => {
    expect(said(page(['aimeat-data'], rewrite.replace('list);', 'list, { expectedVersion: v });')))).not.toContain('version check');
    expect(said(page(['aimeat-data'], rewrite + ' AIMEAT.data.patch("k", f, { ifVersion: 3 });'))).not.toContain('version check');
  });
  it('the words in a label are not a read or a save', () => {
    expect(said(page(['aimeat-data'], 'el.textContent = "AIMEAT.data.get(k) then AIMEAT.data.set(k)";'))).not.toContain('version check');
  });
});

describe('dates written by hand', () => {
  it('toLocaleDateString names AIMEAT.fmt on the page already, and says the format fixed in the code', () => {
    const s = said(page([], 'cell.textContent = d.toLocaleDateString("fi-FI");'));
    expect(s).toContain('`AIMEAT.fmt.date(value)`');
    expect(s).toContain('every AIMEAT library puts `AIMEAT.fmt` on the page');
    expect(s).toContain("fixed to `'fi-FI'`");
    // AIMEAT.fmt is no library to load, so the Libraries page counts nothing for it.
    expect(handRolledLibraries(page([], 'new Intl.DateTimeFormat(undefined).format(d)'))).toEqual([]);
  });
  it('quiet when the page writes them with AIMEAT.fmt', () => {
    expect(said(page([], 'a = d.toLocaleDateString(); b = AIMEAT.fmt.date(d);'))).not.toContain('AIMEAT.fmt.date');
    expect(said(page([], 'a = d.toLocaleDateString(); b = AIMEAT.fmt.calendar(day);'))).not.toContain('AIMEAT.fmt.date');
  });
});

describe('a picked picture made smaller in code', () => {
  const resize = 'input.onchange = async function () { var b = await createImageBitmap(input.files[0]); ctx.drawImage(b, 0, 0, w, h); canvas.toBlob(save, "image/jpeg", 0.8); };';
  it('names aimeat-picture and counts it', () => {
    expect(said(page([], resize, '<input type="file" id="i">'))).toContain('`AIMEAT.picture.take({ camera: true })`');
    expect(handRolledLibraries(page([], resize))).toContain('aimeat-picture');
  });
  it('quiet when the page loads aimeat-picture, and for a canvas game that saves a screenshot', () => {
    expect(said(page(['aimeat-picture'], resize))).not.toContain('aimeat-picture');
    expect(said(page([], 'ctx.drawImage(sprite, x, y); link.href = canvas.toDataURL();'))).not.toContain('aimeat-picture');
  });
});

describe('routing of its own beside the kit', () => {
  const routing = 'window.addEventListener("hashchange", function () { show(location.hash.slice(1)); });';
  it('names the kit\'s router and counts the kit', () => {
    expect(said(page(['aimeat-atelier'], routing))).toContain('`AIMEAT.atelier.router({ routes, target })`');
    expect(handRolledLibraries(page(['aimeat-atelier'], routing))).toContain('aimeat-atelier');
  });
  it('quiet without the kit, and when the page uses the kit\'s router', () => {
    expect(said(page([], routing))).not.toContain('router');
    expect(said(page(['aimeat-atelier'], routing + ' AIMEAT.atelier.router({ routes: {} });'))).not.toContain('routing of its own');
  });
});

describe('record ids made with Math.random', () => {
  it('names AIMEAT.id()', () => {
    expect(said(page([], 'item.id = Date.now() + Math.random().toString(36).slice(2);'))).toContain('`AIMEAT.id()`');
  });
  it('quiet when the page uses AIMEAT.id or crypto.randomUUID, and for a random number in a game', () => {
    expect(said(page([], 'a = Math.random().toString(36); b = AIMEAT.id();'))).not.toContain('AIMEAT.id()');
    expect(said(page([], 'a = Math.random().toString(36); b = crypto.randomUUID();'))).not.toContain('AIMEAT.id()');
    expect(said(page([], 'var x = Math.random() * width;'))).not.toContain('AIMEAT.id()');
  });
});

describe('a word list of its own in two languages', () => {
  const words = 'var WORDS = { en: { title: "Expenses" }, fi: { title: "Kulut" } }; function t(k) { return WORDS[lang][k]; }';
  it('beside the kit, it names the kit\'s i18n, and the Libraries page counts the kit', () => {
    expect(said(page(['aimeat-atelier'], words))).toContain('`AIMEAT.atelier.i18n.use(');
    expect(handRolledLibraries(page(['aimeat-atelier'], words))).toContain('aimeat-atelier');
  });
  it('without the kit, it names AIMEAT.i18n', () => expect(said(page([], words))).toContain('`AIMEAT.i18n.init('));
  it('quiet when the list goes to the kit\'s i18n.use', () => {
    expect(said(page(['aimeat-atelier'], words + ' AIMEAT.atelier.i18n.use(WORDS, { kit: false });'))).not.toContain('word list');
  });
  it('a quoted key counts, and one language alone is no word list', () => {
    expect(wordListPair('const W = { "fi": { a: 1 }, "en": { a: 2 } };')).toBe(true);
    expect(wordListPair('const W = { en: { a: 1 } }; const X = { en: { b: 2 } };')).toBe(false);
  });
});

describe('a toast of its own beside the kit', () => {
  const toast = 'function showToast(msg) { var n = document.createElement("div"); n.className = "toast"; n.textContent = msg; document.body.appendChild(n); }';
  it('names the kit\'s toast when the kit is loaded', () => {
    expect(said(page(['aimeat-atelier'], toast))).toContain('`AIMEAT.atelier.toast({ title, sub, tone })`');
  });
  it('quiet without the kit, and quiet when the own toast calls the kit\'s', () => {
    expect(said(page([], toast))).not.toContain('toast');
    expect(said(page(['aimeat-atelier'], 'function toast(m) { AIMEAT.atelier.toast({ title: m }); }'))).not.toContain('a toast of its own');
  });
});

describe('code and fonts from an outside address the node serves', () => {
  const head = '<link href="https://cdn.jsdelivr.net/npm/daisyui@4.12.10/dist/full.min.css" rel="stylesheet">'
    + '<script src="https://cdn.tailwindcss.com"></' + 'script>'
    + '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></' + 'script>'
    + '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">'
    + '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap" rel="stylesheet">';
  it('names each address with the node\'s own copy, and the fonts with what gives the address to Google', () => {
    const s = said(page([], '', head));
    expect(s).toContain('is `/lib/daisyui@5.css` here (daisyUI 5)');
    expect(s).toContain('is `/lib/tailwindcss@4.js` here (Tailwind 4)');
    expect(s).toContain('is `/lib/chartjs@4.js` here (Chart.js 4)');
    expect(s).toContain(', and 1 more');
    expect(s).toContain('gives every visitor\'s address to Google');
    expect(handRolledLibraries(page([], '', head)).sort()).toEqual(['chartjs', 'fonts', 'leaflet', 'styling']);
  });
  it('quiet for the node\'s own addresses and for a host that serves nothing the node has', () => {
    const own = '<link href="/lib/daisyui@5.css" rel="stylesheet"><script src="https://aimeat.io/lib/chartjs@4.js"></' + 'script>'
      + '<script src="https://cdn.jsdelivr.net/npm/some-other-lib@1/x.js"></' + 'script>';
    expect(said(page([], '', own))).not.toContain('outside address');
  });
  it('every address it sends a builder to is a file of this node or a pack of its registry', () => {
    const packs = new Set(getLibraryPacks().map(p => p.id));
    for (const p of OUTSIDE_PACKAGES) {
      expect(packs.has(p.pack), p.pack).toBe(true);
      if (p.path.startsWith('/lib/')) expect(existsSync(join('public', p.path)), p.path).toBe(true);
    }
  });
});

describe('a feedback field of its own', () => {
  const field = '<section id="feedback"><h2>Palaute</h2><textarea id="fb-text"></textarea><button id="send-feedback">Lähetä</button></section>';
  it('names the node\'s feedback channel, and is not counted as a library', () => {
    const s = said(page([], 'sendBtn.onclick = function () { fetch("https://formspree.io/f/x", { method: "POST" }); };', field));
    expect(s).toContain('`/v1/feedback/<owner>/<file>`');
    expect(handRolledLibraries(page([], '', field))).toEqual([]);
  });
  it('quiet when the field sends through the node, or the page links to the feedback page', () => {
    expect(said(page([], 'fetch(base + "/v1/apps/alice/x.html/feedback", { method: "POST" })', field))).not.toContain('feedback field');
    expect(said(page([], '', field + '<a href="/v1/feedback/alice/x.html">Palaute</a>'))).not.toContain('feedback field');
  });
  it('quiet for a word in a heading with no field', () => expect(said(page([], '', '<h2 id="feedback-title">Feedback</h2>'))).not.toContain('feedback field'));
});

describe('a page someone uploaded is read in linear time', () => {
  // No clock is asserted here (check:unit-clock-bounds): a pattern that backtracks takes minutes on
  // a megabyte, so the test runner's own timeout fails it, and a linear one answers at once.
  it('a megabyte of language keys, unclosed tags and addresses is read to an answer', () => {
    const f = handRolledFindings(page([], 'var x = { ' + 'fi: { '.repeat(80_000) + '};', '<div feedback '.repeat(40_000) + 'https://cdn.jsdelivr.net/npm/'.repeat(20_000)));
    expect(f.length).toBeLessThanOrEqual(1);
  });
});
