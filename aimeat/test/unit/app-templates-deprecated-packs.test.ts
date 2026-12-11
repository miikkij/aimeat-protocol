/**
 * @file test/unit/app-templates-deprecated-packs.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A template list sends a new app to a library the node has replaced only if nothing
 *   stops it: until 2026-12-11 /v1/app-templates offered the three r128 scene, the p5 1 sketch and the
 *   Phaser 3 arcade shell beside their successors, with no word that they were the old ones. The
 *   index leaves out a template whose every pack is deprecated (the template stays readable by its
 *   id), a deprecated pack names no demo template, and the p5 sketch is the p5 2 pack's demo.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-templates-deprecated-packs.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial (wish-komponenttipohjat-eiv-t-ohjaa-uusia-sovelluksia-vanhentuneis).
 */
import { describe, it, expect } from 'vitest';
import { getAppTemplateIndex, getAppTemplates, buildPromptTemplateSections } from '../../src/data/app-templates.js';
import { getLibraryPack, getLibraryPacks } from '../../src/data/library-packs.js';

const deprecated = new Set(getLibraryPacks().filter(p => p.status === 'deprecated').map(p => p.id));

describe('templates of deprecated packs', () => {
  it('the registry has deprecated packs to test against', () => {
    expect([...deprecated]).toEqual(expect.arrayContaining(['three', 'p5', 'phaser']));
  });

  it('the index lists no template whose every pack is deprecated', () => {
    const listed = new Set(getAppTemplateIndex().map(t => t.id));
    const offending = getAppTemplates()
      .filter(t => listed.has(t.id) && t.packs && t.packs.length > 0 && t.packs.every(p => deprecated.has(p)))
      .map(t => `${t.id} (${t.packs!.join(', ')})`);
    expect(offending).toEqual([]);
  });

  it('the prompt menu and the Finnish index leave them out too', () => {
    const prompt = buildPromptTemplateSections('https://node.example');
    expect(prompt).not.toContain('comp-three-scene');
    expect(getAppTemplateIndex('fi').map(t => t.id)).not.toContain('comp-three-scene');
    expect(prompt).toContain('comp-three-world-scene');
  });

  it('a template left out of the index is still served by its id', () => {
    expect(getAppTemplates().find(t => t.id === 'comp-three-scene')?.content).toContain('THREE');
  });

  it('a deprecated pack names no demo template', () => {
    const withDemo = getLibraryPacks().filter(p => deprecated.has(p.id) && p.demoTemplateId).map(p => `${p.id} -> ${p.demoTemplateId}`);
    expect(withDemo).toEqual([]);
  });

  it('the p5 sketch is the p5 2 pack demo and loads p5@2', () => {
    expect(getLibraryPack('p5v2')?.demoTemplateId).toBe('comp-p5-sketch');
    const sketch = getAppTemplates().find(t => t.id === 'comp-p5-sketch')!;
    expect(sketch.packs).toEqual(['p5v2']);
    expect(sketch.content).toContain('/lib/p5@2.min.js');
    expect(sketch.content).not.toContain('p5@1');
    expect(sketch.content).not.toMatch(/\bpreload\s*=/);
  });
});
