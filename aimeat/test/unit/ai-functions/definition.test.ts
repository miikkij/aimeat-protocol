/**
 * @file test/unit/ai-functions/definition.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure parts of AI functions: the definition check (the phase-1 bounds and the
 *   refusal of fields later phases enforce), the semver order, the function id, the parse of a
 *   model's answer, the cache's input hash and the call log's field names.
 * @version-history
 *   v1.4.0 — 2026-12-13 — The buyer payer leaves the later-phase list: a sold function is taken now (phase 5,
 *     contract.test.ts covers its refusals). The test's setup no longer matched the product.
 *   v1.3.0 — 2026-12-12 — externalContent leaves the later-phase list (phase 4, compliance.test.ts).
 *   v1.2.0 — 2026-12-12 — The phase-3 fields leave the later-phase list; the defaults include the contract (contract.test.ts covers it).
 *   v1.1.0 — 2026-12-12 — `calls` and a workflow or extension body are phase 2's and leave the later-phase list (chain.test.ts covers them).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import { describe, it, expect } from 'vitest';
import { checkDefinition, compareSemver, functionRef, parseFunctionRef, LIMITS } from '../../../src/services/ai-functions-record/definition.js';
import { parseOutput, pickVersion } from '../../../src/services/ai-functions/run.js';
import { inputHash, cacheKeyOf } from '../../../src/services/ai-functions/internal/cache.js';
import { fieldNamesOf } from '../../../src/services/ai-functions/log-input.js';

const base = {
  name: 'rate-offer', version: '1.0.0', title: 'Pisteytä tarjous', summary: 'Rates an offer.',
  prompt: 'Rate it.',
  input: { type: 'object', properties: { offer_text: { type: 'string' } } },
  output: { type: 'object', required: ['score'], properties: { score: { type: 'integer' } } },
};

describe('checkDefinition', () => {
  it('takes a phase-1 definition and fills the defaults', () => {
    const r = checkDefinition(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.body).toEqual({ kind: 'prompt', prompt: 'Rate it.' });
    expect(r.value.ai).toEqual({});
    expect(r.value.cache).toEqual({ ttlSeconds: 0 });
    expect(r.value.openness).toEqual({ level: 'open', directCall: true });
    expect(r.value.payers).toEqual({ allowed: ['caller'], default: 'caller' });
    expect(r.value.runAs).toEqual({ allowed: ['caller'], default: 'caller', ownerScopes: [] });
    expect(r.value.visibility).toEqual({ grants: [], bindings: [] });
  });

  it('reads the contract from the capability fields when the function leaves them out', () => {
    const { input, output, summary, ...rest } = base;
    const r = checkDefinition(rest, { inputSchema: input, outputSchema: output, summary });
    expect(r.ok).toBe(true);
  });

  it.each([
    [{ name: 'A' }, 'function.name'],
    [{ name: 'x' }, 'function.name'],
    [{ version: 'v1' }, 'function.version'],
    [{ version: '01.0.0' }, 'function.version'],
    [{ output: { type: 'array' } }, 'function.output.type'],
    [{ input: { type: 'object', properties: { a: { type: 'nope' } } } }, 'function.input'],
    [{ prompt: '' }, 'function.prompt'],
    [{ prompt: 'x'.repeat(LIMITS.promptChars + 1) }, 'function.prompt'],
    [{ cache: { ttlSeconds: -1 } }, 'function.cache'],
    [{ cache: { ttlSeconds: LIMITS.cacheTtlMaxSeconds + 1 } }, 'function.cache'],
    [{ ai: { role: 'has space' } }, 'function.ai.role'],
    [{ ai: { maxOutputTokens: 5 } }, 'function.ai.maxOutputTokens'],
    [{ tags: ['a', 7] }, 'function.tags'],
  ])('refuses %j naming %s', (patch, field) => {
    const r = checkDefinition({ ...base, ...patch });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.message).toContain(field);
    }
  });

  // The fields of phase 3 (payers, runAs, openness, visibility) and the sold function of phase 5 are
  // taken now (contract.test.ts): a buyer payer without its price is an ordinary field error.
  it('refuses a buyer payer without a sale as a field error, no longer as a later phase', () => {
    const r = checkDefinition({ ...base, payers: { allowed: ['buyer'] }, openness: { level: 'adjustable' } });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.code).not.toBe('NOT_YET_SUPPORTED'); expect(r.message).toContain('function.sale'); }
  });

  it('takes the phase-1 defaults of the later-phase fields when they are spelled out', () => {
    const r = checkDefinition({ ...base, openness: { level: 'open' }, payers: { allowed: ['caller'], default: 'caller' }, runAs: { allowed: ['caller'] }, externalContent: false, calls: [] });
    expect(r.ok).toBe(true);
  });

  it('refuses a schema too large to keep', () => {
    const props: Record<string, unknown> = {};
    for (let i = 0; i < 2000; i++) props[`field_${i}`] = { type: 'string', description: 'x'.repeat(10) };
    const r = checkDefinition({ ...base, input: { type: 'object', properties: props } });
    expect(r.ok).toBe(false);
  });
});

describe('ids and versions', () => {
  it('orders semantic versions numerically', () => {
    expect(compareSemver('1.10.0', '1.9.9')).toBe(1);
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('0.9.0', '1.0.0')).toBe(-1);
  });

  it('round-trips a function id and refuses anything else', () => {
    expect(parseFunctionRef(functionRef('alice', 'rate-offer'))).toEqual({ ownerName: 'alice', name: 'rate-offer' });
    expect(parseFunctionRef('ext:alice:x')).toBeNull();
    expect(parseFunctionRef('aifn:alice/Rate')).toBeNull();
    expect(parseFunctionRef('aifn:alice/rate-offer/extra')).toBeNull();
  });

  it('runs the pinned version when kept and refuses one that is not', () => {
    const def = (checkDefinition(base) as { ok: true; value: any }).value;
    const rec = { spec: 'aimeat.ai-function/v1' as const, name: 'rate-offer', ownerGhii: 'alice@n', current: '1.1.0', createdAt: '', updatedAt: '',
      versions: [{ version: '1.1.0', def: { ...def, version: '1.1.0' }, publishedAt: '', publishedBy: '' }, { version: '1.0.0', def, publishedAt: '', publishedBy: '' }] };
    expect(pickVersion(rec).version).toBe('1.1.0');
    expect(pickVersion(rec, '1.0.0').version).toBe('1.0.0');
    expect(() => pickVersion(rec, '2.0.0')).toThrow(/not kept/);
  });
});

describe('parseOutput', () => {
  it.each([
    ['{"score": 3}', { score: 3 }],
    ['```json\n{"score": 3}\n```', { score: 3 }],
    ['Here it is: {"score": 3} done', { score: 3 }],
  ])('reads %s', (content, value) => {
    const r = parseOutput(content);
    expect(r).toEqual({ ok: true, value });
  });

  it.each(['no json here', '[1, 2]', '{"score": }', ''])('says why %j is no object', (content) => {
    const r = parseOutput(content);
    expect(r.ok).toBe(false);
  });
});

describe('cache keys', () => {
  it('hashes an input the same whatever the key order, and different values differently', () => {
    expect(inputHash({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(inputHash({ b: { d: [1, 2], c: 2 }, a: 1 }));
    expect(inputHash({ a: 1 })).not.toBe(inputHash({ a: 2 }));
    expect(inputHash({ a: [1, 2] })).not.toBe(inputHash({ a: [2, 1] }));
  });

  it('keeps one cache record per caller and function', () => {
    expect(cacheKeyOf('a#alice@n', 'aifn:alice/x')).not.toBe(cacheKeyOf('b#alice@n', 'aifn:alice/x'));
    expect(cacheKeyOf('a#alice@n', 'aifn:alice/x')).not.toBe(cacheKeyOf('a#alice@n', 'aifn:alice/y'));
    expect(cacheKeyOf('a#alice@n', 'aifn:alice/x')).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('fieldNamesOf', () => {
  it('keeps the names, never the values', () => {
    const logged = fieldNamesOf({ offer_text: 'secret offer', price: 12 });
    expect(logged).toEqual({ fields: ['offer_text', 'price'] });
    expect(JSON.stringify(logged)).not.toContain('secret');
  });

  it('keeps nothing of a value that is no object', () => {
    expect(fieldNamesOf('text')).toEqual({});
    expect(fieldNamesOf([1, 2])).toEqual({});
  });
});
