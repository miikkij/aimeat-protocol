/**
 * @file test/unit/ai-functions/contract.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure parts of AI functions phase 3: the contract fields (payers, runAs, openness,
 *   floor, grants, bindings, quota) and the payment decision (who pays, which model, what a closed
 *   function lets a caller change).
 * @version-history
 *   v1.1.0 — 2026-12-13 — A sold function (phase 5): the sale field, its refusals, and pay "me" refused.
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import { describe, it, expect } from 'vitest';
import { checkDefinition, type AiFunctionDefinition } from '../../../src/services/ai-functions-record/definition.js';
import { payContextFor } from '../../../src/services/ai-functions/internal/pay.js';
import { FunctionRunError } from '../../../src/services/ai-functions-record/run-error.js';
import { periodOf } from '../../../src/services/ai-functions/internal/quota.js';

const base = {
  name: 'rate-offer', version: '1.0.0', title: 'T', summary: 'S', prompt: 'Rate it.',
  input: { type: 'object', properties: { t: { type: 'string' } } }, output: { type: 'object', properties: { s: { type: 'integer' } } },
};
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
const def = (over: Record<string, unknown>): AiFunctionDefinition => {
  const r = checkDefinition({ ...base, ...over });
  if (!r.ok) throw new Error(r.message);
  return r.value;
};

describe('the contract fields', () => {
  it('takes a closed function with its floor, a pinned model, the owner as payer, a quota and a binding', () => {
    const d = def({
      openness: { level: 'closed' }, floor: FLOOR, ai: { provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' },
      payers: { allowed: ['owner'] }, quota: { perCaller: 3, period: 'day' }, visibility: { bindings: [{ app: 'alice/desk.html' }] },
    });
    expect(d.openness).toEqual({ level: 'closed', directCall: false });
    expect(d.payers).toEqual({ allowed: ['owner'], default: 'owner' });
    expect(d.quota).toEqual({ perCaller: 3, period: 'day', overflow: 'refuse' });
    expect(d.ai).toEqual({ provider: 'openrouter', model: 'deepseek/deepseek-v4-flash' });
  });

  it.each([
    [{ openness: { level: 'closed' } }, 'floor'],
    [{ openness: { level: 'closed' }, floor: { ...FLOOR, countries: [] } }, 'countries'],
    [{ payers: { allowed: ['caller'], default: 'owner' } }, 'default'],
    [{ runAs: { allowed: ['owner'] } }, 'ownerScopes'],
    [{ runAs: { allowed: ['app'] } }, 'bind the function'],
    [{ quota: { perCaller: 5 } }, 'nothing to count'],
    [{ visibility: { bindings: [{ app: 'not/an/app' }] } }, 'bindings[0]'],
    [{ visibility: { bindings: [{ app: 'shop app' }] } }, 'bindings[0]'],
    [{ visibility: { grants: ['everyone'] } }, 'grants'],
    [{ ai: { model: 'x' } }, 'go together'],
    [{ openness: { level: 'secret' } }, 'open, adjustable or closed'],
  ])('refuses %j, naming %s', (over, words) => {
    const r = checkDefinition({ ...base, ...over });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(words);
  });

  it('takes a sold function: the buyer alone pays, its price in major units with up to six decimals', () => {
    const d = def({ payers: { allowed: ['buyer'] }, sale: { price: 0.07 }, openness: { level: 'adjustable' } });
    expect(d.payers).toEqual({ allowed: ['buyer'], default: 'buyer' });
    expect(d.sale).toEqual({ price: 0.07, currency: 'EUR' });
    expect(def({ payers: { allowed: ['buyer'] }, sale: { price: 1.234567, currency: 'USD' }, openness: { level: 'closed' }, floor: FLOOR }).sale)
      .toEqual({ price: 1.234567, currency: 'USD' });
  });

  it.each([
    [{ payers: { allowed: ['buyer'] }, openness: { level: 'adjustable' } }, 'function.sale'],
    [{ sale: { price: 0.02 } }, 'set payers { allowed: [buyer] }'],
    [{ payers: { allowed: ['buyer', 'caller'] }, sale: { price: 0.02 } }, 'no other payer'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 0.02 } }, 'Adjustable or Closed'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 0 }, openness: { level: 'adjustable' } }, 'above 0'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 0.0000001 }, openness: { level: 'adjustable' } }, 'six decimals'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 20000 }, openness: { level: 'adjustable' } }, 'at most 10 000'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 1, currency: 'SEK' }, openness: { level: 'adjustable' } }, 'EUR or USD'],
    [{ payers: { allowed: ['buyer'] }, sale: { price: 1 }, openness: { level: 'adjustable' }, quota: { perCaller: 3 } }, 'takes no quota'],
  ])('refuses the sale %j, naming %s', (over, words) => {
    const r = checkDefinition({ ...base, ...over });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(words);
  });

  it('a closed function the author lets anyone call directly says so', () => {
    expect(def({ openness: { level: 'closed', directCall: true }, floor: FLOOR, visibility: { bindings: [{ app: 'alice/desk.html' }] } }).openness.directCall).toBe(true);
  });
});

const callerPay = { payer: 'bob@n', ai: { caller: 'owner' as const }, appId: 'x' };
const codeOf = (fn: () => unknown) => { try { fn(); return 'OK'; } catch (e) { return e instanceof FunctionRunError ? e.code : String(e); } };

describe('who pays and which model', () => {
  it('the owner pays: the owner\'s account, asking as the owner, counted per function', () => {
    const d = def({ payers: { allowed: ['owner'] } });
    const r = payContextFor(d, 'aifn:alice/rate-offer', { ownerGhii: 'alice@n' }, callerPay, {}, false);
    expect(r.payerKind).toBe('owner');
    expect(r.pay).toMatchObject({ payer: 'alice@n', ai: { caller: 'owner' }, appId: 'aifn:alice/rate-offer', reveal: true });
  });

  it('at Open the caller may pay itself and pick a model; at Closed it may do neither', () => {
    const open = def({ payers: { allowed: ['owner'] } });
    expect(payContextFor(open, 'f', { ownerGhii: 'alice@n' }, callerPay, { payMyself: true, model: 'm1' }, false).pay).toMatchObject({ payer: 'bob@n', model: 'm1' });
    const closed = def({ payers: { allowed: ['owner'] }, openness: { level: 'closed' }, floor: FLOOR });
    expect(codeOf(() => payContextFor(closed, 'f', { ownerGhii: 'alice@n' }, callerPay, { payMyself: true }, false))).toBe('OPENNESS_CLOSED');
    expect(codeOf(() => payContextFor(closed, 'f', { ownerGhii: 'alice@n' }, callerPay, { model: 'm1' }, false))).toBe('OPENNESS_CLOSED');
    expect(payContextFor(closed, 'f', { ownerGhii: 'alice@n' }, callerPay, {}, false).pay.reveal).toBe(false);
    expect(payContextFor(closed, 'f', { ownerGhii: 'alice@n' }, callerPay, {}, true).pay.reveal).toBe(true);
  });

  it('at Adjustable the caller picks only from the author\'s list', () => {
    const adj = def({ openness: { level: 'adjustable', models: ['m1', 'm2'] } });
    expect(payContextFor(adj, 'f', { ownerGhii: 'alice@n' }, callerPay, { model: 'm2' }, false).pay.model).toBe('m2');
    expect(codeOf(() => payContextFor(adj, 'f', { ownerGhii: 'alice@n' }, callerPay, { model: 'm9' }, false))).toBe('MODEL_NOT_OFFERED');
  });

  it('a sold function runs on its author\'s key, and pay "me" is refused from outside the owner\'s side', () => {
    // Adjustable, where a caller may otherwise pay for a run itself.
    const sold = def({ payers: { allowed: ['buyer'] }, sale: { price: 0.02 }, openness: { level: 'adjustable' } });
    const r = payContextFor(sold, 'aifn:alice/rate-offer', { ownerGhii: 'alice@n' }, callerPay, {}, false);
    expect(r.payerKind).toBe('buyer');
    expect(r.pay).toMatchObject({ payer: 'alice@n', ai: { caller: 'owner' } });
    expect(codeOf(() => payContextFor(sold, 'f', { ownerGhii: 'alice@n' }, callerPay, { payMyself: true }, false))).toBe('FUNCTION_SOLD');
  });

  it('a quota period is the UTC day or month', () => {
    const at = new Date('2026-12-12T23:30:00Z');
    expect(periodOf('day', at)).toBe('2026-12-12');
    expect(periodOf('month', at)).toBe('2026-12');
  });
});
