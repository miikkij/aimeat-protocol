/**
 * @file e2e-access-tokens.ts
 * @description E2E for owner-created Personal Access Tokens (plan 2026-06-03-agent-access-tokens,
 *   Phase 2: management CRUD + exchange), plus the denial dimensions the route depends on: the
 *   minting route is owner-only (a scoped agent must not be able to mint {grant_owner:true}), and
 *   revocation is owner-scoped (owner A must not revoke owner B's tokens).
 * @structure Phase 0 owners · 1 scoped token + scope enforcement · 1b direct PAT bearer · 2 owner
 *   token · 3 operator gating · 3b owner-only minting · 4 list/revoke/expiry/bad input · 5 browser
 *   cookie + access overview.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-access-tokens
 * @version-history
 *   2026-12-13 — Phase 11 and 11b (what a token's session approves ends with the token) moved unchanged
 *     to test/e2e-access-token-approvals.ts: this suite went past 800 lines and the device flow belongs
 *     in test/helpers/agent-device.ts (check:suite-hygiene).
 *   2026-12-13 — Phase 10: a token made by a Full token's session (and its session's sessions)
 *     ends when that token is revoked and never expires after it; making one still works, and a
 *     token the person made in person is not touched (security review M3).
 *   2026-10-25 — Phase 5: an owner token on a request another origin composed authenticates it and
 *     sets no apex session cookie; the apex's own request and a navigation still get it
 *     (secaudit2026oct22, maybeSetPatBrowserSession-cross-origin-cookie-set).
 *   2026-10-16 — Phase 6's last case follows the owner-bearer refusal (QA audit S1-01): an owner access
 *     token, operator or not, gets 403 OWNER_REFRESH_USES_COOKIE and no token.
 *   2026-10-16 — Phase 6: a Bearer refresh of an owner PAT without grant_operator on an operator account, or of its exchanged JWT, never gains operator and is sent to the exchange; a revoked PAT's JWT cannot be renewed; an operator session still refreshes to operator (QA audit P3-03).
 *   v1.2.0 — 2026-10-09 — Phase 1c: a replayed PAT mint (same Idempotency-Key) is answered 409 and
 *            never carries the token again (secrets audit 2026-10-09, finding 1.8).
 *   v1.1.0 — 2026-07-29 — Add the owner-only minting/list/revoke denials for a scoped agent session,
 *            cross-owner PAT revocation, and the create route's bad-input codes (batch 01, holes 1+5).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface Call { status: number; data: any }
async function api(path: string, opts: { method?: string; body?: any; bearer?: string } = {}): Promise<Call> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.bearer) headers.Authorization = 'Bearer ' + opts.bearer;
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? 'POST', headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* no body */ }
  return { status: res.status, data };
}
function jwtRoles(jwt: string): string[] {
  try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).roles || []; }
  catch { return []; }
}
async function registerAndLogin(username: string, password: string): Promise<string> {
  const reg = await api('/v1/ghii', { body: { username, display_name: username, password } });
  assert(reg.status === 201 && reg.data?.ok, `register ${username} failed: ${reg.status} ${reg.data?.error?.message}`);
  const login = await api('/v1/ghii/login', { body: { username, password } });
  assert(login.status === 200 && login.data?.ok, `login ${username} failed: ${login.status}`);
  return login.data.data.token;
}

// A browser-like request (Mozilla UA) that captures the aimeat_rt Set-Cookie and can resend it.
async function browserCall(path: string, opts: { method?: string; bearer?: string; cookie?: string; csrf?: boolean; body?: any; headers?: Record<string, string> } = {}): Promise<{ status: number; data: any; setRt: string | null }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    ...(opts.headers ?? {}),
  };
  if (opts.bearer) headers.Authorization = 'Bearer ' + opts.bearer;
  if (opts.cookie) headers.Cookie = 'aimeat_rt=' + encodeURIComponent(opts.cookie);
  if (opts.csrf) headers['X-AIMEAT-Refresh'] = '1';
  const res = await fetch(`${BASE}${path}`, { method: opts.method ?? 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data: any = null;
  try { data = await res.json(); } catch { /* no body */ }
  let setRt: string | null = null;
  const h: any = res.headers;
  const cookies: string[] = typeof h.getSetCookie === 'function' ? h.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean) as string[];
  for (const c of cookies) { const m = /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c); if (m) setRt = decodeURIComponent(m[1]); }
  return { status: res.status, data, setRt };
}

async function main() {
  const stamp = Date.now();
  const userA = `pata${stamp}`;   // first owner → operator (self-heal on login)
  const userB = `patb${stamp}`;   // second owner → non-operator
  const pw = 'AccessT0ken#Pw';

  let jwtA = '', jwtB = '';

  console.log('\nPhase 0 — Owners');
  await test('register + login owner A (operator) and owner B (non-operator)', async () => {
    jwtA = await registerAndLogin(userA, pw); // logs in first → promoted to operator
    jwtB = await registerAndLogin(userB, pw);
  });

  console.log('\nPhase 1 — Scoped token + scope enforcement');
  let scopedToken = '';
  await test('owner B creates a scoped token (memory:read only)', async () => {
    const r = await api('/v1/access/tokens', {
      bearer: jwtB,
      body: { label: 'reader', scopes: ['memory:read'] },
    });
    assert(r.status === 201 && r.data?.ok, `create failed: ${r.status} ${r.data?.error?.message}`);
    assert(typeof r.data.data.token === 'string' && r.data.data.token.startsWith('aimeat_pat_'), 'should return a raw token once');
    assert(r.data.data.gaii.startsWith('apptester-'), 'scoped token should get a dedicated test GAII');
    scopedToken = r.data.data.token;
  });

  let scopedJwt = '';
  await test('exchange the scoped token → agent JWT with only its scopes', async () => {
    const r = await api('/v1/auth/token/exchange', { bearer: scopedToken });
    assert(r.status === 200 && r.data?.ok, `exchange failed: ${r.status} ${r.data?.error?.message}`);
    scopedJwt = r.data.data.access_token;
    const roles = jwtRoles(scopedJwt);
    assert(roles.includes('agent') && !roles.includes('owner'), `scoped JWT must be agent-only, got ${roles}`);
  });

  await test('scoped JWT can read (memory:read) but NOT write (memory:write denied)', async () => {
    const read = await api('/v1/memory', { method: 'GET', bearer: scopedJwt });
    assert(read.status === 200, `memory read should work, got ${read.status}`);
    const write = await api('/v1/memory', { bearer: scopedJwt, body: { key: 'x', value: { a: 1 }, visibility: 'private' } });
    assert(write.status === 403, `memory write should be denied (403), got ${write.status}`);
  });

  console.log('\nPhase 1b — direct PAT-as-Bearer (header auth, no exchange)');
  await test('the raw token used DIRECTLY as a Bearer header is recognized', async () => {
    // No exchange step — the middleware recognizes the token from the header.
    const read = await api('/v1/memory', { method: 'GET', bearer: scopedToken });
    assert(read.status === 200, `direct PAT read should work, got ${read.status}`);
    const write = await api('/v1/memory', { bearer: scopedToken, body: { key: 'y', value: { a: 2 }, visibility: 'private' } });
    assert(write.status === 403, `direct PAT write should be denied (scope enforced), got ${write.status}`);
  });

  // Secrets audit 2026-10-09, finding 1.8: the idempotency cache kept the whole response for 24
  // hours, so the same Idempotency-Key handed the raw token out a second time.
  console.log('\nPhase 1c — a replayed mint does not hand the token out again');
  await test('a replay with the same Idempotency-Key answers 409 and carries no token', async () => {
    const mint = () => fetch(`${BASE}/v1/access/tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwtB}`, 'Idempotency-Key': key },
      body: JSON.stringify({ label: 'replayed', scopes: ['memory:read'] }),
    });
    const key = crypto.randomUUID();
    const first = await mint();
    const firstBody = await first.json() as any;
    assert(first.status === 201 && typeof firstBody.data?.token === 'string', `mint: ${first.status}`);
    const replay = await mint();
    const replayText = await replay.text();
    assert(!replayText.includes(firstBody.data.token), `the replay carried the token again: ${replay.status}`);
    assert(replay.status === 409 && JSON.parse(replayText).error?.code === 'IDEMPOTENCY_RESULT_UNAVAILABLE',
      `a replay is answered like a lost response: ${replay.status} ${replayText.slice(0, 200)}`);
    // The mint ran once: one token with this label.
    const list = await api('/v1/access/tokens', { method: 'GET', bearer: jwtB });
    const rows = (list.data?.data?.tokens ?? []).filter((t: any) => t.label === 'replayed');
    assert(rows.length === 1, `one token was minted, found ${rows.length}`);
  });

  console.log('\nPhase 2 — Full owner token');
  await test('owner token exchanges to an owner session that bypasses scopes', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'as-me', grant_owner: true } });
    assert(c.status === 201 && c.data?.ok, `create owner token failed: ${c.status}`);
    const ownerToken = c.data.data.token;
    const x = await api('/v1/auth/token/exchange', { bearer: ownerToken });
    assert(x.status === 200, `exchange failed: ${x.status}`);
    const roles = jwtRoles(x.data.data.access_token);
    assert(roles.includes('owner'), `owner token JWT must have owner role, got ${roles}`);
    // Owner bypasses scopes → memory write works via the exchanged JWT...
    const write = await api('/v1/memory', { bearer: x.data.data.access_token, body: { key: 'owner-test', value: { ok: true }, visibility: 'private' } });
    assert(write.status === 200 || write.status === 201, `owner memory write should work, got ${write.status}`);
    // ...and equally via the raw owner token used DIRECTLY as a Bearer header.
    const directWrite = await api('/v1/memory', { bearer: ownerToken, body: { key: 'owner-direct', value: { ok: true }, visibility: 'private' } });
    assert(directWrite.status === 200 || directWrite.status === 201, `direct owner token write should work, got ${directWrite.status}`);
  });

  console.log('\nPhase 3 — Operator gating');
  await test('non-operator owner CANNOT create an operator token (403)', async () => {
    const r = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'op', grant_operator: true } });
    assert(r.status === 403, `expected 403 for non-operator, got ${r.status}`);
  });
  await test('operator owner CAN create an operator token → JWT has operator', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtA, body: { label: 'op', grant_operator: true } });
    assert(c.status === 201 && c.data?.ok, `operator create failed: ${c.status} ${c.data?.error?.message}`);
    const x = await api('/v1/auth/token/exchange', { bearer: c.data.data.token });
    assert(x.status === 200, `exchange failed: ${x.status}`);
    const roles = jwtRoles(x.data.data.access_token);
    assert(roles.includes('owner') && roles.includes('operator'), `operator token JWT must have operator, got ${roles}`);
  });

  console.log('\nPhase 3b — The minting route is owner-only (scope escape)');
  await test('a scoped agent session CANNOT mint, list or revoke access tokens', async () => {
    // Without requireRole('owner') the handler takes its owner from req.auth!.owner, so a
    // memory:read agent mints {grant_owner:true} and exchanges it for a full owner JWT.
    const mint = await api('/v1/access/tokens', { bearer: scopedJwt, body: { label: 'escalate', grant_owner: true } });
    assert(mint.status === 403, `scoped agent minting an owner token must be 403, got ${mint.status}`);
    assert(mint.data?.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${mint.data?.error?.code}`);

    const list = await api('/v1/access/tokens', { method: 'GET', bearer: scopedJwt });
    assert(list.status === 403, `scoped agent listing owner tokens must be 403, got ${list.status}`);
    assert(list.data?.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${list.data?.error?.code}`);

    // ...and it cannot revoke one of the owner's real tokens either.
    const own = await api('/v1/access/tokens', { method: 'GET', bearer: jwtB });
    const victimId = own.data.data.tokens[0].id;
    const del = await api(`/v1/access/tokens/${victimId}`, { method: 'DELETE', bearer: scopedJwt });
    assert(del.status === 403, `scoped agent revoking an owner token must be 403, got ${del.status}`);
    assert(del.data?.error?.code === 'ACCESS_DENIED', `expected ACCESS_DENIED, got ${del.data?.error?.code}`);

    // The escalation the mint would have bought must not exist: the agent still cannot write memory.
    const write = await api('/v1/memory', { bearer: scopedJwt, body: { key: 'still-denied', value: { a: 1 }, visibility: 'private' } });
    assert(write.status === 403, `the scoped agent must still be scope-limited, got ${write.status}`);
  });

  console.log('\nPhase 4 — List, revoke, expiry, auth');
  await test('list shows the owner tokens and never the raw token', async () => {
    const r = await api('/v1/access/tokens', { method: 'GET', bearer: jwtB });
    assert(r.status === 200 && r.data?.ok, `list failed: ${r.status}`);
    assert(r.data.data.tokens.length >= 2, 'owner B should have at least 2 tokens');
    assert(r.data.data.tokens.every((t: any) => !('token' in t)), 'list must not leak the raw token');
  });

  await test('revoking a token makes its exchange fail (401)', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'temp', scopes: ['memory:read'] } });
    const id = c.data.data.id, tok = c.data.data.token;
    const del = await api(`/v1/access/tokens/${id}`, { method: 'DELETE', bearer: jwtB });
    assert(del.status === 200 && del.data?.ok, `revoke failed: ${del.status}`);
    const x = await api('/v1/auth/token/exchange', { bearer: tok });
    assert(x.status === 401, `exchange after revoke should be 401, got ${x.status}`);
    // ...and the revoked token is rejected when used directly as a header too.
    const direct = await api('/v1/memory', { method: 'GET', bearer: tok });
    assert(direct.status === 401, `revoked token used directly should be 401, got ${direct.status}`);
  });

  // secaudit2026oct22 (exchanged-pat-jwt-outlives-revoke): the JWT exchanged from a PAT named no PAT
  // row, so it kept working for its whole lifetime after the PAT was revoked, and an owner-level one
  // could mint a fresh PAT that outlived the revoke. Core AUTH-07: a revocation takes effect at once.
  await test('a JWT exchanged from a PAT stops working when the PAT is revoked; an unrevoked one keeps working', async () => {
    for (const [label, body] of [['x-owner', { grant_owner: true }], ['x-scoped', { scopes: ['memory:read'] }]] as const) {
      const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label, ...body } });
      assert(c.status === 201, `create ${label}: ${c.status}`);
      const x = await api('/v1/auth/token/exchange', { bearer: c.data.data.token });
      assert(x.status === 200, `exchange ${label}: ${x.status}`);
      const exchanged = x.data.data.access_token;
      const before = await api('/v1/memory', { method: 'GET', bearer: exchanged });
      assert(before.status === 200, `${label}: the exchanged JWT works while the PAT stands, got ${before.status}`);
      const del = await api(`/v1/access/tokens/${c.data.data.id}`, { method: 'DELETE', bearer: jwtB });
      assert(del.status === 200, `revoke ${label}: ${del.status}`);
      const after = await api('/v1/memory', { method: 'GET', bearer: exchanged });
      assert(after.status === 401, `SECURITY: ${label}: the exchanged JWT still works after the revoke, got ${after.status}`);
      if (label === 'x-owner') {
        const mint = await api('/v1/access/tokens', { bearer: exchanged, body: { label: 'after-revoke', grant_owner: true } });
        assert(mint.status === 401, `SECURITY: the exchanged JWT minted a PAT after the revoke, got ${mint.status}`);
      }
    }
  });

  await test('owner A CANNOT revoke owner B\'s token (revocation is owner-scoped)', async () => {
    // The `AND owner = ?` lives inside storage.revokePat — exactly where a refactor drops it.
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'victim', scopes: ['memory:read'] } });
    assert(c.status === 201, `create victim token failed: ${c.status}`);
    const victimId = c.data.data.id, victimTok = c.data.data.token;

    const del = await api(`/v1/access/tokens/${victimId}`, { method: 'DELETE', bearer: jwtA });
    assert(del.status === 404, `cross-owner revoke must be 404, got ${del.status}`);
    assert(del.data?.error?.code === 'NOT_FOUND', `expected NOT_FOUND, got ${del.data?.error?.code}`);

    // The refusal was real, not cosmetic: B's token still exchanges.
    const x = await api('/v1/auth/token/exchange', { bearer: victimTok });
    assert(x.status === 200, `B's token must still work after A's attempt, got ${x.status}`);
  });

  await test('create rejects bad input with the right code', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ scopes: ['memory:read'] }, 'INVALID_INPUT'],                              // no label
      [{ label: 'x'.repeat(121), scopes: ['memory:read'] }, 'INVALID_INPUT'],      // oversize label
      [{ label: 'x' }, 'INVALID_INPUT'],                                           // scoped token, no scopes
      [{ label: 'x', scopes: ['memory:read'], expires_in: -5 }, 'INVALID_INPUT'],  // negative expiry
    ];
    for (const [body, code] of cases) {
      const r = await api('/v1/access/tokens', { bearer: jwtB, body });
      assert(r.status === 400, `${JSON.stringify(body)} should be 400, got ${r.status}`);
      assert(r.data?.error?.code === code, `expected ${code} for ${JSON.stringify(body)}, got ${r.data?.error?.code}`);
    }
  });

  await test('expired token is rejected at exchange', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'short', scopes: ['memory:read'], expires_in: 1 } });
    assert(c.status === 201, `create failed: ${c.status}`);
    await sleep(1200);
    const x = await api('/v1/auth/token/exchange', { bearer: c.data.data.token });
    assert(x.status === 401, `expired token exchange should be 401, got ${x.status}`);
    // Used directly as a header, an expired token is rejected too.
    const direct = await api('/v1/memory', { method: 'GET', bearer: c.data.data.token });
    assert(direct.status === 401, `expired token used directly should be 401, got ${direct.status}`);
  });

  await test('management requires owner auth; exchange rejects garbage tokens', async () => {
    const noauth = await api('/v1/access/tokens', { body: { label: 'x', scopes: ['memory:read'] } });
    assert(noauth.status === 401 || noauth.status === 403, `create without auth should be 401/403, got ${noauth.status}`);
    const bad = await api('/v1/auth/token/exchange', { bearer: 'aimeat_pat_not_a_real_token' });
    assert(bad.status === 401, `garbage exchange should be 401, got ${bad.status}`);
  });

  console.log('\nPhase 5 — Browser session cookie (owner token)');
  await test('owner token on a browser request sets aimeat_rt = the token; refreshes; revoke kills it', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'browser', grant_owner: true } });
    const ownerPat = c.data.data.token;
    // A browser request carrying the owner token gets the httpOnly cookie set to the token.
    const r = await browserCall('/v1/memory', { method: 'GET', bearer: ownerPat });
    assert(r.status === 200, `browser GET should work, got ${r.status}`);
    assert(r.setRt === ownerPat, 'should set the aimeat_rt cookie to the token');
    // The app boot then refreshes from that cookie into an owner token.
    const refresh = await browserCall('/v1/auth/refresh', { method: 'POST', cookie: ownerPat, csrf: true });
    assert(refresh.status === 200 && refresh.data?.ok, `cookie refresh should work, got ${refresh.status}`);
    assert(jwtRoles(refresh.data.data.token).includes('owner'), 'cookie refresh should yield an owner token');
    // Revoke → the cookie stops working immediately.
    const list = await api('/v1/access/tokens', { method: 'GET', bearer: jwtB });
    const id = list.data.data.tokens.find((t: any) => t.label === 'browser').id;
    await api(`/v1/access/tokens/${id}`, { method: 'DELETE', bearer: jwtB });
    const after = await browserCall('/v1/auth/refresh', { method: 'POST', cookie: ownerPat, csrf: true });
    assert(after.status === 401, `revoked PAT cookie refresh should be 401, got ${after.status}`);
  });

  // secaudit2026oct22 (maybeSetPatBrowserSession-cross-origin-cookie-set): a page on another origin
  // (an app on a same-site app host) could send its author's owner token with credentials and have
  // the apex session cookie replaced with it. Only a request the apex itself made, or a navigation,
  // gets the cookie; the token still authenticates the request either way.
  await test('an owner token on a request another origin composed does NOT set the session cookie', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'cross-origin', grant_owner: true } });
    const ownerPat = c.data.data.token;
    const cases: Array<[string, Record<string, string>]> = [
      ['a same-site app origin', { Origin: 'https://someapp.apps.node.test', 'Sec-Fetch-Site': 'same-site' }],
      ['a cross-site origin', { Origin: 'https://elsewhere.test', 'Sec-Fetch-Site': 'cross-site' }],
      ['an app origin without Sec-Fetch-Site', { Origin: 'https://someapp.apps.node.test' }],
      ['same-site with no Origin header', { 'Sec-Fetch-Site': 'same-site' }],
    ];
    for (const [what, headers] of cases) {
      const r = await browserCall('/v1/memory', { method: 'GET', bearer: ownerPat, headers });
      assert(r.status === 200, `${what}: the token still authenticates the request, got ${r.status}`);
      assert(!r.setRt, `SECURITY: ${what} set the apex session cookie`);
    }
    // The apex's own page (same-origin) and a navigation (none) still get it.
    const own = await browserCall('/v1/memory', { method: 'GET', bearer: ownerPat, headers: { Origin: new URL(BASE).origin, 'Sec-Fetch-Site': 'same-origin' } });
    assert(own.setRt === ownerPat, 'a same-origin request from the apex should set the cookie');
    const nav = await browserCall('/v1/memory', { method: 'GET', bearer: ownerPat, headers: { 'Sec-Fetch-Site': 'none' } });
    assert(nav.setRt === ownerPat, 'a navigation (Sec-Fetch-Site: none) should set the cookie');
  });

  await test('a scoped token on a browser request does NOT set a session cookie', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'scoped-browser', scopes: ['memory:read'] } });
    const r = await browserCall('/v1/memory', { method: 'GET', bearer: c.data.data.token });
    assert(r.status === 200, `scoped browser GET should work, got ${r.status}`);
    assert(!r.setRt, 'scoped token must NOT set a browser session cookie');
  });

  console.log('\nPhase 5 — Access tab overview composite (Phase 4 DbService)');
  await test('GET /v1/access/overview folds the Access tab mount into one call', async () => {
    const ov = await api('/v1/access/overview', { method: 'GET', bearer: jwtB });
    assert(ov.status === 200 && ov.data?.ok, `overview ${ov.status}: ${JSON.stringify(ov.data?.error)}`);
    const d = ov.data.data;
    assert(Array.isArray(d.consent?.consents), 'consent.consents is an array');
    assert('publicKey' in d, 'publicKey present');
    assert(Array.isArray(d.appGrants?.grants), 'appGrants.grants is an array');
    assert(Array.isArray(d.accessTokens?.tokens), 'accessTokens.tokens is an array');
    assert(Array.isArray(d.groups?.groups), 'groups.groups is an array');
    assert(d.agentDefaults?.defaults && typeof d.agentDefaults.defaults === 'object', 'agentDefaults.defaults is an object');
    // The tokens section equals the standalone endpoint (same composition, one read scope).
    const toks = await api('/v1/access/tokens', { method: 'GET', bearer: jwtB });
    assert(d.accessTokens.tokens.length === toks.data.data.tokens.length,
      `overview tokens (${d.accessTokens.tokens.length}) == /access/tokens (${toks.data.data.tokens.length})`);
  });

  await test('GET /v1/access/overview is owner-only (agent/scoped session → 403)', async () => {
    const ag = await api('/v1/access/overview', { method: 'GET', bearer: scopedJwt });
    assert(ag.status === 403, `agent overview should be 403 (owner-only), got ${ag.status}`);
  });

  // QA audit P3-03: the Bearer branch of POST /v1/auth/refresh minted the ACCOUNT's roles, so an
  // owner-level PAT made without grant_operator on an operator account (resolvePat gives it
  // ['owner']), or a JWT exchanged from one, came back with 'operator' after one refresh, and the
  // new JWT outlived a revoke of the PAT, renewable again and again.
  console.log('\nPhase 6 — A Bearer refresh never widens, and a PAT is renewed only from the PAT');
  await test('an owner PAT without grant_operator on an operator account never refreshes to operator', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtA, body: { label: 'owner-no-op', grant_owner: true } });
    assert(c.status === 201, `create owner token on the operator account: ${c.status} ${c.data?.error?.message}`);
    const pat = c.data.data.token;
    const x = await api('/v1/auth/token/exchange', { bearer: pat });
    assert(x.status === 200, `exchange: ${x.status}`);
    const exchanged = x.data.data.access_token;
    assert(!jwtRoles(exchanged).includes('operator'), `the exchanged JWT has no operator: ${jwtRoles(exchanged)}`);
    for (const [what, bearer] of [['the raw PAT', pat], ['the exchanged JWT', exchanged]] as const) {
      const r = await api('/v1/auth/refresh', { bearer });
      const roles = r.status === 200 ? jwtRoles(r.data.data.token) : [];
      assert(!roles.includes('operator'), `SECURITY: refreshing ${what} returned operator: ${JSON.stringify(roles)}`);
      assert(r.status === 403 && r.data?.error?.details?.renew_at === '/v1/auth/token/exchange',
        `refreshing ${what} is sent to the exchange: ${r.status} ${JSON.stringify(r.data?.error)}`);
    }
  });

  await test('a JWT exchanged from a revoked PAT cannot be renewed', async () => {
    const c = await api('/v1/access/tokens', { bearer: jwtB, body: { label: 'revoked-then-refresh', grant_owner: true } });
    assert(c.status === 201, `create: ${c.status}`);
    const x = await api('/v1/auth/token/exchange', { bearer: c.data.data.token });
    assert(x.status === 200, `exchange: ${x.status}`);
    const del = await api(`/v1/access/tokens/${c.data.data.id}`, { method: 'DELETE', bearer: jwtB });
    assert(del.status === 200, `revoke: ${del.status}`);
    const r = await api('/v1/auth/refresh', { bearer: x.data.data.access_token });
    assert(r.status !== 200, `SECURITY: a revoked PAT's JWT was renewed: ${r.status}`);
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.data?.error)}`);
  });

  // An owner session renews with its refresh cookie only (QA audit S1-01): a Bearer refresh of an
  // owner access token, operator or not, is refused and mints nothing, so it cannot widen either.
  await test('an owner access token, operator or not, is not renewed by Bearer and is sent to the cookie', async () => {
    for (const [what, bearer] of [['operator session', jwtA], ['owner session', jwtB]] as const) {
      const r = await api('/v1/auth/refresh', { bearer });
      assert(r.status === 403 && r.data?.error?.code === 'OWNER_REFRESH_USES_COOKIE',
        `${what} Bearer refresh: ${r.status} ${JSON.stringify(r.data?.error)}`);
      assert(!r.data?.data?.token, `${what}: no token is minted`);
    }
  });

  // secaudit2026oct26: signing out everywhere (and a password reset or change) leaves the person's own
  // access tokens working, since programs run on them; the person is told which ones act as them.
  console.log('\nPhase 9 — Sign out everywhere names the access tokens that still act as you');
  const userC = `patc${stamp}`;
  let ownerPatC = '', scopedPatC = '';
  await test('setup: owner C makes a Full access token and a scoped one', async () => {
    const jwtC = await registerAndLogin(userC, pw);
    const full = await api('/v1/access/tokens', { bearer: jwtC, body: { label: `my-script-${stamp}`, grant_owner: true } });
    const scoped = await api('/v1/access/tokens', { bearer: jwtC, body: { label: `reader-${stamp}`, scopes: ['memory:read'] } });
    assert(full.status === 201 && scoped.status === 201, `mint: ${full.status} ${scoped.status}`);
    ownerPatC = full.data.data.token;
    scopedPatC = scoped.data.data.token;
    const out = await api('/v1/auth/sessions', { method: 'DELETE', bearer: jwtC });
    assert(out.status === 200, `sign out everywhere: ${out.status} ${JSON.stringify(out.data?.error)}`);
  });

  await test('after sign out everywhere the person is told which access tokens still act as them', async () => {
    let notice: any;
    for (let i = 0; i < 20 && !notice; i++) {
      const n = await api('/v1/notifications', { method: 'GET', bearer: ownerPatC });
      notice = (n.data?.data?.notifications ?? []).find((x: any) => x.type === 'owner_tokens_kept');
      if (!notice) await sleep(150);
    }
    assert(!!notice, 'no owner_tokens_kept notice');
    assert(notice.body.includes(`my-script-${stamp}`) && !notice.body.includes(`reader-${stamp}`), `body: ${notice.body}`);
    assert(notice.link === '/v1/profile#access', `link: ${notice.link}`);
  });

  await test('usage: both access tokens keep working after sign out everywhere', async () => {
    for (const t of [ownerPatC, scopedPatC]) {
      const r = await api('/v1/auth/token/exchange', { bearer: t });
      assert(r.status === 200 && r.data?.ok, `exchange: ${r.status} ${r.data?.error?.message}`);
    }
  });

  // Security review M3 (2026-12-13): a session on a Full access token made new Full tokens that kept
  // working after the person revoked the token it came from. A token a token's session makes now
  // ends with it (revoked with it, and never expiring after it); making one stays possible.
  console.log('\nPhase 10 — A token made by a token\'s session ends with that token');
  const userD = `patd${stamp}`;
  let jwtD = '', rootD = '', rootIdD = '', ownD = '';
  let childFull = '', childScoped = '', grandChild = '', childExchanged = '';
  await test('setup: owner D makes a Full token (1 hour) and a second Full token in person', async () => {
    jwtD = await registerAndLogin(userD, pw);
    const root = await api('/v1/access/tokens', { bearer: jwtD, body: { label: `root-${stamp}`, grant_owner: true, expires_in: 3600 } });
    const own = await api('/v1/access/tokens', { bearer: jwtD, body: { label: `own-${stamp}`, grant_owner: true } });
    assert(root.status === 201 && own.status === 201, `mint: ${root.status} ${own.status}`);
    rootD = root.data.data.token; rootIdD = root.data.data.id; ownD = own.data.data.token;
  });

  await test('use kept: the Full token\'s session makes a Full token and a scoped token, and both work', async () => {
    const full = await api('/v1/access/tokens', { bearer: rootD, body: { label: `child-full-${stamp}`, grant_owner: true } });
    const scoped = await api('/v1/access/tokens', { bearer: rootD, body: { label: `child-scoped-${stamp}`, scopes: ['memory:read'] } });
    assert(full.status === 201 && scoped.status === 201, `child mint: ${full.status} ${scoped.status}`);
    childFull = full.data.data.token; childScoped = scoped.data.data.token;
    const grand = await api('/v1/access/tokens', { bearer: childFull, body: { label: `grand-${stamp}`, grant_owner: true } });
    assert(grand.status === 201, `grandchild mint: ${grand.status}`);
    grandChild = grand.data.data.token;
    const x = await api('/v1/auth/token/exchange', { bearer: childFull });
    assert(x.status === 200, `exchange child: ${x.status}`);
    childExchanged = x.data.data.access_token;
    for (const t of [childFull, childScoped, grandChild, childExchanged]) {
      const r = await api('/v1/memory', { method: 'GET', bearer: t });
      assert(r.status === 200, `a child token works before the revoke, got ${r.status}`);
    }
  });

  await test('a token made by a token\'s session never expires after it', async () => {
    const list = await api('/v1/access/tokens', { method: 'GET', bearer: jwtD });
    const tokens = list.data?.data?.tokens ?? [];
    const root = tokens.find((t: any) => t.id === rootIdD);
    const child = tokens.find((t: any) => t.label === `child-full-${stamp}`);
    assert(!!root?.expires_at, `root expiry: ${JSON.stringify(root)}`);
    assert(!!child?.expires_at && Date.parse(child.expires_at) <= Date.parse(root.expires_at),
      `SECURITY: the child token expires after the token that made it: child ${child?.expires_at}, root ${root?.expires_at}`);
  });

  await test('revoking the Full token ends every token its sessions made, the exchanged JWT included', async () => {
    const del = await api(`/v1/access/tokens/${rootIdD}`, { method: 'DELETE', bearer: jwtD });
    assert(del.status === 200, `revoke root: ${del.status}`);
    for (const [name, t] of [['child full', childFull], ['child scoped', childScoped], ['grandchild', grandChild], ['child exchanged JWT', childExchanged]]) {
      const r = await api('/v1/memory', { method: 'GET', bearer: t });
      assert(r.status === 401, `SECURITY: the ${name} still works after the token that made it was revoked, got ${r.status}`);
    }
    const list = await api('/v1/access/tokens', { method: 'GET', bearer: jwtD });
    const labels = (list.data?.data?.tokens ?? []).map((t: any) => t.label);
    assert(!labels.includes(`child-full-${stamp}`) && !labels.includes(`grand-${stamp}`), `the list still shows revoked children: ${labels.join(', ')}`);
  });

  await test('use kept: a token the person made in person keeps working after the other is revoked', async () => {
    const r = await api('/v1/memory', { method: 'GET', bearer: ownD });
    assert(r.status === 200, `the person's own token stopped working, got ${r.status}`);
  });

  console.log('\n─────────────────────────────────────');
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed === 0) console.log('✅ All tests passed!');
  process.exit(failed > 0 ? 1 : 0);
}

main();
