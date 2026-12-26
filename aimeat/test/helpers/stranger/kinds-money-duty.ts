/**
 * @file test/helpers/stranger/kinds-money-duty.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The closed things of duty and trust, asked by test/e2e-stranger-money.ts: a document to
 *   sign, a mandate (prepared, to withdraw, of an agent, between two others), a provenance record, a data
 *   processing agreement, the compliance records of an organism and of an app, an organism's customer checks,
 *   a customer's card, a suspicion, an identify link, a labelled memory key, its review and an exception to
 *   it, a report of content and its appeal. Joined into moneyKinds by kinds-money.ts.
 * @structure closedAppOf · checksOf · dutyKinds
 * @usage import { dutyKinds } from './kinds-money-duty.js';
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pick, type Kind } from './kind.js';
import { CLOSED, makeOrganism } from './kinds-core-organism.js';
import { madeUp } from './kinds-money-books.js';
import type { World } from './world.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const setConfig = (w: World, path: string, value: unknown) => w.post('/v1/admin/config', w.operator.token, { changes: [{ path, value }] }, 'PUT');
const mandate = (agent: string, what: string) => ({ agent, what, valid_until: new Date(Date.now() + 30 * 86_400_000).toISOString() });
const page = (word: string) => Buffer.from(`<!DOCTYPE html><html><head><title>t</title></head><body>closed content ${word}</body></html>`).toString('base64');

/** An app of alice's that no list shows and that opens with a code, made once. */
export async function closedAppOf(w: World): Promise<string> {
    const has = w.memo.get('closedApp');
    if (has) return has;
    const filename = `duty-${w.S}.html`;
    await w.post('/v1/apps', w.alice.token, { filename, content: page(w.word), mime_type: 'text/html', description: w.word, access_code: 'sekret99' });
    await w.post(`/v1/apps/${filename}`, w.alice.token, { listing: 'unlisted' }, 'PATCH');
    w.memo.set('closedApp', filename);
    return filename;
}

/** An organism of alice's that checks its customers, alice its officer. */
async function checksOf(w: World, name: string, more: Record<string, unknown>): Promise<string> {
    await setConfig(w, 'compliance.aml_mode', 'owners');
    const org = await makeOrganism(w, name, { type: 'cooperative', ...more });
    await w.post(`/v1/compliance/docs/aml?scope=organism&organism_id=${org}`, w.alice.token, {
        items: [{ id: 'decl', type: 'declaration', legalName: 'Testifirma Oy', businessId: '7654321-0', sector: 'accounting', complianceOfficer: w.alice.name, scope: 'Bookkeeping' }],
    }, 'PUT');
    await w.post(`/v1/kyc/${org}/settings`, w.alice.token, { officers: [w.alice.ghii], staff: [w.alice.ghii] }, 'PUT');
    return org;
}
const openChecks = async (w: World): Promise<string> => {
    const org = w.memo.get('openChecks') ?? await checksOf(w, `Listed office ${w.S}`, { join_policy: 'open', visibility: 'public', description: 'x' });
    w.memo.set('openChecks', org);
    return org;
};
const customer = (name: string) => ({ kind: 'person', name, birthDate: '1980-02-03', country: 'FI', nationality: 'FI', purpose: 'Bookkeeping', sourceOfFunds: 'Salary', pep: 'no' });
const K = '/v1/kyc/{org}';
const checkBodies: Record<string, { body: unknown }> = {
    [`PUT ${K}/settings`]: { body: { reviewMonths: { low: 24, medium: 18, high: 6 } } },
    [`POST ${K}/customers`]: { body: customer('Another customer') },
    [`PATCH ${K}/customers/{id}`]: { body: { purpose: 'Payroll' } },
    [`POST ${K}/customers/{id}/identity`]: { body: { level: 'substantial', method: 'document', verifiedAt: '2026-12-01T10:00:00.000Z', faceToFace: true, evidence: 'Passport seen in person' } },
    [`POST ${K}/customers/{id}/identity/confirm`]: { body: { note: 'The same person' } },
    [`POST ${K}/customers/{id}/hits`]: { body: { source: 'eu-fsf', hit_id: 'h1', subject: 'customer', verdict: 'false-positive', note: 'Another person' } },
    [`POST ${K}/customers/{id}/approve`]: { body: { note: 'Checked' } },
    [`POST ${K}/customers/{id}/review`]: { body: { note: 'Checked' } },
    [`POST ${K}/customers/{id}/end`]: { body: { note: 'Contract ended', ended_at: '2026-11-01' } },
    [`POST ${K}/customers/{id}/hold`]: { body: { until: '2033-01-01', basis: 'Request of an authority' } },
    [`POST ${K}/suspicions`]: { body: { observation: 'Cash deposits split into small parts, three times this week.' } },
    [`PATCH ${K}/suspicions/{id}`]: { body: { narrative: 'Three cash deposits.' } },
    [`POST ${K}/suspicions/{id}/submit`]: { body: { goaml_ref: 'GOAML-1' } },
    [`POST ${K}/suspicions/{id}/close`]: { body: { decision: 'No ground was found for a report.' } },
    [`POST ${K}/risk-assessment/recorded`]: { body: { ref: 'https://docs.example/risk' } },
};

/** The label "Confidential" of the node's own policy. */
const SECRET = 'luottamuksellinen';
/** A private memory record of alice's with that label. */
async function labelled(w: World, key: string): Promise<void> {
    await w.post('/v1/memory', w.alice.token, { key, value: { a: w.word }, visibility: 'private' });
    await w.post('/v1/classification/label', w.alice.token, { kind: 'memory', key, owner: w.aliceAt, label: SECRET, reason: 'It names a person' }, 'PUT');
}

const inOrganism = (p: string) => p.startsWith('/v1/compliance/docs/{kind}') || ['/v1/compliance/draft', '/v1/compliance/gaps', '/v1/content/settings'].includes(p)
    || ['/v1/classification/policy', '/v1/classification/policy/review', '/v1/classification/audit', '/v1/classification/exceptions', '/v1/classification/labels'].includes(p);

export const dutyKinds: Kind[] = [
    {
        name: 'a document to sign',
        make: async (w) => {
            const real: string = (await w.post('/v1/docsign/requests', w.alice.token, {
                title: w.word, message: w.word, document: { sha256: sha(w.word), name: `${w.word}.pdf`, size: 1200 }, parties: [w.alice.ghii, w.dave.ghii],
            })).request.id;
            w.memo.set('signing', real);
            return { real, made: madeUp(real), also: [sha(w.word), sha(`no ${w.word}`)] };
        },
        under: (p) => p.startsWith('/v1/docsign/requests/{id}') || p === '/v1/docsign/lookup/{sha256}',
        params: (w, id) => ({ id, session: randomUUID(), sha256: id === w.memo.get('signing') ? sha(w.word) : sha(`no ${w.word}`) }),
        fill: () => ({ 'POST /v1/docsign/requests/{id}/sign': { body: { method: 'session' } } }),
        args: (w, props, id, tool) => {
            if (!tool.includes('docsign')) return null;
            if (tool === 'aimeat_docsign_lookup') return { sha256: id === w.memo.get('signing') ? sha(w.word) : sha(`no ${w.word}`) };
            return pick(props, id, ['id', 'request_id']);
        },
        read: (_w, id) => `/v1/docsign/requests/${id}`,
        blind: [
            { what: /\/lookup\/\{sha256\}$/, why: 'The lookup names completed signatures only, so an open request is not in it for its owner either.' },
            { what: /\/wallet\/\{session\}$/, why: 'A session lives while an identity wallet signs, and there is no wallet here, so its owner asks for an unknown session too.' },
        ],
    },
    {
        name: 'a mandate that waits for a signature',
        make: async (w) => {
            await setConfig(w, 'agents.mandates', true);
            const real: string = (await w.post('/v1/mandates/proposals', w.alice.token, mandate(w.aliceAgent.gaii, `Buy paper ${w.word}`))).mandate.id;
            return { real, made: `draft-${randomUUID()}` };
        },
        under: (p) => p.startsWith('/v1/mandates/{id}') && !p.endsWith('/withdraw'), params: (_w, id) => ({ id }),
        fill: (w) => ({ 'POST /v1/mandates/{id}/present': { body: { audience: w.dave.ghii } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_mandate' ? pick(props, id, ['id', 'mandate_id', 'mandate']) : null),
        read: () => '/v1/mandates',
        blind: [
            { what: /^GET \/v1\/mandates\/\{id\}$/, why: 'The public address of a signed mandate: a prepared one has no public address, and its owner reads it in the list.' },
            { what: /\/present$/, why: 'An agent shows a signed mandate alone, and a signed one is public at its address: a prepared one is not found, whoever asks.' },
        ],
    },
    {
        name: 'a mandate to withdraw',
        make: async (w) => {
            await setConfig(w, 'agents.mandates', true);
            const real: string = (await w.post('/v1/mandates/proposals', w.alice.token, mandate(w.aliceAgent.gaii, `Buy ink ${w.word}`))).mandate.id;
            return { real, made: `draft-${randomUUID()}` };
        },
        under: (p) => p === '/v1/mandates/{id}/withdraw', params: (_w, id) => ({ id }), args: () => null, read: () => '/v1/mandates',
    },
    {
        name: 'an agent that a mandate names',
        make: async (w) => {
            await setConfig(w, 'agents.mandates', true);
            await w.post('/v1/mandates/proposals', w.alice.token, mandate(w.aliceAgent.gaii, `Buy pens ${w.word}`));
            return { real: w.aliceAgent.gaii, made: `nosuch#${w.alice.name}@${w.nodeId}`, also: [w.aliceAgent.name, 'nosuch'] };
        },
        under: (p) => p === '/v1/mandates' || p === '/v1/mandates/proposals',
        params: () => ({}), query: (_w, id) => ({ agent: id }),
        fill: (_w, id) => ({
            'POST /v1/mandates': { body: mandate(id, 'Buy paper') },
            'POST /v1/mandates/proposals': { body: mandate(id, 'Buy paper') },
        }),
        args: () => null, read: () => '/v1/mandates',
    },
    {
        // Its text and its signatures are public by its address, so what is asked is what the answers say of a stranger.
        name: 'a deed between two others', inPublic: true,
        make: async (w) => {
            const real: string = (await w.post('/v1/attestations', w.alice.token, { payload: { deed: w.word }, parties: [w.alice.ghii, w.dave.ghii], reference: w.word })).attestation.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p === '/v1/attestations/{id}' || p === '/v1/attestations/{id}/sign', params: (_w, id) => ({ id }),
        fill: () => ({ 'POST /v1/attestations/{id}/sign': { body: { signature: 'bm9zdWNoc2lnbmF0dXJl' } } }),
        args: () => null, read: (_w, id) => `/v1/attestations/${id}`,
        designed: [{ what: /attestations\/\{id\}(\/sign)?$/, why: 'A deed is a public record: "public read + server-side signature verification" (routes/attestations.ts), so who is no party of it is told so.' }],
    },
    {
        name: 'a provenance record',
        make: async (w) => {
            const real: string = (await w.post('/v1/provenance', w.alice.token, { level: 'ai-generated', humanInvolvement: 'none', content: w.word })).id;
            w.memo.set('provenance', real);
            return { real, made: madeUp(real), also: [sha(w.word), sha(`no ${w.word}`)] };
        },
        under: (p) => p === '/v1/provenance/{id}' || p === '/v1/provenance/by-hash/{sha256}',
        params: (w, id) => ({ id, sha256: id === w.memo.get('provenance') ? sha(w.word) : sha(`no ${w.word}`) }),
        args: (_w, props, id, tool) => {
            if (tool === 'aimeat_provenance_embed') return { storage_key: 'none.png', provenance_ids: [id] };
            return /provenance/.test(tool) ? pick(props, id, ['id', 'provenance_id']) : null;
        },
        read: (_w, id) => `/v1/provenance/${id}`,
    },
    {
        name: 'a data processing agreement',
        make: async (w) => {
            const a = await w.post('/v1/compliance/agreements', w.operator.token, {
                counterparty: {
                    name: `Customer ${w.word}`, type: 'company', businessId: '1234567-8', address: 'Katu 1, 00100 Helsinki', country: 'Finland', contactName: 'Alice', contactRole: 'CEO',
                    contactEmail: `office${w.S}@example.invalid`, signerName: 'Alice', signerRole: 'CEO', account: w.alice.ghii,
                }, product: 'place', language: 'en',
            });
            await w.post(`/v1/compliance/agreements/${a.id}/send`, w.operator.token, { message: 'Please sign' });
            return { real: a.id, made: madeUp(a.id) };
        },
        under: (p) => p.startsWith('/v1/compliance/agreements/{id}'), params: (_w, id) => ({ id }),
        fill: () => ({
            'PATCH /v1/compliance/agreements/{id}': { body: { subject: 'Another subject' } },
            'POST /v1/compliance/agreements/{id}/object': { body: { reason: 'We do not accept it.' } },
        }),
        args: (_w, props, id, tool) => (tool === 'aimeat_compliance_agreement' ? pick(props, id, ['id']) : null),
        read: (_w, id) => `/v1/compliance/agreements/${id}`,
        blind: [{
            what: /^PATCH |\/(versions|send|notice|confirm|end|deletion-done)$/,
            why: 'The operator alone writes these: everybody else, the counterparty included, is refused before the agreement is looked up.',
        }],
    },
    {
        name: 'an organism with records of duty',
        make: async (w) => ({ real: await makeOrganism(w, `Closed duties ${w.word}`, CLOSED), made: randomUUID() }),
        under: inOrganism,
        params: () => ({ kind: 'breaches', id: 'b1' }), query: (_w, id) => ({ scope: 'organism', level: 'organism', organism_id: id }),
        body: (_w, id) => ({ level: 'organism', organism_id: id }),
        fill: (_w, id) => ({
            'PUT /v1/compliance/docs/{kind}': { body: { items: [] } },
            'PATCH /v1/compliance/docs/{kind}/{id}': { body: { set: { status: 'closed' } } },
            'PUT /v1/content/settings': { body: { autoProfile: true } },
            'POST /v1/classification/exceptions': { body: { kind: 'organism', organism_id: id, action: 'audience', reason: 'Agreed in a meeting' } },
        }),
        args: (_w, props, id, tool) => {
            const a = /compliance|classif|content/.test(tool) ? pick(props, id, ['organism_id']) : null;
            return a && { ...a, ...('scope' in props ? { scope: 'organism' } : {}), ...('level' in props ? { level: 'organism' } : {}) };
        },
        read: (_w, id) => `/v1/compliance/docs/breaches?scope=organism&organism_id=${id}`,
    },
    {
        name: 'the records of duty of an app',
        make: async (w) => {
            const real = await closedAppOf(w);
            return { real, made: `nosuch-${w.S}.html`, also: [`duty-${w.S}`, `nosuch-${w.S}`] };
        },
        under: (p) => p.startsWith('/v1/compliance/docs/{kind}') || p.startsWith('/v1/compliance/lia/') || ['/v1/compliance/draft', '/v1/compliance/gaps'].includes(p),
        params: () => ({ kind: 'registers', id: 'r1' }), query: (w, id) => ({ scope: 'app', app: id, app_owner: w.alice.name }),
        fill: () => ({ 'PUT /v1/compliance/docs/{kind}': { body: { items: [] } }, 'PATCH /v1/compliance/docs/{kind}/{id}': { body: { set: { name: 'Another' } } } }),
        args: (w, props, id, tool) => (tool.includes('compliance') && 'app' in props ? { app: id, app_owner: w.alice.name, ...('scope' in props ? { scope: 'app' } : {}) } : null),
        read: (w, id) => `/v1/compliance/docs/registers?scope=app&app=${id}&app_owner=${w.alice.name}`,
    },
    {
        name: 'an organism that checks its customers',
        make: async (w) => ({ real: await checksOf(w, `Closed office ${w.word}`, CLOSED), made: randomUUID() }),
        under: (p) => p.startsWith('/v1/kyc/{org}'), params: (_w, id) => ({ org: id, id: 'cust-1' }), fill: () => checkBodies,
        args: (_w, props, id, tool) => (tool.includes('kyc') ? pick(props, id, ['organism', 'organism_id']) : null),
        read: (_w, id) => `/v1/kyc/${id}/settings`,
    },
    {
        name: 'the card of a customer', inPublic: true,
        make: async (w) => {
            const org = await openChecks(w);
            const real: string = (await w.post(`/v1/kyc/${org}/customers`, w.alice.token, customer(`Customer ${w.word}`))).id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/kyc/{org}/customers/{id}'), params: (w, id) => ({ org: w.memo.get('openChecks') ?? 'none', id }), fill: () => checkBodies,
        args: (w, props, id, tool) => (tool.includes('kyc') && 'customer_id' in props ? { organism: w.memo.get('openChecks') ?? 'none', customer_id: id } : null),
        read: (w, id) => `/v1/kyc/${w.memo.get('openChecks')}/customers/${id}`,
    },
    {
        name: 'a suspicion', inPublic: true,
        make: async (w) => {
            const org = await openChecks(w);
            const real: string = (await w.post(`/v1/kyc/${org}/suspicions`, w.alice.token, { observation: `Cash deposits split into small parts ${w.word}` })).id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p.startsWith('/v1/kyc/{org}/suspicions/{id}'), params: (w, id) => ({ org: w.memo.get('openChecks') ?? 'none', id }), fill: () => checkBodies,
        args: () => null, read: (w, id) => `/v1/kyc/${w.memo.get('openChecks')}/suspicions/${id}`,
    },
    {
        name: 'a link to identify a customer', inPublic: true,
        make: async (w) => {
            const org = await openChecks(w);
            const card: string = (await w.post(`/v1/kyc/${org}/customers`, w.alice.token, customer(`Linked ${w.word}`))).id;
            w.memo.set('linked', card);
            const real: string = (await w.post(`/v1/kyc/${org}/customers/${card}/link`, w.alice.token, {})).token;
            return { real, made: randomBytes(Math.floor(real.length * 3 / 4)).toString('base64url').slice(0, real.length) };
        },
        under: (p) => p.startsWith('/v1/kyc/links/{token}'), params: (_w, id) => ({ token: id }), args: () => null,
        read: (w) => `/v1/kyc/${w.memo.get('openChecks')}/customers/${w.memo.get('linked')}`,
        designed: [{ what: /^person: (GET|POST) /, why: 'The address is the key the staff give the customer, whose account they do not know before it is opened.' }],
    },
    {
        name: 'a labelled memory key',
        make: async (w) => {
            await setConfig(w, 'classification.mode', 'all');
            await labelled(w, `labelled.${w.S}`);
            return { real: `labelled.${w.S}`, made: `nosuch.${w.S}`, also: [`p:memory:labelled.${w.S}`, `p:memory:nosuch.${w.S}`] };
        },
        under: (p, m) => p === '/v1/classification/label' || (m === 'post' && p === '/v1/classification/exceptions') || p === '/v1/content/facts' || p === '/v1/content/text',
        params: () => ({}), query: (w, id) => ({ kind: 'memory', key: id, owner: w.aliceAt }),
        fill: (w, id) => ({
            'PUT /v1/classification/label': { body: { kind: 'memory', key: id, owner: w.aliceAt, label: SECRET, reason: 'It names a person' } },
            'POST /v1/classification/exceptions': { body: { kind: 'memory', key: id, owner: w.aliceAt, action: 'leave', reason: 'Agreed in a meeting' } },
        }),
        args: (w, props, id, tool) => {
            if (tool === 'aimeat_content_risk') return { ref: `p:memory:${id}` };
            return /classif|content/.test(tool) && 'key' in props && 'owner' in props ? { kind: 'memory', key: id, owner: w.aliceAt } : null;
        },
        read: (_w, id) => `/v1/memory/${id}`,
        blind: [{ what: /^POST \/v1\/classification\/exceptions$/, why: 'An exception is written for an address of the account, whether or not a record stands at it, so its owner gets one answer.' }],
    },
    {
        name: 'a label that waits for a review',
        make: async (w) => {
            await setConfig(w, 'classification.mode', 'all');
            await labelled(w, `waiting.${w.S}`);
            // An agent may only suggest a weaker label; the suggestion waits for alice.
            await w.post('/v1/classification/label', w.aliceAgent.token, { kind: 'memory', key: `waiting.${w.S}`, owner: w.aliceAt, label: 'julkinen', reason: w.word }, 'PUT');
            return { real: `waiting.${w.S}`, made: `nosuch.${w.S}` };
        },
        under: (p) => p === '/v1/classification/label/review', params: () => ({}),
        fill: (w, id) => ({ 'POST /v1/classification/label/review': { body: { kind: 'memory', key: id, owner: w.aliceAt, decision: 'reject' } } }),
        args: () => null, read: (_w, id) => `/v1/memory/${id}`,
    },
    {
        name: 'an exception to a label',
        make: async (w) => {
            await setConfig(w, 'classification.mode', 'all');
            await w.post('/v1/memory', w.alice.token, { key: `excepted.${w.S}`, value: { a: w.word }, visibility: 'private' });
            const e = await w.post('/v1/classification/exceptions', w.alice.token, { kind: 'memory', key: `excepted.${w.S}`, action: 'leave', reason: w.word });
            const real: string = e.exception?.id ?? e.id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p === '/v1/classification/exceptions/{id}', params: (_w, id) => ({ id }),
        args: (_w, props, id, tool) => (tool === 'aimeat_classification' ? pick(props, id, ['exception_id']) : null),
        read: () => '/v1/classification/exceptions',
    },
    {
        // A report is stored as it is sent, so dave can report a record that he cannot read.
        name: 'a report of content',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `reported.${w.S}`, value: { a: w.word }, visibility: 'private' });
            const real: string = (await w.post('/v1/flags', w.dave.token, { targetType: 'memory', targetId: `${w.aliceAt}::reported.${w.S}`, reason: 'inappropriate', description: w.word })).id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p === '/v1/flags/{id}' || p === '/v1/flags/{flagId}/appeal', params: (_w, id) => ({ id, flagId: id }),
        fill: () => ({ 'PUT /v1/flags/{id}': { body: { status: 'dismissed' } }, 'POST /v1/flags/{flagId}/appeal': { body: { reason: 'It is a note of my own.' } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_flag_appeal' ? pick(props, id, ['flag_id']) : null),
        read: (w) => `/v1/memory/reported.${w.S}`,
        designed: [{ what: /: (PUT \/v1\/flags\/\{id\}|POST \/v1\/flags\/\{flagId\}\/appeal|aimeat_flag_appeal)$/, why: 'OPEN, not by design: another change holds the file. The reason is in Platform Development Notes doc-my4m49ho92pg.' }],
    },
    {
        name: 'an appeal against a report',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `appealed.${w.S}`, value: { a: w.word }, visibility: 'private' });
            const flag: string = (await w.post('/v1/flags', w.dave.token, { targetType: 'memory', targetId: `${w.aliceAt}::appealed.${w.S}`, reason: 'inappropriate', description: w.word })).id;
            const real: string = (await w.post(`/v1/flags/${flag}/appeal`, w.alice.token, { reason: w.word })).id;
            return { real, made: madeUp(real) };
        },
        under: (p) => p === '/v1/appeals/{id}/review', params: (_w, id) => ({ id }),
        fill: () => ({ 'POST /v1/appeals/{id}/review': { body: { decision: 'upheld', note: 'It stays' } } }),
        args: (_w, props, id, tool) => (tool === 'aimeat_appeal_review' ? pick(props, id, ['appeal_id']) : null),
        read: (w) => `/v1/memory/appealed.${w.S}`,
        designed: [{ what: /: (POST \/v1\/appeals\/\{id\}\/review|aimeat_appeal_review)$/, why: 'OPEN, not by design: another change holds the file. The reason is in Platform Development Notes doc-my4m49ho92pg.' }],
    },
    {
        name: 'content that somebody may report',
        make: async (w) => {
            await w.post('/v1/memory', w.alice.token, { key: `quiet.${w.S}`, value: { a: w.word }, visibility: 'private' });
            const [real, made] = [`${w.aliceAt}::quiet.${w.S}`, `${w.aliceAt}::nosuch.${w.S}`];
            // Each address has one report of each asker already: a repeated report answers with the first one's id, masked by `also`.
            const also: string[] = [];
            for (const token of [w.bob.token, w.carolAgent.token]) {
                for (const targetId of [real, made]) also.push((await w.post('/v1/flags', token, { targetType: 'memory', targetId, reason: 'inappropriate' })).id);
            }
            return { real, made, also };
        },
        under: (p, m) => (m === 'post' && p === '/v1/flags') || p === '/v1/flags/summary/{targetType}/{targetId}',
        params: (_w, id) => ({ targetType: 'memory', targetId: id }),
        fill: (_w, id) => ({ 'POST /v1/flags': { body: { targetType: 'memory', targetId: id, reason: 'inappropriate' } } }),
        args: (_w, _props, id, tool) => (tool === 'aimeat_flag_report' ? { target_type: 'memory', target_id: id, reason: 'inappropriate' } : null),
        read: (w) => `/v1/memory/quiet.${w.S}`,
        blind: [
            { what: /\/v1\/flags\/summary\//, why: 'The summary counts the reports of an address and never says whether anything stands at it.' },
            { what: /^POST \/v1\/flags$/, why: 'A report is stored as it was sent, with no answer about the thing it names (services/moderation-flags.ts).' },
        ],
    },
];
