/**
 * @file test/unit/validation-details-count.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The 400 a broken body gets names each of a form's own fields and a bounded number of
 *   repeats, and says the real count (models/validation-issues.ts, routes/validate.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/validation-details-count.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U8, F-de01e7e7d6).
 */
import express from 'express';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { validateBody } from '../../src/models/schemas.js';
import { validateRouter } from '../../src/routes/validate.js';
import type { AimeatConfig } from '../../src/config.js';

type Detail = { path: string; code: string };
function app(schema: z.ZodType<unknown>): express.Express {
  const a = express();
  a.use(express.json({ limit: '5mb' }));
  a.post('/x', validateBody(schema, 'n1'), (_req, res) => { res.json({ ok: true }); });
  a.use(validateRouter({ nodeId: 'n1' } as AimeatConfig));
  return a;
}
const post = async (schema: z.ZodType<unknown>, body: object, path = '/x') => {
  const server = app(schema).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, size: text.length, body: JSON.parse(text) as { error: { message: string; details: Detail[] }; data: { valid: boolean; errors: Detail[] } } };
  } finally { server.close(); }
};

describe('the answer to a broken body is bounded', () => {
  it('a long list of wrong items gives some of them and the real count', async () => {
    const r = await post(z.object({ items: z.array(z.string()) }), { items: Array.from({ length: 5000 }, () => 1) });
    expect(r.status).toBe(400);
    expect(r.body.error.details.length).toBeLessThanOrEqual(200);
    expect(r.body.error.details[0].path).toBe('items.0');
    expect(r.body.error.message).toContain('5000');
  });

  it('many unknown fields, and wrong items inside a union, too', async () => {
    const unknown = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`extra${i}`, 1]));
    const a = await post(z.object({ name: z.string() }).strict(), { name: 'x', ...unknown });
    expect(a.body.error.details.length).toBeLessThanOrEqual(200);
    const u = await post(z.object({ v: z.union([z.number(), z.array(z.object({ n: z.string() }))]) }), { v: Array.from({ length: 5000 }, () => ({ n: 1 })) });
    expect(u.body.error.details.length).toBeLessThanOrEqual(200);
    expect(u.size).toBeLessThan(60_000);
  });

  it('POST /v1/validate, too', async () => {
    const r = await post(z.object({}), { method: 'POST', endpoint: '/v1/agents', body: { capabilities: Array.from({ length: 5000 }, () => 1) } }, '/v1/validate');
    expect(r.status).toBe(200);
    expect(r.body.data.valid).toBe(false);
    expect(r.body.data.errors.length).toBeLessThanOrEqual(200);
  });
});

describe('what keeps working', () => {
  it('each field of a form gets its own message, after a long list too', async () => {
    const fields = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${i}`, z.string()]));
    const r = await post(z.object({ items: z.array(z.string()), ...fields }), { items: Array.from({ length: 5000 }, () => 1) });
    const paths = r.body.error.details.map(d => d.path);
    for (let i = 0; i < 60; i++) expect(paths).toContain(`f${i}`);
  });

  it('a short answer is unchanged', async () => {
    const r = await post(z.object({ rows: z.array(z.object({ name: z.string() })), title: z.string() }).strict(), { rows: [{}, { name: 2 }], other: 1 });
    expect(r.body.error.details.map(d => `${d.path} ${d.code}`)).toEqual(['rows.0.name required', 'rows.1.name invalid_type', 'title required', 'other unknown_field']);
    expect(r.body.error.message).toContain('4');
  });
});
