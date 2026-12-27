/**
 * @file src/services/mandate/manage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Making, preparing, withdrawing and listing agent mandates. The REST routes
 *   (routes/mandates.ts) and the MCP tool aimeat_mandate call these functions and nothing else.
 *
 *   WHO MAY DO WHAT. Only the account holder in person makes a mandate: makeMandate and signPrepared
 *   refuse every other caller themselves, whatever the route's own check says. An agent may PREPARE
 *   one (a draft in the book, with the address where the owner signs it), and may WITHDRAW one, which
 *   only narrows. No caller makes a mandate for another account's agent.
 *
 *   NO MORE THAN THE AGENT HAS. Every permission word a mandate names must be one the agent holds
 *   when it is signed (uncoveredScopes against the agent record), and `*` is never a word of a
 *   mandate. The same comparison runs again at every check (book.ts standingOf).
 *
 *   IN WHOSE NAME. The name is read from the node's own records: the account holder's display name,
 *   or the name of a company that account owns. The caller picks which; it never supplies the name.
 * @structure mandatesOn · mandateInputOf · makeMandate · prepareMandate · signPrepared · withdrawMandate ·
 *   listMandates · entryView · checkUrlOf
 * @usage const out = await makeMandate({ storage, config }, caller, req.body);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { randomUUID } from 'node:crypto';
import type { AgentRecord } from '../../storage/types/identity.js';
import type { CallerContext } from '../caller-context.js';
import { createNodeAttestation } from '../attestation/attestation.js';
import { requireOwnCompany, CompanyError } from '../company-record/own-company.js';
import { agentPageUrl } from '../permission-ask.js';
import { notify } from '../notify.js';
import { uncoveredScopes } from '../../utils/scope-coverage.js';
import { localAccountName } from '../../utils/gaii.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';
import { logger } from '../../utils/logger.js';
import { readBook, updateBook, standingOf } from './book.js';
import { loadMandate, standingNow } from './check.js';
import {
    MANDATE_KIND, MANDATE_PERS, MANDATE_TYPE, MAX_DRAFTS, MAX_MANDATES, MandateError, checkUrlOf,
    type MandateBody, type MandateDeps, type MandateEntry, type MandateLimit, type MandateName, type MandatePer,
    type MandateStanding, type ReceivedEntry,
} from './types.js';

const DAY_MS = 86_400_000;
const WORD = /^[a-z0-9][a-z0-9_.-]*(:[a-z0-9_.*-]+)*$/i;

/** The feature's switch (agents.mandates). Listing, withdrawing and the public check work while it is off. */
export function mandatesOn(deps: MandateDeps): void {
    if (!deps.config.agentMandates) {
        throw new MandateError(403, 'MANDATES_OFF', 'Agent mandates are switched off on this server. The operator switches them on (agents.mandates).');
    }
}

interface NormalInput {
    agent: AgentRecord;
    what: string;
    permissions: string[];
    inNameOf: MandateName;
    limit: MandateLimit | null;
    validUntil: string;
}

async function ownAgent(deps: MandateDeps, owner: string, ref: unknown): Promise<AgentRecord> {
    const wanted = typeof ref === 'string' ? ref.trim() : '';
    if (!wanted) throw new MandateError(400, 'INVALID_INPUT', 'Name the agent the mandate is for (agent).');
    const agents = await loadOwnerAgents(deps.storage, owner);
    const agent = agents.find(a => a.gaii === wanted || a.name === wanted);
    if (!agent) throw new MandateError(404, 'AGENT_NOT_FOUND', `This account has no agent "${wanted}".`);
    return agent;
}

function limitOf(raw: unknown): MandateLimit | null {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new MandateError(400, 'INVALID_INPUT', 'limit is { amount, currency?, per? } or left out.');
    const r = raw as Record<string, unknown>;
    const amount = typeof r.amount === 'number' ? r.amount : Number.NaN;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12 || Math.round(amount * 100) !== amount * 100) {
        throw new MandateError(400, 'INVALID_INPUT', 'limit.amount is a number above 0 with at most two decimals.');
    }
    const currency = typeof r.currency === 'string' && r.currency ? r.currency.toUpperCase() : 'EUR';
    if (!/^[A-Z]{3}$/.test(currency)) throw new MandateError(400, 'INVALID_INPUT', 'limit.currency is a three-letter code such as EUR.');
    const per = (typeof r.per === 'string' && r.per ? r.per : 'order') as MandatePer;
    if (!MANDATE_PERS.includes(per)) throw new MandateError(400, 'INVALID_INPUT', `limit.per is one of: ${MANDATE_PERS.join(', ')}.`);
    return { amount, currency, per };
}

/** The end of validity: a date (the whole day, UTC) or a full timestamp; in the future and within the operator's longest time. */
function validUntilOf(deps: MandateDeps, raw: unknown, now: number): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (!text) throw new MandateError(400, 'INVALID_INPUT', 'A mandate needs an end date (valid_until). Every mandate ends.');
    const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T23:59:59.999Z`) : Date.parse(text);
    if (!Number.isFinite(at)) throw new MandateError(400, 'INVALID_INPUT', 'valid_until is a date (2027-03-31) or a timestamp.');
    if (at <= now) throw new MandateError(422, 'VALIDITY_IN_PAST', 'The end date has already passed. Give one in the future.');
    const maxDays = deps.config.agentMandateMaxDays;
    if (at > now + maxDays * DAY_MS) {
        throw new MandateError(422, 'VALIDITY_TOO_LONG', `A mandate on this server is valid for at most ${maxDays} days. Give an earlier end date.`, { max_days: maxDays });
    }
    return new Date(at).toISOString();
}

/** The name a mandate in the account holder's own name states: the profile's display name, or the account name. */
async function personNameOf(deps: MandateDeps, caller: CallerContext): Promise<string> {
    const profile = await deps.storage.getGHIIByOwner(localAccountName(caller.ownerGhii));
    return profile?.displayName?.trim() || caller.owner;
}

async function nameOf(deps: MandateDeps, caller: CallerContext, raw: unknown): Promise<MandateName> {
    const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    const kind = r.kind === 'company' || typeof r.company_id === 'string' ? 'company' : 'person';
    if (kind === 'company') {
        const id = typeof r.company_id === 'string' ? r.company_id.trim() : '';
        if (!id) throw new MandateError(400, 'INVALID_INPUT', 'in_name_of of kind "company" names the company (company_id).');
        try {
            const company = await requireOwnCompany(deps.storage, caller.ownerGhii, id);
            const businessId = typeof company.businessId === 'string' ? company.businessId.trim() : '';
            return { kind: 'company', name: company.name, company_id: company.id, ...(businessId ? { business_id: businessId } : {}) };
        } catch (err) {
            if (err instanceof CompanyError) throw new MandateError(404, 'COMPANY_NOT_FOUND', 'This account owns no such company. A mandate names a company of this account, or the account holder.');
            throw err;
        }
    }
    return { kind: 'person', name: await personNameOf(deps, caller) };
}

/** What a mandate says, checked and normalised: the same for a draft and for a signed one. */
export async function mandateInputOf(deps: MandateDeps, caller: CallerContext, raw: Record<string, unknown>, now = Date.now()): Promise<NormalInput> {
    const agent = await ownAgent(deps, caller.owner, raw.agent);
    const what = typeof raw.what === 'string' ? raw.what.trim().replace(/\s+/g, ' ') : '';
    if (what.length < 3 || what.length > 500) throw new MandateError(400, 'INVALID_INPUT', 'Say what the agent may do (what), in 3 to 500 characters.');
    const words = raw.permissions === undefined || raw.permissions === null ? [] : raw.permissions;
    if (!Array.isArray(words) || words.length > 30 || !words.every(w => typeof w === 'string' && w.length <= 80 && WORD.test(w))) {
        throw new MandateError(400, 'INVALID_INPUT', 'permissions is a list of at most 30 permission words, such as exchange:write.');
    }
    const permissions = [...new Set(words as string[])];
    if (permissions.includes('*')) throw new MandateError(422, 'MANDATE_EXCEEDS_AGENT', 'A mandate names permission words one by one; "*" is not one.');
    const missing = uncoveredScopes(agent.defaultScopes ?? [], permissions);
    if (missing.length) {
        throw new MandateError(422, 'MANDATE_EXCEEDS_AGENT',
            `A mandate gives no more than the agent's own permissions. ${agent.name} does not hold: ${missing.join(', ')}.`, { missing });
    }
    return {
        agent, what, permissions,
        inNameOf: await nameOf(deps, caller, raw.in_name_of),
        limit: limitOf(raw.limit),
        validUntil: validUntilOf(deps, raw.valid_until, now),
    };
}

/** One entry as the surfaces answer it, with where it stands now. */
export function entryView(deps: MandateDeps, entry: MandateEntry, agent: AgentRecord | null, now = Date.now()): Record<string, unknown> {
    const standing = standingOf(entry, agent, now);
    return {
        id: entry.id,
        state: standing.state,
        agent: entry.agent,
        agent_name: agent?.displayName || agent?.name || entry.agent.split('#')[0],
        what: entry.what,
        permissions: entry.permissions,
        ...(standing.missing.length ? { missing_permissions: standing.missing } : {}),
        in_name_of: entry.inNameOf,
        limit: entry.limit,
        valid_from: entry.validFrom ?? null,
        valid_until: entry.validUntil,
        created_at: entry.createdAt,
        prepared_by: entry.preparedBy ?? null,
        signed_at: entry.signedAt ?? null,
        withdrawn_at: entry.withdrawnAt ?? null,
        shown: entry.shown,
        last_shown_at: entry.lastShownAt ?? null,
        last_shown_to: entry.lastShownTo ?? null,
        checked: entry.checked,
        last_checked_at: entry.lastCheckedAt ?? null,
        ...(entry.state === 'prepared' ? {} : { check_url: checkUrlOf(deps, entry.id) }),
    };
}

/** Sign what `input` says as a node attestation and answer the book entry for it. */
async function signEntry(deps: MandateDeps, caller: CallerContext, input: NormalInput, draft?: MandateEntry): Promise<MandateEntry> {
    const now = new Date().toISOString();
    const body: MandateBody = {
        type: MANDATE_TYPE, version: 1,
        node: deps.config.nodeId,
        agent: input.agent.gaii,
        agent_key: input.agent.publicKey,
        issuer: caller.ownerGhii,
        in_name_of: input.inNameOf,
        what: input.what,
        permissions: input.permissions,
        limit: input.limit,
        valid_from: now,
        valid_until: input.validUntil,
        check: `${deps.config.baseUrl.replace(/\/+$/, '')}/v1/mandates/{id}`,
    };
    const att = await createNodeAttestation(deps.storage, deps.config, { kind: MANDATE_KIND, payload: body, reference: `mandate:${input.agent.gaii}` });
    return {
        id: att.id, state: 'signed',
        agent: input.agent.gaii, what: input.what, permissions: input.permissions, inNameOf: input.inNameOf, limit: input.limit,
        validFrom: now, validUntil: input.validUntil,
        createdAt: draft?.createdAt ?? now,
        ...(draft?.preparedBy ? { preparedBy: draft.preparedBy } : {}),
        signedAt: now, shown: 0, checked: 0,
    };
}

function inPersonOnly(caller: CallerContext): void {
    if (!caller.inPerson || caller.visitor) {
        throw new MandateError(403, 'OWNER_IN_PERSON', 'Only the account holder, signed in, makes a mandate. An agent prepares one (action "prepare") and the owner signs it.');
    }
}

/** The account holder makes a mandate now: checked, signed by the node, added to the book. */
export async function makeMandate(deps: MandateDeps, caller: CallerContext, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    mandatesOn(deps);
    inPersonOnly(caller);
    const input = await mandateInputOf(deps, caller, raw);
    const before = await readBook(deps.storage, caller.ownerGhii);
    if (before.mandates.length >= MAX_MANDATES) throw new MandateError(409, 'TOO_MANY_MANDATES', `An account holds at most ${MAX_MANDATES} mandates. Ended ones leave the list a year after they end.`);
    const entry = await signEntry(deps, caller, input);
    await updateBook(deps.storage, caller.ownerGhii, (b) => ({ ...b, mandates: [entry, ...b.mandates] }));
    logger.info('mandate: signed', { id: entry.id, agent: entry.agent, owner: caller.ownerGhii });
    return { mandate: entryView(deps, entry, input.agent) };
}

/** A draft for the owner to sign. An agent holding agent:write, or the owner, prepares it. */
export async function prepareMandate(deps: MandateDeps, caller: CallerContext, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    mandatesOn(deps);
    if (!caller.has('agent:write')) throw new MandateError(403, 'SCOPE_DENIED', 'Preparing a mandate needs the agent:write permission.');
    const input = await mandateInputOf(deps, caller, raw);
    const now = new Date().toISOString();
    const entry: MandateEntry = {
        id: `draft-${randomUUID()}`, state: 'prepared',
        agent: input.agent.gaii, what: input.what, permissions: input.permissions, inNameOf: input.inNameOf, limit: input.limit,
        validUntil: input.validUntil, createdAt: now,
        ...(caller.inPerson ? {} : { preparedBy: caller.principal }),
        shown: 0, checked: 0,
    };
    let full = false;
    await updateBook(deps.storage, caller.ownerGhii, (b) => {
        full = b.mandates.filter(m => m.state === 'prepared').length >= MAX_DRAFTS || b.mandates.length >= MAX_MANDATES;
        return full ? null : { ...b, mandates: [entry, ...b.mandates] };
    });
    if (full) throw new MandateError(409, 'TOO_MANY_DRAFTS', `At most ${MAX_DRAFTS} prepared mandates wait for the owner at a time. The owner signs or declines one first.`);
    // The agent's card with its Mandates part open (public/views/profile/agents/agent-card-mandates.js).
    const page = `${agentPageUrl(deps.config.baseUrl, input.agent.name)}&section=mandates`;
    const link = page.slice(page.indexOf('/v1/'));
    if (!caller.inPerson) {
        const by = caller.principal.split('#')[0];
        try {
            await notify(deps.storage, caller.ownerGhii, {
                type: 'mandate_prepared',
                title: `${by} prepared a mandate for ${input.agent.name}`,
                body: `${by} prepared a mandate for ${input.agent.name}: ${input.what}. It is not in force until you sign it.`,
                link,
                i18n: { key: 'mandate_prepared', vars: { by, agent: input.agent.name, what: input.what } },
                actions: [{ id: 'open', label: 'Read and sign', kind: 'navigate', link, style: 'primary', i18n: { key: 'mandate_prepared.open', vars: {} } }],
            });
        } catch (err) {
            logger.warn('mandate: the bell notice of a prepared mandate could not be written', { error: String(err) });
        }
    }
    return {
        mandate: entryView(deps, entry, input.agent),
        approve_url: page,
        say: 'I prepared the mandate. It is not in force yet: open the address, read what the counterparty will see, and sign it yourself.',
    };
}

/** The account holder signs a prepared mandate. Everything is checked again, against the agent as it is now. */
export async function signPrepared(deps: MandateDeps, caller: CallerContext, id: string): Promise<Record<string, unknown>> {
    mandatesOn(deps);
    inPersonOnly(caller);
    const book = await readBook(deps.storage, caller.ownerGhii);
    const draft = book.mandates.find(m => m.id === id && m.state === 'prepared');
    if (!draft) throw new MandateError(404, 'NOT_FOUND', 'No prepared mandate with this id waits for you.');
    const input = await mandateInputOf(deps, caller, {
        agent: draft.agent, what: draft.what, permissions: draft.permissions,
        in_name_of: draft.inNameOf.kind === 'company' ? { kind: 'company', company_id: draft.inNameOf.company_id } : { kind: 'person' },
        limit: draft.limit, valid_until: draft.validUntil,
    });
    const entry = await signEntry(deps, caller, input, draft);
    let gone = false;
    await updateBook(deps.storage, caller.ownerGhii, (b) => {
        gone = !b.mandates.some(m => m.id === id && m.state === 'prepared');
        return gone ? null : { ...b, mandates: b.mandates.map(m => (m.id === id ? entry : m)) };
    });
    if (gone) throw new MandateError(409, 'NOT_FOUND', 'This prepared mandate was signed or declined a moment ago.');
    logger.info('mandate: a prepared mandate was signed', { id: entry.id, agent: entry.agent, owner: caller.ownerGhii });
    return { mandate: entryView(deps, entry, input.agent) };
}

/**
 * Withdraw a signed mandate, or decline a prepared one. The account holder, or an agent of the
 * account holding agent:write (the word that prepares one): a withdrawal only narrows, and it works
 * while the feature is switched off. Answers the same for one already withdrawn.
 */
export async function withdrawMandate(deps: MandateDeps, caller: CallerContext, id: string): Promise<Record<string, unknown>> {
    if (!caller.has('agent:write')) throw new MandateError(403, 'SCOPE_DENIED', 'Withdrawing a mandate needs the agent:write permission.');
    const now = new Date().toISOString();
    let found: MandateEntry | null = null;
    let declined = false;
    await updateBook(deps.storage, caller.ownerGhii, (b) => {
        const cur = b.mandates.find(m => m.id === id) ?? null;
        found = cur;
        declined = false;
        if (!cur) return null;
        if (cur.state === 'prepared') { declined = true; return { ...b, mandates: b.mandates.filter(m => m.id !== id) }; }
        if (cur.state === 'withdrawn') return null;
        const next: MandateEntry = { ...cur, state: 'withdrawn', withdrawnAt: now, withdrawnBy: caller.principal };
        found = next;
        return { ...b, mandates: b.mandates.map(m => (m.id === id ? next : m)) };
    });
    const entry = found as MandateEntry | null;
    if (!entry) throw new MandateError(404, 'NOT_FOUND', 'This account has no mandate with this id.');
    if (declined) return { declined: true, id };
    logger.info('mandate: withdrawn', { id, by: caller.principal });
    const agent = await deps.storage.getAgent(entry.agent);
    return { mandate: entryView(deps, entry, agent ?? null) };
}

/** A list reads the state of this many shown mandates again; the older ones answer the state of their check. */
const LIVE_RECEIVED = 50;

/**
 * Where a mandate that was shown to this account stands now, when this node signed it: a mandate
 * withdrawn after it was shown must not read as in force on the receiver's page. Null for another
 * node's mandate, whose state is the one that node answered at the check.
 */
async function stateNowOf(deps: MandateDeps, r: ReceivedEntry): Promise<MandateStanding | null> {
    if (r.node !== deps.config.nodeId) return null;
    try {
        const { body } = await loadMandate(deps, r.mandateId);
        return (await standingNow(deps, r.mandateId, body)).state;
    } catch (err) {
        if (err instanceof MandateError) return null;
        throw err;
    }
}

/** The account's mandates, newest first, each with where it stands now, and the mandates shown to it. */
export async function listMandates(deps: MandateDeps, caller: CallerContext, filter: { agent?: string } = {}): Promise<Record<string, unknown>> {
    if (!caller.has('agent:read')) throw new MandateError(403, 'SCOPE_DENIED', 'Reading the mandates needs the agent:read permission.');
    const [book, agents, personName] = await Promise.all([
        readBook(deps.storage, caller.ownerGhii),
        loadOwnerAgents(deps.storage, caller.owner),
        personNameOf(deps, caller),
    ]);
    const byGaii = new Map(agents.map(a => [a.gaii, a]));
    const wanted = filter.agent ? agents.find(a => a.gaii === filter.agent || a.name === filter.agent)?.gaii ?? filter.agent : null;
    const now = Date.now();
    const mandates = book.mandates.filter(m => !wanted || m.agent === wanted).map(m => entryView(deps, m, byGaii.get(m.agent) ?? null, now));
    const shownHere = book.received.filter(r => !wanted || r.to === wanted);
    const states = await Promise.all(shownHere.map((r, i) => (i < LIVE_RECEIVED ? stateNowOf(deps, r) : null)));
    const received = shownHere.map((r, i) => ({
        id: r.id, at: r.at, from: r.from, to: r.to, mandate_id: r.mandateId, url: r.url, node: r.node, agent: r.agent,
        in_name_of: r.inNameOf, what: r.what, limit: r.limit, valid_until: r.validUntil,
        // `state_now`: true when the state is this moment's (a mandate this node signed); false when it
        // is what the signing node answered at `at`.
        state: states[i] ?? r.state, state_now: states[i] !== null,
        genuine: r.genuine, presenter_matches: r.presenterMatches, via: r.via,
    }));
    return {
        enabled: deps.config.agentMandates,
        max_days: deps.config.agentMandateMaxDays,
        // The name a mandate in the account holder's own name states.
        person_name: personName,
        mandates, received,
    };
}
