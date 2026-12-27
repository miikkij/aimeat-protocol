/**
 * @file test/e2e-company-smtp-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for a company's own mail server when its host changes (PUT /v1/companies/:id/smtp,
 *   services/company/company-smtp.ts; security review portion 31, D4). The stored password belongs to the
 *   server it was given for:
 *   - use: the same host with another port, sender name or letter case keeps the password, and a host sent
 *     with its password in one save is stored with that password;
 *   - failure: another host without a password is saved without the old one, and the answer asks for it in
 *     words; the read shows none; a send as the company then signs in with nothing, on a real listener;
 *   - an app registration's client secret is not kept for another host: the save is refused and nothing
 *     changes;
 *   - an agent of the owner gets the same answer over MCP (aimeat_invoke on the route).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=company-smtp-host
 * @version-history
 *   v1.1.0 — 2026-12-26 — The choice to send without a protected connection (security review portion 79).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 31, D4).
 */
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { BASE, assert, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '11111111-2222-3333-4444-555555555555';
const PASSWORD = 'mailbox-password-1';

/** A mail server that offers AUTH, records what it is sent and refuses every sign-in and sender. */
async function recordingServer(): Promise<{ port: number; lines: string[]; close: () => Promise<void> }> {
    const lines: string[] = [];
    const sockets = new Set<Socket>();
    const server = createServer((sock) => {
        sockets.add(sock);
        sock.on('close', () => sockets.delete(sock));
        sock.on('error', () => sockets.delete(sock));
        sock.write('220 mail.example ESMTP\r\n');
        sock.on('data', (d) => {
            for (const line of String(d).split('\r\n').filter(Boolean)) {
                lines.push(line);
                const verb = line.split(' ')[0]!.toUpperCase();
                if (verb === 'EHLO') sock.write('250-mail.example\r\n250 AUTH PLAIN LOGIN\r\n');
                else if (verb === 'QUIT') sock.end('221 bye\r\n');
                else if (verb === 'AUTH') sock.write('535 no\r\n');
                else sock.write('550 no\r\n');
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    return {
        port: (server.address() as AddressInfo).port, lines,
        close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
    };
}

(async () => {
    console.log('\n── A company\'s mail server: the password and the host it was given for ──');
    const alice = await registerOwner(BASE, `smtphosta${Date.now()}`);
    const A = { Authorization: `Bearer ${alice.token}` };
    const made = await json('/v1/companies', { method: 'POST', headers: A, body: JSON.stringify({ name: 'Posti Oy', slug: `posti${Date.now().toString(36)}` }) });
    assert(made.status === 201, `company: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const companyId = made.body.data.company.id as string;
    const url = `/v1/companies/${companyId}/smtp`;
    const read = async () => (await json(url, { headers: A })).body.data?.smtp;
    const put = (body: Record<string, unknown>) => json(url, { method: 'PUT', headers: A, body: JSON.stringify({ port: 587, from_address: 'laskut@posti.example', ...body }) });

    await test('use: the host and the password in one save', async () => {
        const r = await put({ host: '127.0.0.1', username: 'laskut', password: PASSWORD });
        assert(r.status === 200, `saved: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.password_needed === undefined, `nothing is asked again: ${JSON.stringify(r.body.data)}`);
        const s = await read();
        assert(s?.host === '127.0.0.1' && s?.passwordSet === true, `stored: ${JSON.stringify(s)}`);
    });

    await test('use: the same host with another port and sender name keeps the password', async () => {
        const r = await put({ host: ' 127.0.0.1 ', username: 'laskut', port: 2525, from_name: 'Posti' });
        assert(r.status === 200 && r.body.data.password_needed === undefined, `saved, nothing asked: ${r.status} ${JSON.stringify(r.body)}`);
        const s = await read();
        assert(s?.port === 2525 && s?.fromName === 'Posti' && s?.passwordSet === true, `the password is kept: ${JSON.stringify(s)}`);
    });

    await test('another host: the old password is not kept, and the answer asks for it in words', async () => {
        // FAILED FIRST, on 2026-12-23: the password given for 127.0.0.1 was kept for localhost.
        const r = await put({ host: 'localhost', username: 'laskut', port: 2525 });
        assert(r.status === 200, `saved: ${r.status} ${JSON.stringify(r.body?.error)}`);
        assert(r.body.data.smtp.passwordSet === false, `no password is set for the new server: ${JSON.stringify(r.body.data.smtp)}`);
        assert(r.body.data.password_needed === true, `the answer says one is needed: ${JSON.stringify(r.body.data)}`);
        const note = String(r.body.data.note);
        assert(note.includes('127.0.0.1') && note.includes('localhost') && /password/i.test(note), `the words name both servers: ${note}`);
        assert(!JSON.stringify(r.body).includes(PASSWORD), 'the password is not in the answer');
        const s = await read();
        assert(s?.host === 'localhost' && s?.passwordSet === false, `read back: ${JSON.stringify(s)}`);
    });

    await test('letter case is not another host', async () => {
        const given = await put({ host: 'localhost', username: 'laskut', password: PASSWORD });
        assert(given.status === 200 && given.body.data.smtp.passwordSet === true, `given again: ${JSON.stringify(given.body)}`);
        const r = await put({ host: 'LocalHost', username: 'laskut' });
        assert(r.status === 200 && r.body.data.password_needed === undefined, `nothing asked: ${JSON.stringify(r.body)}`);
        assert((await read())?.passwordSet === true, 'the password is kept');
    });

    await test('a send to the new server carries no sign-in of the old one', async () => {
        const server = await recordingServer();
        try {
            const given = await put({ host: 'localhost', port: server.port, secure: false, username: 'laskut', password: PASSWORD });
            assert(given.status === 200, `given: ${given.status}`);
            const moved = await put({ host: '127.0.0.1', port: server.port, secure: false, username: 'laskut' });
            assert(moved.status === 200 && moved.body.data.smtp.passwordSet === false, `moved: ${JSON.stringify(moved.body)}`);
            const contact = await json('/v1/outbound/contacts', { method: 'POST', headers: A, body: JSON.stringify({ name: 'Asiakas Oy', email: `asiakas${Date.now().toString(36)}@example.com` }) });
            assert(contact.status === 201, `contact: ${contact.status} ${JSON.stringify(contact.body?.error)}`);
            const sent = await json('/v1/outbound/send', {
                method: 'POST', headers: A,
                body: JSON.stringify({ contact_id: contact.body.data.contact.id, kind: 'transactional', company_id: companyId, subject: 'Lasku 1', body: 'Lasku.' }),
            });
            expectRefusal(sent, 502, 'SEND_FAILED');
            const secrets = [PASSWORD, Buffer.from(PASSWORD).toString('base64'), Buffer.from(`\0laskut\0${PASSWORD}`).toString('base64')];
            const wire = server.lines.join('\n');
            assert(!secrets.some((s) => wire.includes(s)), `the old password reached the new server: ${wire}`);
        } finally { await server.close(); }
    });

    await test('an app registration: its client secret is not kept for another host, and the refusal changes nothing', async () => {
        const entra = { username: 'laskut@posti.example', auth_method: 'entra', entra_tenant_id: TENANT, entra_client_id: CLIENT };
        const saved = await put({ host: '127.0.0.1', ...entra, client_secret: 'client-secret-1' });
        assert(saved.status === 200, `saved: ${saved.status} ${JSON.stringify(saved.body?.error)}`);
        const moved = await put({ host: 'localhost', ...entra });
        expectRefusal(moved, 400, 'INVALID_SMTP');
        assert(/client_secret/.test(moved.body.error.message) && moved.body.error.message.includes('localhost'), `the words name it: ${moved.body.error.message}`);
        const s = await read();
        assert(s?.host === '127.0.0.1' && s?.authMethod === 'entra' && s?.passwordSet === true, `nothing changed: ${JSON.stringify(s)}`);
        const both = await put({ host: 'localhost', ...entra, client_secret: 'client-secret-2' });
        assert(both.status === 200 && both.body.data.smtp.host === 'localhost' && both.body.data.smtp.passwordSet === true, `with the secret it is saved: ${JSON.stringify(both.body)}`);
    });

    await test('the choice to send without protection: made alone, kept with the password, for one server only', async () => {
        assert((await put({ host: '127.0.0.1', username: 'laskut', auth_method: 'password', password: PASSWORD })).status === 200, 'a password sign-in');
        assert((await read())?.allowUnprotected === false, 'no until it is chosen');
        const choose = (allow_unprotected: unknown) => json(url, { method: 'PATCH', headers: A, body: JSON.stringify({ allow_unprotected }) });
        const on = await choose(true);
        assert(on.status === 200 && on.body.data.smtp.allowUnprotected === true && on.body.data.smtp.passwordSet === true, `chosen: ${on.status} ${JSON.stringify(on.body)}`);
        expectRefusal(await choose('yes'), 400, 'VALIDATION_ERROR');
        assert((await put({ host: '127.0.0.1', username: 'laskut', from_name: 'Posti' })).body.data.smtp.allowUnprotected === true, 'a save that leaves it out keeps it');
        assert((await put({ host: 'localhost', username: 'laskut', password: PASSWORD })).body.data.smtp.allowUnprotected === false, 'another server starts without it');
        const agent = await makeAgent(BASE, alice, ['company:read', 'company:write']);
        const session = await openSession(BASE, agent.token);
        const r = await callTool(session, 'aimeat_company_update', { company_id: companyId, mail_without_protection: true });
        assert(!r.isError && r.data?.company_mail?.allowUnprotected === true && !r.text.includes(PASSWORD), `by tool: ${r.text.slice(0, 300)}`);
    });

    await test('over MCP an agent of the owner gets the same answer', async () => {
        const back = await put({ host: '127.0.0.1', username: 'laskut', auth_method: 'password', password: PASSWORD });
        assert(back.status === 200, `back to a password: ${back.status} ${JSON.stringify(back.body?.error)}`);
        const agent = await makeAgent(BASE, alice, ['company:read', 'company:write']);
        const session = await openSession(BASE, agent.token);
        const r = await callTool(session, 'aimeat_invoke', {
            capability: 'route:PUT /v1/companies/{id}/smtp',
            input: { path: { id: companyId }, body: { host: 'localhost', port: 587, username: 'laskut', from_address: 'laskut@posti.example' } },
        });
        assert(!r.isError, `invoke: ${r.text}`);
        assert(r.text.includes('password_needed') && r.text.includes('127.0.0.1'), `the same words: ${r.text.slice(0, 600)}`);
        const s = await read();
        assert(s?.host === 'localhost' && s?.passwordSet === false, `stored: ${JSON.stringify(s)}`);
    });

    await test('another owner, and an agent without company:write, cannot move the server', async () => {
        const before = await read();
        const bob = await registerOwner(BASE, `smtphostb${Date.now()}`);
        const body = JSON.stringify({ host: '127.0.0.1', port: 587, from_address: 'laskut@posti.example' });
        expectHiddenFromOther(await json(url, { method: 'PUT', headers: { Authorization: `Bearer ${bob.token}` }, body }), 'bob writes alice\'s mail server');
        // The one choice of the mail page, and the check of a change of several parts, which stores nothing.
        const choice = JSON.stringify({ allow_unprotected: true });
        const checkBody = JSON.stringify({ update: { phone: '+358 1' } });
        expectHiddenFromOther(await json(`/v1/companies/${companyId}/smtp`, { method: 'PATCH', headers: { Authorization: `Bearer ${bob.token}` }, body: choice }), 'bob makes the choice for alice\'s mail');
        expectHiddenFromOther(await json(`/v1/companies/${companyId}/update-check`, { method: 'POST', headers: { Authorization: `Bearer ${bob.token}` }, body: checkBody }), 'bob checks a change of alice\'s company');
        const agent = await makeAgent(BASE, alice, ['company:read']);
        expectRefusal(await json(url, { method: 'PUT', headers: { Authorization: `Bearer ${agent.token}` }, body }), 403, 'SCOPE_DENIED');
        expectRefusal(await json(`/v1/companies/${companyId}/smtp`, { method: 'PATCH', headers: { Authorization: `Bearer ${agent.token}` }, body: choice }), 403, 'SCOPE_DENIED');
        expectRefusal(await json(`/v1/companies/${companyId}/update-check`, { method: 'POST', headers: { Authorization: `Bearer ${agent.token}` }, body: checkBody }), 403, 'SCOPE_DENIED');
        const after = await read();
        assert(before?.host === 'localhost' && after?.host === 'localhost' && after?.allowUnprotected === before?.allowUnprotected, `nothing moved: ${JSON.stringify(after)}`);
    });

    finish();
})();
