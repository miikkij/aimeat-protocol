/**
 * @file test/e2e-datapackage-schedule-zone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package made by a scheduled workflow is promised in the workflow's own time zone.
 *   The cron was read in the server's zone, so a package published on time was shown as late. A
 *   signed-out reader gets the promise with its zone and the next run at the right hour, after a run that
 *   made a version, after a run whose rows were the same, and after the workflow is deleted.
 *   Another account reads the same promise and does not read the workflow.
 *   A changed schedule is on the package, on its ODPS sheet and in the DCAT feed at once, with no run
 *   between, and the change itself does not make the package late.
 *   Seen red on the source before the change: the promise named no zone.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=datapackage-schedule-zone
 * @version-history
 *   v1.1.0 — 2026-12-24 — A changed schedule shows at once.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { registerOwner } from './helpers/owner-login.js';
import { BASE, assert, expectHiddenFromOther, finish, json, test } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const PKG = `zonepkg${stamp}`;
const CRON = '30 7 * * *';
const ZONE = 'Asia/Tokyo'; // 07:30 there is 22:30 UTC, in every season

console.log('\n=== A scheduled package is promised in its schedule\'s time zone ===\n');

const alice = await registerOwner(BASE, `dpza${stamp}`);
const bob = await registerOwner(BASE, `dpzb${stamp}`);
const auth = { Authorization: `Bearer ${alice.token}` };

async function run(): Promise<void> {
  const r = await json('/v1/workflows/zone-wf/run', { method: 'POST', headers: auth, body: JSON.stringify({ mode: 'full' }) });
  assert(r.status === 200, `run: ${r.status} ${JSON.stringify(r.body?.error)}`);
  const runId = r.body.data.run?.runId ?? r.body.data.runId;
  for (let i = 0; i < 60; i++) {
    const got = await json(`/v1/workflows/zone-wf/runs/${runId}`, { headers: auth });
    const now = got.body.data?.run ?? got.body.data;
    if (now?.steps?.publish?.state === 'green') return;
    assert(now?.steps?.publish?.state !== 'red', `the publish step failed: ${JSON.stringify(now.steps.publish.outputObserved ?? {})}`);
    await new Promise(done => setTimeout(done, 250));
  }
  throw new Error('the run did not publish in 15 seconds');
}

/** Save the workflow with this trigger. */
async function save(trigger: Record<string, unknown>): Promise<void> {
  const def = {
    title: { en_US: 'Zone' }, description: { en_US: 'e2e' }, trigger, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'publish', description: { en_US: 'Publish' }, required_to_function: 'none',
      action: { kind: 'datapackage', name: PKG, from_key: 'zone.rows', rows_at: 'rows', changes: 'The daily run.', provenance: { license: 'CC-BY-4.0', legalBasis: 'test' } } }],
  };
  const r = await json('/v1/workflows/zone-wf', { method: 'PUT', headers: auth, body: JSON.stringify(def) });
  assert(r.status === 200, `save: ${r.status} ${JSON.stringify(r.body?.data?.errors ?? r.body?.error)}`);
}

/** The last word of the interval the DCAT feed states for the package, as a harvester reads it. */
async function interval(): Promise<string | undefined> {
  const r = await fetch(`${BASE}/v1/catalogue/dcat`);
  assert(r.status === 200, `dcat: ${r.status}`);
  const graph = (await r.json() as { '@graph': Array<Record<string, any>> })['@graph'];
  const set = graph.find(d => String(d['dct:identifier'] ?? '').endsWith(`/${PKG}`));
  assert(set, 'the feed has no such package');
  return set!['dct:accrualPeriodicity']?.['@id']?.split('/').pop();
}

/** The package as anyone reads it, with no token. */
async function promised(when: string): Promise<{ versions: number }> {
  const r = await json(`/v1/datapackages/${alice.name}/${PKG}`);
  assert(r.status === 200, `${when}: read ${r.status}`);
  const f = r.body.data.freshness;
  assert(f.promise?.cron === CRON && f.promise?.timezone === ZONE, `${when}: promise ${JSON.stringify(f.promise)}`);
  assert(new Date(f.due_at).toISOString().slice(11, 16) === '22:30', `${when}: due ${f.due_at}, expected 07:30 in Tokyo`);
  assert(f.state === 'fresh', `${when}: state ${f.state}`);
  const v = await json(`/v1/datapackages/${alice.name}/${PKG}/versions`);
  assert(v.status === 200, `${when}: versions ${v.status}`);
  return { versions: v.body.data.versions.length };
}

await test('Setup: a scheduled workflow publishes the owner\'s rows as a package', async () => {
  const rows = await json('/v1/memory', { method: 'POST', headers: auth, body: JSON.stringify({ key: 'zone.rows', value: { rows: [{ a: 1 }, { a: 2 }] }, visibility: 'owner' }) });
  assert(rows.status === 200 || rows.status === 201, `rows: ${rows.status} ${JSON.stringify(rows.body?.error)}`);
  await save({ kind: 'schedule', cron: CRON, timezone: ZONE });
  const back = await json('/v1/workflows/zone-wf', { headers: auth });
  assert(back.status === 200 && JSON.stringify(back.body.data).includes(ZONE), `the saved workflow names its zone: ${back.status}`);
});

await test('A signed-out reader gets the promise in the workflow\'s zone', async () => {
  await run();
  await promised('after the first run');
});

await test('A run with the same rows makes no version and keeps the promise', async () => {
  const before = await promised('before the second run');
  await run();
  assert((await promised('after the second run')).versions === before.versions, 'the same rows made a new version');
});

await test('Another account reads the promise, and not the workflow it comes from', async () => {
  const asBob = { Authorization: `Bearer ${bob.token}` };
  const pkg = await json(`/v1/datapackages/${alice.name}/${PKG}`, { headers: asBob });
  assert(pkg.status === 200 && pkg.body.data.freshness.promise?.timezone === ZONE, `the package as another account: ${pkg.status}`);
  assert(!JSON.stringify(pkg.body.data.freshness).includes('zone-wf'), 'the freshness names the workflow');
  expectHiddenFromOther(await json('/v1/workflows/zone-wf', { headers: asBob }), 'another account\'s read of the workflow');
});

await test('A changed schedule is what a signed-out reader gets at once, with no run between', async () => {
  const read = async () => (await json(`/v1/datapackages/${alice.name}/${PKG}`)).body.data.freshness;
  const before = await read();
  assert(await interval() === 'DAILY', `the feed before the change: ${await interval()}`);

  await save({ kind: 'schedule', cron: '15 9 * * 1', timezone: 'UTC' });
  const weekly = await read();
  assert(weekly.promise?.cron === '15 9 * * 1' && weekly.promise?.timezone === 'UTC', `the promise after the change: ${JSON.stringify(weekly.promise)}`);
  const due = new Date(weekly.due_at);
  assert(due.getUTCDay() === 1 && due.toISOString().slice(11, 16) === '09:15' && weekly.state === 'fresh', `due ${weekly.due_at}, ${weekly.state}`);
  assert(weekly.last_success_at === before.last_success_at, 'a run came between, so this proves nothing');
  assert(await interval() === 'WEEKLY', `the feed after the change: ${await interval()}`);
  const cadence = async () => JSON.stringify((await json(`/v1/datapackages/${alice.name}/${PKG}/odps?format=json`)).body.data.odps.product.SLA ?? null);
  assert((await cadence()).includes('"15 9 * * 1\\" (UTC)') && (await cadence()).includes('weeks'), `the ODPS cadence after the change: ${await cadence()}`);

  await save({ kind: 'manual' });
  const none = await read();
  assert(none.promise === null && none.state === 'unscheduled', `with no clock: ${JSON.stringify(none)}`);
  assert(await interval() === undefined, `the feed with no clock: ${await interval()}`);
  assert(await cadence() === 'null', `the ODPS cadence with no clock: ${await cadence()}`);

  await save({ kind: 'schedule', cron: CRON, timezone: ZONE });
  await promised('after the clock came back');
  assert(await interval() === 'DAILY', `the feed after the clock came back: ${await interval()}`);
});

await test('The package keeps the zone when its workflow is deleted', async () => {
  const gone = await json('/v1/workflows/zone-wf', { method: 'DELETE', headers: auth });
  assert(gone.status === 200, `delete: ${gone.status}`);
  assert((await json('/v1/workflows/zone-wf', { headers: auth })).status === 404, 'the workflow is still there');
  await promised('after the delete');
});

finish();
