/**
 * @file e2e-docsign-trust-path.ts
 * @description What a signature must rest on before the node calls it valid, over the public route and
 *   the MCP tool (security review portion 51). The certificates chain to a root of the operator's own
 *   bundle, and the node asks their OCSP addresses over HTTP. POST /v1/docsign/validate and
 *   aimeat_docsign_validate must give the same answer: valid for a signer whose whole path holds, and
 *   not valid when the issuer is no authority (F-376050b7b4), an authority on the path is revoked
 *   (F-6ff1293737), the revocation answer is out of date (F-59641540b8), the signature rests on SHA-1
 *   (F-9bc6f69cd7), one of two signers signed something else (F-4cb41b29a6), or the later signature that
 *   an update was added with does not verify. A file whose certificates cost more work than one check
 *   may do is refused with TOO_COMPLEX, and the node goes on answering (F-da814b2482). The finer cases
 *   are in the docsign unit files.
 *
 *   IN PROCESS, as e2e-docsign-validation: the lane's node runs with online checks off.
 *
 *   A check stores nothing, so there is no write to read back.
 * @structure Setup: the addresses, a node with online checks and a trust bundle, an agent · Phase 1:
 *   answers that stay · Phase 2: what is no longer called valid · Phase 3: the work of one check
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=docsign-trust-path
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { suitePort } from './helpers/free-port.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { name, newRsa, pem, plainPdf } from './fixtures/docsign/pdf-sign.js';
import { buildCmsX, makeCertX, ocspResponse, type CmsOpts, type OcspStatus } from './fixtures/docsign/trust-fixtures.js';
import { appendField } from './fixtures/docsign/signed-updates.js';
import { putTogether, takeApart } from './fixtures/docsign/cms-forms.js';

interface Party { cert: Buffer; key: KeyObject; name: ReturnType<typeof name> }
interface Entry { verdict: string; reasons: string[]; test: boolean; signer: { name: string } | null; revocation: { status: string } }

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const text = Buffer.from('A contract.\n');
const answers = new Map<string, Buffer>();
let trustUrl = '';
let nodeUrl = '';
let node: Server | null = null;
let session: Awaited<ReturnType<typeof openSession>>;
let serial = 0;

const trustServer = createHttpServer((req, res) => {
    req.on('data', () => { /* the answer is chosen by path */ });
    req.on('end', () => {
        const f = answers.get(req.url ?? '');
        if (!f) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'application/ocsp-response', 'Content-Length': String(f.length) });
        res.end(f);
    });
});

/** A certificate under `issuer` (or self-signed), with an OCSP address that answers `status`. */
function issue(issuer: Party | null, cn: string, o: { ca?: boolean; status?: OcspStatus; noKeyUsage?: boolean } = {}): Party {
    const k = newRsa();
    const n = name(cn, 'Example Oy');
    const path = `/ocsp/${++serial}`;
    const cert = makeCertX({
        subject: n, issuer: issuer?.name ?? n, publicKey: k.publicKey, signer: issuer?.key ?? k.privateKey, ca: o.ca ?? false,
        noKeyUsage: o.noKeyUsage, serial: Buffer.from([0x07, serial]), ...(issuer ? { ocspUrl: `${trustUrl}${path}` } : {}),
    });
    if (issuer) answers.set(path, ocspResponse(cert, issuer.cert, issuer.key, o.status));
    return { cert, key: k.privateKey, name: n };
}

const signed = (who: Party, chain: Party[], opts: CmsOpts = {}, content = text): Buffer =>
    buildCmsX(content, who.cert, who.key, chain.map((c) => c.cert), { attached: true, ...opts });

async function overRoute(file: Buffer): Promise<{ status: number; body: any }> {
    const type = file.subarray(0, 4).toString('latin1') === '%PDF' ? 'application/pdf' : 'application/pkcs7-mime';
    const res = await fetch(`${nodeUrl}/v1/docsign/validate`, { method: 'POST', headers: { 'Content-Type': type }, body: new Uint8Array(file) });
    return { status: res.status, body: await res.json() };
}

/** The entries of the report, the same over the route and the tool. */
async function entries(file: Buffer): Promise<Entry[]> {
    const r = await overRoute(file);
    assert(r.status === 200, `route: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const t = await callTool(session, 'aimeat_docsign_validate', { content_base64: file.toString('base64') });
    assert(!t.isError, `tool: ${t.text.slice(0, 300)}`);
    const said = (list: Entry[]) => JSON.stringify(list.map((s) => [s.verdict, s.reasons, s.test, s.signer?.name, s.revocation.status]));
    const [a, b] = [r.body.data.report.signatures as Entry[], t.data.report.signatures as Entry[]];
    assert(said(a) === said(b), `route ${said(a)} and tool ${said(b)} answer the same`);
    return a;
}

async function expectEntry(file: Buffer, verdict: string, reason: string | null): Promise<void> {
    const [s] = await entries(file);
    assert(s!.verdict === verdict && (reason === null ? !s!.reasons.length : s!.reasons.includes(reason)), `expected ${verdict} ${reason ?? 'with no reason'}: ${s!.verdict} ${s!.reasons}`);
}

const signature = (who: Party, chain: Party[], base: Buffer, change: (cms: Buffer) => Buffer = (c) => c): Buffer =>
    appendField(base, { subFilter: 'ETSI.CAdES.detached', contents: (b) => change(buildCmsX(b, who.cert, who.key, chain.map((c) => c.cert))) });

async function run(): Promise<void> {
    console.log('\n=== Document signing: what a valid signature rests on ===\n');
    const dir = mkdtempSync(join(tmpdir(), 'docsign-trust-path-'));
    // listen(0) is safe here: this server binds at once, before anything else asks for a port.
    await new Promise<void>((resolve) => { trustServer.listen(0, '127.0.0.1', resolve); });
    trustUrl = `http://127.0.0.1:${(trustServer.address() as AddressInfo).port}`;

    const root = issue(null, 'Example Root', { ca: true });
    const authority = issue(root, 'Example Issuing CA', { ca: true });
    const alice = issue(authority, 'Alice Example');
    const bob = issue(root, 'Bob Example');
    const path = [authority, root];

    try {
        writeFileSync(join(dir, 'anchors.pem'), pem(root.cert));
        const port = suitePort(32600, BASE);
        nodeUrl = `http://127.0.0.1:${port}`;
        Object.assign(process.env, {
            AIMEAT_PORT: String(port), AIMEAT_DEV_MODE: 'true' /* loopback egress for safeFetch */, AIMEAT_TEST_MODE: 'true',
            AIMEAT_ADMIN_PASSWORD: randomBytes(16).toString('base64url'), AIMEAT_NODE_ID: `aimeat-test-001-dtp${Date.now() % 100000}`, AIMEAT_BASE_URL: nodeUrl,
        });
        const { config } = loadConfig({});
        Object.assign(config, (await ownNodeDb('docsign-trust-path', { memory: true })).config);
        Object.assign(config, {
            port, baseUrl: nodeUrl, devMode: true, testMode: true, docsignEnabled: true, docsignOnlineChecks: true,
            docsignLotlUrl: `${trustUrl}/none.xml`, docsignLotlSignerSha256: [], docsignTrustAnchorsPath: join(dir, 'anchors.pem'),
        });
        const { app } = await createServer(config);
        node = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
        const owner = await registerOwner(nodeUrl, `dtpalice${Date.now() % 100000}`);
        const agent = await makeAgent(nodeUrl, owner, ['memory:read', 'storage:read']);
        session = await openSession(nodeUrl, agent.token);

        console.log('Phase 1: answers that stay');
        await test('1. a signer under an authority of the operator\'s root, each with a current answer: valid, and not a test', async () => {
            const [s] = await entries(signed(alice, path));
            assert(s!.verdict === 'valid' && s!.test === false && s!.revocation.status === 'good' && s!.signer?.name === 'Alice Example', JSON.stringify(s).slice(0, 400));
        });
        const two = (second: Buffer): Buffer => {
            const [a, b] = [takeApart(signed(alice, path)), takeApart(second)];
            return putTogether({ ...a, certificates: [...a.certificates, b.certificates[0]!], signers: [a.signers[0]!, b.signers[0]!] });
        };
        await test('2. two people signed one file: an entry for each, both valid', async () => {
            const all = await entries(two(signed(bob, [root])));
            assert(sameJson(all.map((s) => [s.signer?.name, s.verdict]), [['Alice Example', 'valid'], ['Bob Example', 'valid']]), JSON.stringify(all.map((s) => [s.signer?.name, s.verdict, s.reasons])));
        });
        const contract = signature(alice, path, plainPdf('A contract'));
        await test('3. a PDF signed again by a second person: the first signature stays valid', () => expectEntry(signature(bob, [root], contract), 'valid', 'NOT_WHOLE_FILE'));

        console.log('Phase 2: what is not called valid');
        await test('4. the issuer is a person\'s certificate, which may not issue others', async () => {
            // A certificate without a keyUsage extension: only basicConstraints says that it is no authority.
            const erin = issue(authority, 'Erin Example', { noKeyUsage: true });
            const mallory = issue(erin, 'Mallory Example');
            // The chain does not reach the operator's root, and this node has no EU list to ask.
            await expectEntry(signed(mallory, [erin, ...path]), 'indeterminate', 'TRUST_LIST_UNAVAILABLE');
        });
        await test('5. an authority between the signer and the root is revoked', async () => {
            const revoked = issue(root, 'Revoked CA', { ca: true, status: { revokedAt: ago(30) } });
            await expectEntry(signed(issue(revoked, 'Carol Example'), [revoked, root]), 'indeterminate', 'ISSUER_REVOKED');
        });
        await test('6. the revocation answer for the signer is out of date', async () => {
            const dave = issue(root, 'Dave Example', { status: { thisUpdate: ago(3), nextUpdate: ago(2) } });
            await expectEntry(signed(dave, [root]), 'indeterminate', 'REVOCATION_UNKNOWN');
        });
        await test('7. the signature rests on SHA-1', () => expectEntry(signed(bob, [root], { sha1Signature: true }), 'indeterminate', 'WEAK_DIGEST'));
        await test('8. one of two signers signed another text: that entry is invalid, and so is the file', async () => {
            const file = two(signed(bob, [root], {}, Buffer.from('Another text.\n')));
            const all = await entries(file);
            assert(all[0]!.verdict === 'valid' && all[1]!.verdict === 'invalid' && all[1]!.reasons.includes('DIGEST_MISMATCH'), JSON.stringify(all.map((s) => [s.verdict, s.reasons])));
            assert((await overRoute(file)).body.data.report.verdict === 'invalid', 'the whole file is invalid');
        });
        await test('9. the later signature an update was added with does not verify: the update is added content', async () => {
            const damaged = (cms: Buffer) => { const c = Buffer.from(cms); c[c.length - 1]! ^= 1; return c; };
            await expectEntry(signature(bob, [root], contract, damaged), 'indeterminate', 'CONTENT_ADDED_AFTER_SIGNING');
        });

        console.log('Phase 3: the work of one check');
        await test('10. a file with thousands of certificates is refused as TOO_COMPLEX on both, and the next check is answered', async () => {
            const p = takeApart(signed(alice, path));
            const at = root.cert.indexOf(Buffer.from([0x02, 0x02, 0x07])) + 2;
            const copies = Array.from({ length: 2500 }, (_, i) => { const c = Buffer.from(root.cert); c.writeUInt16BE(0x0800 + i, at); return c; });
            const file = putTogether({ ...p, certificates: [...p.certificates, ...copies] });
            const r = await overRoute(file);
            assert(r.status === 400 && r.body.error?.code === 'TOO_COMPLEX', `route: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
            const t = await callTool(session, 'aimeat_docsign_validate', { content_base64: file.toString('base64') });
            assert(t.isError && /TOO_COMPLEX/.test(t.text), `tool: ${t.text.slice(0, 300)}`);
            await expectEntry(signed(bob, [root]), 'valid', null);
        });
    } finally {
        rmSync(dir, { recursive: true, force: true });
        node?.close();
        trustServer.close();
    }
}

await run();
finish();
