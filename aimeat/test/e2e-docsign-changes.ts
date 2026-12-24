/**
 * @file e2e-docsign-changes.ts
 * @description What a PDF shows differently after a signature, over the public route and the MCP tool
 *   (security review portion 51: F-20163eccbe, F-442f5b2846, F-222ea45a4a). A document is signed, then
 *   an update is added after the signature. POST /v1/docsign/validate and aimeat_docsign_validate must
 *   give the same answer: a changed page or form value is reported as content added after signing, a
 *   second signer's own field and a form the first signature allows to be filled are ordinary, and a
 *   file built to cost more work than one check may do is refused with TOO_COMPLEX while the node goes
 *   on answering. The finer cases are in test/unit/docsign-changes-after-signing.test.ts.
 *
 *   A check stores nothing, so there is no write to read back.
 * @structure Setup: an owner and an agent · Phase 1: reported changes · Phase 2: ordinary updates ·
 *   Phase 3: the work of one check
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=docsign-changes
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { deflateSync } from 'node:zlib';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { document, offsetOf, signOver, stream, withUpdate, type Obj } from './fixtures/docsign/pdf-update.js';

const text = (t: string) => stream('', `BT /F1 14 Tf 72 760 Td (${t}) Tj ET`);
const look = (t: string) => stream('/Type /XObject /Subtype /Form /BBox [0 0 200 20]', `BT /F1 12 Tf 2 4 Td (${t}) Tj ET`);
const catalog = (fields: string) => `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /SigFlags 3 >> >>`;
const page = (annots: string) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> /Annots [${annots}] >>`;
const sum = (value: string, ap: number) => `<< /Type /Annot /Subtype /Widget /FT /Tx /T (sum) /V (${value}) /Rect [72 600 272 620] /P 3 0 R /AP << /N ${ap} 0 R >> >>`;
/** A one-page contract with a text field `sum`. */
const objects: Obj[] = [
    [1, catalog('10 0 R')], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, page('10 0 R')], [4, text('Price 100 euros')],
    [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], [10, sum('100', 12)], [12, look('100')],
];
const filled: Obj[] = [[10, sum('900', 13)], [13, look('900')]];
const ALLOWS_FILLING = '/Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P 2 /V /1.2 >> >>]';

const rest = (pdf: Buffer) => json('/v1/docsign/validate', { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: new Uint8Array(pdf) });

let session: Awaited<ReturnType<typeof openSession>>;

/** The first signature's reasons, the same over the route and the tool. */
async function reasonsOf(pdf: Buffer): Promise<{ reasons: string[]; verdict: string }> {
    const r = await rest(pdf);
    assert(r.status === 200, `route: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const t = await callTool(session, 'aimeat_docsign_validate', { content_base64: pdf.toString('base64') });
    assert(!t.isError, `tool: ${t.text.slice(0, 300)}`);
    const [a, b] = [r.body.data.report.signatures[0], t.data.report.signatures[0]];
    assert(sameJson(a.reasons, b.reasons), `route ${a.reasons} and tool ${b.reasons} answer the same`);
    return { reasons: a.reasons, verdict: a.verdict };
}
async function reported(pdf: Buffer) {
    const r = await reasonsOf(pdf);
    assert(r.reasons.includes('CONTENT_ADDED_AFTER_SIGNING') && r.verdict !== 'valid', `reported as a change: ${r.verdict} ${r.reasons}`);
}
async function ordinary(pdf: Buffer) {
    const r = await reasonsOf(pdf);
    assert(r.reasons.includes('NOT_WHOLE_FILE') && !r.reasons.includes('CONTENT_ADDED_AFTER_SIGNING'), `an ordinary update: ${r.reasons}`);
}

async function run(): Promise<void> {
    console.log('\n=== Document signing: what an update after a signature changes ===\n');
    const alice = await registerOwner(BASE, `dcgalice${Date.now().toString(36)}`);
    const agent = await makeAgent(BASE, alice, ['memory:read', 'storage:read']);
    session = await openSession(BASE, agent.token);
    const contract = signOver(document(objects));

    console.log('Phase 1: reported changes');
    await test('1. an update that only points at other content of the signed bytes', async () => {
        const base = signOver(document(objects, [[4, text('Price 900 euros')]]));
        await reported(withUpdate(base, [], { rows: [[4, offsetOf(base, 4, 1)]] }));
    });
    await test('2. a changed form value beside a real later signature', () => reported(signOver(withUpdate(contract, filled))));

    console.log('Phase 2: ordinary updates');
    await test('3. a second signer\'s own small field', () => ordinary(signOver(withUpdate(contract, [
        [1, catalog('10 0 R 91 0 R')], [3, page('10 0 R 91 0 R')],
        [91, '<< /Type /Annot /Subtype /Widget /FT /Sig /T (Second) /Rect [300 40 500 90] /P 3 0 R /V 90 0 R /AP << /N 93 0 R >> /F 4 >>'], [93, look('Bob Second')],
    ]))));
    await test('4. the same form value when the first signature allows the form to be filled', () => ordinary(signOver(withUpdate(signOver(document(objects), ALLOWS_FILLING), filled))));

    console.log('Phase 3: the work of one check');
    await test('5. a small file that would cost too much is refused with TOO_COMPLEX, and the next check is answered', async () => {
        const body = `1000 0 [${'1 '.repeat(15_000_000)}]`;
        const pdf = withUpdate(contract, [[30, stream('/Type /ObjStm /N 1 /First 7 /Filter /FlateDecode', deflateSync(Buffer.from(body, 'latin1')))]]);
        assert(pdf.length < 200_000, `the file is small: ${pdf.length}`);
        const r = await rest(pdf);
        expectRefusal(r, 400, 'TOO_COMPLEX');
        const t = await callTool(session, 'aimeat_docsign_validate', { content_base64: pdf.toString('base64') });
        assert(t.isError && /TOO_COMPLEX/.test(t.text), `tool: ${t.text.slice(0, 300)}`);
        const next = await rest(contract);
        assert(next.status === 200 && next.body.data.report.signatures.length === 1, `the next check: ${next.status}`);
    });
}

await run();
finish();
