/**
 * @file test/unit/atelier-2-prompt.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The build specification of Atelier 2: one short text is the whole way, every section it names is
 *   served, its examples call what the library has, and every starting text sends a new app that keeps records to it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-2-prompt.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { ATELIER_2_SECTIONS, atelier2Piece, atelier2PieceIds, buildAtelier2SpecToken } from '../../src/services/builder/atelier-2-prompt.js';
import { atelierPiece } from '../../src/services/builder/atelier-layers.js';
import { buildAtelierPrompt, buildAtelierSpecToken } from '../../src/services/builder/atelier-prompt.js';
import { KIT_REFERENCE } from '../../src/services/builder/atelier-kit-reference.generated.js';
import { evaluateSpecCheck } from '../../src/services/app/internal/spec-gate.js';
import { handbookTierPath } from '../../src/tool-dispatch/handbook-path.js';
import { FIELD_TYPES, MODEL_STORES } from '../../src/services/app-model/data-model.js';
import { BUILTIN_SKILLS } from '../../src/data/builtin-skills.js';
import { buildAppdevFlowPrompt } from '../../src/services/appdev/flow-prompt.js';
import { handbookForRole } from '../../src/services/handbooks/index.js';

const config = { baseUrl: 'https://node.example', nodeId: 'node-test' } as unknown as AimeatConfig;
const storage = {} as Storage;
const text = async (id: string) => (await atelier2Piece(id, config, storage, null))?.text ?? null;

describe('the Atelier 2 specification', () => {
  it('is one short text that fits one tool result, with nothing left unfilled', async () => {
    const start = (await text('start'))!;
    expect(start.length).toBeLessThan(18_000);
    expect(start).not.toMatch(/\{\{/);
    expect(start).toContain(`spec_token: ${buildAtelier2SpecToken()}`);
  });

  it('serves every section it names, and has no other way in it', async () => {
    const start = (await text('start'))!;
    const named = new Set([...start.matchAll(/build-app-atelier-2\/([a-zA-Z0-9-]+)/g)].map((m) => m[1]!).filter((id) => !['sections'].includes(id) && !/-$/.test(id)));
    for (const s of ATELIER_2_SECTIONS) named.add(s.id);
    named.delete('book'); // the Design Book's map reads the store; the server suite asks it
    for (const id of named) expect(await text(id), id).toBeTruthy();
    // The first specification's order of work is not the order here.
    expect(start).not.toMatch(/BEFORE you write any code|genre-<id>/);
    expect(await text('patterns')).toBeNull();
    expect(await text('no-such')).toBeNull();
  });

  it('names every store and field type a builder chooses from', async () => {
    const start = (await text('start'))!;
    for (const s of MODEL_STORES) expect(start).toContain('`' + s + '`');
    const plain = FIELD_TYPES.filter((t) => ['text', 'longtext', 'number', 'money', 'date', 'datetime', 'yesno', 'choice', 'person', 'picture', 'ref'].includes(t));
    for (const t of plain) expect(start).toContain('`' + t + '`');
  });

  it('has the parts of its own library, which the first specification does not name', async () => {
    expect(KIT_REFERENCE.modelApp!.generation).toBe(2);
    expect(await text('kit-modelApp')).toContain('modelApp');
    expect(await text('kit-records')).toContain('records');
    expect(await text('kit')).toContain('build-app-atelier-2/kit-<name>');
    const full = buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;
    expect(atelierPiece(full, 'kit-modelApp', config.baseUrl)).toBeNull();
    expect(atelierPiece(full, 'kit', config.baseUrl)!.text).not.toContain('`modelApp`');
    expect(atelier2PieceIds()).toContain('kit-modelApp');
  });

  it('has a token of its own, and a publish takes either', () => {
    expect(buildAtelier2SpecToken()).toMatch(/^atelier2-[0-9a-f]{12}$/);
    expect(evaluateSpecCheck(config, { specToken: buildAtelier2SpecToken() }).status).toBe('ok');
    expect(evaluateSpecCheck(config, { specToken: buildAtelierSpecToken(config) }).status).toBe('ok');
    expect(evaluateSpecCheck(config, { specToken: 'atelier2-000000000000' }).status).toBe('stale');
  });

  it('answers a library by the name of its file too', async () => {
    const storage = {} as Storage;
    const short = await atelier2Piece('lib-organism', config, storage, null);
    expect(short?.text.length).toBeGreaterThan(1000);
    expect((await atelier2Piece('lib-aimeat-organism', config, storage, null))?.text).toBe(short!.text);
  });

  it('is reached by its tier over the connector too', () => {
    expect(handbookTierPath('build-app-atelier-2')).toBe('/v1/prompts/build-app-atelier-2/sections/start');
    expect(handbookTierPath('build-app-atelier-2/kit-records')).toBe('/v1/prompts/build-app-atelier-2/sections/kit-records');
    expect(handbookTierPath('build-app-atelier/look')).toBe('/v1/prompts/build-app-atelier/sections/look');
  });

  it('is not named to an AI that cannot connect, which could not read it', () => {
    const pasted = buildAtelierPrompt(config, { delivery: 'paste' }).full;
    expect(buildAtelierPrompt(config).full).toContain('It is made with Atelier 2');
    expect(pasted).not.toContain('It is made with Atelier 2');
    expect(pasted).toContain(buildAtelierSpecToken(config));
  });

  it('is where every starting text sends a new app that keeps records', () => {
    const skill = (n: string) => BUILTIN_SKILLS.find((s) => s.name === n)!.skillMd;
    expect(skill('aimeat-app-builder-atelier-2')).toContain('build-app-atelier-2');
    const first = skill('aimeat-app-builder-atelier');
    expect(first.indexOf('node:aimeat-app-builder-atelier-2')).toBeLessThan(first.indexOf('GET /v1/prompts/build-app-atelier '));
    expect(buildAppdevFlowPrompt(config)).toContain('node:aimeat-app-builder-atelier-2');
    for (const role of ['appdev', 'full'] as const) expect(handbookForRole(role)).toContain('aimeat-app-builder-atelier-2');
    expect(readFileSync(new URL('../../public/llms-full-template.txt', import.meta.url), 'utf8')).toContain('/v1/prompts/build-app-atelier-2');
  });
});
