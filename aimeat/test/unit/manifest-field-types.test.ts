/**
 * @file test/unit/manifest-field-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fields of an extension manifest and of a cortex manifest that were stored with the
 *   type the YAML gave them (security review portion 98, V4-9 and V4-10).
 *
 *   EXTENSION: `limits`, `required_apis` and `federation` were cast. `timeout_ms: abc` was stored as no
 *   number, so the sandbox gave its minimum and nobody was told; `required_apis: 5` made the operator's
 *   page for that extension fail. A manifest of white space alone, a plan that is null and a script
 *   named as a property every object has threw inside the builder, and the route answered 500.
 *   CORTEX: `description`, `author`, `shortName`, `labels`, `tags`, `license` and `aimeatCompat` were
 *   cast, and an object among them failed in storage.
 *
 *   Uses kept: a manifest without these fields takes the node's values, a quoted number is a number,
 *   an extension that makes no calls writes 0, `federation: false` says it is not advertised, null is
 *   absent, and numbers in tags and labels are text.
 * @usage cd aimeat && pnpm exec vitest run test/unit/manifest-field-types.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect } from 'vitest';
import { stringify } from 'yaml';
import { buildExtensionRecordFromManifest } from '../../src/services/extension/manifest.js';
import { sandboxLimits } from '../../src/services/extension/internal/ctx.js';
import { parseCortexManifest } from '../../src/services/cortex-record/manifest.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';

const config = { ...loadConfig().config, extensionMaxMemoryMb: 64, extensionTimeoutMs: 5000, extensionMaxApiCalls: 50 } as AimeatConfig;
const HAN = '我能吞下玻璃而不傷身體';
const MIXED = `${HAN} مرحبا بالعالم 👩‍👩‍👧‍👦 𠜎`;
const CODE = 'export default async function(){ return {}; }';
/** The last one has no text form: a message that puts it in a template throws. */
const WRONG: unknown[] = [5, true, 'word', [], [[1]], [null], {}, { a: { b: 1 } }, { toString: 1, valueOf: 1 }];

const baseExt = {
  metadata: { name: 'typed-ext', version: '1.0.0', description: MIXED, author: 'alice' },
  actions: [{ id: 'run', method: 'POST', path: '/run', script: 'run.js' }],
};
const build = (extra: Record<string, unknown> = {}, scripts: Record<string, string> = { 'run.js': CODE }) =>
  buildExtensionRecordFromManifest(stringify({ ...baseExt, ...extra }), scripts, config, 'alice', '2026-12-30T00:00:00.000Z');
const built = (extra: Record<string, unknown> = {}) => {
  const r = build(extra);
  if (!r.ok) throw new Error(r.message);
  return r.record;
};
const refused = (field: string) => ({ ok: false, status: 400, code: 'INVALID_MANIFEST', message: expect.stringContaining(field) });

describe('an extension manifest\'s limits, required_apis and federation', () => {
  it.each(['memory_mb', 'timeout_ms', 'max_api_calls'])('limits.%s that is no number is refused by name', (field) => {
    for (const value of ['abc', '', ' ', true, [5], { a: 1 }, NaN, -1, '-1', 'Infinity', Infinity]) {
      expect(build({ limits: { [field]: value } }), JSON.stringify(value)).toEqual(refused(`limits.${field}`));
    }
  });

  it('limits that are no map are refused', () => {
    for (const value of [5, 'word', [1], true]) expect(build({ limits: value })).toEqual(refused('limits'));
  });

  it('required_apis that is no list of texts is refused', () => {
    for (const value of [5, 'memory', { memory: true }, true, [5], [null], ['memory', { a: 1 }], [['memory']]]) {
      expect(build({ required_apis: value }), JSON.stringify(value)).toEqual(refused('required_apis'));
    }
  });

  it('federation with other types is refused by name', () => {
    for (const value of [5, 'word', [1], true]) expect(build({ federation: value })).toEqual(refused('federation'));
    for (const value of ['yes', 1, [], {}]) expect(build({ federation: { advertise: value } })).toEqual(refused('federation.advertise'));
    for (const value of [5, 'word', {}, [5], [null]]) expect(build({ federation: { capabilities: value } })).toEqual(refused('federation.capabilities'));
  });

  it('a manifest without them takes the node\'s values, and null is absent', () => {
    const expected = { requiredApis: [], limits: { memoryMb: 64, timeoutMs: 5000, maxApiCalls: 50 }, federation: { advertise: false, capabilities: [] } };
    expect(built()).toMatchObject(expected);
    expect(built({ limits: null, required_apis: null, federation: null })).toMatchObject(expected);
    expect(built({ limits: { timeout_ms: null }, federation: { advertise: null, capabilities: null } })).toMatchObject(expected);
    expect(built({ federation: false })).toMatchObject(expected);
  });

  it('declared values are kept up to the node\'s maximum, a quoted number and 0 included', () => {
    expect(built({ limits: { memory_mb: 16, timeout_ms: '3000', max_api_calls: 0 } }).limits).toEqual({ memoryMb: 16, timeoutMs: 3000, maxApiCalls: 0 });
    const over = built({ limits: { memory_mb: 9999, timeout_ms: 60_000, max_api_calls: 1000 } }).limits;
    expect(over).toEqual({ memoryMb: 64, timeoutMs: 5000, maxApiCalls: 50 });
    expect(sandboxLimits(over, config)).toEqual(over);
    expect(built({ required_apis: ['memory', HAN], federation: { advertise: true, capabilities: ['news.read', HAN] } }))
      .toMatchObject({ requiredApis: ['memory', HAN], federation: { advertise: true, capabilities: ['news.read', HAN] } });
  });
});

describe('an extension manifest the builder could not read', () => {
  it('white space, a bare word and a list are refused as a manifest', () => {
    for (const text of ['   ', '\n\t \n', 'null', '~', '5', 'word', '- a\n- b']) {
      expect(buildExtensionRecordFromManifest(text, { 'run.js': CODE }, config, 'alice', '2026-12-30T00:00:00.000Z'), JSON.stringify(text)).toEqual(refused('manifest'));
    }
  });

  it('a script named as a property every object has is a missing script, and one sent under that name is installed', () => {
    const named = (script: string) => ({ actions: [{ ...baseExt.actions[0], script }] });
    for (const script of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(build(named(script)), script).toMatchObject({ ok: false, status: 400, code: 'MISSING_SCRIPT', message: expect.stringContaining(script) });
    }
    expect(build(named('constructor'), { constructor: CODE } as unknown as Record<string, string>)).toMatchObject({ ok: true, record: { actions: [{ scriptContent: CODE }] } });
  });

  it('a script that is no text is refused by name', () => {
    for (const code of [5, true, ['a'], { a: 1 }, { toString: 1 }]) {
      expect(build({}, { 'run.js': code } as unknown as Record<string, string>), JSON.stringify(code)).toEqual(refused('run.js'));
    }
  });

  it('a plan that is no map is refused by name', () => {
    const plans = (value: unknown) => ({ actions: [{ ...baseExt.actions[0], commercial: { payMoney: { amount: 1000, currency: 'EUR' }, plans: value } }] });
    for (const value of [[null], [5], [['a']]]) expect(build(plans(value))).toEqual(refused('plan'));
  });

  it('no wrong type in any top-level or metadata field throws', () => {
    const top = ['metadata', 'actions', 'limits', 'required_apis', 'federation', 'config', 'instances', 'workspace', 'provides', 'capabilities', 'uses_secrets', 'person_data', 'network', 'schedules'];
    for (const field of top) for (const value of [null, ...WRONG]) expect(build({ [field]: value }), `${field} ${JSON.stringify(value)}`).toHaveProperty('ok');
    for (const field of Object.keys(baseExt.metadata)) for (const value of [null, ...WRONG]) {
      expect(build({ metadata: { ...baseExt.metadata, [field]: value } })).toHaveProperty('ok');
    }
    for (const field of ['id', 'method', 'path', 'script', 'input', 'output', 'public', 'decision', 'tollMorsels', 'commercial']) for (const value of [null, ...WRONG]) {
      expect(build({ actions: [{ ...baseExt.actions[0], [field]: value }] }), `${field} ${JSON.stringify(value)}`).toHaveProperty('ok');
    }
    for (const field of ['id', 'action', 'cron', 'timezone', 'input']) for (const value of [null, ...WRONG]) {
      expect(build({ schedules: [{ id: 'nightly', action: 'run', cron: '0 3 * * *', [field]: value }] }), `${field} ${JSON.stringify(value)}`).toHaveProperty('ok');
    }
    for (const value of [null, ...WRONG]) {
      expect(build({ uses_secrets: [{ name: 'KEY', hosts: [value], why: 'x' }] })).toHaveProperty('ok');
      expect(build({ capabilities: ['network'], network: { hosts: [value] } })).toHaveProperty('ok');
    }
  });

  it('a name with no text form is refused by name', () => {
    expect(build({ metadata: { ...baseExt.metadata, name: { toString: 1 } } })).toEqual(refused('metadata.name'));
  });
});

const baseCortex = {
  apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension',
  metadata: { name: 'alice/typed', namespace: 'alice' } as Record<string, unknown>,
  spec: { version: '1.0.0', components: [{ type: 'prompt', name: 'hello', content: MIXED }] } as Record<string, unknown>,
};
const cortex = (metadata: Record<string, unknown> = {}, spec: Record<string, unknown> = {}) =>
  parseCortexManifest(stringify({ ...baseCortex, metadata: { ...baseCortex.metadata, ...metadata }, spec: { ...baseCortex.spec, ...spec } }), 'alice');
const cortexRefused = (field: string) => ({ ok: false, errors: [expect.stringContaining(field)] });

describe('a cortex manifest\'s own fields', () => {
  it.each(['shortName', 'description', 'author'])('metadata.%s that is no text is refused by name', (field) => {
    for (const value of [[HAN], { a: 1 }, true]) expect(cortex({ [field]: value }), JSON.stringify(value)).toMatchObject(cortexRefused(`metadata.${field}`));
  });

  it.each(['description', 'author', 'license', 'aimeatCompat'])('spec.%s that is no text is refused by name', (field) => {
    for (const value of [[HAN], { a: 1 }, true]) expect(cortex({}, { [field]: value }), JSON.stringify(value)).toMatchObject(cortexRefused(`spec.${field}`));
  });

  it('labels and tags of other types are refused by name', () => {
    for (const value of [5, 'word', ['a'], true, { a: { b: 1 } }, { a: ['b'] }]) expect(cortex({ labels: value }), JSON.stringify(value)).toMatchObject(cortexRefused('metadata.labels'));
    for (const value of [[{ a: 1 }], [['a']], ['a', { toString: 1 }]]) expect(cortex({ tags: value }), JSON.stringify(value)).toMatchObject(cortexRefused('metadata.tags'));
  });

  it('tags that are no list are left out as before, and the installer is told', () => {
    for (const value of [5, 'news', { a: 1 }]) {
      expect(cortex({ tags: value })).toMatchObject({ ok: true, extension: { tags: [] }, warnings: [expect.stringContaining('metadata.tags')] });
    }
  });

  it('no wrong type in any field of the manifest or of a component throws', () => {
    const parse = (doc: Record<string, unknown>) => parseCortexManifest(stringify({ ...baseCortex, ...doc }), 'alice');
    for (const value of [null, ...WRONG]) {
      for (const field of ['apiVersion', 'kind', 'metadata', 'spec']) expect(parse({ [field]: value })).toHaveProperty('ok');
      for (const field of ['name', 'namespace', 'visibility']) expect(cortex({ [field]: value })).toHaveProperty('ok');
      for (const field of ['version', 'components']) expect(cortex({}, { [field]: value })).toHaveProperty('ok');
      const full: Record<string, Record<string, unknown>> = {
        prompt: { name: 'a', content: 'b', variables: ['c'] },
        schema: { name: 'a', key_pattern: 'a.b', apply_to: 'exact', schema: { type: 'object' } },
        action: { name: 'a', description: 'b', input_schema: { type: 'object' } },
        'board-template': { name: 'a', title: 'b', description: 'c', visibility: 'public', seed_posts: [{ title: 't', body: 'b' }] },
        ontology: { name: 'a', description: 'b', concepts: { c: { label: 'd' } } },
        'seed-data': { entries: [{ key: 'a', value: 1 }] },
        lib: { name: 'a', filename: 'a.js', asset: false, exports: ['x'], api_surface: 'x()' },
      };
      for (const [type, fields] of Object.entries(full)) for (const field of ['type', ...Object.keys(fields)]) {
        expect(cortex({}, { components: [{ type, ...fields, [field]: value }] }), `${type}.${field} ${JSON.stringify(value)}`).toHaveProperty('ok');
      }
    }
  });

  it('a component\'s description and prompt variables of another type are refused by name', () => {
    const part = (component: Record<string, unknown>) => cortex({}, { components: [component] });
    expect(part({ type: 'board-template', name: 'a', title: 'b', description: { a: 1 } })).toMatchObject(cortexRefused('components[0]: description'));
    expect(part({ type: 'ontology', name: 'a', concepts: {}, description: [1] })).toMatchObject(cortexRefused('components[0]: description'));
    expect(part({ type: 'prompt', name: 'a', content: 'b', variables: [{ a: 1 }] })).toMatchObject(cortexRefused('components[0]: variables'));
    expect(part({ type: 'prompt', name: 'a', content: 'b', variables: ['topic', HAN] })).toMatchObject({ ok: true, extension: { components: [{ variables: ['topic', HAN] }] } });
  });

  it('every wrong field is named in one answer', () => {
    const r = cortex({ description: { a: 1 }, tags: [{ a: 1 }] }, { license: [1] });
    expect(r.errors).toEqual([expect.stringContaining('metadata.tags'), expect.stringContaining('metadata.description'), expect.stringContaining('spec.license')]);
  });

  it('a manifest without them, or with null, reads as before', () => {
    const expected = { ok: true, extension: { shortName: 'typed', description: '', author: '', tags: [], labels: {} } };
    expect(cortex()).toMatchObject(expected);
    expect(cortex({ shortName: null, description: null, author: null, tags: null, labels: null }, { license: null, aimeatCompat: null })).toMatchObject(expected);
  });

  it('text of any script is kept, spec answers for metadata, and numbers become text', () => {
    expect(cortex({ description: MIXED, author: HAN, tags: [HAN, 2026, null, false], labels: { tier: 1, live: true, [HAN]: MIXED } }).extension)
      .toMatchObject({ description: MIXED, author: HAN, tags: [HAN, '2026', 'false'], labels: { tier: '1', live: 'true', [HAN]: MIXED } });
    expect(cortex({}, { description: MIXED, author: HAN, license: 'MIT', aimeatCompat: 4.5 }).extension)
      .toMatchObject({ description: MIXED, author: HAN, license: 'MIT', aimeatCompat: '4.5' });
  });

  it('a manifest with numbers in its description and tags is stored and read back', async () => {
    const storage = new SqliteStorage(':memory:');
    const r = cortex({ description: 2026, tags: [1, 2] });
    await storage.createCortexExtension(r.extension!);
    expect(await storage.getCortexExtension('alice/typed')).toMatchObject({ description: '2026', tags: ['1', '2'] });
  });
});
