/**
 * @file test/unit/service-manifest-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The service integrations (MSM) and the data descriptions (CSM, with their kept versions) of
 *   an erased account stay for the others who use them, without the account's name in `registeredBy`. The
 *   next holder of the name has no right to them, the operator still removes them, and another account's
 *   are as they were. A registration or a new version that crosses the erasure leaves no name either. On
 *   SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/service-manifest-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, now, NODE, type Held, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import { msmRouter } from '../../src/routes/msm.js';
import { csmRouter } from '../../src/routes/csm.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createCsmAs, updateCsmAs } from '../../src/services/csm/csm-service.js';
import { registerComponent } from '../../src/services/component/registrar.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

requirePostgresWhenAsked('service-manifest-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.test', msmInstallRole: 'owner' } as AimeatConfig;
const PSEUDONYM = /^erased:[0-9a-f]{24}(\.\d+)?$/;

const csmYaml = (name: string, field = 'temperature') => `csm: "1.0"
service:
  name: ${name}
  type: data
  description: Sensor rows
data_schema:
  required:
    ${field}: { type: number }
`;
const msmBody = (name: string) => ({
  version: '1.0', service: { name, description: 'Weather', category: 'data', tags: [] }, auth: { type: 'none' },
  actions: [{
    id: 'today', displayName: 'Today', description: 'The weather today', endpoint: { method: 'GET', url: 'https://weather.test/today' },
    input: {}, output: { celsius: { type: 'number' } },
  }],
});
const callerOf = (s: TestStorage, name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, s);

/** One request to the MSM and CSM routes as the signed-in owner `as`; nobody is signed in without it. */
async function call(s: TestStorage, as: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; code?: string; text: string }> {
  const app = express();
  app.use(express.json());
  const roles = (as && (await s.getOwner(as))?.roles) || ['owner'];
  if (as) app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: as, owner: as, node: NODE, roles, scopes: [] }; next(); });
  app.use(msmRouter(config, s));
  app.use(csmRouter(config, s));
  app.use(errorHandler(NODE));
  const server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', () => r()); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, code: (JSON.parse(text) as { error?: { code?: string } }).error?.code, text };
  } finally { await new Promise(r => { server.close(r); }); }
}

/** An MSM, a CSM with one kept version, and a private CSM, all registered by `name`. */
async function seed(s: TestStorage, name: string): Promise<{ msm: string; csm: string; hidden: string }> {
  const msm = `weather-${randomUUID().slice(0, 8)}`;
  expect((await call(s, name, 'POST', '/v1/msm', msmBody(msm))).status).toBe(201);
  const caller = callerOf(s, name);
  expect((await createCsmAs({ storage: s, config }, caller, { yaml: csmYaml('sensor'), visibility: 'public' })).status).toBe(201);
  expect((await createCsmAs({ storage: s, config }, caller, { yaml: csmYaml('hidden'), visibility: 'private' })).status).toBe(201);
  expect((await updateCsmAs({ storage: s, config }, caller, `${name}.sensor`, { yaml: csmYaml(`${name}.sensor`, 'humidity'), expected_version: 1 })).status).toBe(200);
  return { msm, csm: `${name}.sensor`, hidden: `${name}.hidden` };
}

/** Who each record of the seed names as the one that registered it. */
async function registrants(s: TestStorage, r: { msm: string; csm: string; hidden: string }): Promise<Record<string, string | undefined>> {
  return {
    msm: (await s.getMsm(r.msm))?.registeredBy, csm: (await s.getCsm(r.csm))?.registeredBy, hidden: (await s.getCsm(r.hidden))?.registeredBy,
    version: (await s.getCsmVersion(r.csm, 1))?.registeredBy,
  };
}

async function clear(s: TestStorage, ...rows: Array<{ msm: string; csm: string; hidden: string }>): Promise<void> {
  for (const r of rows) {
    await s.deleteMsm(r.msm);
    for (const c of [r.csm, r.hidden]) { await s.deleteSchema(`csm.${c}`); await s.deleteCsm(c); }
  }
}

const takeName = (s: TestStorage, name: string, roles: string[] = ['owner']) =>
  s.createOwner({ name, displayName: 'Another person', publicKey: 'pk2', roles, createdAt: now() });

describe.each(names)('the service manifests of an erased account: %s', which => {
  it('stay, and no record or kept version names the person; another account\'s are as they were', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const hers = await seed(s, p.alice);
    const his = await seed(s, p.bob);
    await eraseOwner(s, NODE, p.alice, config);

    for (const [what, by] of Object.entries(await registrants(s, hers))) expect.soft(by, what).toMatch(PSEUDONYM);
    expect(await registrants(s, his)).toEqual({ msm: p.bob, csm: p.bob, hidden: p.bob, version: p.bob });
    // The content still serves whoever uses it, and the public answers name nobody as the registrant.
    for (const path of [`/v1/msm/${hers.msm}`, '/v1/msm', `/v1/csm/${hers.csm}`, '/v1/csm', `/v1/csm/${hers.csm}/versions`, `/v1/csm/${hers.csm}/versions/1`]) {
      const read = await call(s, null, 'GET', path);
      expect.soft(read.status, path).toBe(200);
      expect.soft(read.text, path).not.toContain(`"registered_by":"${p.alice}"`);
    }
    await clear(s, hers, his);
  });

  it('the next holder of the name neither reads the private one nor changes or removes any; the operator removes them', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const hers = await seed(s, p.alice);
    await eraseOwner(s, NODE, p.alice, config);
    await takeName(s, p.alice);
    const op = `op${randomUUID().slice(0, 8)}`;
    await takeName(s, op, ['owner', 'operator']);

    expect((await call(s, p.alice, 'GET', `/v1/csm/${hers.hidden}`)).status).toBe(404);
    const edit = await updateCsmAs({ storage: s, config }, callerOf(s, p.alice), hers.csm, { yaml: csmYaml(hers.csm, 'pressure'), expected_version: 2 });
    expect(edit).toMatchObject({ ok: false, status: 403, code: 'FORBIDDEN' });
    expect((await s.getCsm(hers.csm))?.version).toBe(2);
    expect(await call(s, p.alice, 'DELETE', `/v1/csm/${hers.csm}`)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(await s.getCsm(hers.csm)).not.toBeNull();
    expect(await call(s, p.alice, 'DELETE', `/v1/msm/${hers.msm}`)).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    expect(await s.getMsm(hers.msm)).not.toBeNull();

    // The operator's pass takes a record whose registrant is a pseudonym, and nothing of it reaches the new account.
    expect((await call(s, op, 'DELETE', `/v1/msm/${hers.msm}`)).status).toBe(200);
    expect(await s.getMsm(hers.msm)).toBeNull();
    for (const csm of [hers.csm, hers.hidden]) {
      expect((await call(s, op, 'DELETE', `/v1/csm/${csm}`)).status).toBe(200);
      expect(await s.getCsm(csm)).toBeNull();
    }
    expect(await s.listAccountEvents({ ownerGhii: `${p.alice}@${NODE}`, kind: 'operator_acted' })).toEqual([]);
  });

  it('use kept: the account that registered them changes and removes them, also after another account is erased', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const his = await seed(s, p.bob);
    await eraseOwner(s, NODE, p.alice, config);
    const edit = await updateCsmAs({ storage: s, config }, callerOf(s, p.bob), his.csm, { yaml: csmYaml(his.csm, 'pressure'), expected_version: 2 });
    expect(edit.status).toBe(200);
    expect((await s.getCsmVersion(his.csm, 2))?.registeredBy).toBe(p.bob);
    expect((await call(s, p.bob, 'GET', `/v1/csm/${his.hidden}`)).status).toBe(200);
    for (const path of [`/v1/csm/${his.csm}`, `/v1/csm/${his.hidden}`, `/v1/msm/${his.msm}`]) expect((await call(s, p.bob, 'DELETE', path)).status, path).toBe(200);
    expect(Object.values(await registrants(s, his)).filter(Boolean)).toEqual([]);
  });
});

// ── A write that crosses the erasure ───────────────────────────────────────

/** Every record or lock of the write that names `name` in the column that says whose it is. */
async function naming(s: TestStorage, msm: string, csm: string, name: string): Promise<string[]> {
  const found = {
    msm: (await s.getMsm(msm))?.registeredBy, csm: (await s.getCsm(csm))?.registeredBy,
    versions: (await s.listCsmVersions(csm)).map(v => v.registeredBy), lock: (await s.getSchema(`csm.${csm}`, 'prefix'))?.lockedBy,
  };
  return Object.entries(found).filter(([, v]) => [v].flat().includes(name)).map(([k]) => k);
}

interface Writer {
  name: string;
  /** What has to be there first. */
  before?: (s: TestStorage, p: People) => Promise<unknown>;
  run: (s: TestStorage, p: People, msm: string) => Promise<unknown>;
  /** The storage calls to stop it at: a read after it started, and its insert. */
  read?: [keyof TestStorage & string];
  insert: keyof TestStorage & string;
}
const component = (type: 'csm' | 'msm') => (s: TestStorage, p: People, msm: string) => registerComponent(s, {
  config, componentId: type, type, registeredAs: type === 'csm' ? `${p.alice}.sensor` : msm, label: 'Kit',
  content: JSON.stringify(type === 'csm' ? { service: { type: 'data' } } : msmBody(msm)),
  owner: p.alice, ownerGaii: p.aliceGhii, packageName: 'kit', packageDescription: 'A kit',
});
const WRITERS: Writer[] = [
  { name: 'a new CSM', read: ['getCsm'], insert: 'createCsm', run: (s, p) => createCsmAs({ storage: s, config }, callerOf(s, p.alice), { yaml: csmYaml('sensor') }) },
  {
    name: 'a new version of a CSM', read: ['getSchema'], insert: 'replaceCsmVersion',
    before: (s, p) => createCsmAs({ storage: s, config }, callerOf(s, p.alice), { yaml: csmYaml('sensor') }),
    run: (s, p) => updateCsmAs({ storage: s, config }, callerOf(s, p.alice), `${p.alice}.sensor`, { yaml: csmYaml(`${p.alice}.sensor`, 'humidity'), expected_version: 1 }),
  },
  { name: 'a new MSM', read: ['getMsm'], insert: 'createMsm', run: (s, p, msm) => call(s, p.alice, 'POST', '/v1/msm', msmBody(msm)) },
  { name: 'a CSM of a package', insert: 'createCsm', run: component('csm') },
  { name: 'an MSM of a package', insert: 'createMsm', run: component('msm') },
];

/** What the write answered: its result, or the code it was refused with. */
const answerOf = (work: Promise<unknown>): Promise<unknown> => work.then(
  r => (r as { code?: string }).code ?? (r as { status?: number }).status ?? (r as { success?: boolean }).success ?? 'stored',
  (e: unknown) => (e as { code?: string }).code ?? String(e));

/**
 * Erase alice while the write is stopped. At a read it holds no account, so the whole erasure runs first
 * (`whole`); at its insert it does, and the erasure waits for it.
 */
async function crossing(s: TestStorage, p: People, held: Held, work: Promise<unknown>, whole = false): Promise<unknown> {
  const answer = answerOf(work);
  try {
    await held.began;
    const erased = eraseOwner(s, NODE, p.alice, config);
    await (whole ? erased : settledOrWaiting(erased));
    held.release();
    const [said] = await Promise.all([answer, erased]);
    return said;
  } finally { held.restore(); }
}

describe.each(names)('a manifest written beside the erasure of its account: %s', which => {
  it.each(WRITERS)('$name stopped at its insert leaves no record or lock in the erased name', async w => {
    const s = storageOf(which);
    const p = await people(s);
    const msm = `weather-${randomUUID().slice(0, 8)}`;
    await w.before?.(s, p);
    const held = holdFirst(s, w.insert, 'before');
    await crossing(s, p, held, w.run(s, p, msm));
    expect(await naming(s, msm, `${p.alice}.sensor`, p.alice)).toEqual([]);
    await clear(s, { msm, csm: `${p.alice}.sensor`, hidden: `${p.alice}.hidden` });
  });

  it.each(WRITERS.filter(w => w.read))('$name stopped at a read answers that the account is gone and stores nothing', async w => {
    const s = storageOf(which);
    const p = await people(s);
    const msm = `weather-${randomUUID().slice(0, 8)}`;
    await w.before?.(s, p);
    const held = holdFirst(s, w.read![0], 'after');
    expect(await crossing(s, p, held, w.run(s, p, msm), true)).toBe('ACCOUNT_GONE');
    expect(await naming(s, msm, `${p.alice}.sensor`, p.alice)).toEqual([]);
    expect(await s.getMsm(msm)).toBeNull();
    expect((await s.getCsm(`${p.alice}.sensor`))?.version ?? null).toBe(w.before ? 1 : null);
    await clear(s, { msm, csm: `${p.alice}.sensor`, hidden: `${p.alice}.hidden` });
  });

  it.each(WRITERS)('use kept: $name with no erasure is stored in the account\'s name', async w => {
    const s = storageOf(which);
    const p = await people(s);
    const msm = `weather-${randomUUID().slice(0, 8)}`;
    await w.before?.(s, p);
    const said = await answerOf(w.run(s, p, msm));
    expect([200, 201, true]).toContain(said);
    expect((await naming(s, msm, `${p.alice}.sensor`, p.alice)).length).toBeGreaterThan(0);
    await clear(s, { msm, csm: `${p.alice}.sensor`, hidden: `${p.alice}.hidden` });
  });
});
