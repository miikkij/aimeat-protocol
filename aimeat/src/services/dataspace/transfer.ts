/**
 * @file src/services/dataspace/transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provider side of the DSP 2025-1 transfer process, pull only (plan doc-mvwxcas3dom3,
 *   D8.4).
 *
 *   A REQUEST names an agreement this node made with the same participant (FINALIZED and not ended) and
 *   the format HttpData-PULL; it opens a transfer in REQUESTED (201), or answers the open transfer of the
 *   same consumerPid again. An agreement not final yet is 400 AGREEMENT_NOT_FINALIZED. Then the provider starts it: a key for the
 *   transfer on the participant's party and its token (./transfer-token.ts), the record STARTED, and a
 *   TransferStartMessage whose dataAddress points at the package's OData feed:
 *     { endpointType: https://w3id.org/idsa/v4.1/HTTP, endpoint: <base>/v1/odata/<owner>/<package>,
 *       endpointProperties: authorization = the token, authType = bearer }.
 *   THE CONSUMER'S MESSAGES: a suspension (STARTED → SUSPENDED) removes the key; a start (SUSPENDED →
 *   STARTED) puts it back, so the token handed out reads again (a token past its life gets a new key and
 *   a new TransferStartMessage); a completion (STARTED → COMPLETED) and a termination (any live state →
 *   TERMINATED) remove it for good. Any other message is 400 with a TransferError; a transfer of another
 *   participant, or none, is 404.
 *   ENDING THE AGREEMENT terminates every live transfer of it (./end-final.ts, endTransferRecords), with a
 *   TransferTerminationMessage to the consumer.
 *   TCK mode: an ATPxxyy agreement is a seed, its data address is a placeholder, and the provider acts
 *   out the scripted steps (./tck.ts), one at a time, a second apart.
 * @structure requestTransfer · readTransferFor · transferMessage · EndOptions · endTransferRecords ·
 *   sendTransferEnds · locateTransfer
 * @usage const out = await requestTransfer(deps, participant, req.body);
 * @version-history
 *   2027-01-02 — The key follows the transfer's state when a start and a suspension arrive together, and a
 *     start whose token is past its life starts again only a transfer that is still started (keyFollowsState).
 *   2027-01-02 — A consumer's start that meets a termination or a suspension of the same transfer leaves
 *     the transfer in the state that message gave it, and its key removed.
 *   2026-12-23 — The end of an agreement writes its transfers in its own transaction and sends their messages
 *     after it; a transfer whose agreement ended before it started is terminated; a new one is written under the
 *     room's lock (security review portion 48, change-prover round 1).
 *   2026-12-23 — A transfer needs a FINALIZED agreement; AGREED and VERIFIED were enough, so a priced
 *     package could be read before its sale was booked (security review portion 48, F-79a37e81c9).
 *   2026-11-08 — endAgreementTransfers takes EndOptions: keep the key to expire, send the message after
 *     the answer (secaudit2026nov08 round 14b, ./source-share.ts).
 *   v1.0.1 — 2026-11-02 — A new transfer asks the process room (./settings.ts processRoomRefusal): ended
 *     processes take none, one participant a share only (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.4).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { UNCHANGED } from '../record-cas.js';
import {
    DSP_PATH, HTTP_ENDPOINT_TYPE, PULL_FORMAT, TRANSFER_TERMINAL, agreementStands, callbackUrl, dspBody,
    locateAgreement, locatePid, newProcessHex, transferAck, transferError, transferNext, transferPid, withHistory,
    type NegotiationRecord, type TransferRecord, type TransferState,
} from '../dataspace-record/contract.js';
import { callbackAllowed, later, sendCallback } from './internal/callbacks.js';
import { changeTransfer, createTransfer, listTransfers, readNegotiation, readTransfer, sweepArchive } from './internal/store.js';
import { tckModeOn } from './settings.js';
import { isVouched, openInRoom } from './internal/room.js';
import { providerFinalize } from './internal/steps.js';
import { isTckAgreement, tckOwnerGhii, transferScript, type TransferStep } from './tck.js';
import { dropTransferKey, mintTransferKey, restoreTransferKey } from './internal/transfer-token.js';
import type { Participant } from './verifier.js';

type Deps = { storage: Storage; config: AimeatConfig };
export interface DspAnswer { status: number; body: Record<string, unknown> }

const FIRST_STEP_MS = 300;
const NEXT_STEP_MS = 1000;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const bad = (t: { providerPid?: string; consumerPid?: string }, code: string, reason: string, status = 400): DspAnswer =>
    ({ status, body: transferError(t.providerPid ?? '', t.consumerPid ?? '', code, reason) });

export function locateTransfer(pid: string, nodeId: string): { ownerGhii: string; hex: string } | null {
    const at = locatePid(pid, 'tp');
    return at ? { ownerGhii: `${at.owner}@${nodeId}`, hex: at.hex } : null;
}

const hexOf = (t: TransferRecord): string => locatePid(t.providerPid, 'tp')!.hex;
const to = (t: TransferRecord) => ({ participantId: t.participantId, authMethod: t.authMethod });

/** The agreement a request names, for this participant: the negotiation that made it, or a TCK seed. */
async function agreementFor(deps: Deps, participant: Participant, agreementId: string): Promise<{ ownerGhii: string; n: NegotiationRecord | null } | null> {
    if (tckModeOn(deps.config) && isTckAgreement(agreementId)) return { ownerGhii: tckOwnerGhii(deps.config.nodeId), n: null };
    const at = locateAgreement(agreementId);
    if (!at) return null;
    const ownerGhii = `${at.owner}@${deps.config.nodeId}`;
    const n = await readNegotiation(deps.storage, ownerGhii, at.hex);
    if (!n || n.participantId !== participant.id || n.agreementId !== agreementId) return null;
    return agreementStands(n) ? { ownerGhii, n } : null;
}

/** Move a transfer from one of `from` to `next`; the record after, or null when it was elsewhere. The write alone. */
async function moveRecord(deps: Deps, t: TransferRecord, from: readonly TransferState[], next: TransferState, event: string, extra: Partial<TransferRecord> = {}): Promise<TransferRecord | null> {
    let moved = false;
    const after = await changeTransfer(deps.storage, t.ownerGhii, hexOf(t), cur => {
        if (!from.includes(cur.state)) { moved = false; return UNCHANGED; }
        moved = true;
        return withHistory({ ...cur, ...extra, state: next }, { event, from: cur.state, to: next, by: 'provider' });
    });
    return moved ? after : null;
}

/** moveRecord, and the event that tells the owner's open pages. */
async function move(...of: Parameters<typeof moveRecord>): Promise<TransferRecord | null> {
    const moved = await moveRecord(...of);
    emitChange('dataspace', of[1].ownerGhii);
    return moved;
}

/** The data address of a started transfer. */
function dataAddress(deps: Deps, t: TransferRecord, n: NegotiationRecord | null, token: string): Record<string, unknown> {
    const base = deps.config.baseUrl.replace(/\/+$/, '');
    const endpoint = n?.packageName
        ? `${base}/v1/odata/${encodeURIComponent(localAccountName(n.ownerGhii))}/${encodeURIComponent(n.packageName)}`
        : `${base}${DSP_PATH}/tck/data/${encodeURIComponent(t.agreementId)}`;
    return {
        '@type': 'DataAddress', endpointType: HTTP_ENDPOINT_TYPE, endpoint,
        endpointProperties: [
            { '@type': 'EndpointProperty', name: 'authorization', value: token },
            { '@type': 'EndpointProperty', name: 'authType', value: 'bearer' },
        ],
    };
}

/** Start (or start again) a transfer as the provider: a key, STARTED, the TransferStartMessage. */
async function providerStart(deps: Deps, t: TransferRecord): Promise<TransferRecord | null> {
    const n = t.negotiationPid ? await readNegotiation(deps.storage, t.ownerGhii, locatePid(t.negotiationPid, 'cn')!.hex) : null;
    // The agreement ended after the transfer was asked for: no key, and the consumer is told.
    if (n && !agreementStands(n)) { await providerEnd(deps, t, 'terminate', 'The agreement has ended.'); return null; }
    let token = 'tck-placeholder-token';
    let keyId: string | undefined, expiresAt: string | undefined, partyName: string | undefined;
    if (n?.materialised) {
        const share = await deps.storage.getConsent(n.materialised.shareId);
        const minted = await mintTransferKey(deps.storage, t.ownerGhii, n.materialised.partyName, { shareId: n.materialised.shareId, transfer: t.providerPid, shareExpires: share?.expires ?? null });
        if (!minted) { await providerEnd(deps, t, 'terminate', 'This provider cannot hand out a key for the transfer now.'); return null; }
        ({ token, keyId, expiresAt } = minted);
        partyName = n.materialised.partyName;
    } else if (!t.tck) {
        await providerEnd(deps, t, 'terminate', 'The agreement made nothing to read.');
        return null;
    }
    const was = t.state;
    const moved = await move(deps, t, ['REQUESTED', 'SUSPENDED'], 'STARTED', 'start', { ...(keyId ? { keyId, tokenExpiresAt: expiresAt, partyName } : {}) });
    if (!moved) { if (keyId && partyName) await dropTransferKey(deps.storage, t.ownerGhii, partyName, keyId); return null; }
    const out = await sendCallback(deps.config, to(t), callbackUrl(t.callbackAddress, 'transfers', t.consumerPid, 'start'), dspBody('TransferStartMessage', {
        providerPid: t.providerPid, consumerPid: t.consumerPid, dataAddress: dataAddress(deps, t, n, token),
    }));
    if (!out.ok) {
        if (keyId && partyName) await dropTransferKey(deps.storage, t.ownerGhii, partyName, keyId);
        await changeTransfer(deps.storage, t.ownerGhii, hexOf(t), cur => (cur.state === 'STARTED'
            ? withHistory({ ...cur, state: was, callbackError: out.error }, { event: 'callback-failed', from: 'STARTED', to: was, by: 'provider' })
            : { ...cur, callbackError: out.error }));
        return null;
    }
    return moved;
}

/**
 * How the provider ends an agreement: `keepKey` leaves the keys of its transfers to expire (its share has ended,
 * so it opens nothing), `sendLater` sends the message after the current answer (./callbacks.ts later).
 */
export interface EndOptions { keepKey?: boolean; sendLater?: boolean }

/** From which states the provider ends, completes or suspends a transfer, and the message that says so. */
const PROVIDER_ENDS: Record<Exclude<TransferStep, 'start'>, { from: TransferState[]; to: TransferState; type: string; path: string }> = {
    terminate: { from: ['REQUESTED', 'STARTED', 'SUSPENDED'], to: 'TERMINATED', type: 'TransferTerminationMessage', path: 'termination' },
    complete: { from: ['STARTED'], to: 'COMPLETED', type: 'TransferCompletionMessage', path: 'completion' },
    suspend: { from: ['STARTED'], to: 'SUSPENDED', type: 'TransferSuspensionMessage', path: 'suspension' },
};

/** The message of a provider's end. One that does not arrive is on the record. */
async function sendEnd(deps: Deps, t: TransferRecord, step: Exclude<TransferStep, 'start'>, reason: string, opts: EndOptions = {}): Promise<void> {
    const plan = PROVIDER_ENDS[step];
    const send = async (): Promise<void> => {
        const out = await sendCallback(deps.config, to(t), callbackUrl(t.callbackAddress, 'transfers', t.consumerPid, plan.path), dspBody(plan.type, {
            providerPid: t.providerPid, consumerPid: t.consumerPid, ...(step !== 'complete' ? { code: 'PROVIDER', reason: [reason] } : {}),
        }));
        if (!out.ok) await changeTransfer(deps.storage, t.ownerGhii, hexOf(t), cur => ({ ...cur, callbackError: out.error }));
    };
    if (opts.sendLater) later(send);
    else await send();
}

/** End, complete or suspend as the provider: the key goes, the record moves, the message goes out. */
async function providerEnd(deps: Deps, t: TransferRecord, step: Exclude<TransferStep, 'start'>, reason: string): Promise<void> {
    const moved = await move(deps, t, PROVIDER_ENDS[step].from, PROVIDER_ENDS[step].to, step);
    if (!moved) return;
    if (moved.keyId && moved.partyName) await dropTransferKey(deps.storage, t.ownerGhii, moved.partyName, moved.keyId);
    await sendEnd(deps, t, step, reason);
}

/** Act out a TCK script's steps, a second apart. */
async function runScript(deps: Deps, t: TransferRecord, steps: TransferStep[]): Promise<void> {
    for (let i = 0; i < steps.length; i++) {
        if (i) await new Promise(r => setTimeout(r, NEXT_STEP_MS));
        const cur = await readTransfer(deps.storage, t.ownerGhii, hexOf(t));
        if (!cur || TRANSFER_TERMINAL.includes(cur.state)) return;
        const step = steps[i]!;
        if (step === 'start') { if (!(await providerStart(deps, cur))) return; }
        else await providerEnd(deps, cur, step, `Scripted ${step}.`);
    }
}

/** POST /transfers/request */
export async function requestTransfer(deps: Deps, participant: Participant, msg: Record<string, unknown>): Promise<DspAnswer> {
    const consumerPid = str(msg.consumerPid);
    const agreementId = str(msg.agreementId);
    if (msg['@type'] !== 'TransferRequestMessage' || !consumerPid || !agreementId) return bad({ consumerPid }, 'INVALID_MESSAGE', 'A TransferRequestMessage with consumerPid and agreementId is expected.');
    if (str(msg.format) !== PULL_FORMAT) return bad({ consumerPid }, 'UNSUPPORTED_FORMAT', `This server serves the format ${PULL_FORMAT} only.`);
    if (!callbackAllowed(deps.config, msg.callbackAddress)) return bad({ consumerPid }, 'INVALID_CALLBACK', 'callbackAddress is an https URL this server can reach.');
    const ag = await agreementFor(deps, participant, agreementId);
    if (!ag) return bad({ consumerPid }, 'UNKNOWN_AGREEMENT', 'agreementId names no live agreement between this server and you.');

    // Idempotent on consumerPid: the open transfer of the same consumer answers again.
    const open = (await listTransfers(deps.storage, ag.ownerGhii)).find(x => x.consumerPid === consumerPid && x.participantId === participant.id && x.agreementId === agreementId && !TRANSFER_TERMINAL.includes(x.state));
    if (open) return { status: 201, body: transferAck(open) };
    // A transfer needs a FINALIZED agreement (DSP 2025-1, Contract Negotiation Protocol, States: only then
    // "Data is now available to the Consumer"). Before that the consumer may still refuse the agreement, and
    // the sale of a priced one is not booked yet (./steps.ts). A verified agreement is finalised again here:
    // a FINALIZED message that did not arrive would otherwise leave the consumer waiting for good.
    if (ag.n && ag.n.state !== 'FINALIZED') {
        const n = ag.n;
        if (n.state === 'VERIFIED') later(() => providerFinalize(deps, n), FIRST_STEP_MS);
        return bad({ consumerPid }, 'AGREEMENT_NOT_FINALIZED', n.state === 'VERIFIED'
            ? 'The agreement is verified and not final yet. This server sends the FINALIZED event now; ask for the transfer after it.'
            : 'The agreement is not final yet: send its verification first, and ask for the transfer after the FINALIZED event.');
    }
    await sweepArchive(deps.storage, ag.ownerGhii);
    const asker = { id: participant.id, chosen: isVouched(participant) };
    const hex = newProcessHex();
    const now = new Date().toISOString();
    const t: TransferRecord = {
        providerPid: transferPid(localAccountName(ag.ownerGhii), hex), consumerPid, state: 'REQUESTED', ownerGhii: ag.ownerGhii,
        participantId: participant.id, authMethod: participant.method, agreementId, ...(ag.n ? { negotiationPid: ag.n.providerPid } : {}),
        wireFormat: PULL_FORMAT, callbackAddress: msg.callbackAddress as string, ...(ag.n ? {} : { tck: agreementId }),
        history: [{ at: now, event: 'request', from: '', to: 'REQUESTED', by: 'consumer' }], createdAt: now, updatedAt: now,
    };
    const refused = await openInRoom(deps, ag.ownerGhii, asker, 'transfers', () => createTransfer(deps.storage, t, hex));
    if (refused) return bad({ consumerPid }, refused.code, refused.reason, refused.status);
    emitChange('dataspace', t.ownerGhii);
    const steps = t.tck ? transferScript(t.tck) ?? [] : ['start' as const];
    if (steps.length) later(() => runScript(deps, t, steps), FIRST_STEP_MS);
    return { status: 201, body: transferAck(t) };
}

async function own(deps: Deps, participant: Participant, pid: string, consumerPid = ''): Promise<TransferRecord | DspAnswer> {
    const at = locateTransfer(pid, deps.config.nodeId);
    const t = at ? await readTransfer(deps.storage, at.ownerGhii, at.hex) : null;
    if (!at || !t || t.participantId !== participant.id) return bad({ providerPid: pid, consumerPid }, 'NOT_FOUND', 'No such transfer for this participant.', 404);
    return t;
}
const isAnswer = (v: unknown): v is DspAnswer => !!v && typeof (v as DspAnswer).status === 'number' && !('providerPid' in (v as object));

/** GET /transfers/:pid */
export async function readTransferFor(deps: Deps, participant: Participant, pid: string): Promise<DspAnswer> {
    const t = await own(deps, participant, pid);
    return isAnswer(t) ? t : { status: 200, body: transferAck(t) };
}

const MESSAGE_TYPES = {
    start: 'TransferStartMessage', completion: 'TransferCompletionMessage', suspension: 'TransferSuspensionMessage', termination: 'TransferTerminationMessage',
} as const;

/**
 * Put the key of a transfer back while the transfer is started, and remove it otherwise. The state and the key
 * are two records, and another message can change the state between the two writes, so the state is read again
 * after each write until the key matches it. False when a started transfer cannot have this key back: its token
 * is past its life, or the party has no room.
 */
async function keyFollowsState(deps: Deps, rec: TransferRecord, keyId: string, partyName: string, shareId: string | undefined): Promise<boolean> {
    let held: boolean | null = null;
    for (;;) {
        const cur = await readTransfer(deps.storage, rec.ownerGhii, hexOf(rec));
        const wanted = cur?.state === 'STARTED' && cur.keyId === keyId;
        if (wanted === held) return true;
        if (!wanted) await dropTransferKey(deps.storage, rec.ownerGhii, partyName, keyId);
        else if (!shareId || !rec.tokenExpiresAt
            || !(await restoreTransferKey(deps.storage, rec.ownerGhii, partyName, { keyId, shareId, transfer: rec.providerPid, expiresAt: rec.tokenExpiresAt }))) return false;
        held = wanted;
    }
}

/** POST /transfers/:pid/{start,completion,suspension,termination} from the consumer. */
export async function transferMessage(
    deps: Deps, participant: Participant, pid: string, kind: keyof typeof MESSAGE_TYPES, msg: Record<string, unknown>,
): Promise<DspAnswer> {
    const t = await own(deps, participant, pid, str(msg.consumerPid));
    if (isAnswer(t)) return t;
    if (msg['@type'] !== MESSAGE_TYPES[kind] || (msg.providerPid !== undefined && msg.providerPid !== t.providerPid) || (msg.consumerPid !== undefined && msg.consumerPid !== t.consumerPid)) {
        return bad(t, 'INVALID_MESSAGE', `A ${MESSAGE_TYPES[kind]} with this transfer's pids is expected.`);
    }
    let refusedIn: TransferState | null = null;
    const after = await changeTransfer(deps.storage, t.ownerGhii, hexOf(t), cur => {
        const next = transferNext(cur.state, kind);
        if (!next) { refusedIn = cur.state; return UNCHANGED; }
        refusedIn = null;
        return withHistory({ ...cur, state: next }, { event: kind, from: cur.state, to: next, by: 'consumer' });
    });
    if (refusedIn) return bad(t, 'INVALID_STATE', `A ${kind} is not allowed in state ${refusedIn}.`);
    emitChange('dataspace', t.ownerGhii);
    const rec = after!;
    if (rec.keyId && rec.partyName) {
        const n = rec.negotiationPid ? await readNegotiation(deps.storage, rec.ownerGhii, locatePid(rec.negotiationPid, 'cn')!.hex) : null;
        const settled = await keyFollowsState(deps, rec, rec.keyId, rec.partyName, n?.materialised?.shareId);
        // A token past its life gets a new key, and the consumer a new TransferStartMessage with it. Only a
        // transfer this write takes back from STARTED starts again: one suspended or ended meanwhile stays so.
        if (kind === 'start' && !settled && n?.materialised) {
            let again = false;
            await changeTransfer(deps.storage, rec.ownerGhii, hexOf(rec), cur => {
                again = cur.state === 'STARTED' && cur.keyId === rec.keyId;
                return again ? { ...cur, state: 'SUSPENDED' } : UNCHANGED;
            });
            if (again) later(async () => { const cur = await readTransfer(deps.storage, rec.ownerGhii, hexOf(rec)); if (cur) await providerStart(deps, cur); }, FIRST_STEP_MS);
        }
    }
    return { status: 200, body: transferAck(rec) };
}

/**
 * Terminate the record of every live transfer of an agreement, as the provider. Storage writes only, in the
 * transaction that ends the agreement (./end-final.ts), which ends the keys with the agreement's share
 * (./agreement.ts endGrants). Answers the transfers this call terminated, for sendTransferEnds.
 */
export async function endTransferRecords(deps: Deps, n: NegotiationRecord): Promise<TransferRecord[]> {
    const ended: TransferRecord[] = [];
    for (const t of await listTransfers(deps.storage, n.ownerGhii)) {
        if (t.negotiationPid !== n.providerPid || TRANSFER_TERMINAL.includes(t.state)) continue;
        const moved = await moveRecord(deps, t, PROVIDER_ENDS.terminate.from, 'TERMINATED', 'terminate');
        if (moved) ended.push(moved);
    }
    return ended;
}

/** Tell the consumer of the transfers endTransferRecords terminated, after the commit. */
export async function sendTransferEnds(deps: Deps, ended: readonly TransferRecord[], reason: string, opts: EndOptions = {}): Promise<void> {
    for (const t of ended) await sendEnd(deps, t, 'terminate', reason, opts);
}
