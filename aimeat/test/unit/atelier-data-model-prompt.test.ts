/**
 * @file test/unit/atelier-data-model-prompt.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data model section of the Atelier specification: its example is a model the node
 *   accepts, every type and store the node knows is named, and the components it names are the kit's.
 * @version-history
 *   v1.1.0 — 2026-12-28 — Part `model` is the one read before any code, and the detail is in part `components`.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { ATELIER_DATA_MODEL_SECTION, ATELIER_MODEL_EXAMPLE, ATELIER_RECORD_COMPONENTS } from '../../src/services/builder/internal/atelier-data-model.js';
import { atelierPiece, ATELIER_PARTS } from '../../src/services/builder/atelier-layers.js';
import { buildAtelierPrompt } from '../../src/services/builder/atelier-prompt.js';
import { KIT_REFERENCE } from '../../src/services/builder/atelier-kit-reference.generated.js';
import { FIELD_TYPES, MODEL_STORES, parseAppModel } from '../../src/services/app-model/data-model.js';
import { modelReport } from '../../src/services/app/data-model-report.js';

const config = { baseUrl: 'https://node.example', nodeId: 'node-test' } as unknown as AimeatConfig;

describe('the data model section', () => {
  it('shows a block the node accepts, with code that fits it', () => {
    const code = [...ATELIER_DATA_MODEL_SECTION.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]).join('\n');
    const page = `<script type="application/json" id="aimeat-model">${ATELIER_MODEL_EXAMPLE}</script><script>${code}</script>`;
    expect(parseAppModel(page)).toHaveProperty('model');
    const report = modelReport(null, page)!;
    expect(report.problems).toEqual([]);
    expect(report.kinds.loan!.components).toBeGreaterThan(0);
  });
  it('names every type and every store the node knows', () => {
    for (const t of [...FIELD_TYPES, ...MODEL_STORES]) expect(ATELIER_DATA_MODEL_SECTION).toContain('`' + t + '`');
  });
  it('is read before any code, and its components are the kit\'s', () => {
    const full = buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;
    expect(atelierPiece(full, 'model', config.baseUrl)!.text).toContain('## The data model comes before the code');
    // One part and no other: with six of them required, builders read everything and kept none of it.
    expect(ATELIER_PARTS.filter((p) => p.what.includes('REQUIRED before any code')).map((p) => p.id)).toEqual(['model']);
    expect(atelierPiece(full, 'model', config.baseUrl)!.text.length).toBeLessThan(10_000);
    expect(atelierPiece(full, 'components', config.baseUrl)!.text).toContain(ATELIER_DATA_MODEL_SECTION.split('\n')[0]!);
    for (const c of ATELIER_RECORD_COMPONENTS) expect(KIT_REFERENCE).toHaveProperty(c.id);
    const called = [...ATELIER_DATA_MODEL_SECTION.matchAll(/AIMEAT\.atelier\.(\w+)\(/g)].map((m) => m[1]!);
    expect(called).toEqual(expect.arrayContaining(['records', 'calendar', 'plan']));
    for (const name of called) expect(KIT_REFERENCE).toHaveProperty(name);
    // What a component takes from the model is in its reference, beside what it takes without one.
    for (const name of ['form', 'calendar', 'plan']) expect(KIT_REFERENCE[name]!.doc).toContain('With `from`, a collection of AIMEAT.data.model()');
  });
});
