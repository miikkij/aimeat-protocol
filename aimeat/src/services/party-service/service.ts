/**
 * @file src/services/party-service/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's side of outside parties and named shares (plan doc-mvwxcas3dom3, D2, D3.4):
 *   make, list, read, change, stop, resume and delete a party, make and delete its keys, read its read
 *   log, and share a data package with it in one call. REST (/v1/parties) and the MCP tool aimeat_party
 *   call these functions, so the permission word, the checks and the writes are the same on every
 *   surface.
 *
 *   WHO. The owner in person, or a principal of the owner (agent, app grant, ecosystem app) holding
 *   party:manage, which no wildcard carries. A visitor from another node and the anonymous identity
 *   are refused. Every refusal comes before any write.
 *
 *   DELETING A PARTY ENDS EVERYTHING IT HELD (invariant 19): the record goes first, so a token or a key
 *   of it answers 401 on the next request, then each of its shares ends (status revoked, endedReason
 *   party-deleted). A party made again under the name has a new uid and none of it.
 * @structure PartyAnswer · PartyServiceCtx · createParty · listParties · getParty · updateParty ·
 *   stopParty · resumeParty · deleteParty · createKey · deleteKey · readsOfParty · shareWithParty
 * @usage const out = await createParty({ deps, caller }, body); if (!out.ok) render(out);
 * @version-history
 *   2026-12-30 — A share's `days` that is not above 0 or is over ten years is refused before the party is
 *     made (daysRefusal, utils/expiry.ts; security review portion 98).
 *   2026-12-22 — A deleted party with a paid part left is told, and the owner gets a record that it is owed
 *     (services/exchange/product-ended.ts; Jouni, 2026-12-22).
 *   v1.4.0 — 2026-12-22 — Security review portion 30: the owner's stop is kept beside the operator's
 *     (F-63eadc0cf5), deleting a party ends its prepaid contracts, and the reads answer counts the reads
 *     of the party asked for (F-89684cf7e8).
 *   v1.3.1 — 2026-11-28 — managerRefusal refuses caller.anonymous, which covers the minted anonymous token (secaudit2026nov26).
 *   v1.3.0 — 2026-11-01 — shareWithParty takes `recipient` (name@their-node): a share to a person on
 *     another AIMEAT node, who reads signed in as a visitor (shareWithVisitor, `sign_in`, `read`). A
 *     share's answer carries `key_shown` and `package_title`, the facts its sentences are made of (WP9c).
 *   v1.2.0 — 2026-11-01 — The list answers `share_max_days`, the longest share this node grants, so a
 *     share form caps its end date before it asks, and `dataspace`, whether the Dataspace Protocol is on (WP9a).
 *   v1.1.0 — 2026-11-01 — Each share in a party's view carries `package_freshness` (plan D6.1).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D2, D3.4).
 */
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { LIFETIME_MAX_DAYS, lifetimeProblem } from '../../utils/expiry.js';
import { grantConsent } from '../consent/write.js';
import { consentCollectionMethod } from '../consent-audit/mydata-receipt.js';
import {
    PARTY_KINDS, PARTY_MANAGE_SCOPE, MAX_KEYS_PER_PARTY, partyRefOf, partyView, validatePartyName,
    type PartyKind, type PartyRecord,
} from '../parties/contract.js';
import { newPartyKey, newPartyKeyId, newPartyUid } from '../parties/keys.js';
import { readParties, findParty, insertParty, changeParty, removeParty } from '../parties/store.js';
import { flushOwner } from '../parties/activity.js';
import { connectionFileOf, descriptorFor, endShares, isVisitorRecipient, packageOfPattern, partySharesOf, shareMetaOf, shareView, sharePatternOf } from '../parties/shares.js';
import { homeNodeSignIn } from '../../auth/visitor-peer.js';
import { packageFreshness } from '../datapackage/freshness-read.js';
import { partyReads, shareReadStats } from '../parties/read-stats.js';
import { readContractForCall, revokeEntitlement } from '../metered/entitlements.js';
import { datapackageCoordinate } from '../exchange/datapackage.js';
import { tellPaidProductEnded } from '../exchange/product-ended.js';

export type PartyAnswer<T> =
    | { ok: true; data: T }
    | { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> };

export interface PartyServiceCtx {
    deps: { storage: Storage; config: AimeatConfig };
    caller: CallerContext;
    /** 'rest' or 'mcp', for the consent receipt's collection method. */
    door?: 'rest' | 'mcp';
}

type Refusal = Extract<PartyAnswer<never>, { ok: false }>;
const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): Refusal =>
    ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** The owner in person, or a principal of the owner holding party:manage. */
function managerRefusal(caller: CallerContext): Refusal | null {
    if (caller.visitor || caller.anonymous) {
        return refuse(403, 'FORBIDDEN', 'Outside parties belong to an account of this node. Sign in to your own account.');
    }
    if (!caller.has(PARTY_MANAGE_SCOPE)) {
        return refuse(403, 'SCOPE_DENIED', `Managing outside parties needs the "${PARTY_MANAGE_SCOPE}" permission, which only the owner gives, on the agent's page.`);
    }
    return null;
}

const nowIso = () => new Date().toISOString();
const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/** The view of one party with its shares and their read counts (`stats`: the owner's read log, read once by the caller). */
async function partyWithShares(ctx: PartyServiceCtx, p: PartyRecord, stats: Awaited<ReturnType<typeof shareReadStats>>): Promise<Record<string, unknown>> {
    const { storage, config } = ctx.deps;
    const ownerGhii = ctx.caller.ownerGhii;
    const shares = await partySharesOf(storage, ownerGhii, p, config.nodeId);
    // The freshness of each shared package, once per package (services/datapackage-record/freshness.ts, D6.1).
    const fresh = new Map<string, string>();
    for (const pkg of new Set(shares.map(c => packageOfPattern(c.dataPattern)).filter((x): x is string => !!x))) {
        const f = await packageFreshness(ctx.deps, ownerGhii, pkg);
        if (f) fresh.set(pkg, f.state);
    }
    return {
        ...partyView(p, partyRefOf(ctx.caller.owner, p.name, config.nodeId)),
        shares: shares.map(c => {
            const pkg = packageOfPattern(c.dataPattern);
            return shareView(c, { ...(stats.get(c.id) ?? { last_read_at: null, reads_7d: 0 }), ...(pkg && fresh.get(pkg) ? { package_freshness: fresh.get(pkg) } : {}) });
        }),
    };
}

/** Make a party, with its first key unless `with_key` is false. The key is in this answer only. */
export async function createParty(ctx: PartyServiceCtx, body: Record<string, unknown>): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const nameError = validatePartyName(name);
    if (nameError) return refuse(400, 'INVALID_INPUT', nameError);
    const kind = (body.kind ?? 'program') as PartyKind;
    if (!(PARTY_KINDS as readonly string[]).includes(kind)) return refuse(400, 'INVALID_INPUT', `kind is one of ${PARTY_KINDS.join(', ')}.`);
    const contact = str(body.contact, 320);
    const withKey = body.with_key !== false;
    const fresh = withKey ? newPartyKey() : null;
    const keyId = newPartyKeyId();
    const at = nowIso();
    const party: PartyRecord = {
        uid: newPartyUid(), name, displayName: str(body.display_name, 120) ?? name, kind,
        ...(contact ? { contact } : {}),
        status: 'active', createdAt: at, createdBy: ctx.caller.principal,
        keys: fresh ? [{ id: keyId, hash: fresh.hash, createdAt: at, lastUsedAt: null }] : [],
        failedAttempts: 0, lastSeenAt: null,
    };
    const outcome = await insertParty(ctx.deps.storage, ctx.caller.ownerGhii, party);
    if (outcome === 'exists') return refuse(409, 'PARTY_EXISTS', `You already have a party called "${name}".`);
    if (outcome === 'full') return refuse(413, 'QUOTA_EXCEEDED', 'You have the most parties one account may hold. Delete one you no longer share with first.');
    emitChange('consent', ctx.caller.ownerGhii);
    return {
        ok: true, data: {
            party: partyView(party, partyRefOf(ctx.caller.owner, name, ctx.deps.config.nodeId)),
            ...(fresh ? { key: fresh.key, key_id: keyId, key_note: 'This key is shown once. Give it to the party now; this server keeps only its hash.' } : {}),
            ...(kind === 'person' && contact ? { personal_data: 'The contact of a person is personal data you hold about them. Delete the party when you no longer share with them.' } : {}),
        },
    };
}

export async function listParties(ctx: PartyServiceCtx): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    await flushOwner(ctx.caller.ownerGhii);
    const { parties } = await readParties(ctx.deps.storage, ctx.caller.ownerGhii);
    const stats = await shareReadStats(ctx.deps.storage, ctx.caller.ownerGhii);
    const out = [];
    for (const p of parties) out.push(await partyWithShares(ctx, p, stats));
    // dataspace: whether this node speaks the Dataspace Protocol (AIMEAT_DATASPACE_ENABLED, plan D8), so a
    // share form offers a dataspace party only where one can connect.
    const dataspace = (ctx.deps.config as unknown as { dataspaceEnabled?: unknown }).dataspaceEnabled === true;
    return { ok: true, data: { parties: out, total: out.length, share_max_days: Math.max(1, ctx.deps.config.shareMaxDays ?? 365), dataspace } };
}

export async function getParty(ctx: PartyServiceCtx, name: string): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    await flushOwner(ctx.caller.ownerGhii);
    const p = await findParty(ctx.deps.storage, ctx.caller.ownerGhii, name);
    if (!p) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    return { ok: true, data: { party: await partyWithShares(ctx, p, await shareReadStats(ctx.deps.storage, ctx.caller.ownerGhii)) } };
}

/** Change a party's display name, contact or kind. */
export async function updateParty(ctx: PartyServiceCtx, name: string, body: Record<string, unknown>): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    if (body.kind !== undefined && !(PARTY_KINDS as readonly string[]).includes(String(body.kind))) return refuse(400, 'INVALID_INPUT', `kind is one of ${PARTY_KINDS.join(', ')}.`);
    const after = await changeParty(ctx.deps.storage, ctx.caller.ownerGhii, name, p => ({
        ...p,
        ...(str(body.display_name, 120) ? { displayName: str(body.display_name, 120)! } : {}),
        ...(body.contact === null || body.contact === '' ? { contact: undefined } : str(body.contact, 320) ? { contact: str(body.contact, 320)! } : {}),
        ...(body.kind !== undefined ? { kind: body.kind as PartyKind } : {}),
    }));
    if (!after) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    emitChange('consent', ctx.caller.ownerGhii);
    return { ok: true, data: { party: partyView(after, partyRefOf(ctx.caller.owner, name, ctx.deps.config.nodeId)) } };
}

/** Stop or resume a party as its owner. A party the operator stopped stays stopped until the operator resumes it. */
async function setOwnerStop(ctx: PartyServiceCtx, name: string, stop: boolean): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    let operatorHeld = false;
    const after = await changeParty(ctx.deps.storage, ctx.caller.ownerGhii, name, p => {
        if (!stop && p.stoppedBy === 'operator') { operatorHeld = true; return UNCHANGED; }
        // The owner's stop is kept beside the operator's, so the party stays stopped when the operator resumes it.
        if (stop && p.stoppedBy === 'operator') return p.ownerStoppedAt ? UNCHANGED : { ...p, ownerStoppedAt: nowIso() };
        if (stop && p.status === 'stopped') return UNCHANGED;
        if (!stop && p.status === 'active') return UNCHANGED;
        return stop
            ? { ...p, status: 'stopped', stoppedBy: 'owner', stoppedAt: nowIso() }
            : { ...p, status: 'active', stoppedBy: undefined, stoppedAt: undefined, stopReason: undefined };
    });
    if (!after) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    if (operatorHeld) return refuse(409, 'STOPPED_BY_OPERATOR', 'The operator of this server stopped this party. Ask the operator to resume it.');
    emitChange('consent', ctx.caller.ownerGhii);
    return { ok: true, data: { party: partyView(after, partyRefOf(ctx.caller.owner, name, ctx.deps.config.nodeId)) } };
}

export const stopParty = (ctx: PartyServiceCtx, name: string) => setOwnerStop(ctx, name, true);
export const resumeParty = (ctx: PartyServiceCtx, name: string) => setOwnerStop(ctx, name, false);

/**
 * End the prepaid contracts a deleted party bought (services/exchange/party-buy.ts). A contract is keyed
 * on the party's name, so one left active would be there for the next party of the name.
 */
async function endContractsOf(ctx: PartyServiceCtx, removed: PartyRecord): Promise<void> {
    const { storage, config } = ctx.deps;
    const ref = partyRefOf(ctx.caller.owner, removed.name, config.nodeId);
    for (const c of await partySharesOf(storage, ctx.caller.ownerGhii, removed, config.nodeId)) {
        const bought = shareMetaOf(c).contract;
        const pkg = packageOfPattern(c.dataPattern);
        if (!bought || !pkg) continue;
        const { ext, action } = datapackageCoordinate(ctx.caller.owner, pkg);
        const ent = await readContractForCall(storage, ref, ext, action);
        if (!ent || ent.entitlementId !== bought.entitlementId || ent.state === 'revoked') continue;
        await revokeEntitlement(storage, ref, ext, action);
        await tellPaidProductEnded(storage, { sellerGhii: ctx.caller.ownerGhii, why: 'party_deleted', at: new Date().toISOString(), contracts: [ent], party: removed });
    }
}

/** Delete a party: its keys and tokens end at once, then its contracts and every share it held. */
export async function deleteParty(ctx: PartyServiceCtx, name: string): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const removed = await removeParty(ctx.deps.storage, ctx.caller.ownerGhii, name);
    if (!removed) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    await endContractsOf(ctx, removed);
    const ended = await endShares(ctx.deps.storage, ctx.caller.ownerGhii, c => shareMetaOf(c).partyUid === removed.uid, 'party-deleted');
    emitChange('consent', ctx.caller.ownerGhii);
    return { ok: true, data: { deleted: true, name, uid: removed.uid, shares_ended: ended } };
}

/** A new key for the party, shown once. At most MAX_KEYS_PER_PARTY at a time. */
export async function createKey(ctx: PartyServiceCtx, name: string): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const fresh = newPartyKey();
    const id = newPartyKeyId();
    let full = false;
    const after = await changeParty(ctx.deps.storage, ctx.caller.ownerGhii, name, p => {
        if (p.keys.length >= MAX_KEYS_PER_PARTY) { full = true; return UNCHANGED; }
        full = false;
        return { ...p, keys: [...p.keys, { id, hash: fresh.hash, createdAt: nowIso(), lastUsedAt: null }] };
    });
    if (!after) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    if (full) return refuse(409, 'TOO_MANY_KEYS', `A party holds at most ${MAX_KEYS_PER_PARTY} keys. Delete one first.`);
    return { ok: true, data: { name, key: fresh.key, key_id: id, key_note: 'This key is shown once. Give it to the party now; this server keeps only its hash.' } };
}

/** Delete one key. Every token made with it ends on its next request. */
export async function deleteKey(ctx: PartyServiceCtx, name: string, keyId: string): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    let found = false;
    const after = await changeParty(ctx.deps.storage, ctx.caller.ownerGhii, name, p => {
        found = p.keys.some(k => k.id === keyId);
        return found ? { ...p, keys: p.keys.filter(k => k.id !== keyId) } : UNCHANGED;
    });
    if (!after) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    if (!found) return refuse(404, 'NOT_FOUND', `The party "${name}" has no key ${keyId}.`);
    return { ok: true, data: { name, key_id: keyId, deleted: true } };
}

/** The party's reads, served and refused, newest first. */
export async function readsOfParty(ctx: PartyServiceCtx, name: string, limit?: number): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    const p = await findParty(ctx.deps.storage, ctx.caller.ownerGhii, name);
    if (!p) return refuse(404, 'NOT_FOUND', `You have no party called "${name}".`);
    const { entries, dropped, lastDropped } = await partyReads(ctx.deps.storage, ctx.caller.ownerGhii, p.uid, limit);
    return {
        ok: true, data: {
            name, uid: p.uid, reads: entries, total: entries.length, not_kept_this_period: dropped,
            ...(lastDropped ? { last_not_kept_at: lastDropped } : {}),
        },
    };
}

/** The refusal of a share's `days`, or null. A share that names its end in `expires` does not use it. */
function daysRefusal(body: Record<string, unknown>): Refusal | null {
    if (body.days === undefined || body.days === null || str(body.expires, 64)) return null;
    const problem = lifetimeProblem('days', body.days, LIFETIME_MAX_DAYS);
    return problem ? refuse(400, 'INVALID_INPUT', problem) : null;
}

/** When a share ends: `expires`, or `days` from now (daysRefusal passed them), or undefined for the node's own default. */
const shareEnd = (body: Record<string, unknown>): string | undefined =>
    str(body.expires, 64) ?? (typeof body.days === 'number' ? new Date(Date.now() + Math.round(body.days * 86_400_000)).toISOString() : undefined);

/** The one sentence the AI tells the owner after a share (D3.6). */
function shareSentence(party: PartyRecord, title: string, expires: string | null): string {
    const until = expires ? expires.slice(0, 10) : 'you end it';
    return `${party.displayName} can now read "${title}" until ${until}. You can end the share at any time and the next read is refused, but copies already taken cannot be called back.`;
}

/**
 * Share one data package with a party in one call (D3.4): the party is made when it does not exist
 * (with a key), a key is made when it has none or `new_key` is true, the share is granted through
 * grantConsent (the gates, the audit entry and the account event of every consent), and the answer
 * carries the connection file and the sentence to tell the owner.
 */
export async function shareWithParty(ctx: PartyServiceCtx, body: Record<string, unknown>): Promise<PartyAnswer<Record<string, unknown>>> {
    const denied = managerRefusal(ctx.caller);
    if (denied) return denied;
    if (typeof body.recipient === 'string') return shareWithVisitor(ctx, body);
    const { storage, config } = ctx.deps;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const pkg = typeof body.package === 'string' ? body.package.trim() : '';
    const purpose = str(body.purpose, 512);
    if (validatePartyName(name)) return refuse(400, 'INVALID_INPUT', validatePartyName(name)!);
    if (!pkg) return refuse(400, 'INVALID_INPUT', 'package is the name of the data package to share.');
    if (!purpose) return refuse(400, 'INVALID_INPUT', 'purpose says what the party uses the data for, in a sentence.');
    const wrongDays = daysRefusal(body);
    if (wrongDays) return wrongDays;
    const expires = shareEnd(body);
    // Every input is checked before the party is made: a share the consent layer would refuse must
    // not leave a party with a key behind. The package must exist and not be withdrawn.
    if (!(await descriptorFor(storage, ctx.caller.ownerGhii, pkg))) return refuse(404, 'NOT_FOUND', `You have no data package called "${pkg}".`);

    let party = await findParty(storage, ctx.caller.ownerGhii, name);
    let key: string | undefined;
    let created = false;
    if (!party) {
        const made = await createParty(ctx, { name, display_name: body.display_name, kind: body.kind, contact: body.contact });
        if (!made.ok) return made;
        key = made.data.key as string;
        created = true;
        party = (await findParty(storage, ctx.caller.ownerGhii, name))!;
    } else if (!party.keys.length || body.new_key === true) {
        const k = await createKey(ctx, name);
        if (!k.ok) return k;
        key = k.data.key as string;
    }
    const granted = await grantConsent({ storage, config }, {
        ownerGaii: ctx.caller.principal, scopes: [...ctx.caller.scopes], roles: [...ctx.caller.roles],
        collectionMethod: consentCollectionMethod(ctx.door ?? 'rest', ctx.caller),
    }, {
        recipient: partyRefOf(ctx.caller.owner, name, config.nodeId), dataPattern: sharePatternOf(pkg), purpose,
        ...(expires ? { expires } : {}),
        metadata: {
            ...(body.pinned_version !== undefined ? { pinned_version: body.pinned_version } : {}),
            ...(typeof body.allow_url_key === 'boolean' ? { allow_url_key: body.allow_url_key } : {}),
            ...(typeof body.terms_required === 'boolean' ? { terms_required: body.terms_required } : {}),
        },
    });
    if (!granted.ok) {
        // A party made for this share and refused its share is not left behind.
        if (created) await removeParty(storage, ctx.caller.ownerGhii, name);
        return refuse(granted.status, granted.code, granted.message);
    }
    const share: ConsentRecord = granted.value;
    const descriptor = await descriptorFor(storage, ctx.caller.ownerGhii, pkg, shareMetaOf(share).pinnedVersion);
    return {
        ok: true, data: {
            party: partyView(party, partyRefOf(ctx.caller.owner, name, config.nodeId)),
            party_created: created,
            share: shareView(share),
            connection: await connectionFileOf(ctx.deps, ctx.caller.ownerGhii, party, share, key),
            ...(key ? { key_note: 'The key is in the connection file and is shown once. Give the file to the party now.' } : { key_note: 'The party already has a key; the connection file names how to use it. Pass new_key true to make a new one.' }),
            // The facts the sentences are made of, so a page says them in its own language (WP9c).
            key_shown: !!key, package_title: descriptor?.title || pkg,
            say: shareSentence(party, descriptor?.title || pkg, share.expires),
        },
    };
}

/**
 * Share one data package with a person on another AIMEAT node, by their home account `recipient`
 * (name@their-node; canvas board Jako, "Toiselta AIMEATilta"). No party and no key: they sign in on
 * this node as a visitor from their home node, and the package reads admit exactly that account
 * (./visitor-read.ts). The answer says whether this node accepts sign-ins from their node now
 * (`sign_in`: ready, or why not), so the owner can tell them before they try.
 */
async function shareWithVisitor(ctx: PartyServiceCtx, body: Record<string, unknown>): Promise<PartyAnswer<Record<string, unknown>>> {
    const { storage, config } = ctx.deps;
    const recipient = String(body.recipient).trim();
    const pkg = typeof body.package === 'string' ? body.package.trim() : '';
    const purpose = str(body.purpose, 512);
    if (!isVisitorRecipient(recipient, config.nodeId)) {
        return refuse(400, 'INVALID_RECIPIENT', `recipient is the person's account on their own AIMEAT node: name@their-node. An account on this node (${config.nodeId}) reads through the package's audience; someone with no account gets a party (name instead of recipient).`);
    }
    if (!pkg) return refuse(400, 'INVALID_INPUT', 'package is the name of the data package to share.');
    if (!purpose) return refuse(400, 'INVALID_INPUT', 'purpose says what the person uses the data for, in a sentence.');
    const wrongDays = daysRefusal(body);
    if (wrongDays) return wrongDays;
    const expires = shareEnd(body);
    const displayName = str(body.display_name, 120);
    const granted = await grantConsent({ storage, config }, {
        ownerGaii: ctx.caller.principal, scopes: [...ctx.caller.scopes], roles: [...ctx.caller.roles],
        collectionMethod: consentCollectionMethod(ctx.door ?? 'rest', ctx.caller),
    }, {
        recipient, dataPattern: sharePatternOf(pkg), purpose, ...(expires ? { expires } : {}),
        metadata: {
            ...(body.pinned_version !== undefined ? { pinned_version: body.pinned_version } : {}),
            ...(displayName ? { displayName } : {}),
        },
    });
    if (!granted.ok) return refuse(granted.status, granted.code, granted.message);
    const share: ConsentRecord = granted.value;
    const descriptor = await descriptorFor(storage, ctx.caller.ownerGhii, pkg, shareMetaOf(share).pinnedVersion);
    const title = descriptor?.title || pkg;
    const base = config.baseUrl.replace(/\/+$/, '');
    const enc = encodeURIComponent;
    const owner = ctx.caller.owner;
    const pin = shareMetaOf(share).pinnedVersion;
    const q = pin ? `?version=${enc(pin)}` : '';
    const homeNode = recipient.slice(recipient.lastIndexOf('@') + 1);
    const until = share.expires ? share.expires.slice(0, 10) : 'you end it';
    return {
        ok: true, data: {
            recipient, recipient_kind: 'visitor', display_name: displayName ?? recipient,
            share: shareView(share), package_title: title, key_shown: false,
            sign_in: homeNodeSignIn(homeNode),
            read: {
                // The front page: its sign-in dialog takes name@their-server and asks their home node.
                sign_in_url: `${base}/`, account: recipient,
                descriptor_url: `${base}/v1/datapackages/${enc(owner)}/${enc(pkg)}${q}`,
                odata_url: `${base}/v1/odata/${enc(owner)}/${enc(pkg)}${q}`,
                resources: (descriptor?.resources ?? []).map(r => ({ name: r.name, rows_url: `${base}/v1/datapackages/${enc(owner)}/${enc(pkg)}/rows/${enc(r.name)}${q}`, csv_url: `${base}/v1/datapackages/${enc(owner)}/${enc(pkg)}/rows/${enc(r.name)}?format=csv${pin ? `&version=${enc(pin)}` : ''}` })),
            },
            say: `${displayName ?? recipient} can now read "${title}" until ${until}, signed in on this node with their own account ${recipient}. You can end the share at any time and the next read is refused, but copies already taken cannot be called back.`,
        },
    };
}

