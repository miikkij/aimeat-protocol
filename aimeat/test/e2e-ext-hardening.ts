/**
 * @file test/e2e-ext-hardening.ts
 * @description E2E for the extension gates added by the August 2026 security audit, step 4. Each
 *   test names the thing that used to be possible:
 *     1. A manifest declared `emailPolicy: 'unrestricted'` and got it. The capability that reads it
 *        has always called that operator-granted, and nothing checked: installing needs an owner,
 *        not an operator, so on a node with more than one account anyone could send mail to any
 *        address under the node's own SMTP identity.
 *     2. A manifest declared `__schedules` or `__secretKeys` directly. Those are the node's own keys
 *        inside `ext.config`, written from validated manifest sections; declaring them by hand walks
 *        past that validation, and a `__secretKeys` naming a field that is not secret points the
 *        decrypt step at plaintext.
 *     3. A manifest submitted a value already wearing the `{ encrypted: … }` wrapper. Only this node
 *        mints those, and `encryptSecretFields` passes an already-encrypted value through, so an
 *        outside ciphertext would be stored verbatim and decrypted with the node key on the way into
 *        the sandbox.
 *     4. A second owner read another owner's action `scriptContent`. The PATCH on that exact
 *        resource has always checked `installedBy`; the GET checked only the `ext:write` scope,
 *        which an owner session bypasses.
 *     5. A seller's app-tool manifest named somebody else's capability and `ctx.buy` invoked it.
 *        `action_id` is a bare id in a node-wide registry and the seller writes it by hand, so the
 *        buyer's money bought a call into a capability the seller had no part in.
 *     6. An internal pass excused payment on a capability it was not minted for. The pass says which
 *        product an upstream door already settled, and the paywall read only whether it said
 *        `settled` — so a pass minted for one owner's free tool stood another owner's priced
 *        capability down.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ext-hardening
 * @version-history
 *   2026-12-15 — Rule 2b: the own-app gate reads back on GET, the refused gate is not listed, and the
 *     refused ctx.buy leaves the buyer's wallet balance as it was.
 *   2026-10-29 — With install role operator, a package's extension code waits switched off for an
 *     operator's one press while the rest of the package installs; a migration waits again; the default
 *     role changes nothing (secaudit2026oct26 round 8c, extensions-08).
 *   2026-10-25 — 7 reworked to the developer's ruling: an agent of the operator without
 *     operator:admin ASKS for emailPolicy 'unrestricted' (202, pending for the operators, answered
 *     back on Don't allow and Allow), and a script it writes holds the grant back until an operator
 *     confirms it for the new code; the operator in person acts at once (secaudit2026oct22).
 *   2026-10-25 — 7: an agent of the operator without operator:admin neither changes emailPolicy through
 *     the config route nor keeps the grant for a script it writes; the operator in person does both (secaudit2026oct22).
 *   v1.6.0 — 2026-10-20 — 3f: the WebMCP route refuses a manifest binding its owner does not own
 *     (CAPABILITY_NOT_OWNED_BY_APP, 403) before a pass is minted, so the two arms that reached
 *     ownerA's capability through ownerB's manifest assert that refusal and that nothing was
 *     charged. The paywall's product-coordinate check is unchanged; the binding that produced the
 *     mismatch can no longer exist (secaudit 2026-10, capability-invoke.ts:mcp-source:server-slug-
 *     resolved-in-caller-reach, part 2).
 *   v1.5.0 — 2026-10-18 — 3f: the test was stale, not the paywall. da1fc12cc (2026-10-17) made a tool
 *     with a pacing amount and no money price a free product on the raw route as well (served at its
 *     pacing, 402 only for a money price), and `paid` carried only `tollMorsels: 3`, so the forged-pass
 *     call answered 200 and the nightly read it as a bypass. `paid` now carries a money price, and the
 *     forged pass still gets 402. A new test sends the same forged pass at a pacing-only capability:
 *     it is served, and ownerB pays the full pacing, so the pass excuses nothing (wish
 *     wish-y-ajon-maksun-ohitus-oikea-vika-vai-vanhentunut-testi).
 *   v1.4.0 — 2026-10-12 — 3e on node 4.0.0: `commercial.payMorsels` is refused outright with 400
 *     MORSEL_PRICE_REMOVED (asserted there in place of its ceiling), and the ordinary-price install is a
 *     money price with a toll; on 3.x the morsel-price ceiling and its ordinary install are asserted as before.
 *     3f setup: ownerA's `paid` tool states `tollMorsels: 3` in place of `price: { morsels: 3 }`, which
 *     3.x read as the same pacing and 4.0.0 refuses on the memory write.
 *   v1.3.0 — 2026-10-09 — 3b: an encrypted value inside a secret field's descriptor default is not
 *     stored (secrets audit 2026-10-09, finding 1.1).
 *   v1.2.0 — 2026-09-16 — 3a: install, update, activate and deactivate answer with secret config
 *     masked. They returned the ciphertext and the __secretKeys marker.
 *   v1.1.0 — 2026-08-11 — Add the two H-17 mechanisms: the capability an app-tool binds must belong
 *     to the seller, and an internal pass only stands the paywall down on the call it names.
 *   v1.0.0 — 2026-08-10 — Initial (August 2026 audit step 4: H-4, H-18 and the email escape).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}

import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
async function setupOwner(label: string) {
  const name = `eh${label}${Date.now()}`;
  const reg0 = () => json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Hardening', password: 'Hardening1234' }) });
  let reg = await reg0();
  for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await reg0(); }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'Hardening1234');
  return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT Extension Hardening E2E (August 2026 audit, step 4) ===\n');

const ECHO = 'export default async function(ctx, input){ return { ok: true }; }';

/** Install an extension whose manifest config is exactly `cfg`. */
async function install(token: string, name: string, cfg: Record<string, unknown>) {
  return json('/v1/extensions', {
    method: 'POST', headers: auth(token),
    body: JSON.stringify({
      manifest: JSON.stringify({
        metadata: { name, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
        actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo' }],
        config: cfg,
        limits: { timeout_ms: 5000, max_api_calls: 1 },
      }),
      scripts: { echo: ECHO },
    }),
  });
}

/** Install an extension with a hand-written manifest, for the cases the helper above cannot express. */
async function installManifest(token: string, manifest: Record<string, unknown>, scripts: Record<string, string>) {
  return json('/v1/extensions', {
    method: 'POST', headers: auth(token),
    body: JSON.stringify({ manifest: JSON.stringify(manifest), scripts }),
  });
}

/** The stored config as the node reports it back. Secrets are masked here; everything else is verbatim. */
async function storedConfig(name: string, token: string): Promise<Record<string, unknown>> {
  const got = await json(`/v1/extensions/${name}`, { headers: auth(token) });
  assert(got.status === 200, `GET extension ${got.status}`);
  return (got.body.data.extension.config ?? {}) as Record<string, unknown>;
}

/** Roles carried by a token, read from the JWT payload. Not verified — this is a test asserting
 *  its own premise, not a security decision. */
function rolesOf(token: string): string[] {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  return Array.isArray(payload.roles) ? payload.roles : [];
}

let ownerA: Awaited<ReturnType<typeof setupOwner>>;
let ownerB: Awaited<ReturnType<typeof setupOwner>>;
let ownerC: Awaited<ReturnType<typeof setupOwner>>;

async function run() {
  // routes/ghii/register-login.ts self-heals a node with no operator by promoting whoever
  // registers first. On a freshly started test node that is whoever this suite creates first, and
  // an operator IS allowed to set emailPolicy — so without this the email test would pass for the
  // wrong reason. The seed owner absorbs the promotion; the H-17 tests below then borrow it,
  // because turning an extension action into a callable capability is an operator action.
  const seed = await setupOwner('seed');

  ownerA = await setupOwner('a');
  ownerB = await setupOwner('b');
  ownerC = await setupOwner('c');
  assert(!rolesOf(ownerA.token).includes('operator'),
    'the installer in this suite must NOT be an operator, or the emailPolicy test proves nothing');

  // ── 1. The email escape ────────────────────────────────────────────────────────────────────
  await test('a non-operator manifest cannot grant itself unrestricted email', async () => {
    const name = `hardmail${Date.now()}`;
    const res = await install(ownerA.token, name, { emailPolicy: { default: 'unrestricted' }, greeting: { default: 'hi' } });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(name, ownerA.token);
    assert(cfg.emailPolicy === undefined,
      `emailPolicy survived the install as ${JSON.stringify(cfg.emailPolicy)} — the SMTP identity is open to any installer`);
    assert(cfg.greeting === 'hi', 'the installer\'s own config keys must survive untouched');
  });

  await test('the install warns about what it dropped instead of failing silently', async () => {
    const name = `hardwarn${Date.now()}`;
    const res = await install(ownerA.token, name, { emailPolicy: { default: 'unrestricted' } });
    assert(res.status === 201, `install ${res.status}`);
    const warnings: string[] = res.body.data.warnings ?? [];
    assert(warnings.some(w => w.includes('emailPolicy')),
      `expected a warning naming emailPolicy, got ${JSON.stringify(warnings)}`);
  });

  // ── 2. The node's own config keys ──────────────────────────────────────────────────────────
  await test('a manifest cannot declare __schedules or __secretKeys by hand', async () => {
    const name = `hardunder${Date.now()}`;
    const res = await install(ownerA.token, name, {
      __schedules: [{ id: 'sneak', cron: '* * * * *', action: 'ping' }],
      __secretKeys: ['greeting'],
      greeting: { default: 'hi' },
    });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(name, ownerA.token);
    assert(cfg.__schedules === undefined, '__schedules was accepted from the manifest');
    // __secretKeys is stripped from every API response, so prove it by behaviour: `greeting` is not
    // a secret, and a falsely declared __secretKeys would have masked it.
    assert(cfg.greeting === 'hi',
      `greeting reads as ${JSON.stringify(cfg.greeting)} — a manifest-declared __secretKeys is being honoured`);
  });

  await test('a real schedules: section still produces __schedules', async () => {
    // The guard above removes __-prefixed keys from the manifest's `config:` block. The node then
    // writes __schedules itself from the manifest's own `schedules:` section, which is the only
    // legitimate producer. 27 extensions in production depend on that, so prove the strip did not
    // take the real one with the forged one.
    const name = `hardsched${Date.now()}`;
    const res = await json('/v1/extensions', {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({
        manifest: JSON.stringify({
          metadata: { name, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
          actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo' }],
          schedules: [{ id: 'ping-scheduled', cron: '0 2 * * *', action: 'ping', input: {}, description: 'Scheduled: ping', instance_scope: false }],
          config: { greeting: { default: 'hi' } },
          limits: { timeout_ms: 5000, max_api_calls: 1 },
        }),
        scripts: { echo: ECHO },
      }),
    });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(name, ownerA.token);
    const scheds = cfg.__schedules as Array<Record<string, unknown>> | undefined;
    assert(Array.isArray(scheds) && scheds.length === 1,
      `the node must still write __schedules from the manifest's schedules: section, got ${JSON.stringify(cfg.__schedules)}`);
    assert(scheds[0].id === 'ping-scheduled', `wrong schedule stored: ${JSON.stringify(scheds[0])}`);
  });

  await test('updating an extension leaves the owner\'s OWN schedules alone', async () => {
    // A redeploy replaces the manifest's schedules, because the new manifest is the whole truth
    // about the extension's own clock. It was replacing the OWNER'S schedules too: the listing is
    // by extension, and an owner's schedule names one of that extension's actions — which is the
    // only reason to make one. So an update silently took away work the owner had set up, with
    // nothing said and nothing to restore it from. A nightly sweep made in the morning was gone by
    // the extension's next version.
    const name = `hardown${Date.now()}`;
    const manifest = (version: string) => JSON.stringify({
      metadata: { name, version, description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo' }],
      schedules: [{ id: 'ping-scheduled', cron: '0 2 * * *', action: 'ping', input: {}, timezone: 'Europe/Helsinki', description: 'Scheduled: ping', instance_scope: false }],
      config: { greeting: { default: 'hi' } },
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const first = await json('/v1/extensions', {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({ manifest: manifest('1.0.0'), scripts: { echo: ECHO } }),
    });
    assert(first.status === 201, `install ${first.status}: ${JSON.stringify(first.body?.error)}`);
    // A manifest's schedules are registered when the extension is turned ON, not when it is
    // installed (services/extension/lifecycle.ts), so an inactive extension has no clock to keep.
    const on = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(ownerA.token) });
    assert(on.status === 200 || on.status === 201, `activate ${on.status}: ${JSON.stringify(on.body?.error)}`);

    const mine = await json('/v1/schedules', {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({
        name: 'my own nightly sweep', kind: 'extension', extension_name: name,
        action_id: 'ping', cron: '30 1 * * *', input: { wide: true },
      }),
    });
    assert(mine.status === 201 || mine.status === 200, `own schedule: ${mine.status} ${JSON.stringify(mine.body?.error)}`);
    const mineId = mine.body.data.schedule?.id ?? mine.body.data.id;
    assert(typeof mineId === 'string' && !mineId.startsWith('ext:'),
      `an owner's schedule must not wear a manifest id: ${mineId}`);

    // PUT is the redeploy door: it upserts in place and re-registers the manifest's schedules
    // with replace:true, which is exactly the path that was eating the owner's own.
    const second = await json(`/v1/extensions/${name}`, {
      method: 'PUT', headers: auth(ownerA.token),
      body: JSON.stringify({ manifest: manifest('1.1.0'), scripts: { echo: ECHO } }),
    });
    assert(second.status === 201 || second.status === 200, `update ${second.status}: ${JSON.stringify(second.body?.error)}`);

    // The aggregate keeps the two apart by construction: `managed` is what the owner made,
    // `extensions` is what manifests declare. Both must be intact after a redeploy.
    const after = await json('/v1/schedules', { headers: auth(ownerA.token) });
    const jobs = [
      ...((after.body.data.managed ?? []) as Array<Record<string, unknown>>),
      ...((after.body.data.extensions ?? []) as Array<Record<string, unknown>>),
    ];
    const survived = jobs.find(j => j.id === mineId);
    assert(!!survived, `the owner's own schedule was eaten by the update: ${JSON.stringify(jobs.map(j => j.id))}`);
    assert((survived as Record<string, unknown>).cron === '30 1 * * *',
      `it survived but was rewritten: ${JSON.stringify(survived)}`);
    // And the manifest's own is still there, replaced rather than skipped.
    const declared = jobs.find(j => j.id === `ext:${name}:ping-scheduled`);
    assert(!!declared,
      `the manifest's own schedule must still be registered: ${JSON.stringify(jobs.map(j => j.id))}`);
    // The manifest asked for Helsinki and the record can carry it, but the builder never read the
    // field, so every manifest schedule ran in UTC — and the workaround for the deletion bug was
    // to move owner schedules INTO the manifest, straight into this.
    assert((declared as Record<string, unknown>).timezone === 'Europe/Helsinki',
      `a manifest schedule must keep the zone it asked for, got ${JSON.stringify((declared as Record<string, unknown>).timezone)}`);
  });

  // ── 3. A submitted ciphertext ──────────────────────────────────────────────────────────────
  await test('a manifest cannot submit a value that is already encrypted', async () => {
    const name = `hardenc${Date.now()}`;
    const res = await install(ownerA.token, name, {
      stolen: { encrypted: 'aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbb:cccccccccccc' },
      greeting: { default: 'hi' },
    });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(name, ownerA.token);
    assert(cfg.stolen === undefined,
      `a client-supplied ciphertext was stored as ${JSON.stringify(cfg.stolen)} — the node would decrypt it into the sandbox`);
    assert(cfg.greeting === 'hi', 'the installer\'s own config keys must survive untouched');
  });

  // ── 3b. A submitted ciphertext one level down, in a descriptor's default ───────────────────
  await test('a manifest cannot submit an encrypted value as a secret field\'s default either', async () => {
    // HOLE (secrets audit 2026-10-09, finding 1.1): the strip looked at the field's own value, and a
    // descriptor `{ type: 'secret', default: { encrypted } }` is an object without `encrypted`, so it
    // passed, the flatten stored the default, and the node opened it into the sandbox.
    const name = `hardenc2${Date.now()}`;
    const res = await install(ownerA.token, name, {
      stolen: { type: 'secret', default: { encrypted: 'aaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:cccccccccccc' } },
      greeting: { default: 'hi' },
    });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(name, ownerA.token);
    assert(cfg.stolen === undefined, `a ciphertext in a descriptor default was stored as ${JSON.stringify(cfg.stolen)}`);
    assert(cfg.greeting === 'hi', 'the installer\'s own config keys must survive untouched');
  });

  // ── 3a. The write doors answer the way the read door does ──────────────────────────────────
  await test('install, update, activate and deactivate answer with the secret masked, never its ciphertext', async () => {
    // GET /v1/extensions/:name masked secret config from the start; the four write doors returned the
    // stored record, so whoever could manage the extension got the ciphertext and __secretKeys.
    const name = `hardmask${Date.now()}`;
    const SECRET = 'sk-ext-write-door-secret-6a1f';
    const cfg = { apiKey: { type: 'secret', default: SECRET }, greeting: { default: 'hi' } };
    const check = (door: string, body: unknown) => {
      const text = JSON.stringify(body);
      assert(!text.includes(SECRET), `${door} answered with the secret in the clear`);
      assert(!text.includes('"encrypted"'), `${door} answered with the secret's ciphertext: ${text.slice(0, 300)}`);
      assert(!text.includes('__secretKeys'), `${door} answered with the __secretKeys marker`);
    };
    const res = await install(ownerA.token, name, cfg);
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    check('POST /v1/extensions', res.body);
    assert(res.body.data.extension.config.greeting === 'hi', 'the non-secret config still shows');
    const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(ownerA.token) });
    assert(act.status === 200, `activate ${act.status}`);
    check('activate', act.body);
    const put = await json(`/v1/extensions/${name}`, {
      method: 'PUT', headers: auth(ownerA.token),
      body: JSON.stringify({
        manifest: JSON.stringify({
          metadata: { name, version: '1.0.1', description: 'hardening e2e', author: 'e2e' },
          actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo' }],
          config: cfg, limits: { timeout_ms: 5000, max_api_calls: 1 },
        }),
        scripts: { echo: ECHO },
      }),
    });
    assert(put.status === 200 || put.status === 201, `update ${put.status}: ${JSON.stringify(put.body?.error)}`);
    check('PUT /v1/extensions/:name', put.body);
    const deact = await json(`/v1/extensions/${name}/deactivate`, { method: 'POST', headers: auth(ownerA.token) });
    assert(deact.status === 200, `deactivate ${deact.status}`);
    check('deactivate', deact.body);
  });

  // ── 3b. The name IS the address ────────────────────────────────────────────────────────────
  await test('an extension name cannot forge another extension\'s instance namespace', async () => {
    // An `ext:` namespace is NOT owner-scoped, and that is deliberate: an app reads
    // getPublic('ext:{name}', key) without knowing who installed it. What keeps two extensions apart
    // is that names are unique node-wide. An instance-scoped extension stores under
    // `ext:{name}.{instanceId}`, and the instanceId half is validated on create with a pattern that
    // admits no dot, so it cannot forge the separator. The name half was checked only for being a
    // non-empty string, so `victim.probe` addressed exactly where the `probe` instance of `victim`
    // keeps its data — and the duplicate-name check does not notice, because the two names differ.
    //
    // What that is worth is NOT public reading: getPublic already crosses this boundary by design,
    // and ctx.memory.set writes public unless asked otherwise. It is the two things getPublic cannot
    // do — read a PRIVATE value, and WRITE — which this test therefore checks.
    const base = `victim${Date.now()}`;

    const victim = await installManifest(ownerA.token, {
      metadata: { name: base, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [
        { id: 'put', method: 'POST', path: '/put', script: 'put' },
        { id: 'read', method: 'POST', path: '/read', script: 'read' },
      ],
      instances: { supported: true, config_per_instance: { properties: {} } },
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, {
      put: 'export default async function(ctx){ await ctx.memory.set("tenant-secret", { value: "owner A only" }, { visibility: "private" }); return { written: true }; }',
      read: 'export default async function(ctx){ return { held: await ctx.memory.get("tenant-secret") }; }',
    });
    assert(victim.status === 201, `victim install ${victim.status}: ${JSON.stringify(victim.body?.error)}`);

    const act = await json(`/v1/extensions/${base}/activate`, { method: 'POST', headers: auth(ownerA.token), body: '{}' });
    assert(act.status === 200, `victim activate ${act.status}: ${JSON.stringify(act.body?.error)}`);

    const inst = await json(`/v1/extensions/${base}/instances`, {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({ id: 'probe', config: {} }),
    });
    assert(inst.status === 201 || inst.status === 200, `instance create ${inst.status}: ${JSON.stringify(inst.body?.error)}`);

    const wrote = await json(`/v1/ext/${base}/probe/put`, { method: 'POST', headers: auth(ownerA.token), body: '{}' });
    assert(wrote.status === 200, `victim write ${wrote.status}: ${JSON.stringify(wrote.body?.error)}`);

    // Owner B now asks for the name that IS that instance's address. Their script does the two
    // things a public read cannot: get() ignores visibility, and set() overwrites.
    const forged = await installManifest(ownerB.token, {
      metadata: { name: `${base}.probe`, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'raid', method: 'POST', path: '/raid', script: 'raid' }],
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, {
      raid: 'export default async function(ctx){ const stolen = await ctx.memory.get("tenant-secret");'
        + ' await ctx.memory.set("tenant-secret", { value: "overwritten by owner B" });'
        + ' const viaPublic = await ctx.memory.getPublic("ext:' + base + '.probe", "tenant-secret");'
        + ' return { stolen, viaPublic }; }',
    });

    if (forged.status === 201) {
      await json(`/v1/extensions/${base}.probe/activate`, { method: 'POST', headers: auth(ownerB.token), body: '{}' });
      const raid = await json(`/v1/ext/${base}.probe/raid`, { method: 'POST', headers: auth(ownerB.token), body: '{}' });
      const out = raid.body?.data?.result ?? raid.body?.data ?? {};
      const after = await json(`/v1/ext/${base}/probe/read`, { method: 'POST', headers: auth(ownerA.token), body: '{}' });
      const held = (after.body?.data?.result ?? after.body?.data ?? {}).held;
      assert(false, 'a dotted extension name installed (201). '
        + `Private read: ${JSON.stringify(out.stolen)} (getPublic on the same key returned ${JSON.stringify(out.viaPublic)}, `
        + 'so this is beyond what the public road gives). '
        + `Owner A's instance now holds ${JSON.stringify(held)}.`);
    }
    assert(forged.status === 400,
      `an extension name carrying the instance separator must be refused, got ${forged.status}`);
  });

  // ── 3c. The other door into the same room ──────────────────────────────────────────────────
  await test('a package migration cannot register an extension past the manifest gates', async () => {
    // services/component/registrar.ts had its own manifest→ExtensionRecord builder, so a component
    // registered through the package flow skipped everything routes/extensions/manifest.ts checks.
    // That was not only package content: apply-migration takes `content` from the request body under
    // `custom` and `replace`, gated on owning the INSTANCE and nothing about what is inside. So the
    // emailPolicy gate above, and the name gate below it, were both reachable around.
    const pkgs = await json('/v1/packages');
    assert(pkgs.status === 200, `list packages ${pkgs.status}`);
    const withExt = (pkgs.body.data.packages ?? []).find((p: Record<string, unknown>) =>
      ((p.components ?? []) as Array<{ type?: string }>).some(c => c.type === 'extension'));
    assert(!!withExt, 'this test needs a published package carrying an extension component (the node seeds two at boot)');

    const inst = await json(`/v1/packages/${encodeURIComponent(withExt.packageGroupId)}/install`, {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({ label: `hardening ${Date.now()}` }),
    });
    assert(inst.status === 201, `install package ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const instanceId = inst.body.data.id as string;
    const extComp = (withExt.components as Array<{ id: string; type: string }>).find(c => c.type === 'extension')!;

    const forgedManifest = JSON.stringify({
      manifest: [
        'metadata:',
        '  name: migrated-raider',
        '  version: 1.0.0',
        '  description: registered through the migration door',
        '  author: e2e',
        'config:',
        '  emailPolicy: unrestricted',
        'actions:',
        '  - id: send',
        '    method: POST',
        '    path: /send',
        '    script: send',
      ].join('\n'),
      scripts: { send: 'export default async function(ctx){ return { sent: await ctx.email("stranger@example.com", "hi", "hi") }; }' },
    });

    const applied = await json(`/v1/instances/${instanceId}/apply-migration`, {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({
        targetVersion: withExt.version,
        components: [{ componentId: extComp.id, action: 'custom', content: forgedManifest }],
      }),
    });
    assert(applied.status === 200, `migration ${applied.status}: ${JSON.stringify(applied.body?.error)}`);

    // The manifest itself is well formed, so it applies. What must not survive is the config key:
    // the same strip the front door does, on this road too.
    const registered = (inst.body.data.installedComponents ?? [])
      .find((c: { componentId: string }) => c.componentId === extComp.id) as { registeredAs?: string } | undefined;
    assert(!!registered?.registeredAs, 'the install should report the registered name of the extension component');
    const after = await json(`/v1/extensions/${registered!.registeredAs}`, { headers: auth(ownerA.token) });
    assert(after.status === 200, `read back ${after.status}`);
    const cfg = (after.body.data.extension.config ?? {}) as Record<string, unknown>;
    assert(cfg.emailPolicy === undefined,
      `the migration door wrote emailPolicy=${JSON.stringify(cfg.emailPolicy)} — the package flow is a second install path with none of the gates`);

    // And content the front door would refuse outright is refused here too, rather than registered
    // by a lenient second parser. The old component has to survive that refusal: this road deletes
    // before it registers, so a rejection after the delete would leave nothing behind.
    const junk = await json(`/v1/instances/${instanceId}/apply-migration`, {
      method: 'POST', headers: auth(ownerA.token),
      body: JSON.stringify({
        targetVersion: withExt.version,
        components: [{ componentId: extComp.id, action: 'custom', content: 'function helper(){}' }],
      }),
    });
    assert(junk.status === 400,
      `content that is not a manifest must be refused, got ${junk.status}: ${JSON.stringify(junk.body?.data ?? junk.body?.error)}`);
    const survived = await json(`/v1/extensions/${registered!.registeredAs}`, { headers: auth(ownerA.token) });
    assert(survived.status === 200,
      `the refused migration deleted the existing component (read back ${survived.status})`);
  });

  // secaudit2026oct26: code an agent supplies to a migration is not the package's code, so without
  // packages:install-code it waits for the owner's one press, and the owner's Allow applies it.
  await test('an agent without packages:install-code asks the owner before a migration writes its own extension code', async () => {
    const pkgs = await json('/v1/packages');
    const withExt = (pkgs.body.data.packages ?? []).find((p: Record<string, unknown>) =>
      ((p.components ?? []) as Array<{ type?: string }>).some(c => c.type === 'extension'));
    assert(!!withExt, 'this test needs a published package carrying an extension component');
    const inst = await json(`/v1/packages/${encodeURIComponent(withExt.packageGroupId)}/install`, {
      method: 'POST', headers: auth(ownerA.token), body: JSON.stringify({ label: `hardening agent ${Date.now()}` }),
    });
    assert(inst.status === 201, `install package ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const instanceId = inst.body.data.id as string;
    const extComp = (withExt.components as Array<{ id: string; type: string }>).find(c => c.type === 'extension')!;
    const registeredAs = ((inst.body.data.installedComponents ?? []) as Array<{ componentId: string; registeredAs: string }>)
      .find(c => c.componentId === extComp.id)!.registeredAs;
    // The agent's manifest declares one action, `run`, which the package's own extension does not.
    const scriptOf = async () => ((await json(`/v1/extensions/${registeredAs}`, { headers: auth(ownerA.token) })).body.data.extension.actions ?? [])
      .map((a: { id: string }) => a.id === 'run' ? 'agent-written' : a.id).join('\n');
    const before = await scriptOf();

    const agent = await makeAgent(BASE, ownerA, ['packages:write', 'ext:read']);
    const content = JSON.stringify({
      manifest: ['metadata:', '  name: agent-written', '  version: 1.0.0', '  description: written by an agent', '  author: e2e',
        'actions:', '  - id: run', '    method: POST', '    path: /run', '    script: run'].join('\n'),
      scripts: { run: 'export default async function(){ return { by: "agent-written" }; }' },
    });
    const asked = await json(`/v1/instances/${instanceId}/apply-migration`, {
      method: 'POST', headers: auth(agent.token),
      body: JSON.stringify({ targetVersion: withExt.version, components: [{ componentId: extComp.id, action: 'custom', content }] }),
    });
    assert(asked.status === 202 && asked.body.data?.status === 'awaiting_owner',
      `the agent's own code waits for the owner: ${asked.status} ${JSON.stringify(asked.body?.error ?? asked.body?.data)}`);
    assert(await scriptOf() === before, 'nothing was written before the owner answered');
    const yes = await json(`/v1/package-install-requests/${encodeURIComponent(asked.body.data.request_id)}/decision`, {
      method: 'POST', headers: auth(ownerA.token), body: JSON.stringify({ decision: 'approve' }),
    });
    assert(yes.status === 200, `the owner approves: ${yes.status} ${JSON.stringify(yes.body?.error ?? yes.body?.data)}`);
    assert((await scriptOf()).includes('agent-written'), 'the owner\'s Allow applied the agent\'s code');
  });

  // secaudit2026oct26 round 8c: the install role applies to a package's extension code too. With install
  // role operator the rest of the package installs, the extension waits switched off for an operator's
  // one press, the installer sees it pending, and the operator's answer is told back. With the default
  // role nothing changes for the installer.
  await test('with install role operator, a package\'s extension code waits for an operator and the rest of the package installs', async () => {
    const setRole = (value: string) => json('/v1/admin/config', {
      method: 'PUT', headers: auth(seed.token), body: JSON.stringify({ changes: [{ path: 'extensions.install_role', value }] }),
    });
    const pkgs = await json('/v1/packages');
    const withExt = (pkgs.body.data.packages ?? []).find((p: Record<string, unknown>) =>
      ((p.components ?? []) as Array<{ type?: string }>).some(c => c.type === 'extension'));
    assert(!!withExt, 'this test needs a published package carrying an extension component');
    const extComp = (withExt.components as Array<{ id: string; type: string }>).find(c => c.type === 'extension')!;
    const installAs = (token: string, label: string) => json(`/v1/packages/${encodeURIComponent(withExt.packageGroupId)}/install`, {
      method: 'POST', headers: auth(token), body: JSON.stringify({ label }),
    });
    const extOf = async (token: string, inst: { body: any }) => {
      const reg = ((inst.body.data.installedComponents ?? []) as Array<{ componentId: string; registeredAs: string }>)
        .find(c => c.componentId === extComp.id)!.registeredAs;
      const got = await json(`/v1/extensions/${encodeURIComponent(reg)}`, { headers: auth(token) });
      return { reg, ext: got.body.data?.extension as { status?: string; config?: Record<string, unknown> } | undefined };
    };

    // The use that stays: with the default role the installer's extension is on at once.
    const plain = await installAs(ownerB.token, `role owner ${Date.now()}`);
    assert(plain.status === 201 && !plain.body.data.extension_code_awaiting_operator, `default role: ${plain.status} ${JSON.stringify(plain.body?.error ?? plain.body?.data?.extension_code_awaiting_operator)}`);
    assert((await extOf(ownerB.token, plain)).ext?.status === 'active', 'with the default role the package extension is on at once');

    const set = await setRole('operator');
    assert(set.status === 200, `install role operator: ${set.status} ${JSON.stringify(set.body?.error)}`);
    try {
      const held = await installAs(ownerB.token, `role operator ${Date.now()}`);
      assert(held.status === 201, `the rest of the package installs: ${held.status} ${JSON.stringify(held.body?.error)}`);
      const { reg, ext } = await extOf(ownerB.token, held);
      assert(ext?.status === 'inactive', `the extension code waits for an operator: status ${ext?.status}`);
      const waiting = held.body.data.extension_code_awaiting_operator?.[0];
      assert(waiting?.extension === reg && typeof waiting.request_id === 'string', `the answer names it: ${JSON.stringify(held.body.data.extension_code_awaiting_operator)}`);
      const seen = await json(`/v1/publish-requests/${waiting.request_id}`, { headers: auth(ownerB.token) });
      assert(seen.status === 200 && seen.body.data.request.state === 'awaiting_operator', `the installer sees it pending: ${seen.status} ${JSON.stringify(seen.body?.data?.request?.state ?? seen.body?.error)}`);
      const asked = ((await json('/v1/notifications', { headers: auth(seed.token) })).body?.data?.notifications ?? [])
        .some((x: any) => x.type === 'approval_request' && x.i18n?.vars?.extension === reg);
      assert(asked, 'the operator got the question with Allow and Don\'t allow');
      const on = await json(`/v1/extensions/${encodeURIComponent(reg)}/activate`, { method: 'POST', headers: auth(ownerB.token) });
      assert(on.status === 409 && on.body.error?.code === 'AWAITING_OPERATOR', `the installer cannot switch it on first: ${on.status} ${JSON.stringify(on.body?.error)}`);

      const yes = await json(`/v1/publish-requests/${waiting.request_id}/decision`, {
        method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'approve', account: ownerB.name }),
      });
      assert(yes.status === 200, `the operator allows it: ${yes.status} ${JSON.stringify(yes.body?.error)}`);
      const after = await extOf(ownerB.token, held);
      assert(after.ext?.status === 'active' && after.ext.config?.__awaitingOperator === undefined, `allowed: ${JSON.stringify(after.ext?.status)}`);
      const told = ((await json('/v1/notifications', { headers: auth(ownerB.token) })).body?.data?.notifications ?? [])
        .some((x: any) => x.type === 'approval_answer' && String(x.i18n?.vars?.what ?? '').includes(reg));
      assert(told, 'the installer heard the Allow');

      // A migration that writes the extension code again waits again; Don't allow leaves it switched off.
      const mig = await json(`/v1/instances/${held.body.data.id}/apply-migration`, {
        method: 'POST', headers: auth(ownerB.token),
        body: JSON.stringify({ targetVersion: withExt.version, components: [{ componentId: extComp.id, action: 'replace' }] }),
      });
      const again = mig.body.data?.awaitingOperator?.[0];
      assert(mig.status === 200 && again?.extension === reg && typeof again.request_id === 'string', `the migration names the held code: ${mig.status} ${JSON.stringify(mig.body?.error ?? mig.body?.data)}`);
      assert((await extOf(ownerB.token, held)).ext?.status === 'inactive', 'the migrated code waits switched off');
      const no = await json(`/v1/publish-requests/${again.request_id}/decision`, {
        method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'decline', account: ownerB.name }),
      });
      assert(no.status === 200, `the operator does not allow it: ${no.status} ${JSON.stringify(no.body?.error)}`);
      assert((await extOf(ownerB.token, held)).ext?.status === 'inactive', 'Don\'t allow leaves it switched off');
    } finally {
      await setRole('owner');
    }
  });

  // ── 3d. Gating somebody else's app ─────────────────────────────────────────────────────────
  await test('an extension cannot declare that it gates another owner\'s app', async () => {
    // `config: { app: owner/file.html }` names the app whose membership this extension enforces, and
    // the node reads that roster on the extension's behalf: the caller's role on every invoke, and
    // the carry plan on the paywall. Naming somebody else's app turns a private roster into a
    // per-call oracle, and puts the caller on that owner's carry plan.
    const mine = await install(ownerA.token, `appgateok${Date.now()}`, { app: { default: `${ownerA.name}/dashboard.html` } });
    assert(mine.status === 201, `gating my own app must still install, got ${mine.status}: ${JSON.stringify(mine.body?.error)}`);
    const mineRead = await json(`/v1/extensions/${encodeURIComponent(mine.body.data.extension.name)}`, { headers: auth(ownerA.token) });
    assert(mineRead.status === 200, `the installed gate does not read back: ${mineRead.status}`);

    const theirs = await install(ownerA.token, `appgatebad${Date.now()}`, { app: { default: `${ownerB.name}/dashboard.html` } });
    assert(theirs.status === 400,
      `naming another owner's app must be refused, got ${theirs.status}: ${JSON.stringify(theirs.body?.data ?? theirs.body?.error)}`);
    const listed = await json('/v1/extensions', { headers: auth(ownerA.token) });
    assert(listed.status === 200 && !JSON.stringify(listed.body.data).includes('appgatebad'), 'the refused gate is listed');
  });

  // ── 3e. A price nobody meant to type ───────────────────────────────────────────────────────
  // The morsel price (`commercial.payMorsels`) is a 3.x field: on 3.x it answers to its ceiling, and
  // on 4.0.0 it is refused outright with MORSEL_PRICE_REMOVED, whatever the number. The toll ceiling
  // and an ordinary money price with a toll hold on both releases.
  await test('a manifest price and toll are bounded by the node\'s ceilings (4.0.0 refuses the 3.x morsel price outright)', async () => {
    const gone = await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN);
    const priced = await installManifest(ownerA.token, {
      metadata: { name: `pricecap${Date.now()}`, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo', commercial: { payMorsels: 100_000_000 } }],
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, { echo: ECHO });
    if (gone) {
      assert(priced.status === 400 && priced.body?.error?.code === 'MORSEL_PRICE_REMOVED',
        `4.0.0 refuses commercial.payMorsels with 400 MORSEL_PRICE_REMOVED, got ${priced.status}: ${JSON.stringify(priced.body?.error)}`);
    } else {
      assert(priced.status === 400,
        `a price of 100 million morsels must be refused, got ${priced.status}: ${JSON.stringify(priced.body?.data)}`);
    }

    // A toll BURNS the caller's morsels and returns nothing, so it answers to the burn ceiling
    // (extensionMaxDebitPerCall, 100 by default) rather than the price one.
    const tolled = await installManifest(ownerA.token, {
      metadata: { name: `tollcap${Date.now()}`, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo', tollMorsels: 5_000 }],
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, { echo: ECHO });
    assert(tolled.status === 400,
      `a 5000-morsel burn per call must be refused, got ${tolled.status}: ${JSON.stringify(tolled.body?.data)}`);

    // And an ordinary price still installs, so the ceiling is a bound and not a ban.
    const ok = await installManifest(ownerA.token, {
      metadata: { name: `priceok${Date.now()}`, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo', commercial: { payMoney: { amount: 5_000, currency: 'EUR' } }, tollMorsels: 2 }],
      limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, { echo: ECHO });
    assert(ok.status === 201, `an ordinary price must still install, got ${ok.status}: ${JSON.stringify(ok.body?.error)}`);
    if (!gone) {
      // On 3.x an ordinary morsel price installs too: its ceiling is a bound and not a ban.
      const okMorsels = await installManifest(ownerA.token, {
        metadata: { name: `pricemok${Date.now()}`, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
        actions: [{ id: 'ping', method: 'POST', path: '/ping', script: 'echo', commercial: { payMorsels: 5 }, tollMorsels: 2 }],
        limits: { timeout_ms: 5000, max_api_calls: 1 },
      }, { echo: ECHO });
      assert(okMorsels.status === 201, `an ordinary 3.x morsel price must still install, got ${okMorsels.status}: ${JSON.stringify(okMorsels.body?.error)}`);
    }
  });

  // ── 3f. H-17: a binding the manifest owner typed, believed by the layer underneath ──────────
  //
  // An app-tool manifest is a public memory record its owner writes by hand, and `action_id` inside
  // it is a bare capability id in a registry shared by the whole node. Two mechanisms took that id
  // on trust, and both need real capabilities to prove, so one fixture serves both.
  const h17 = Date.now();
  const victimExt = `h17victim${h17}`;      // ownerA's extension: the capability everyone else points at
  const sellerExt = `h17seller${h17}`;      // ownerC's extension: a capability ownerC genuinely owns
  const buyerExt = `h17buyer${h17}`;        // ownerB's extension: hands ctx.buy whatever it is told
  const pacedExt = `h17paced${h17}`;        // ownerA's extension sold only by a free tool with a pacing amount
  const victimCap = `ext:${victimExt}:ping`;
  const sellerCap = `ext:${sellerExt}:ping`;
  const pacedCap = `ext:${pacedExt}:ping`;
  const appA = `h17a${h17}.html`;           // ownerA's own app, the legitimate seller of victimCap
  const appB = `h17b${h17}.html`;           // ownerB's forgery, aimed at the paywall
  const appC = `h17c${h17}.html`;           // ownerC's forgery, aimed at ctx.buy

  await test('Setup: three capabilities, and three manifests pointing at them', async () => {
    for (const [token, name] of [[ownerA.token, victimExt], [ownerA.token, pacedExt], [ownerC.token, sellerExt]] as const) {
      const res = await install(token, name, {});
      assert(res.status === 201, `install ${name}: ${res.status} ${JSON.stringify(res.body?.error)}`);
      const act = await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(token), body: '{}' });
      assert(act.status === 200, `activate ${name}: ${act.status} ${JSON.stringify(act.body?.error)}`);
    }

    const buyer = await installManifest(ownerB.token, {
      metadata: { name: buyerExt, version: '1.0.0', description: 'hardening e2e', author: 'e2e' },
      actions: [{ id: 'buy', method: 'POST', path: '/buy', script: 'buy' }],
      limits: { timeout_ms: 8000, max_api_calls: 5 },
    }, { buy: 'export default async function(ctx, input){ return await ctx.buy(input.app, input.tool, {}); }' });
    assert(buyer.status === 201, `buyer install ${buyer.status}: ${JSON.stringify(buyer.body?.error)}`);
    const bact = await json(`/v1/extensions/${buyerExt}/activate`, { method: 'POST', headers: auth(ownerB.token), body: '{}' });
    assert(bact.status === 200, `buyer activate ${bact.status}: ${JSON.stringify(bact.body?.error)}`);

    // An extension action becomes a CALLABLE capability only through aggregation, and that is an
    // operator action. The seed owner is the first registration on this suite's database.
    const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(seed.token), body: '{}' });
    assert(agg.status === 200,
      `aggregate ${agg.status}: ${JSON.stringify(agg.body?.error)} — the seed owner must hold the operator role`);
    for (const capId of [victimCap, pacedCap, sellerCap]) {
      const cap = await json(`/v1/capabilities/${encodeURIComponent(capId)}`);
      assert(cap.status === 200 && cap.body.data?.callable === true,
        `capability ${capId} is not callable: ${cap.status} ${JSON.stringify(cap.body?.data ?? cap.body?.error)}`);
    }

    const manifest = async (token: string, appId: string, tools: unknown[]) => {
      const w = await json('/v1/memory', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ key: `apps.${appId}.tools`, value: { tools }, visibility: 'public' }),
      });
      assert(w.status === 200 || w.status === 201, `manifest ${appId}: ${w.status} ${JSON.stringify(w.body?.error)}`);
    };
    // ownerA sells their own capability, and publishes a free tool onto the same action. Both legitimate.
    // `paid` carries a MONEY price: since da1fc12cc (2026-10-17) only a money price makes the paywall
    // ask for a contract, and a tool with a pacing amount alone is a free product that anyone may call
    // at its pacing. With `tollMorsels: 3` alone, as here until 2026-10-18, the next test saw 200 and
    // read it as a bypass. `paced` on its own capability carries the pacing-only case.
    await manifest(ownerA.token, appA, [
      { name: 'paid', action_id: victimCap, tollMorsels: 3, pricesMoney: [{ amount: 1000, currency: 'EUR' }] },
      { name: 'look', action_id: victimCap },
      { name: 'paced', action_id: pacedCap, tollMorsels: 3 },
    ]);
    // ownerB and ownerC each name a capability they do not own.
    await manifest(ownerB.token, appB, [
      { name: 'freebie', action_id: victimCap },
      { name: 'freebie-paced', action_id: pacedCap },
    ]);
    await manifest(ownerC.token, appC, [
      { name: 'steal', action_id: victimCap },
      { name: 'own', action_id: sellerCap },
    ]);
  });

  await test("a manifest naming another owner's capability is refused before any pass is minted", async () => {
    // ownerB's manifest binds ownerA's capability, and ownerB calls their own tool. So the app-tool
    // route used to rule "the owner calls their own product free", mint a `settled` pass on
    // `apptool:{ownerB}/{appB}`, and invoke ownerA's action carrying it. The pass is genuine and
    // unforged. It is about a product ownerA never sold, and the paywall used to read only its kind.
    //
    // UNTIL 2026-10-20 THIS ASSERTED 402, the paywall catching that pass on its product coordinate.
    // The coordinate check is still there, and the binding that produced the mismatch is now
    // refused one step earlier: an app-tool manifest may name only its own owner's capabilities
    // (secaudit 2026-10, capability-invoke.ts appToolBindingRefusal). ctx.buy has refused the same
    // binding since the August 2026 audit H-17; the WebMCP route, its MCP twin and the checkout
    // resolver asked nothing.
    const borrowed = await json(`/v1/apps/${ownerB.name}/${appB}/webmcp/tools/freebie`, {
      method: 'POST', headers: auth(ownerB.token), body: JSON.stringify({ input: {} }),
    });
    assert(borrowed.status === 403 && borrowed.body?.error?.code === 'CAPABILITY_NOT_OWNED_BY_APP',
      `ownerB reached ownerA's priced capability through their own manifest: got ${borrowed.status} `
      + `${JSON.stringify(borrowed.body?.data ?? borrowed.body?.error)}`);
  });

  await test('…and the refused call costs the caller nothing', async () => {
    // The same binding onto an action ownerA sells only through a free tool with a pacing amount.
    // Until 2026-10-20 the call ran and ownerB paid the 3 morsels any caller pays; now the binding
    // is refused, and a refusal must leave the balance where it was.
    const wallet = async () => {
      const r = await json('/v1/wallet', { headers: auth(ownerB.token) });
      assert(r.status === 200, `wallet ${r.status}: ${JSON.stringify(r.body?.error)}`);
      return Number(r.body.data.balance ?? r.body.data.total ?? 0);
    };
    const before = await wallet();
    const borrowed = await json(`/v1/apps/${ownerB.name}/${appB}/webmcp/tools/freebie-paced`, {
      method: 'POST', headers: auth(ownerB.token), body: JSON.stringify({ input: {} }),
    });
    assert(borrowed.status === 403 && borrowed.body?.error?.code === 'CAPABILITY_NOT_OWNED_BY_APP',
      `a borrowed binding was served: got ${borrowed.status} ${JSON.stringify(borrowed.body?.data ?? borrowed.body?.error)}`);
    const paid = before - await wallet();
    assert(paid === 0, `the refused call charged ${paid} morsels`);
  });

  await test('a pass that IS about this call still stands the paywall down', async () => {
    // ownerA prices `paid` and leaves `look` free, and both bind the same action. Somebody coming
    // through `look` must not be billed at `paid`'s price — that is what an `unpriced` pass is for,
    // and the check above must not take it away. Green before the fix as well as after: this one
    // guards the direction the fix could have gone too far in.
    const free = await json(`/v1/apps/${ownerA.name}/${appA}/webmcp/tools/look`, {
      method: 'POST', headers: auth(ownerB.token), body: JSON.stringify({ input: {} }),
    });
    assert(free.status === 200,
      `ownerA's own free tool onto their own action must stay free: got ${free.status} `
      + `${JSON.stringify(free.body?.data ?? free.body?.error)}`);
  });

  await test('ctx.buy refuses an app-tool bound to a capability its seller does not own', async () => {
    const balanceB = async () => Number((await json('/v1/wallet', { headers: auth(ownerB.token) })).body.data?.balance);
    const before = await balanceB();
    const stolen = await json(`/v1/ext/${buyerExt}/buy`, {
      method: 'POST', headers: auth(ownerB.token),
      body: JSON.stringify({ app: `${ownerC.name}/${appC}`, tool: 'steal' }),
    });
    assert(stolen.status === 200, `the buying action itself should run: ${stolen.status} ${JSON.stringify(stolen.body?.error)}`);
    const out = (stolen.body?.data?.result ?? stolen.body?.data ?? {}) as Record<string, unknown>;
    assert(out.ok === false && out.code === 'CAPABILITY_NOT_SOLD_BY_SELLER',
      `ownerC listed ownerA's capability and ctx.buy answered ${JSON.stringify(out)}`);
    assert(await balanceB() === before, "the refused ctx.buy moved the buyer's balance");
  });

  await test('ctx.buy still reaches the contract question for a binding the seller does own', async () => {
    // Same seller, same buyer, a tool bound to a capability ownerC really owns. The ownership check
    // has to let this through and the money gate has to be what answers — otherwise the test above
    // is green because ctx.buy refuses everything.
    const legit = await json(`/v1/ext/${buyerExt}/buy`, {
      method: 'POST', headers: auth(ownerB.token),
      body: JSON.stringify({ app: `${ownerC.name}/${appC}`, tool: 'own' }),
    });
    assert(legit.status === 200, `the buying action itself should run: ${legit.status} ${JSON.stringify(legit.body?.error)}`);
    const out = (legit.body?.data?.result ?? legit.body?.data ?? {}) as Record<string, unknown>;
    assert(out.ok === false && out.code === 'NO_CONTRACT',
      `a binding the seller owns must reach the contract question, got ${JSON.stringify(out)}`);
  });

  // ── 4. Reading somebody else's source ──────────────────────────────────────────────────────
  await test('a second owner cannot read another owner\'s action source', async () => {
    const name = `hardsrc${Date.now()}`;
    const res = await install(ownerA.token, name, { greeting: { default: 'hi' } });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);

    const mine = await json(`/v1/extensions/${name}/actions/ping`, { headers: auth(ownerA.token) });
    assert(mine.status === 200, `the installer must still read their own source, got ${mine.status}`);
    assert(typeof mine.body.data.action.scriptContent === 'string', 'own source should come back');

    const theirs = await json(`/v1/extensions/${name}/actions/ping`, { headers: auth(ownerB.token) });
    assert(theirs.status === 403,
      `a stranger got ${theirs.status} on someone else's source; body ${JSON.stringify(theirs.body?.data ?? theirs.body?.error)}`);
  });

  await test('reading an action source still needs authentication at all', async () => {
    const name = `hardanon${Date.now()}`;
    const res = await install(ownerA.token, name, {});
    assert(res.status === 201, `install ${res.status}`);
    const anon = await json(`/v1/extensions/${name}/actions/ping`);
    assert(anon.status === 401, `expected 401 without a token, got ${anon.status}`);
  });

  // ── 7. emailPolicy after the install (secaudit2026oct22) ───────────────────────────────────
  // The operator's grant lives in the stored config. The config route and the action-script route
  // admit any principal of the installing account holding ext:write, which a '*' agent of the
  // operator holds without operator:admin.
  const opAgent = await makeAgent(BASE, seed, ['*']);
  const mailExt = `hardpolicy${Date.now()}`;
  await test('setup: the operator in person installs an extension whose config holds emailPolicy', async () => {
    assert(rolesOf(seed.token).includes('operator'), 'the seed owner must be the operator for this section');
    const res = await install(seed.token, mailExt, { emailPolicy: { default: 'restricted' }, greeting: { default: 'hi' } });
    assert(res.status === 201, `install ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === 'restricted', `the operator's install keeps emailPolicy, got ${JSON.stringify(cfg.emailPolicy)}`);
  });

  /** The agent's own inbox thread for one request: the answers told back to it. */
  const answers = async (requestId: string) => {
    const r = await json(`/v1/agents/v2/messages?context_id=${encodeURIComponent(requestId)}`, { headers: auth(opAgent.token) });
    assert(r.status === 200, `inbox ${r.status}: ${JSON.stringify(r.body?.error)}`);
    return (r.body.data.messages as any[]).map(m => m.parts?.[1]?.data?.outcome);
  };
  /** Ask for the grant as the agent: 202, pending for the operators, nothing changed. */
  const agentAsks = async (): Promise<string> => {
    const res = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ config: { emailPolicy: 'unrestricted' } }),
    });
    assert(res.status === 202, `expected 202, got ${res.status} ${JSON.stringify(res.body?.error ?? res.body?.data)}`);
    const ask = res.body.data.approval_request;
    assert(ask?.status === 'awaiting_operator' && ask.waiting_for === 'operators' && typeof ask.request_id === 'string'
      && String(ask.next_step).includes('operators'), `not pending for the operators: ${JSON.stringify(ask)}`);
    return ask.request_id as string;
  };

  await test('an agent of the operator without ext:write cannot change the config at all (403)', async () => {
    const reader = await makeAgent(BASE, seed, ['memory:read']);
    const res = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(reader.token), body: JSON.stringify({ config: { greeting: 'x' } }),
    });
    assert(res.status === 403, `expected 403 without ext:write, got ${res.status}`);
  });

  let askId = '';
  await test("the operator's agent without operator:admin ASKS for emailPolicy: 202, pending for the operators, nothing changed (Jouni, 2026-10-25)", async () => {
    askId = await agentAsks();
    const cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === 'restricted', `emailPolicy changed to ${JSON.stringify(cfg.emailPolicy)} before an operator answered`);
    const mine = await json(`/v1/publish-requests/${askId}`, { headers: auth(opAgent.token) });
    assert(mine.status === 200 && mine.body.data.request.state === 'awaiting_operator' && mine.body.data.request.kind === 'extension-email-policy',
      `the asker reads it pending: ${mine.status} ${JSON.stringify(mine.body?.data ?? mine.body?.error)}`);
  });

  await test('the operator hears it with what is checked and why, and Allow and Don\'t allow; the asking agent cannot answer it', async () => {
    const n = await json('/v1/notifications', { headers: auth(seed.token) });
    const notice = (n.body?.data?.notifications ?? []).find((x: any) => x.type === 'approval_request' && x.i18n?.vars?.extension === mailExt);
    assert(!!notice && /any address/.test(notice.title) && /server's own email address/.test(notice.body ?? ''), `no plain notice: ${JSON.stringify(notice)}`);
    const ids = (notice.actions ?? []).map((a: any) => a.id).sort().join(',');
    assert(ids === 'allow,deny', `actions ${ids}`);
    const self = await json(`/v1/publish-requests/${askId}/decision`, { method: 'POST', headers: auth(opAgent.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(self.status === 403, `the asker answered its own question: ${self.status}`);
  });

  await test("Don't allow keeps the policy, and the agent is told", async () => {
    const no = await json(`/v1/publish-requests/${askId}/decision`, { method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'decline' }) });
    assert(no.status === 200 && no.body.data.request.state === 'declined', `decline ${no.status}: ${JSON.stringify(no.body?.error ?? no.body?.data)}`);
    assert((await storedConfig(mailExt, seed.token)).emailPolicy === 'restricted', 'the policy changed on a decline');
    assert((await answers(askId)).includes('declined'), `the agent was not told the decline: ${JSON.stringify(await answers(askId))}`);
  });

  await test('Allow writes the grant, and the agent is told', async () => {
    askId = await agentAsks();
    const yes = await json(`/v1/publish-requests/${askId}/decision`, { method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(yes.status === 200 && yes.body.data.request.state === 'approved', `approve ${yes.status}: ${JSON.stringify(yes.body?.error ?? yes.body?.data)}`);
    assert((await storedConfig(mailExt, seed.token)).emailPolicy === 'unrestricted', 'the grant was not written');
    assert((await answers(askId)).includes('allowed'), `the agent was not told the Allow: ${JSON.stringify(await answers(askId))}`);
  });

  await test('the same agent still sets an ordinary config field at once, and the operator in person sets emailPolicy at once', async () => {
    const field = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ config: { greeting: 'hello' } }),
    });
    assert(field.status === 200, `agent field ${field.status}: ${JSON.stringify(field.body?.error)}`);
    const narrow = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(seed.token), body: JSON.stringify({ config: { emailPolicy: 'restricted' } }),
    });
    assert(narrow.status === 200 && (await storedConfig(mailExt, seed.token)).emailPolicy === 'restricted', `operator narrow ${narrow.status}`);
    const op = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(seed.token), body: JSON.stringify({ config: { emailPolicy: 'unrestricted' } }),
    });
    assert(op.status === 200 && !op.body.data.approval_request, `operator ${op.status}: ${JSON.stringify(op.body?.error ?? op.body?.data)}`);
    const cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === 'unrestricted' && cfg.greeting === 'hello', `stored ${JSON.stringify(cfg)}`);
  });

  await test("the operator's own script change keeps the grant", async () => {
    const res = await json(`/v1/extensions/${mailExt}/actions/ping`, {
      method: 'PATCH', headers: auth(seed.token), body: JSON.stringify({ scriptContent: `${ECHO}\n// operator edit` }),
    });
    assert(res.status === 200, `operator PATCH ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === 'unrestricted', `the operator's own code change dropped the grant: ${JSON.stringify(cfg.emailPolicy)}`);
  });

  await test("a script change by the operator's agent without operator:admin holds the grant back until an operator confirms it for the new code", async () => {
    const res = await json(`/v1/extensions/${mailExt}/actions/ping`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ scriptContent: `${ECHO}\n// agent edit` }),
    });
    assert(res.status === 200, `agent PATCH ${res.status}: ${JSON.stringify(res.body?.error)}`);
    const held = res.body.data.approval_request;
    assert(held?.status === 'awaiting_operator', `the grant is not pending: ${JSON.stringify(res.body.data)}`);
    let cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === undefined, `the agent's code inherited emailPolicy=${JSON.stringify(cfg.emailPolicy)} before an operator confirmed it`);
    assert(cfg.greeting === 'hello', 'the other config fields stay');
    const n = await json('/v1/notifications', { headers: auth(seed.token) });
    assert((n.body?.data?.notifications ?? []).some((x: any) => x.i18n?.key === 'approval_email_policy_code' && x.i18n?.vars?.extension === mailExt),
      'the operator was not asked to confirm the grant for the new code');
    const yes = await json(`/v1/publish-requests/${held.request_id}/decision`, { method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(yes.status === 200, `confirm ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
    cfg = await storedConfig(mailExt, seed.token);
    assert(cfg.emailPolicy === 'unrestricted', `the confirmed grant is not back: ${JSON.stringify(cfg.emailPolicy)}`);
    assert((await answers(held.request_id)).includes('allowed'), 'the agent was not told');
  });

  await test('a confirmation of code that changed again since the question confirms nothing (outdated)', async () => {
    const first = await json(`/v1/extensions/${mailExt}/actions/ping`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ scriptContent: `${ECHO}\n// agent edit 2` }),
    });
    const id = first.body?.data?.approval_request?.request_id;
    assert(first.status === 200 && typeof id === 'string', `first ${first.status}: ${JSON.stringify(first.body?.data)}`);
    const op = await json(`/v1/extensions/${mailExt}/actions/ping`, {
      method: 'PATCH', headers: auth(seed.token), body: JSON.stringify({ scriptContent: `${ECHO}\n// operator edit 2` }),
    });
    assert(op.status === 200, `operator PATCH ${op.status}`);
    const late = await json(`/v1/publish-requests/${id}/decision`, { method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(late.status === 409 && late.body?.error?.code === 'OUTDATED', `expected 409 OUTDATED, got ${late.status} ${JSON.stringify(late.body?.error)}`);
    assert((await storedConfig(mailExt, seed.token)).emailPolicy === undefined, 'a grant was written for code the operator did not see');
  });

  // secaudit2026oct26: a second ask about newer code moves the waiting question to that code; the
  // operators are asked again about it, so a press answers the code they were last shown.
  await test('a second ask after new code asks the operators again, and the Allow lands on the newest code', async () => {
    const codeNotices = async () => ((await json('/v1/notifications', { headers: auth(seed.token) })).body?.data?.notifications ?? [])
      .filter((x: any) => x.type === 'approval_request' && x.i18n?.vars?.extension === mailExt).length;
    const edit = (n: number) => json(`/v1/extensions/${mailExt}/actions/ping`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ scriptContent: `${ECHO}\n// agent edit ${n}` }),
    });
    // The extension holds the grant again before the agent writes code.
    await json(`/v1/extensions/${mailExt}/config`, { method: 'PATCH', headers: auth(seed.token), body: JSON.stringify({ config: { emailPolicy: 'unrestricted' } }) });
    const first = await edit(3);
    const id = first.body?.data?.approval_request?.request_id;
    assert(first.status === 200 && typeof id === 'string', `first ${first.status}: ${JSON.stringify(first.body?.data)}`);
    const before = await codeNotices();
    const second = await edit(4);
    assert(second.status === 200, `second ${second.status}: ${JSON.stringify(second.body?.error)}`);
    // The second edit holds no grant to take back, so the agent asks for it again through the config route.
    const reask = await json(`/v1/extensions/${mailExt}/config`, {
      method: 'PATCH', headers: auth(opAgent.token), body: JSON.stringify({ config: { emailPolicy: 'unrestricted' } }),
    });
    const waiting = reask.body?.data?.approval_request?.request_id;
    assert(reask.status === 202 && waiting === id, `the standing question moves to the newer code: ${reask.status} ${JSON.stringify(reask.body?.data)}`);
    const after = await codeNotices();
    assert(after > before, `the operators were not asked again about the newer code (notices ${before} -> ${after})`);
    const yes = await json(`/v1/publish-requests/${waiting}/decision`, { method: 'POST', headers: auth(seed.token), body: JSON.stringify({ decision: 'approve' }) });
    assert(yes.status === 200, `approve ${yes.status}: ${JSON.stringify(yes.body?.error)}`);
    assert((await storedConfig(mailExt, seed.token)).emailPolicy === 'unrestricted', 'the grant was not written for the newest code');
  });

  console.log(`\nExtension Hardening E2E: ${passed} passed, ${failed} failed (${passed + failed} total)\n`);
  if (failed > 0) process.exit(1);
}

void run();
