/**
 * @file src/services/mandate/present.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Showing a mandate outward, and taking one that was shown to this account.
 *
 *   OUTWARD. attachMandate is what a sending code path calls before it sends (POST /v1/messages with
 *   `mandate`, an outside MCP call with `mandate`, the tool action "present"): it refuses unless the
 *   caller IS the agent the mandate names and the mandate is in force, and answers the check address
 *   with a presentation for that one audience. Nothing is written until the send succeeded: the
 *   caller then runs `record()`, which counts the showing and, when the audience is a principal of
 *   another account on this node, puts the mandate in that account's book and bell.
 *
 *   INWARD. checkShownMandate is the tool action "check": an agent of this account checks a mandate
 *   it was shown (an id of this node, or another node's check address), and the result is kept in
 *   the account's book as shown to it, so the owner reads it on the agent's card.
 *
 *   BOUND TO ONE AGENT. Another account's agent, or another agent of the same account, cannot attach
 *   a mandate that names a different agent (403 NOT_YOUR_MANDATE): the comparison is the caller's
 *   authenticated identity against `agent` in the signed body.
 * @structure MandateAttachment · attachMandate · mandateForMessage · mandateForMcpCall · presentMandate ·
 *   checkShownMandate
 * @usage const shown = await attachMandate({ storage, config }, caller, input.mandate, recipient);
 *        … send … ; await shown.record('message');
 * @version-history
 *   v1.0.1 — 2026-12-06 — The notice names the presenter's account whole (name@node), not its local part.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 4).
 */
import { randomUUID } from 'node:crypto';
import type { CallerContext } from '../caller-context.js';
import { notify } from '../notify.js';
import { localAccountName, ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { updateBook } from './book.js';
import { checkMandate, checkRemoteMandate, loadMandate, standingNow } from './check.js';
import { mandatesOn } from './manage.js';
import { mintPresentation } from './presentation-token.js';
import {
    MAX_RECEIVED, MandateError, checkUrlOf,
    type MandateBody, type MandateDeps, type MandateStanding, type ReceivedEntry,
} from './types.js';

export interface MandateAttachment {
    id: string;
    /** The check address with this presentation in it. */
    url: string;
    audience: string;
    /** One line for a message body: what the mandate is and where it is checked. */
    line: string;
    /** For an outside MCP call's `_meta`. */
    meta: Record<string, unknown>;
    /** Run after the send succeeded: counts the showing and delivers to a local audience. */
    record(via: ReceivedEntry['via']): Promise<void>;
}

/** A mandate reference of this node: its id, or its check address here. Null for anything else. */
function localRef(deps: MandateDeps, ref: string): { id: string; token: string | null } | null {
    const text = ref.trim();
    if (/^att-[0-9a-f-]{36}$/i.test(text)) return { id: text, token: null };
    try {
        const at = new URL(text);
        if (at.origin !== new URL(deps.config.baseUrl).origin) return null;
        const m = /^\/v1\/mandates\/([^/]+)\/?$/.exec(at.pathname);
        return m ? { id: decodeURIComponent(m[1]), token: at.searchParams.get('p') } : null;
    } catch (err) {
        // Not an address: the caller answers INVALID_INPUT, or reads it as another node's address.
        logger.debug('mandate: a reference is neither an id nor an address', { error: String(err) });
        return null;
    }
}

/** The account a local identity belongs to, or null when `identity` names nobody on this node. */
async function localOwnerOf(deps: MandateDeps, identity: string): Promise<string | null> {
    if (!identity.includes('@') || !identity.endsWith(`@${deps.config.nodeId}`)) return null;
    const ghii = ownerGhiiOf(identity);
    const owner = await deps.storage.getOwner(localAccountName(ghii));
    return owner ? ghii : null;
}

async function receive(deps: MandateDeps, ownerGhii: string, entry: ReceivedEntry): Promise<void> {
    await updateBook(deps.storage, ownerGhii, (b) => ({
        ...b,
        received: [entry, ...b.received.filter(r => !(r.mandateId === entry.mandateId && r.from === entry.from && r.to === entry.to))].slice(0, MAX_RECEIVED),
    }));
    // The presenter as a person reads it: the agent's name and whose agent it is.
    // The account is named whole (name@node): a presenter from another node is not shown as the
    // local account of the same name.
    const agentName = parseGaiiLoose(entry.from).agent;
    const account = ownerGhiiOf(entry.from);
    const from = agentName ? `${agentName} (${account})` : account || entry.from;
    const link = entry.url.startsWith(deps.config.baseUrl) ? entry.url.slice(entry.url.indexOf('/v1/')) : entry.url;
    try {
        await notify(deps.storage, ownerGhii, {
            type: 'mandate_received',
            title: `${from} showed a mandate`,
            body: `${from} showed a mandate to act in the name of ${entry.inNameOf.name}: ${entry.what}. Open it to see whether it is in force.`,
            link,
            i18n: { key: 'mandate_received', vars: { from, name: entry.inNameOf.name, what: entry.what } },
            actions: [{ id: 'open', label: 'Open the mandate', kind: 'navigate', link, style: 'primary', i18n: { key: 'mandate_received.open', vars: {} } }],
        });
    } catch (err) {
        logger.warn('mandate: the bell notice of a shown mandate could not be written', { error: String(err) });
    }
}

function receivedOf(args: {
    from: string; to: string; id: string; url: string; body: MandateBody; state: MandateStanding; genuine: boolean; matches: boolean; via: ReceivedEntry['via'];
}): ReceivedEntry {
    return {
        id: `rcv-${randomUUID()}`, at: new Date().toISOString(), from: args.from, to: args.to,
        mandateId: args.id, url: args.url, node: args.body.node, agent: args.body.agent,
        inNameOf: args.body.in_name_of, what: args.body.what, limit: args.body.limit, validUntil: args.body.valid_until,
        state: args.state, genuine: args.genuine, presenterMatches: args.matches, via: args.via,
    };
}

/**
 * The calling agent attaches its own mandate to one outgoing call for `audience`. Refuses, before
 * anything is sent or written, a caller that is not the agent the mandate names and a mandate that
 * is not in force.
 */
export async function attachMandate(deps: MandateDeps, caller: CallerContext, ref: unknown, audience: unknown): Promise<MandateAttachment> {
    mandatesOn(deps);
    const local = typeof ref === 'string' ? localRef(deps, ref) : null;
    if (!local) throw new MandateError(400, 'INVALID_INPUT', 'mandate is the id of a mandate this server signed for you (aimeat_mandate, action "list").');
    const to = typeof audience === 'string' ? audience.trim() : '';
    if (to.length < 3 || to.length > 300) throw new MandateError(400, 'INVALID_INPUT', 'A mandate is shown to a named recipient: give the recipient.');
    const { body } = await loadMandate(deps, local.id);
    if (body.agent !== caller.principal) {
        throw new MandateError(403, 'NOT_YOUR_MANDATE', 'This mandate names another agent. An agent shows only a mandate made for itself.');
    }
    const standing = await standingNow(deps, local.id, body);
    if (standing.state !== 'in_force') {
        throw new MandateError(409, 'MANDATE_NOT_IN_FORCE', `This mandate is not in force (${standing.state}), so it is not shown.`,
            { state: standing.state, ...(standing.missing.length ? { missing_permissions: standing.missing } : {}) });
    }
    const token = await mintPresentation(local.id, body.agent, to, body.valid_until);
    const url = `${checkUrlOf(deps, local.id)}?p=${token}`;
    const agentName = body.agent.split('#')[0];
    return {
        id: local.id, url, audience: to,
        // A message body is GFM markdown: the address is long, so the line carries it as a link.
        line: `Mandate: ${agentName} acts in the name of ${body.in_name_of.name.replace(/[[\]()]/g, ' ')}. [Check the mandate](${url})`,
        meta: { 'io.aimeat/mandate': { id: local.id, check_url: url, agent: body.agent, in_name_of: body.in_name_of.name, node: body.node } },
        record: async (via) => {
            const at = new Date().toISOString();
            await updateBook(deps.storage, body.issuer, (b) => {
                if (!b.mandates.some(m => m.id === local.id)) return null;
                return { ...b, mandates: b.mandates.map(m => (m.id === local.id ? { ...m, shown: m.shown + 1, lastShownAt: at, lastShownTo: to } : m)) };
            });
            const ownerGhii = await localOwnerOf(deps, to);
            if (ownerGhii && ownerGhii !== body.issuer) {
                await receive(deps, ownerGhii, receivedOf({ from: body.agent, to, id: local.id, url, body, state: 'in_force', genuine: true, matches: true, via }));
            }
        },
    };
}

/** `landed` for a send path: record the showing after the send, and never fail the send for it. */
function landedOf(shown: MandateAttachment, via: ReceivedEntry['via']): () => void {
    return () => { void shown.record(via).catch((err: unknown) => { logger.warn('mandate: a showing could not be recorded', { id: shown.id, error: String(err) }); }); };
}

/**
 * For a direct message (POST /v1/messages, aimeat_dm_send): the body with the mandate's line under
 * it, so the recipient reads where to check it on any node and in any client, and `landed` to run
 * once the message was sent. Refuses as attachMandate does, before the message is written.
 */
export async function mandateForMessage(deps: MandateDeps, caller: CallerContext, ref: unknown, recipient: string, body: string): Promise<{ body: string; landed: () => void }> {
    const shown = await attachMandate(deps, caller, ref, recipient);
    return { body: `${body.trimEnd()}${body.trim() ? '\n\n' : ''}${shown.line}`, landed: landedOf(shown, 'message') };
}

/**
 * For a call to an outside MCP server (callRemoteTool): the request's `_meta` entry
 * `io.aimeat/mandate` with the check address, and `landed` to run once the server answered. The
 * audience is the server's host, which is what the far side compares with itself.
 */
export async function mandateForMcpCall(
    deps: MandateDeps, caller: CallerContext, ref: unknown, server: { slug: string; transport: { kind: string; url?: string; peerNodeId?: string } },
): Promise<{ meta: Record<string, unknown>; landed: () => void }> {
    let audience = `mcp:${server.slug}`;
    if (server.transport.url) {
        try { audience = new URL(server.transport.url).host; } catch (err) { logger.warn('mandate: an MCP server address has no host', { slug: server.slug, error: String(err) }); }
    } else if (server.transport.peerNodeId) {
        audience = server.transport.peerNodeId;
    }
    const shown = await attachMandate(deps, caller, ref, audience);
    return { meta: shown.meta, landed: landedOf(shown, 'present') };
}

/** The tool action "present": the address the agent hands to a counterparty on a channel the node does not carry. */
export async function presentMandate(deps: MandateDeps, caller: CallerContext, ref: unknown, audience: unknown): Promise<Record<string, unknown>> {
    if (!caller.has('messages:send')) throw new MandateError(403, 'SCOPE_DENIED', 'Showing a mandate needs the messages:send permission.');
    const shown = await attachMandate(deps, caller, ref, audience);
    await shown.record('present');
    return {
        mandate_id: shown.id, audience: shown.audience, presentation_url: shown.url, line: shown.line,
        note: 'Give presentation_url to the counterparty. It says this agent showed the mandate to this audience; it opens nothing.',
    };
}

/**
 * The tool action "check": an agent of this account checks a mandate it was shown. `presenter` is
 * the identity that showed it, when the agent knows it. The result goes into the account's book.
 */
export async function checkShownMandate(deps: MandateDeps, caller: CallerContext, ref: unknown, presenter?: unknown): Promise<Record<string, unknown>> {
    if (!caller.has('agent:read')) throw new MandateError(403, 'SCOPE_DENIED', 'Checking a mandate needs the agent:read permission.');
    const text = typeof ref === 'string' ? ref.trim() : '';
    if (!text) throw new MandateError(400, 'INVALID_INPUT', 'mandate is a mandate id of this server or the check address of a mandate.');
    const from = typeof presenter === 'string' ? presenter.trim() : '';
    const local = localRef(deps, text);
    let id: string; let url: string; let body: MandateBody; let state: MandateStanding; let genuine: boolean;
    let presentation: { valid: boolean; agent?: string; audience?: string; presented_at?: string } | null;
    if (local) {
        const view = await checkMandate(deps, local.id, local.token);
        const { body: b } = await loadMandate(deps, local.id);
        id = local.id; url = checkUrlOf(deps, local.id); body = b;
        state = view.state as MandateStanding; genuine = view.genuine === true;
        presentation = view.presentation as typeof presentation;
    } else {
        const remote = await checkRemoteMandate(text);
        ({ id, url, body, state, genuine, presentation } = remote);
    }
    const shownByAgent = presentation?.valid === true;
    const matches = from ? from === body.agent : shownByAgent;
    if ((from || shownByAgent) && body.issuer !== caller.ownerGhii) {
        await receive(deps, caller.ownerGhii, receivedOf({ from: from || body.agent, to: caller.principal, id, url: text.startsWith('http') ? text : url, body, state, genuine, matches, via: 'check' }));
    }
    return {
        mandate: {
            id, node: body.node, agent: body.agent, issuer: body.issuer, in_name_of: body.in_name_of, what: body.what,
            permissions: body.permissions, limit: body.limit, valid_from: body.valid_from, valid_until: body.valid_until,
        },
        state, genuine,
        in_force: genuine && state === 'in_force',
        presenter_matches: from || shownByAgent ? matches : null,
        presentation,
        check_url: url,
        note: 'in_force is true only for a genuine signature and a standing of in_force. The amount limit and what the agent may do are statements to read; this server enforces neither. A mandate opens nothing here.',
    };
}
