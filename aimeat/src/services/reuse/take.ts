/**
 * @file src/services/reuse/take.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Take one piece of material into use: check that its terms give the uses that are asked,
 *   buy it when it is on sale (./buy.ts), write the receipt for the user and count the use for the maker,
 *   and answer how the material is read and the line that credits its maker.
 *
 *   THE TERMS ARE READ FROM THE SOURCE HERE, at the moment of taking: the package's descriptor, the
 *   offering, the catalogue or the node that holds it. What a caller says a search answered is not used.
 *
 *   A USE THE TERMS DO NOT GIVE IS REFUSED before anything is written: LICENCE_FORBIDS when they say no,
 *   TERMS_UNSTATED when nobody has said. No uses named is the person's own reading, which any material
 *   they can open allows.
 *
 *   THE MAKER SEES the purpose, the work and the uses. The name of the user goes with them only when the
 *   user allows it or pays (Jouni, 2026-12-24).
 *
 *   MATERIAL ON ANOTHER NODE is taken there by the person's member account, so its maker's node counts the
 *   use, and the receipt is written here as well. Something on sale there is accepted there first
 *   (aimeat_exchange_accept with `node`): this node's permission for money covers this node.
 * @structure TakeInput · TakeOptions · Taken · termsRefusal(terms, uses) · packageTerms(d) · takeMaterial(deps, caller, input)
 * @usage const out = await takeMaterial(deps, caller, { id: 'pkg:alice/prices', purpose: 'City prices for the newsletter', work: 'City news 52', uses: ['publish'] });
 * @version-history
 *   2026-12-29 — Another server's word for how its material is read is one of READ_TOOLS, and the terms of a
 *     package here are read in one place, for ./import.ts too (security review portion 90).
 *   2026-12-28 — A call that another server sent here takes nothing from a third one (security review portion 89).
 *   2026-12-27 — A closed account's listing is no material to take (consumer accounts phase 5).
 *   2026-12-26 — A package the caller cannot open is looked for on sale among its owner's listings only
 *     (security review portion 70, F-cf4448a5aa).
 *   v1.2.0 — 2026-12-24 — A newer version for a use that has a receipt (TakeOptions, ./updates.ts).
 *   v1.1.0 — 2026-12-24 — A folder on somebody's own computer, or one file of it.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { randomUUID } from 'node:crypto';
import { isForwardedTool } from '../../tool-catalog/member-node.js';
import { localAccountName } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { allDatasetFacts, datasetLinks } from '../datapackage/catalogue-facts.js';
import type { Descriptor } from '../datapackage-record/contract.js';
import { creditLine, termsOfLicence, usesNotGiven, type ReuseTerms, type ReuseUse } from '../datapackage/reuse-terms.js';
import { openPackage } from '../datapackage/store.js';
import { licenseOf } from '../datapackage/version-audience.js';
import { getOffering, listOfferingsOf, type Offering } from '../exchange/market.js';
import { forwardCallerOf, forwardingDeps, forwardToolCall, sentHereRefusal } from '../federation-acts/forward.js';
import { contractForOffer, type StatedPrice } from './internal/buy.js';
import { openCatalogueItem } from './internal/catalogues.js';
import { countedAs, cut, itemIdOn, localItemId, parseItemId, refuse, REUSE_LIMITS, type ItemId, type Receipt, type ReuseDeps, type ReusePrice, type ReuseResult } from './contract.js';
import { cleanTerms, WORKS_RESOURCE } from './internal/find.js';
import { folderSource, openFolder } from './internal/folders.js';
import { howToRead, offerItem, READ_TOOLS } from './internal/offers.js';
import { addReceipt, recordUse, renewReceipt, renewUse } from './receipts.js';
import { worksOf, WORKS_MAX } from './share.js';
import { packageWithheld } from '../stored-files/withheld-file.js';

export interface TakeInput {
    id: string;
    /** One file of a folder, by its path. Left out, the whole folder. */
    file?: string;
    purpose: string;
    work?: string | null;
    uses?: ReuseUse[];
    name_visible?: boolean;
    stated?: StatedPrice;
}

/** Set by this node's own code, never by a request. */
export interface TakeOptions {
    /** The receipt that gets the version of now, when the licence is the same. */
    renew?: string;
    /** Refuse anything on sale, so nothing is bought. */
    freeOnly?: boolean;
}

export interface Taken {
    receipt: Receipt;
    /** False when the same use already had this receipt. */
    first: boolean;
    credit: string;
    terms: ReuseTerms;
    /** How the material is read: a tool call, or the files to download. */
    read: Record<string, unknown>;
}

/** The material as its own source states it now. */
interface Source {
    id: string; title: string; maker: string; where: string; version: string | null; address?: string;
    terms: ReuseTerms; words?: string; read: Record<string, unknown>;
    /** The maker's account on this node; null when the maker is elsewhere. */
    owner: string | null;
    offer?: Offering;
}

const notFound = (id: string) => refuse(404, 'NOT_FOUND', `There is no material "${id}" that you can open. Search again: it may be withdrawn, or no longer shared with you.`);

/** The uses that are asked and not given, as one refusal. */
export function termsRefusal(terms: ReuseTerms, uses: readonly ReuseUse[]): ReuseResult<never> | null {
    const missing = usesNotGiven(terms, uses);
    if (!missing.length) return null;
    const no = missing.filter(m => m.answer === 'no').map(m => m.use);
    const licence = terms.licence ? `The licence is ${terms.licence}` : 'It has no licence';
    return no.length
        ? refuse(403, 'LICENCE_FORBIDS', `The terms do not allow: ${no.join(', ')}. ${licence}. Nothing was taken.`, { missing, terms })
        : refuse(403, 'TERMS_UNSTATED', `Nobody has said whether you may use it for: ${missing.map(m => m.use).join(', ')}. ${licence}. Ask the maker, or search with those uses. Nothing was taken.`, { missing, terms });
}

/** The terms of a package on this node, as its own descriptor states them. */
export const packageTerms = (d: Descriptor): ReuseTerms => termsOfLicence(licenseOf(d), d.licenses?.[0]?.path);

async function localPackage(deps: ReuseDeps, caller: CallerContext, id: ItemId & { kind: 'pkg' }): Promise<Source | null> {
    const ref = `pkg:${id.owner}/${id.name}`;
    const opened = await openPackage(deps, localItemId(id), deps.config.nodeId, caller.auth);
    if (opened) {
        const d = opened.descriptor;
        const version = d.aimeat.contentHash;
        const facts = (await allDatasetFacts(deps.storage)).find(f => f.owner === id.owner && f.name === id.name);
        const pinned = `${ref}@${version}`;
        const works = d.resources[0]?.name === WORKS_RESOURCE ? await worksOf(deps, pinned, opened.descriptorUrl, caller.auth) : null;
        return {
            id: ref, title: cut(d.title ?? d.name, 300), maker: id.owner, where: deps.config.nodeId, version, owner: id.owner,
            address: (facts && datasetLinks(deps.config.baseUrl, facts).landing) ?? opened.descriptorUrl,
            terms: packageTerms(d), ...(d.aimeat.attribution ? { words: d.aimeat.attribution } : {}),
            read: works ? { works } : { tool: 'aimeat_datapackage_export', input: { ref: pinned, resource: d.resources[0]?.name, format: 'json' }, resources: d.resources.map(r => r.name), descriptor: opened.descriptorUrl },
        };
    }
    // Not theirs to read, but it may be on sale: the same material by its other address. A package's
    // listing is its owner's (offeringNamesItsSource), so only that account's listings are read; every
    // account's were read for each id sent, made-up ones too (security review portion 70, F-cf4448a5aa).
    const offer = (await listOfferingsOf(deps.storage, `${id.owner}@${deps.config.nodeId}`, o => {
        const s = o.surface as { ownerName?: string; packageName?: string } | null;
        return o.kind === 'datapackage' && s?.ownerName === id.owner && s.packageName === id.name;
    }))[0];
    return offer && !offerWithheld(offer) ? localOffer(deps, offer) : null;
}

/** Is this offer kept from the public: its seller's account is closed, or its data package was decided against. */
function offerWithheld(offer: Offering): boolean {
    return packageWithheld(offer.providerGhii, offer.surface?.kind === 'datapackage' ? offer.surface.packageName : undefined);
}

async function localOffer(deps: ReuseDeps, offer: Offering): Promise<Source> {
    const s = offer.surface as { ownerName?: string; packageName?: string } | null;
    const facts = offer.kind === 'datapackage'
        ? (await allDatasetFacts(deps.storage)).find(f => f.owner === s?.ownerName && f.name === s.packageName) : undefined;
    const item = offerItem(deps.config, offer, facts?.license);
    return {
        // A package keeps one id, bought or read for free, so its uses, a withdrawal and a changed licence meet in one record.
        id: s?.packageName && offer.kind === 'datapackage' ? `pkg:${s.ownerName}/${s.packageName}` : item.id, title: item.title, maker: item.maker, where: deps.config.nodeId, version: facts?.contentHash ?? offer.updatedAt,
        address: item.address, terms: item.terms, owner: item.maker, offer,
        read: { ...howToRead(offer, facts?.resources[0]?.name), ...(facts?.resources[0]?.name === WORKS_RESOURCE ? { files_base: facts.descriptorUrl.replace(/datapackage\.json$/, '') } : {}) },
    };
}

async function fromCatalogue(deps: ReuseDeps, id: ItemId & { kind: 'catalogue' }): Promise<ReuseResult<Source>> {
    const read = await openCatalogueItem(deps, id);
    if (!read.ok) return read;
    const { item, files } = read.data;
    return { ok: true, data: {
        id: item.id, title: item.title, maker: item.maker, where: item.where, version: item.updated, terms: item.terms, owner: null,
        ...(item.address ? { address: item.address } : {}), read: { files },
    } };
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? cut(v, max) : '');
const part = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Take it on the node that holds it, as the person's member account there. */
async function onOtherNode(
    deps: ReuseDeps, caller: CallerContext, node: string, id: Exclude<ItemId, { kind: 'catalogue' }>, input: TakeInput & { purpose: string },
): Promise<ReuseResult<{ source: Source; credit: string }>> {
    const fd = forwardingDeps(deps.config.nodeId);
    if (!fd || (caller.kind !== 'owner' && caller.kind !== 'agent')) return refuse(403, 'NOT_FORWARDED', 'Only the person and their own agents take material from another server.');
    // Asked here too: the same code from a server means that it is from before this tool (below).
    const sentHere = sentHereRefusal(caller);
    if (sentHere) return refuse(sentHere.status, sentHere.code, sentHere.message);
    const out = await forwardToolCall(fd, forwardCallerOf(caller), {
        node, tool: 'aimeat_reuse',
        input: {
            action: 'take', id: localItemId(id), purpose: input.purpose, ...(input.file ? { file: input.file } : {}), ...(input.work ? { work: input.work } : {}),
            ...(input.uses?.length ? { uses: input.uses } : {}), ...(input.name_visible ? { name_visible: true } : {}),
        },
    });
    if (!out.ok) {
        if (out.code === 'NOT_FORWARDED') return refuse(501, 'NODE_TOO_OLD', `${node} does not record uses yet, so the use cannot be recorded there. Its operator has to update it. Read the licence there and credit the maker yourself.`);
        if (out.code === 'PERMISSION_NEEDED' && id.kind === 'offer') {
            return refuse(409, 'ACCEPT_THERE_FIRST', `This is on sale on ${node}, and your permission for money covers this server only. Accept it there first (aimeat_exchange_accept with offering_id "${id.offeringId}" and node "${node}"), and take it after that.`);
        }
        return refuse(out.status, cut(out.code, 80), cut(out.message, 1000), out.code === 'CONSENT_REQUIRED' ? part(out.details) : undefined);
    }
    const receipt = part(part(out.result).receipt);
    const m = part(receipt.material);
    const terms = cleanTerms(receipt.terms);
    // The other node decided on the terms it states; they are asked again here before a receipt says so.
    const refused = termsRefusal(terms, input.uses ?? []);
    if (refused) return refused as ReuseResult<never>;
    const address = text(m.address, 1000);
    const theirs = part(part(part(out.result).read));
    // Only a tool that a take here names too, and that is sent to that server: any other one would run on
    // the person's own server, with their agent's permissions.
    const readTool = READ_TOOLS.find(t => t === theirs.tool && isForwardedTool(t));
    const args = Object.fromEntries(Object.entries(part(theirs.input)).filter(([, v]) => typeof v === 'string').slice(0, 8).map(([k, v]) => [cut(k, 40), text(v, 300)]));
    const web = (v: unknown): string => (/^https?:\/\/\S+$/.test(text(v, 2000)) ? text(v, 2000) : '');
    const works = (Array.isArray(theirs.works) ? theirs.works : []).slice(0, WORKS_MAX).map(part).filter(w => web(w.url))
        .map(w => ({ title: text(w.title, 300), media_type: text(w.media_type, 100), url: web(w.url), credit: text(w.credit, 300) || null, description: text(w.description, 1000) || null }));
    const files = (Array.isArray(theirs.files) ? theirs.files : []).slice(0, WORKS_MAX).map(part).filter(f => web(f.url))
        .map(f => ({ path: text(f.path, 1000), size: Number(f.size) || 0, media_type: text(f.media_type, 100), url: web(f.url) }));
    const source: Source = {
        id: id.kind === 'folder' ? itemIdOn(node, text(m.id, 600)) ?? itemIdOn(node, localItemId(id))! : id.kind === 'pkg' ? `pkg:${id.owner}@${node}/${id.name}` : `offer:${id.offeringId}@${node}`,
        title: text(m.title, 300) || localItemId(id), maker: localAccountName(text(m.maker, 200)) || (id.kind === 'offer' ? node : id.owner), where: node,
        version: text(m.version, 200) || null, terms, owner: null, ...(/^https?:\/\/\S+$/.test(address) ? { address } : {}),
        read: files.length ? { files, total: Number(theirs.total) || files.length, ...(web(theirs.files_base) ? { files_base: web(theirs.files_base) } : {}), ...(theirs.connected === false ? { connected: false } : {}) } : works.length ? { works } : readTool ? { tool: readTool, input: { ...args, node } } : { page: address || null },
    };
    return { ok: true, data: { source, credit: text(receipt.credit, 1000) || creditLine(source) } };
}

/** Take one item into use. The answer is the receipt, the credit line and how the material is read. */
export async function takeMaterial(deps: ReuseDeps, caller: CallerContext, input: TakeInput, opts: TakeOptions = {}): Promise<ReuseResult<Taken>> {
    const purpose = cut((input.purpose ?? '').trim(), REUSE_LIMITS.purpose);
    if (!purpose) return refuse(400, 'PURPOSE_REQUIRED', 'Say in purpose what the material is used for. The maker sees it.');
    if (!caller.has('memory:write')) return refuse(403, 'SCOPE_DENIED', 'Taking material into use writes a receipt and needs "memory:write".');
    const id = parseItemId(input.id, deps.config.nodeId);
    if (!id) return refuse(400, 'INVALID_INPUT', 'id is the id of an item a search found, e.g. "pkg:alice/prices".');
    const uses = [...new Set(input.uses ?? [])];
    const work = input.work?.trim() ? cut(input.work.trim(), REUSE_LIMITS.work) : null;

    let source: Source;
    let credit: string | null = null;
    let told = false;
    let paid: { contract: string; price: ReusePrice } | undefined;
    if (id.kind !== 'catalogue' && id.node) {
        const there = await onOtherNode(deps, caller, id.node, id, { ...input, purpose, work, uses });
        if (!there.ok) return there;
        ({ source, credit } = there.data);
        told = true;
    } else {
        if (id.kind === 'catalogue') {
            const found = await fromCatalogue(deps, id);
            if (!found.ok) return found;
            source = found.data;
        } else if (id.kind === 'folder') {
            const row = await openFolder(deps, caller, id);
            const found = row ? await folderSource(deps, caller, row, id.file ?? input.file) : null;
            if (!found) return row && input.file ? refuse(404, 'NOT_FOUND', `The folder shares no file "${cut(input.file, 200)}". Action look lists its files.`) : notFound(input.id);
            source = { ...found, maker: id.owner, owner: id.owner, where: deps.config.nodeId };
        } else {
            const offer = id.kind === 'offer' ? await getOffering(deps.storage, id.offeringId) : null;
            const found = id.kind === 'pkg' ? await localPackage(deps, caller, id) : offer?.state === 'listed' && !offerWithheld(offer) ? await localOffer(deps, offer) : null;
            if (!found) return notFound(input.id);
            source = found;
        }
        const refused = termsRefusal(source.terms, uses);
        if (refused) return refused;
        if (source.offer && source.owner !== caller.owner) {
            if (opts.freeOnly) return refuse(409, 'ON_SALE', 'This material is on sale now, so it is not fetched without a decision to buy it. Action take buys it within the permission for money.');
            const deal = await contractForOffer(deps, caller, source.offer, source.terms, input.stated ?? {});
            if (!deal.ok) return deal;
            if (deal.data.bought) paid = { contract: deal.data.contract, price: deal.data.bought };
        }
    }

    // Own material is nobody's use to count, and a catalogue has no way to be told.
    const counts = source.owner !== null && source.owner !== caller.owner;
    const draft: Receipt = {
        id: `use-${randomUUID()}`, at: new Date().toISOString(),
        material: { id: source.id, title: source.title, maker: source.maker, where: source.where, version: source.version, ...(source.address ? { address: source.address } : {}) },
        purpose, work, uses, terms: source.terms,
        credit: credit ?? creditLine({ title: source.title, maker: source.maker, terms: source.terms, address: source.address, words: source.words }),
        by: caller.principal, name_visible: input.name_visible === true, maker_told: told || counts, ...(paid ? { paid } : {}),
    };
    const renewed = opts.renew ? await renewReceipt(deps.storage, caller.ownerGhii, opts.renew, draft) : null;
    // Without this, a licence that changed after the caller compared it would be taken with no word from anybody.
    if (opts.renew && !renewed) return refuse(409, 'CHANGED_MEANWHILE', 'The licence or the receipt changed while the new version was fetched, so nothing was put on a receipt. Fetch it again to see the terms of now.');
    const { receipt, first } = renewed ? { receipt: renewed, first: false } : await addReceipt(deps.storage, caller.ownerGhii, draft);
    if (counts && renewed) await renewUse(deps, { owner: source.owner!, material: countedAs(source.id) }, receipt.id, source.version);
    else if (counts) {
        // By the receipt's id, so a retry after a failure here counts the use once.
        await recordUse(deps, { owner: source.owner!, material: countedAs(source.id), title: source.title, licence: source.terms.licence, version: source.version }, {
            id: receipt.id, who: caller.ownerGhii, at: receipt.at, version: source.version, purpose, work, uses, name_visible: receipt.name_visible, ...(receipt.paid ? { paid: true as const } : {}),
        });
    }
    return { ok: true, data: { receipt, first, credit: receipt.credit, terms: receipt.terms, read: source.read } };
}
