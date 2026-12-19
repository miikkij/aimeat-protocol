/**
 * @file test/unit/library-guide.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a library's guide is served (src/data/library-packs/guide.ts). (1) Every
 *   AIMEAT-made library has the opening: the need a person says, when to use it and when not, within
 *   their lengths and in plain words. (2) A long guide divides into a core and parts without one
 *   character of its text changed or lost: every part start is found exactly once, in order, and the
 *   core and the parts put together are the guide. (3) The three views: whole, core, one part.
 *   (4) The build specification's need table has a line for every library a builder is offered, and
 *   stands before the component list.
 * @usage pnpm exec vitest run test/unit/library-guide.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-19 - Initial.
 */
import { describe, it, expect } from 'vitest';
import { getLibraryPacks, getLibraryPack, buildNeedTable, buildAtelierLibrarySection } from '../../src/data/library-packs.js';
import { GUIDE_SECTIONS } from '../../src/data/library-packs/guide-sections.js';
import { GUIDE_OPENINGS } from '../../src/data/library-packs/guide-openings.js';
import { guideOpening, guideParts, renderGuide } from '../../src/data/library-packs/guide.js';
import { buildAtelierPrompt } from '../../src/services/builder/atelier-prompt.js';
import { atelierPiece } from '../../src/services/builder/atelier-layers.js';
import { librariesForNeed } from '../../src/services/appdev/library-need.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'https://node.example';
const OURS = getLibraryPacks().filter((p) => p.kind === 'sdk' || p.kind === 'cortex');
const squash = (text: string) => text.replace(/\s+/g, '');

describe('every AIMEAT-made library has the opening of its guide', () => {
  it('no opening is written for a library that is not in the registry', () => {
    const known = new Set(OURS.map((p) => p.id));
    expect(Object.keys(GUIDE_OPENINGS).filter((id) => !known.has(id))).toEqual([]);
  });
  for (const pack of OURS) {
    it(`${pack.id}: need, when and when not`, () => {
      expect(pack.need, 'no need').toBeTruthy();
      expect(pack.need!.length, `need is ${pack.need!.length} characters`).toBeLessThanOrEqual(60);
      expect(pack.need, 'the need is what a person wants, so it never names the library').not.toContain(pack.id);
      for (const [name, text] of [['useWhen', pack.useWhen], ['notWhen', pack.notWhen]] as const) {
        expect(text, `no ${name}`).toBeTruthy();
        expect(text!.length, `${name} is ${text!.length} characters`).toBeLessThanOrEqual(240);
        expect(text, `${name} has an em-dash`).not.toMatch(/[—–]/);
      }
      const opening = guideOpening(pack, NODE);
      expect(opening.startsWith('USE IT WHEN ' + pack.useWhen)).toBe(true);
      expect(opening).toContain('NOT WHEN ' + pack.notWhen);
    });
  }
  it('the opening shows the example as a code block that loads the library and what it needs first', () => {
    const print = getLibraryPack('aimeat-print')!;
    const auth = getLibraryPack('aimeat-auth')!;
    const opening = guideOpening(print, NODE + '/', [auth]);
    expect(opening).toContain('SMALLEST WORKING EXAMPLE:\n```html\n');
    expect(opening.indexOf('/v1/libs/aimeat-auth.js')).toBeGreaterThan(0);
    expect(opening.indexOf('/v1/libs/aimeat-auth.js')).toBeLessThan(opening.indexOf('/v1/libs/aimeat-print.js'));
    expect(opening).toContain('<script>\n' + print.example + '\n</script>\n```');
    expect(opening, 'the node address is filled in, with no doubled slash').not.toMatch(/\{\{BASE_URL\}\}|example\/\/v1/);
  });
});

describe('a long guide divides into a core and parts, and its text is not changed', () => {
  it('every guide of 7 000 characters or more has its parts named', () => {
    const long = OURS.filter((p) => p.aiDoc.length >= 7000 && !GUIDE_SECTIONS[p.id]).map((p) => `${p.id} (${p.aiDoc.length})`);
    expect(long, 'these guides are long and served only whole').toEqual([]);
  });
  for (const [id, sections] of Object.entries(GUIDE_SECTIONS)) {
    it(`${id}: ${sections.length} part starts, each found once and in order`, () => {
      const pack = getLibraryPack(id);
      expect(pack, `no library ${id}`).toBeDefined();
      let last = -1;
      for (const s of sections) {
        const count = pack!.aiDoc.split(s.at).length - 1;
        expect(count, `"${s.at}" is in the guide ${count} times`).toBe(1);
        const at = pack!.aiDoc.indexOf(s.at);
        expect(at, `"${s.at}" comes before the part above it`).toBeGreaterThan(last);
        last = at;
        expect(s.what.length, `what of "${s.title}"`).toBeLessThanOrEqual(140);
      }
      const { core, parts } = guideParts(pack!);
      expect(parts.length).toBe(sections.length);
      expect(new Set(parts.map((p) => p.id)).size, 'two parts have the same address word').toBe(parts.length);
      expect(core.length, 'the core is what everyone reads').toBeGreaterThanOrEqual(500);
      for (const p of parts) expect(p.text.length, `part ${p.id} is ${p.text.length} characters`).toBeGreaterThanOrEqual(300);
      // Nothing lost, nothing added: the core and the parts in order are the guide.
      expect(squash(core + parts.map((p) => p.text).join(''))).toBe(squash(pack!.aiDoc));
    });
  }
  it('a library with no parts is all core', () => {
    const data = getLibraryPack('aimeat-print')!;
    expect(guideParts(data)).toEqual({ core: data.aiDoc, parts: [] });
  });
});

describe('the three views of a guide', () => {
  const kit = getLibraryPack('aimeat-atelier')!;
  it('whole: the opening and every character of the guide', () => {
    const whole = renderGuide(kit, NODE)!;
    expect(whole.text.startsWith('USE IT WHEN ')).toBe(true);
    expect(whole.text.endsWith(kit.aiDoc.replaceAll('{{BASE_URL}}', NODE))).toBe(true);
  });
  it('core: the opening, the core and one line per part with its address', () => {
    const core = renderGuide(kit, NODE, { view: 'core' })!;
    const whole = renderGuide(kit, NODE)!;
    expect(core.parts.length).toBeGreaterThanOrEqual(4);
    expect(core.text.length, 'the core is a fraction of the whole').toBeLessThan(whole.text.length / 2);
    for (const p of core.parts) expect(core.text).toContain('- `' + p.id + '`: ' + p.title);
    expect(core.text).toContain(`GET ${NODE}/v1/library-packs/aimeat-atelier?part=<id>`);
  });
  it('one part: that part alone, and null for a part the guide does not have', () => {
    const first = guideParts(kit).parts[0];
    const one = renderGuide(kit, NODE, { part: first.id })!;
    expect(one.text).toContain(first.text.replaceAll('{{BASE_URL}}', NODE));
    expect(one.text.length).toBeLessThan(first.text.length + 400);
    expect(renderGuide(kit, NODE, { part: 'no-such-part' })).toBeNull();
    expect(renderGuide(getLibraryPack('aimeat-print')!, NODE, { part: 'anything' })).toBeNull();
  });
  it('the core view of a short guide is the whole guide', () => {
    const print = getLibraryPack('aimeat-print')!;
    expect(renderGuide(print, NODE, { view: 'core' })!.text).toBe(renderGuide(print, NODE)!.text);
  });
  it('the need search says when to use a library, and sends a long guide to its core', () => {
    const answer = librariesForNeed('the app prints a weekly report as a PDF', NODE);
    const print = answer.items.find((i) => i.id === 'aimeat-print')!;
    expect(print.use_when).toBe(getLibraryPack('aimeat-print')!.useWhen);
    expect(print.not_when).toBe(getLibraryPack('aimeat-print')!.notWhen);
    expect(print.guide).toBe('GET /v1/library-packs/aimeat-print');
    const pay = librariesForNeed('take a card payment at checkout', NODE).items.find((i) => i.id === 'aimeat-commerce');
    expect(pay?.guide).toBe('GET /v1/library-packs/aimeat-commerce?view=core');
  });
});

describe('the need table of the build specification', () => {
  const table = buildNeedTable(NODE + '/');
  it('has one line for every library a builder is offered, and none for a deprecated one', () => {
    for (const pack of OURS) {
      const line = `- ${pack.need}: \`${pack.id}\``;
      if (pack.status !== 'deprecated' && pack.interviewTriggers.length > 0) expect(table, `no line for ${pack.id}`).toContain(line);
      else expect(table, `${pack.id} is not offered, yet it has a line`).not.toContain('`' + pack.id + '`');
    }
  });
  it('says where a guide and the need search are, at this node', () => {
    expect(table).toContain(`GET ${NODE}/v1/library-packs/<id>?view=core`);
    expect(table).toContain('aimeat_appdev_overview { needs:');
  });
  it('stands in the first part of the specification, before the component list', () => {
    const config = { baseUrl: NODE, nodeId: 'node-example', siteLinks: {} } as unknown as AimeatConfig;
    const { full } = buildAtelierPrompt(config, {});
    const at = full.indexOf('## What this node already does: find the need before you design');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(full.indexOf('## The components (`AIMEAT.atelier`)'));
    expect(atelierPiece(full, 'start', NODE)!.text).toContain('`aimeat-print`');
  });
  it('the library section names the node-bundled libraries that work beside the kit', () => {
    const section = buildAtelierLibrarySection(NODE);
    for (const id of ['aimeat-input', 'aimeat-viewport', 'aimeat-i18n']) expect(section, `${id} is not named`).toContain('- ' + id + ' ');
    expect(section).toContain(`${NODE}/v1/cortex/<name>/libs/<name>.js`);
    expect(section, 'a bundle styled for the retired Classic track is not named here').not.toContain('- aimeat-ui-nav ');
  });
});
