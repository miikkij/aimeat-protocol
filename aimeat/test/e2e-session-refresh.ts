/**
 * @file e2e-session-refresh.ts
 * @description E2E for owner session refresh tokens (plan 2026-06-03-owner-session-refresh-tokens):
 *   httpOnly cookie, rotation, concurrency grace, reuse detection, cross-device independence,
 *   logout/session management incl. cross-owner denial, legacy Bearer refresh, and the agent
 *   no-escalation guard. Server runs with AIMEAT_REFRESH_GRACE_MS=1500 (set by run-e2e-ci.ts) so
 *   the prev-token-after-grace reuse path is testable without a 60s wait.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-session-refresh
 * @version-history
 *   2027-01-02 — The job core:session-prune leaves a live session renewing.
 *   2026-12-14 — An app page's revoke (Sec-Fetch-Site same-site, an app Origin) leaves the cookie
 *     session renewing; the node's own page still ends it (lead routes/auth.ts:674).
 *   2026-12-12 — Phase 3: the reuse replay comes from another User-Agent; the same browser past its
 *     grace recovers once per session, the skipped newer token ends the session as reuse even after
 *     the other holder renewed, and a second lost answer is reuse.
 *   2026-10-25 — Phase 8: an https request gets __Host-aimeat_rt (Path=/, Secure), a planted aimeat_rt
 *     does not replace it, an old-name session moves on refresh, and two aimeat_rt are read as none
 *     (secaudit2026oct22, refresh-cookie-unprefixed-first-match).
 *   2026-10-16 — The reuse replay leaves the account event session_token_reused on the owner's record
 *     (QA audit S1-02).
 *   2026-10-16 — Phase 6 asserts that an owner bearer (access token, owner-level access token, the
 *     token it exchanges for, a signed-out session's token) is refused at POST /v1/auth/refresh
 *     without the cookie. It asserted the old renewal as expected (QA audit S1-01).
 *   v1.1.0 — 2026-07-29 — Register a second owner and assert that a session id belonging to another
 *            owner cannot be revoked (batch 01, hole 4).
 */

import { assert, BASE, finish, test } from './helpers/harness.js';


const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Decode a JWT payload (no signature check — test inspection only). */
function decodeJwt(token: string): any {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

/** All Set-Cookie header strings on a response (cross-runtime). */
function setCookieHeaders(res: Response): string[] {
    const h: any = res.headers;
    return typeof h.getSetCookie === 'function'
        ? h.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean) as string[];
}

/** Extract the aimeat_rt cookie value from a response's Set-Cookie header(s). */
function extractRt(res: Response): string | null {
    for (const c of setCookieHeaders(res)) {
        const m = /(?:^|;\s*)aimeat_rt=([^;]*)/.exec(c);
        if (m) return decodeURIComponent(m[1]);
    }
    return null;
}

/** The raw Set-Cookie header string that sets aimeat_rt (with all its attributes). */
function rtSetCookieHeader(res: Response): string | null {
    for (const c of setCookieHeaders(res)) {
        if (/(?:^|;\s*)aimeat_rt=/.test(c)) return c;
    }
    return null;
}

interface Call { status: number; data: any; rt: string | null }

async function call(path: string, opts: { method?: string; body?: any; cookie?: string; jwt?: string; csrf?: boolean; ua?: string } = {}): Promise<Call> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.ua) headers['User-Agent'] = opts.ua;
    if (opts.cookie !== undefined) headers['Cookie'] = `aimeat_rt=${encodeURIComponent(opts.cookie)}`;
    if (opts.jwt) headers['Authorization'] = `Bearer ${opts.jwt}`;
    if (opts.csrf) headers['X-AIMEAT-Refresh'] = '1';
    const res = await fetch(`${BASE}${path}`, {
        method: opts.method ?? 'POST',
        headers,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data: any = null;
    try { data = await res.json(); } catch { /* no body */ }
    return { status: res.status, data, rt: extractRt(res) };
}

async function login(username: string, password: string): Promise<{ token: string; sessionId: string; rt: string; expiresIn: number }> {
    const r = await call('/v1/ghii/login', { body: { username, password } });
    assert(r.status === 200 && r.data?.ok, `login failed: ${r.status} ${r.data?.error?.message}`);
    assert(typeof r.data.data.token === 'string', 'login should return a token');
    assert(typeof r.data.data.session_id === 'string', 'login should return session_id');
    assert(!!r.rt, 'login should set the aimeat_rt cookie');
    return { token: r.data.data.token, sessionId: r.data.data.session_id, rt: r.rt!, expiresIn: r.data.data.expires_in };
}

async function main() {
    const username = `rt${Date.now()}`;
    const password = 'RefreshT0ken#Pw';
    // A second owner, so the suite can express a cross-owner denial at all.
    const otherUsername = `rtother${Date.now()}`;
    const otherPassword = 'RefreshT0ken#Other';

    console.log('\nPhase 0 — Setup');
    await test('register owner with password', async () => {
        const r = await call('/v1/ghii', { body: { username, display_name: 'Refresh Tester', password } });
        assert(r.status === 201 && r.data?.ok, `register failed: ${r.status} ${r.data?.error?.message}`);
    });

    await test('register a SECOND owner (for cross-owner denial)', async () => {
        const r = await call('/v1/ghii', { body: { username: otherUsername, display_name: 'Other Owner', password: otherPassword } });
        assert(r.status === 201 && r.data?.ok, `register other failed: ${r.status} ${r.data?.error?.message}`);
    });

    console.log('\nPhase 1 — Login establishes a cookie session');
    let s = { token: '', sessionId: '', rt: '', expiresIn: 0 };
    await test('login sets aimeat_rt cookie + short access token', async () => {
        s = await login(username, password);
        assert(s.expiresIn > 0 && s.expiresIn <= 3600, `expires_in should be short, got ${s.expiresIn}`);
    });

    // H-2 invariant guard (design 2026-06-20-app-origin-isolation-and-grants §3/§7):
    // the auth refresh cookie MUST stay host-only — never broadened to a parent Domain.
    // A parent Domain=.aimeat.io would send aimeat_rt to *.apps.aimeat.io (same-site),
    // letting any user-published app mint the visitor's token and collapsing the whole
    // app-origin isolation. Catch any regression that adds a Domain attribute here.
    await test('aimeat_rt Set-Cookie is host-only (no Domain= attribute)', async () => {
        // call() discards the raw Set-Cookie header, so fetch directly to inspect attributes.
        const raw = await fetch(`${BASE}/v1/ghii/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }),
        });
        const setCookie = rtSetCookieHeader(raw);
        assert(!!setCookie, 'login must set the aimeat_rt cookie');
        assert(!/;\s*Domain=/i.test(setCookie!), `aimeat_rt cookie must be host-only (no Domain=), got: ${setCookie}`);
    });

    await test('access token works and session appears with device label', async () => {
        const r = await call('/v1/auth/sessions', { method: 'GET', jwt: s.token });
        assert(r.status === 200 && r.data?.ok, `sessions list failed: ${r.status}`);
        const mine = r.data.data.sessions.find((x: any) => x.session_id === s.sessionId);
        assert(!!mine, 'our session should be listed');
        assert(mine.current === true, 'our session should be marked current');
        assert(typeof mine.device_label === 'string' && mine.device_label.length > 0, 'session should have a device_label');
    });

    console.log('\nPhase 2 — Refresh rotation');
    await test('refresh rotates the cookie and issues a working token', async () => {
        const r = await call('/v1/auth/refresh', { cookie: s.rt, csrf: true });
        assert(r.status === 200 && r.data?.ok, `refresh failed: ${r.status} ${r.data?.error?.message}`);
        assert(typeof r.data.data.token === 'string', 'refresh should return a token');
        assert(!!r.rt && r.rt !== s.rt, 'refresh should set a NEW (rotated) cookie');
        // New token works
        const v = await call('/v1/auth/sessions', { method: 'GET', jwt: r.data.data.token });
        assert(v.status === 200 && v.data?.ok, 'refreshed access token should work');
        s.token = r.data.data.token;
        s.rt = r.rt!;
    });

    await test('refresh without X-AIMEAT-Refresh header is rejected (CSRF guard)', async () => {
        const r = await call('/v1/auth/refresh', { cookie: s.rt, csrf: false });
        assert(r.status === 400, `expected 400, got ${r.status}`);
        assert(r.data?.error?.code === 'CSRF_REQUIRED', `expected CSRF_REQUIRED, got ${r.data?.error?.code}`);
    });

    console.log('\nPhase 3 — Concurrency grace + reuse detection');
    await test('previous token within grace window still works (no false theft)', async () => {
        const fresh = await login(username, password);
        const rotated = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(rotated.status === 200, `rotate failed: ${rotated.status}`);
        // Immediately present the PREVIOUS token (within the 1.5s grace) — should succeed.
        const prev = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(prev.status === 200 && prev.data?.ok, `prev-within-grace should succeed, got ${prev.status} ${prev.data?.error?.code}`);
    });

    await test('previous token after grace triggers reuse-detection and revokes the family', async () => {
        const fresh = await login(username, password);
        const rotated = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(rotated.status === 200 && !!rotated.rt, 'rotate should succeed');
        const currentRt = rotated.rt!;
        await sleep(1800); // exceed the 1.5s test grace
        // Replay the now-stale PREVIOUS token from another browser → reuse detected → session revoked.
        // (The same browser recovers instead: the next test.)
        const reuse = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true, ua: 'OtherBrowser/1.0' });
        assert(reuse.status === 401, `reuse replay should be 401, got ${reuse.status}`);
        assert(reuse.data?.error?.code === 'SESSION_REVOKED', `expected SESSION_REVOKED, got ${reuse.data?.error?.code}`);
        // The whole family is dead: even the current token no longer refreshes.
        const after = await call('/v1/auth/refresh', { cookie: currentRt, csrf: true });
        assert(after.status === 401, `current token should be dead after reuse-revoke, got ${after.status}`);
        // The person is told on their own record: a reused token is treated as a copy in other hands.
        const again = await login(username, password);
        const ev = await fetch(`${BASE}/v1/account/events`, { headers: { Authorization: `Bearer ${again.token}` } });
        const kinds = ((await ev.json() as any)?.data?.events ?? []).map((e: any) => e.kind);
        assert(kinds.includes('session_token_reused'), `no session_token_reused on the record; kinds: ${kinds.join(', ')}`);
    });

    await test('the same browser past grace recovers, and the session goes on renewing', async () => {
        const fresh = await login(username, password);
        const rotated = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(rotated.status === 200 && !!rotated.rt, 'rotate should succeed');
        const lostRt = rotated.rt!; // the answer this browser never received
        await sleep(1800);
        // The browser still holds the previous token and comes back with it: the session continues.
        const back = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(back.status === 200 && back.data?.ok, `same-browser recovery should succeed, got ${back.status} ${back.data?.error?.code}`);
        assert(!!back.rt && back.rt !== fresh.rt && back.rt !== lostRt, 'recovery should set a new cookie');
        // Another tab of the same browser still carries the presented token: it gets the normal grace.
        const tab = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(tab.status === 200, `a sibling tab inside the grace window should succeed, got ${tab.status} ${tab.data?.error?.code}`);
        const next = await call('/v1/auth/refresh', { cookie: back.rt!, csrf: true });
        assert(next.status === 200 && !!next.rt, `the recovered session should renew normally, got ${next.status}`);
    });

    await test('after a recovery, whoever holds the skipped newer token ends the session as reuse', async () => {
        const fresh = await login(username, password);
        const rotated = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        const copyRt = rotated.rt!; // a copy in someone else's hands
        await sleep(1800);
        const back = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(back.status === 200 && !!back.rt, `recovery should succeed, got ${back.status}`);
        const copy = await call('/v1/auth/refresh', { cookie: copyRt, csrf: true });
        assert(copy.status === 401 && copy.data?.error?.code === 'SESSION_REVOKED', `the skipped token should be reuse, got ${copy.status} ${copy.data?.error?.code}`);
        const after = await call('/v1/auth/refresh', { cookie: back.rt!, csrf: true });
        assert(after.status === 401, `the recovered token should be dead after the reuse, got ${after.status}`);
    });

    await test('a copy that recovers and renews at once still loses the session when the owner comes back', async () => {
        // The attack the change-prover proved on the first version of the recovery (2026-12-12): the
        // copy's normal renewal overwrote the one previous-token slot, and the owner's token became unknown.
        const fresh = await login(username, password);       // fresh.rt is the attacker's copy
        const owner = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true }); // the owner's browser renews
        assert(owner.status === 200 && !!owner.rt, 'the owner renewal should succeed');
        await sleep(1800);
        const rec = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });   // the copy recovers
        assert(rec.status === 200 && !!rec.rt, `recovery should succeed, got ${rec.status}`);
        const again = await call('/v1/auth/refresh', { cookie: rec.rt!, csrf: true });  // and renews at once
        assert(again.status === 200 && !!again.rt, `renewal after recovery should succeed, got ${again.status}`);
        const back = await call('/v1/auth/refresh', { cookie: owner.rt!, csrf: true }); // the owner comes back
        assert(back.status === 401 && back.data?.error?.code === 'SESSION_REVOKED', `the owner's token should end the session as reuse, got ${back.status} ${back.data?.error?.code}`);
        const thief = await call('/v1/auth/refresh', { cookie: again.rt!, csrf: true });
        assert(thief.status === 401, `the copy's session should be dead, got ${thief.status}`);
    });

    await test('a second lost answer in the same session is reuse, not a second recovery', async () => {
        const fresh = await login(username, password);
        const r1 = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        await sleep(1800);
        const back = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true }); // recovery
        assert(back.status === 200 && !!back.rt && r1.status === 200, 'recovery should succeed');
        const normal = await call('/v1/auth/refresh', { cookie: back.rt!, csrf: true }); // its answer is lost too
        assert(normal.status === 200 && !!normal.rt, `normal refresh after recovery failed: ${normal.status}`);
        await sleep(1800);
        const again = await call('/v1/auth/refresh', { cookie: back.rt!, csrf: true });
        assert(again.status === 401 && again.data?.error?.code === 'SESSION_REVOKED', `a second recovery should be refused as reuse, got ${again.status} ${again.data?.error?.code}`);
    });

    await test('two-generations-old token is rejected', async () => {
        const fresh = await login(username, password);
        const r1 = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        await call('/v1/auth/refresh', { cookie: r1.rt!, csrf: true }); // rotate again
        // fresh.rt is now 2 generations old — neither current nor prev.
        const stale = await call('/v1/auth/refresh', { cookie: fresh.rt, csrf: true });
        assert(stale.status === 401, `2-gen-old token should be 401, got ${stale.status}`);
    });

    console.log('\nPhase 4 — Cross-device independence (the original bug)');
    await test('logging in on device B does NOT break device A refresh', async () => {
        const a = await login(username, password); // device A
        const b = await login(username, password); // device B (second login)
        // A refreshes fine despite B's later login.
        const a1 = await call('/v1/auth/refresh', { cookie: a.rt, csrf: true });
        assert(a1.status === 200, `device A refresh should work, got ${a1.status}`);
        // B refreshes fine too.
        const b1 = await call('/v1/auth/refresh', { cookie: b.rt, csrf: true });
        assert(b1.status === 200, `device B refresh should work, got ${b1.status}`);
        // A keeps refreshing — fully independent sessions.
        const a2 = await call('/v1/auth/refresh', { cookie: a1.rt!, csrf: true });
        assert(a2.status === 200, `device A second refresh should work, got ${a2.status}`);
    });

    console.log('\nPhase 5 — Logout & session management');
    await test('logout (revoke) kills the session and clears the cookie', async () => {
        const l = await login(username, password);
        const rev = await call('/v1/auth/revoke', { cookie: l.rt, jwt: l.token });
        assert(rev.status === 200 && rev.data?.ok, `revoke failed: ${rev.status}`);
        assert(rev.rt === '' || rev.rt === null, 'revoke should clear the cookie');
        const after = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(after.status === 401, `refresh after logout should be 401, got ${after.status}`);
    });

    await test('DELETE /v1/auth/sessions/:id revokes a session', async () => {
        const l = await login(username, password);
        const del = await call(`/v1/auth/sessions/${l.sessionId}`, { method: 'DELETE', jwt: l.token, cookie: l.rt });
        assert(del.status === 200 && del.data?.ok, `delete session failed: ${del.status}`);
        const after = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(after.status === 401, `refresh after session delete should be 401, got ${after.status}`);
    });

    await test('a session id belonging to ANOTHER owner cannot be revoked', async () => {
        // DELETE /v1/auth/sessions/:id is requireAuth() only; the caller-owns-session check is the
        // `if (!target) return 404` after listActiveSessions(req.auth.owner). Remove it and any
        // authenticated caller who learns a session id can log that person out, repeatedly.
        const victim = await login(username, password);
        const attacker = await login(otherUsername, otherPassword);

        const del = await call(`/v1/auth/sessions/${victim.sessionId}`, { method: 'DELETE', jwt: attacker.token });
        assert(del.status === 404, `cross-owner session revoke must be 404, got ${del.status}`);
        assert(del.data?.error?.code === 'NOT_FOUND', `expected NOT_FOUND, got ${del.data?.error?.code}`);

        // The refusal was real: the victim's session still refreshes.
        const still = await call('/v1/auth/refresh', { cookie: victim.rt, csrf: true });
        assert(still.status === 200, `the victim's session must survive, got ${still.status} ${still.data?.error?.code}`);

        // ...and the attacker's own session list never contained it.
        const list = await call('/v1/auth/sessions', { method: 'GET', jwt: attacker.token });
        assert(list.status === 200, `attacker session list ${list.status}`);
        assert(!list.data.data.sessions.some((x: any) => x.session_id === victim.sessionId),
            `the attacker must not even see the victim's session: ${JSON.stringify(list.data.data.sessions.map((x: any) => x.session_id))}`);
    });

    // QA audit S1-01. This phase asserted the opposite until 2026-10-16: an owner access token renewed
    // itself at POST /v1/auth/refresh with no cookie, minted from the OWNER RECORD's roles. That made
    // an owner-level access token of an operator's account come back carrying 'operator', and let any
    // owner access token renew itself for ever, past the sign-out of the session it came from.
    console.log('\nPhase 6 — An owner bearer is not renewed without the cookie');
    await test('an owner access token with no cookie is refused, and no token comes back', async () => {
        const l = await login(username, password);
        const r = await call('/v1/auth/refresh', { jwt: l.token }); // no cookie, no csrf
        assert(r.status === 403 && r.data?.error?.code === 'OWNER_REFRESH_USES_COOKIE',
            `an owner bearer refresh must be refused, got ${r.status} ${r.data?.error?.code}`);
        assert(!r.data?.data?.token, 'no token may come back');
        // The cookie path is the owner's way, and it still works for the same session.
        const viaCookie = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(viaCookie.status === 200 && typeof viaCookie.data?.data?.token === 'string', `cookie refresh ${viaCookie.status}`);
    });

    await test('an owner-level access token is refused, so it never comes back with the operator role', async () => {
        const l = await login(username, password);
        const roles: string[] = decodeJwt(l.token).roles ?? [];
        const made = await call('/v1/access/tokens', { jwt: l.token, body: { label: 's1-01 owner level', grant_owner: true } });
        assert(made.status === 201 && typeof made.data?.data?.token === 'string', `create owner-level token: ${made.status} ${made.data?.error?.message}`);
        const pat: string = made.data.data.token;
        const asPat = await call('/v1/auth/refresh', { jwt: pat });
        assert(asPat.status === 403 && !asPat.data?.data?.token,
            `an owner-level access token must not renew here (account roles ${JSON.stringify(roles)}), got ${asPat.status} ${JSON.stringify(asPat.data?.data?.token ? decodeJwt(asPat.data.data.token).roles : asPat.data?.error?.code)}`);
        // The short token the access token exchanges for is the same principal, and is refused the same way.
        const x = await call('/v1/auth/token/exchange', { jwt: pat });
        assert(x.status === 200 && typeof x.data?.data?.access_token === 'string', `exchange ${x.status}`);
        const exchanged = await call('/v1/auth/refresh', { jwt: x.data.data.access_token });
        assert(exchanged.status === 403 && !exchanged.data?.data?.token, `the exchanged token must not renew either, got ${exchanged.status}`);
    });

    await test('a signed-out owner session cannot be kept alive by its old access token', async () => {
        const l = await login(username, password);
        const out = await call('/v1/auth/revoke', { jwt: l.token, cookie: l.rt, csrf: true });
        assert(out.status === 200, `sign out ${out.status}`);
        const r = await call('/v1/auth/refresh', { jwt: l.token });
        assert(r.status === 401, `the old access token must not renew, got ${r.status}`);
        assert(!r.data?.data?.token, 'no token may come back');
    });

    console.log('\nPhase 7 — Agent legacy refresh must NOT escalate to owner/operator (security)');
    // Regression for the intra-owner agent scope-collapse privilege escalation: the legacy
    // Bearer refresh path used to merge the OWNER's owner/operator roles onto a refreshing
    // AGENT token. A scoped agent would then clear requireRole('owner'/'operator') (those gates
    // check role, not scope) and reach owner/operator-only endpoints after a single refresh.
    // An agent session must stay roles=['agent'] across refresh, exactly as minted at device-auth.
    await test('refreshed agent token keeps roles=[agent], never gains owner/operator', async () => {
        const owner = await login(username, password); // this owner has the 'owner' role
        const agentName = `secagent${Date.now()}`;

        // Device-auth (RFC 8628): authorize → owner approves with a narrow scope → poll for token.
        const da = await call('/v1/agents/device-authorize', { body: { agent_name: agentName, owner: username } });
        assert(da.status === 200 && da.data?.ok, `device-authorize failed: ${da.status} ${da.data?.error?.message}`);
        const approve = await call('/v1/agents/verify', {
            body: { user_code: da.data.data.user_code, action: 'approve', scopes: ['memory:read'], owner_token: owner.token },
        });
        assert(approve.status === 200 && approve.data?.ok, `agent approve failed: ${approve.status} ${approve.data?.error?.message}`);
        const poll = await call('/v1/agents/device-token', {
            body: { device_code: da.data.data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
        });
        // device-token returns a raw OAuth-style body (token at top level), not the success envelope.
        assert(poll.status === 200 && typeof poll.data?.token === 'string', `device-token failed: ${poll.status} ${JSON.stringify(poll.data)}`);
        const agentJwt: string = poll.data.token;

        // Sanity: freshly minted token is a scoped agent with exactly ['agent'].
        const minted = decodeJwt(agentJwt);
        assert(JSON.stringify(minted.roles) === JSON.stringify(['agent']), `minted agent roles should be ['agent'], got ${JSON.stringify(minted.roles)}`);

        // Legacy Bearer refresh (no cookie) — the path that carried the escalation.
        const r = await call('/v1/auth/refresh', { jwt: agentJwt });
        assert(r.status === 200 && r.data?.ok, `agent legacy refresh failed: ${r.status} ${r.data?.error?.message}`);
        const refreshed = decodeJwt(r.data.data.token);
        assert(!refreshed.roles.includes('owner'), `SECURITY: refreshed agent token must NOT contain 'owner', got ${JSON.stringify(refreshed.roles)}`);
        assert(!refreshed.roles.includes('operator'), `SECURITY: refreshed agent token must NOT contain 'operator', got ${JSON.stringify(refreshed.roles)}`);
        assert(JSON.stringify(refreshed.roles) === JSON.stringify(['agent']), `refreshed agent roles should stay ['agent'], got ${JSON.stringify(refreshed.roles)}`);
        // Scope must also survive the refresh (no scope collapse either direction).
        assert(Array.isArray(refreshed.scopes) && refreshed.scopes.includes('memory:read'), `refreshed agent should retain its scope, got ${JSON.stringify(refreshed.scopes)}`);
    });

    console.log('\nPhase 8 — An https node uses __Host-aimeat_rt (secaudit2026oct22, refresh-cookie-unprefixed-first-match)');
    // X-Forwarded-Proto: https is how the node learns a request reached it over https behind nginx;
    // the cookie name and its Secure flag follow it (services/owner/session.ts cookieSecure).
    const httpsCall = async (path: string, cookie: string | null, body?: any) => {
        const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https', 'X-AIMEAT-Refresh': '1' };
        if (cookie) headers['Cookie'] = cookie;
        const res = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: body ? JSON.stringify(body) : undefined });
        let data: any = null;
        try { data = await res.json(); } catch { /* no body */ }
        return { status: res.status, data, setCookies: setCookieHeaders(res) };
    };
    const hostRt = (setCookies: string[]) => {
        for (const c of setCookies) {
            const m = /^__Host-aimeat_rt=([^;]*)/.exec(c);
            if (m && m[1]) return decodeURIComponent(m[1]);
        }
        return null;
    };
    let hostToken = '';
    await test('an https sign-in sets __Host-aimeat_rt with Path=/ and Secure, and no aimeat_rt', async () => {
        const r = await httpsCall('/v1/ghii/login', null, { username, password });
        assert(r.status === 200 && r.data?.ok, `https login failed: ${r.status} ${r.data?.error?.message}`);
        const set = r.setCookies.find(c => c.startsWith('__Host-aimeat_rt='));
        assert(!!set, `expected __Host-aimeat_rt, got ${JSON.stringify(r.setCookies)}`);
        assert(/;\s*Path=\/(;|$)/i.test(set!), `Path must be /, got ${set}`);
        assert(/;\s*Secure/i.test(set!) && /;\s*HttpOnly/i.test(set!), `Secure and HttpOnly expected, got ${set}`);
        assert(!/;\s*Domain=/i.test(set!), `host-only expected, got ${set}`);
        assert(!r.setCookies.some(c => /^aimeat_rt=[^;]+/.test(c)), 'no aimeat_rt value may be set on https');
        hostToken = hostRt(r.setCookies)!;
    });

    await test('an aimeat_rt another site wrote does not replace the __Host- session', async () => {
        const planted = await login(otherUsername, otherPassword); // the other owner's own refresh token
        const r = await httpsCall('/v1/auth/refresh', `aimeat_rt=${encodeURIComponent(planted.rt)}; __Host-aimeat_rt=${encodeURIComponent(hostToken)}`);
        assert(r.status === 200 && r.data?.ok, `refresh failed: ${r.status} ${r.data?.error?.message}`);
        assert(decodeJwt(r.data.data.token).owner === username, `the session must stay ${username}, got ${decodeJwt(r.data.data.token).owner}`);
    });

    await test('a session under the old name moves to __Host-aimeat_rt on its first https refresh', async () => {
        const old = await login(username, password); // plain http: aimeat_rt
        const r = await httpsCall('/v1/auth/refresh', `aimeat_rt=${encodeURIComponent(old.rt)}`);
        assert(r.status === 200 && r.data?.ok, `refresh failed: ${r.status} ${r.data?.error?.message}`);
        assert(!!hostRt(r.setCookies), `expected __Host-aimeat_rt, got ${JSON.stringify(r.setCookies)}`);
        assert(r.setCookies.some(c => /^aimeat_rt=;/.test(c) && /Path=\/v1\/auth/i.test(c)), `the old name must be cleared, got ${JSON.stringify(r.setCookies)}`);
    });

    await test('two aimeat_rt cookies are read as none', async () => {
        const a = await login(username, password);
        const b = await login(otherUsername, otherPassword);
        const res = await fetch(`${BASE}/v1/auth/refresh`, {
            method: 'POST',
            headers: { 'X-AIMEAT-Refresh': '1', Cookie: `aimeat_rt=${encodeURIComponent(b.rt)}; aimeat_rt=${encodeURIComponent(a.rt)}` },
        });
        assert(res.status === 401, `expected 401, got ${res.status}`);
    });

    // ── Sign-out another site composed (lead routes/auth.ts:674, 2026-12-14) ──
    // An app page is same-site with the node, so its simple credentialed POST carries the refresh
    // cookie. Run on the old source: the session was gone after the app's request (refresh 401).
    /** POST /v1/auth/revoke with the cookie and the headers a browser sets, and no bearer. */
    const revokeFrom = (rt: string, site: string, origin: string) => fetch(`${BASE}/v1/auth/revoke`, {
        method: 'POST',
        headers: { Cookie: `aimeat_rt=${encodeURIComponent(rt)}`, 'Sec-Fetch-Site': site, Origin: origin, 'Content-Type': 'text/plain' },
    });

    await test('an app page cannot sign the visitor out: its revoke leaves the session working', async () => {
        const l = await login(username, password);
        const res = await revokeFrom(l.rt, 'same-site', 'https://shop.apps.example.test');
        assert(res.status === 200, `the revoke answers as before: ${res.status}`);
        const after = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(after.status === 200 && after.data?.ok, `the session must still renew, got ${after.status} ${after.data?.error?.code}`);
        assert(decodeJwt(after.data.data.token).owner === username, 'the renewed session is the same person');
    });

    await test('the node\'s own page still signs out with the cookie (the designed sign-out)', async () => {
        const l = await login(username, password);
        const res = await revokeFrom(l.rt, 'same-origin', BASE);
        assert(res.status === 200, `revoke: ${res.status}`);
        const after = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(after.status === 401, `refresh after the node's own sign-out should be 401, got ${after.status}`);
    });

    // test/unit/session-prune.test.ts has the sessions that ended long ago; a suite cannot age one.
    await test('core:session-prune keeps a live session, and only an operator starts it', async () => {
        const l = await login(username, password);
        const other = await login(otherUsername, otherPassword);
        const path = '/v1/admin/scheduler/jobs/core:session-prune/trigger';
        const refused = await call(path, { jwt: other.token });
        assert(refused.status === 403, `another owner starts no job, got ${refused.status}`);
        // The first account of the node is its operator.
        const ran = await call(path, { jwt: l.token });
        assert(ran.status === 200 && ran.data.data.job.lastRunResult === 'success', `the job: ${ran.status} ${JSON.stringify(ran.data?.data?.job ?? ran.data?.error)}`);
        const after = await call('/v1/auth/refresh', { cookie: l.rt, csrf: true });
        assert(after.status === 200, `the live session must still renew, got ${after.status} ${after.data?.error?.code}`);
        const list = await call('/v1/auth/sessions', { method: 'GET', jwt: after.data.data.token });
        assert(list.status === 200 && list.data.data.sessions.some((x: any) => x.session_id === l.sessionId), `the live session is still listed: ${list.status}`);
    });

    finish();
}

main();
